// `sudo vhidio setup` — provision the official KIRI pkg, then install the
// resident root helper as a LaunchDaemon.
//
// Security: the helper is placed in a root-owned, non-user-writable directory
// (/Library/Application Support/vhidio). It MUST NOT live in /usr/local/bin or
// ~/.local/bin — a root binary in a user-writable path is a local privilege
// escalation. The frontend (Bun CLI) stays in ~/.local/bin; only this step
// touches /Library and needs sudo.

import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, chown, copyFile, mkdir, rename, rm, writeFile } from "node:fs/promises";

import { downloadWithProgress } from "./download.ts";
import { flagBool, flagStr, type ParsedArgs } from "./args.ts";
import { HelperClient } from "./ipc.ts";
import { HELPER_DIR, HELPER_LOG_PATH as LOG_PATH, HELPER_PATH, PLIST_LABEL, PLIST_PATH, SOCKET_PATH } from "./paths.ts";

// Daemon serves MCP agents that may pause between key_down and the next call;
// give held keys a longer leash than the dev default before the idle safety net.
const IDLE_RELEASE_MS = 30000;

export interface SetupConfig {
  name: string;
  version: string;
  repo: string;
}

function dec(b: Uint8Array | undefined): string {
  return b ? new TextDecoder().decode(b) : "";
}

function run(cmd: string[]): { code: number; out: string; err: string } {
  const r = Bun.spawnSync(cmd, { stdout: "pipe", stderr: "pipe" });
  return { code: r.exitCode ?? -1, out: dec(r.stdout), err: dec(r.stderr) };
}

function requireRoot(action: string): void {
  if (process.getuid?.() !== 0) throw new Error(`${action} must run as root: sudo vhidio ${action}`);
}

function invokingUid(): number {
  const su = process.env.SUDO_UID;
  if (su) {
    const n = Number(su);
    if (Number.isInteger(n) && n > 0) return n;
  }
  return process.getuid?.() ?? 0;
}

function plistContents(uid: number): string {
  // ProgramArguments built explicitly; no shell, no interpolation of untrusted input.
  const args = [
    HELPER_PATH,
    "--foreground",
    "--socket",
    SOCKET_PATH,
    "--allow-uid",
    String(uid),
    "--idle-release-ms",
    String(IDLE_RELEASE_MS),
  ];
  const argXml = args.map((a) => `      <string>${escapeXml(a)}</string>`).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${PLIST_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${argXml}
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ProcessType</key>
  <string>Interactive</string>
  <key>StandardOutPath</key>
  <string>${LOG_PATH}</string>
  <key>StandardErrorPath</key>
  <string>${LOG_PATH}</string>
</dict>
</plist>
`;
}

function escapeXml(s: string): string {
  return s.replace(/[<>&'"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&apos;", '"': "&quot;" })[c]!);
}

async function obtainHelper(cfg: SetupConfig, localPath: string | undefined, tmp: string): Promise<void> {
  if (localPath) {
    if (!existsSync(localPath)) throw new Error(`--helper path not found: ${localPath}`);
    await copyFile(localPath, tmp);
    console.log(`==> Using local helper: ${localPath}`);
    return;
  }
  if (cfg.version.includes("dev") || cfg.version === "0.0.0") {
    throw new Error(
      `no release to download for dev version "${cfg.version}". ` +
        `Build it and pass --helper ./dist/vhidio-helper.`,
    );
  }
  const tag = `v${cfg.version}`;
  const base = `https://github.com/${cfg.repo}/releases/download/${tag}`;
  const url = `${base}/vhidio-helper`;
  console.log(`==> Downloading helper ${url}`);
  const bytes = await downloadWithProgress(url);

  // Best-effort checksum verification against the release's checksums.txt.
  try {
    const res = await fetch(`${base}/checksums.txt`, { redirect: "follow" });
    if (res.ok) {
      const line = (await res.text()).split(/\r?\n/).find((l) => l.trim().endsWith(" vhidio-helper"));
      if (line) {
        const expected = line.trim().split(/\s+/)[0]!.toLowerCase();
        const actual = createHash("sha256").update(bytes).digest("hex");
        if (expected !== actual) throw new Error(`checksum mismatch (expected ${expected}, got ${actual})`);
        console.log("==> Checksum OK");
      }
    }
  } catch (e) {
    if (e instanceof Error && e.message.startsWith("checksum mismatch")) throw e;
    // network/best-effort: ignore
  }
  await writeFile(tmp, bytes);
}

async function waitUnloaded(timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (run(["launchctl", "print", `system/${PLIST_LABEL}`]).code !== 0) return; // gone
    await Bun.sleep(100);
  }
}

async function bootstrapDaemon(): Promise<void> {
  // Re-install path: a previous instance is loaded. Bootstrapping while it's
  // still tearing down returns "5: Input/output error", so fully unload first
  // (poll until gone), clear any stale socket, then bootstrap with one retry.
  run(["launchctl", "bootout", `system/${PLIST_LABEL}`]);
  await waitUnloaded(5000);
  await rm(SOCKET_PATH, { force: true });

  let boot = run(["launchctl", "bootstrap", "system", PLIST_PATH]);
  if (boot.code !== 0) {
    run(["launchctl", "bootout", `system/${PLIST_LABEL}`]);
    await waitUnloaded(5000);
    await Bun.sleep(500);
    boot = run(["launchctl", "bootstrap", "system", PLIST_PATH]);
  }
  if (boot.code !== 0) {
    console.log(`    launchctl bootstrap: ${boot.err.trim() || boot.out.trim() || "exit " + boot.code}`);
  }
  run(["launchctl", "enable", `system/${PLIST_LABEL}`]);
  run(["launchctl", "kickstart", "-k", `system/${PLIST_LABEL}`]);
}

async function verifyRunning(): Promise<boolean> {
  for (let i = 0; i < 60; i++) {
    // up to ~12s: the daemon can take a few seconds to bootstrap + bind
    if (existsSync(SOCKET_PATH)) {
      try {
        const h = await HelperClient.connect();
        try {
          const s = await h.request({ cmd: "status" });
          return Boolean(s.ok);
        } finally {
          h.close();
        }
      } catch {
        /* not up yet */
      }
    }
    await Bun.sleep(200);
  }
  return false;
}

const KIRI_REPO = "pqrs-org/Karabiner-DriverKit-VirtualHIDDevice";
const KIRI_SUPPORT_DIR = "/Library/Application Support/org.pqrs/Karabiner-DriverKit-VirtualHIDDevice";
const KIRI_MANAGER =
  "/Applications/.Karabiner-VirtualHIDDevice-Manager.app/Contents/MacOS/Karabiner-VirtualHIDDevice-Manager";
const KIRI_DEACTIVATE_SCRIPT = `${KIRI_SUPPORT_DIR}/scripts/uninstall/deactivate_driver.sh`;
const KIRI_REMOVE_FILES_SCRIPT = `${KIRI_SUPPORT_DIR}/scripts/uninstall/remove_files.sh`;

function kiriDextActivated(): boolean {
  const r = run(["systemextensionsctl", "list"]);
  return r.out.split("\n").some((l) => l.includes(KIRI_REPO.split("/")[1]!) && /\[activated enabled\]/.test(l));
}

// Phase-2 provisioning: download + install the official KIRI pkg and activate
// the driver. The final System Settings approval is an OS gate no tool can skip.
export async function installKiri(action = "setup"): Promise<number> {
  requireRoot(action);
  if (kiriDextActivated()) {
    console.log("==> KIRI driver already installed and activated. Nothing to do.");
    return 0;
  }

  console.log("==> Resolving latest KIRI release");
  let pkgUrl: string | undefined;
  try {
    const res = await fetch(`https://api.github.com/repos/${KIRI_REPO}/releases/latest`, {
      headers: { "User-Agent": "vhidio-setup", Accept: "application/vnd.github+json" },
    });
    if (res.ok) {
      const json = (await res.json()) as { assets?: Array<{ name: string; browser_download_url: string }> };
      pkgUrl = json.assets?.find((a) => a.name.endsWith(".pkg"))?.browser_download_url;
    }
  } catch {
    /* fall through to guidance */
  }
  if (!pkgUrl) {
    console.log("could not resolve the KIRI .pkg automatically.");
    console.log(`Download it from https://github.com/${KIRI_REPO}/releases and run: sudo installer -pkg <file>.pkg -target /`);
    return 1;
  }

  console.log(`==> Downloading ${pkgUrl}`);
  const bytes = await downloadWithProgress(pkgUrl);
  const tmpPkg = `${HELPER_DIR}/.kiri.pkg`;
  await mkdir(HELPER_DIR, { recursive: true });
  await writeFile(tmpPkg, bytes);

  console.log("==> Running installer");
  const inst = run(["installer", "-pkg", tmpPkg, "-target", "/"]);
  await rm(tmpPkg, { force: true });
  if (inst.code !== 0) {
    console.log(`installer failed: ${inst.err.trim() || inst.out.trim()}`);
    return 1;
  }

  // Activate the driver extension via the bundled Manager.
  if (existsSync(KIRI_MANAGER)) {
    console.log("==> Activating driver extension");
    run([KIRI_MANAGER, "activate"]);
  }

  console.log("");
  console.log("==> KIRI installed. One manual step remains (an OS requirement):");
  console.log("    Approve the driver in System Settings > General > Login Items & Extensions");
  console.log("    > Driver Extensions, then verify with: vhidio doctor");
  return 0;
}

// Uses the official KIRI uninstall scripts installed by the pkg.
export async function uninstallKiri(): Promise<number> {
  requireRoot("setup --uninstall-kiri");
  console.log("==> Removing KIRI driver");

  let ok = true;
  if (existsSync(KIRI_DEACTIVATE_SCRIPT)) {
    console.log("==> Deactivating driver extension");
    const r = run(["bash", KIRI_DEACTIVATE_SCRIPT]);
    if (r.code !== 0) {
      console.log(`    deactivate_driver.sh: ${r.err.trim() || r.out.trim() || "exit " + r.code}`);
      ok = false;
    }
  } else {
    console.log("    deactivate script not found; skipping.");
  }

  if (existsSync(KIRI_REMOVE_FILES_SCRIPT)) {
    console.log("==> Removing KIRI files");
    const r = run(["bash", KIRI_REMOVE_FILES_SCRIPT]);
    if (r.code !== 0) {
      console.log(`    remove_files.sh: ${r.err.trim() || r.out.trim() || "exit " + r.code}`);
      ok = false;
    }
  } else {
    console.log("    remove_files script not found; skipping.");
  }

  run(["killall", "Karabiner-VirtualHIDDevice-Daemon"]);
  console.log("==> KIRI uninstall requested. macOS may require a reboot to finish removing the driver extension.");
  return ok ? 0 : 1;
}

export async function setup(args: ParsedArgs, cfg: SetupConfig): Promise<number> {
  if (flagBool(args.flags, "uninstall")) {
    const helperCode = await uninstall();
    if (flagBool(args.flags, "uninstall-kiri")) {
      const kiriCode = await uninstallKiri();
      return helperCode || kiriCode;
    }
    return helperCode;
  }
  if (flagBool(args.flags, "uninstall-kiri")) return uninstallKiri();
  if (flagBool(args.flags, "helper-only") && flagBool(args.flags, "install-kiri")) {
    throw new Error("setup: --helper-only and --install-kiri are mutually exclusive");
  }
  if (!flagBool(args.flags, "helper-only")) {
    const code = await installKiri(flagBool(args.flags, "install-kiri") ? "setup --install-kiri" : "setup");
    if (code !== 0) return code;
  }

  requireRoot("setup");
  const uid = invokingUid();
  if (uid === 0) {
    console.log("warning: could not determine the invoking user (SUDO_UID unset); the helper will be root-connectable only.");
    console.log("         re-run as: sudo vhidio setup");
  }

  console.log("==> Installing vhidio helper (LaunchDaemon)");
  console.log(`    helper: ${HELPER_PATH}`);
  console.log(`    plist:  ${PLIST_PATH}`);
  console.log(`    socket: ${SOCKET_PATH} (uid ${uid})`);

  await mkdir(HELPER_DIR, { recursive: true });
  await chown(HELPER_DIR, 0, 0);
  await chmod(HELPER_DIR, 0o755);

  const tmp = `${HELPER_DIR}/.vhidio-helper.new`;
  await obtainHelper(cfg, flagStr(args.flags, "helper"), tmp);
  await chmod(tmp, 0o755);
  await chown(tmp, 0, 0);
  // Same directory -> POSIX rename atomically replaces an existing helper.
  try {
    await rename(tmp, HELPER_PATH);
  } catch (err) {
    await rm(tmp, { force: true });
    throw err;
  }
  await chmod(HELPER_PATH, 0o755);
  await chown(HELPER_PATH, 0, 0);

  await writeFile(PLIST_PATH, plistContents(uid));
  await chown(PLIST_PATH, 0, 0);
  await chmod(PLIST_PATH, 0o644);

  console.log("==> Bootstrapping daemon");
  await bootstrapDaemon();

  console.log("==> Verifying");
  const ok = await verifyRunning();
  if (ok) {
    console.log("==> Helper is running and reachable.");
    console.log("    Check end-to-end readiness with: vhidio doctor");
    return 0;
  }
  console.log("warning: helper did not become reachable. Inspect logs:");
  console.log(`    tail -n 50 ${LOG_PATH}`);
  console.log(`    launchctl print system/${PLIST_LABEL}`);
  return 1;
}

export async function uninstall(): Promise<number> {
  requireRoot("setup --uninstall");
  console.log("==> Removing vhidio helper daemon");
  run(["launchctl", "bootout", `system/${PLIST_LABEL}`]);
  await rm(PLIST_PATH, { force: true });
  await rm(HELPER_PATH, { force: true });
  await rm(HELPER_DIR, { recursive: true, force: true });
  await rm(SOCKET_PATH, { force: true });
  console.log("==> Removed helper, plist, and socket.");
  console.log("    (The Bun CLI in ~/.local/bin is untouched; use `vhidio uninstall` to remove it.)");
  return 0;
}
