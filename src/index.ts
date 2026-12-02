import { existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { chmod, mkdir, rename, rm, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

import { downloadWithProgress } from "./download.ts";
import { flagBool, flagNum, flagStr, parseArgs } from "./args.ts";
import { HID_COMMANDS, runCommand } from "./cli.ts";
import { runMcpServer } from "./mcp.ts";
import { runServer } from "./serve.ts";
import { dylibPath, HELPER_PATH, libDir } from "./paths.ts";
import pkg from "../package.json" with { type: "json" };

// `build.ts` injects BUILD_* via `--define` at compile time.
// In dev (`bun run start`), they are undeclared; `typeof` is safe and falls back to package.json.
declare const BUILD_NAME: string | undefined;
declare const BUILD_VERSION: string | undefined;
declare const BUILD_REPO: string | undefined;

const NAME = typeof BUILD_NAME === "string" ? BUILD_NAME : pkg.name;
const VERSION = typeof BUILD_VERSION === "string" ? BUILD_VERSION : pkg.version;
const REPO = typeof BUILD_REPO === "string" ? BUILD_REPO : (pkg.repository ?? "");

const USAGE = `${NAME} — synthesize hardware-level macOS keyboard/mouse input (via KIRI).

Usage: ${NAME} <command> [args]

Input (needs the root helper; check with \`${NAME} doctor\`):
  key <name...>             Tap keys; chord via \`key cmd shift a\` or --mod cmd,shift; --down/--up to hold/release
  type <text>               Type a string (US-ASCII; --unicode maps via the current keyboard layout)
  move <x> <y>              Move pointer to absolute (x,y); --rel <dx> <dy> relative; --hardware for real-HID closed loop
  click [left|right|middle] Click at the current position; --double or --count <n>
  scroll <dy> [dx]          Scroll the wheel (dy vertical, dx horizontal)
  drag <x1> <y1> <x2> <y2>  Press, drag with real motion, release; --button <b>, --hardware
  reset                     Release any held keys/buttons
  cua <json>                Execute one OpenAI computer-use action; --source-width/--source-height to scale coords
  screenshot                Capture the main display to the clipboard (inject Cmd+Shift+Ctrl+3) -> base64 JPEG; --max-edge, --quality, --out <prefix>

Diagnostics & setup:
  doctor                    Check KIRI driver + helper readiness
  status [--json]           Show helper / driver / display status
  setup                     (sudo) install/update KIRI, then install/update the helper LaunchDaemon
  setup --helper-only       (sudo) install/update the helper only; --uninstall removes it; --uninstall-kiri removes KIRI
  mcp                       Run the MCP server over stdio
  serve                     Start the loopback HTTP server; requires VHIDIO_SERVER_TOKEN. --port <n> --origin <dashboard origin>

General:
  help, --help, -h          Show this help
  version, --version, -v    Show version
  update, upgrade           Download the latest release and replace this binary
  uninstall                 Remove CLI + CG shim; --system removes helper + KIRI; --all does both (sudo)`;

function detectAsset(): string {
  if (process.platform !== "darwin") {
    throw new Error(`unsupported OS: ${process.platform} (only darwin is supported)`);
  }
  const a = process.arch;
  if (a !== "x64" && a !== "arm64") throw new Error(`unsupported arch: ${a}`);
  return `${NAME}-darwin-${a}`;
}

async function fetchChecksums(base: string): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  try {
    const res = await fetch(`${base}/checksums.txt`, { redirect: "follow" });
    if (res.ok) {
      for (const line of (await res.text()).split(/\r?\n/)) {
        const m = line.trim().match(/^([0-9a-fA-F]+)\s+(.+)$/);
        if (m) map.set(m[2]!, m[1]!.toLowerCase());
      }
    }
  } catch {
    // checksums are best-effort
  }
  return map;
}

function verifyChecksum(checksums: Map<string, string>, name: string, bytes: Uint8Array): void {
  const expected = checksums.get(name);
  if (!expected) return; // not published — best-effort
  const actual = createHash("sha256").update(bytes).digest("hex");
  if (expected !== actual) throw new Error(`checksum mismatch for ${name} (expected ${expected}, got ${actual})`);
}

async function atomicReplace(dest: string, bytes: Uint8Array, mode: number): Promise<void> {
  await mkdir(dirname(dest), { recursive: true });
  const tmp = join(dirname(dest), `.${basename(dest)}.update.${process.pid}`);
  await writeFile(tmp, bytes);
  await chmod(tmp, mode);
  try {
    await rename(tmp, dest);
  } catch (err: unknown) {
    await unlink(tmp).catch(() => {});
    throw err;
  }
}

function installedHelperVersion(): string | null {
  try {
    const r = Bun.spawnSync([HELPER_PATH, "--version"]);
    if (r.success && r.stdout) {
      const m = new TextDecoder().decode(r.stdout).match(/vhidio-helper\s+(\S+)/);
      return m ? m[1]! : null;
    }
  } catch {
    // ignore
  }
  return null;
}

// Self-update the user-owned parts (CLI + CG shim). The root helper is
// root-owned and can't be replaced here — we detect a version gap and point the
// user at `sudo vhidio setup`.
async function update(): Promise<number> {
  const assetName = detectAsset();
  const base = `https://github.com/${REPO}/releases/latest/download`;
  const dest = process.execPath;
  if (basename(dest) !== NAME) {
    throw new Error(
      `refusing to self-update: current executable is "${basename(dest)}", expected "${NAME}". ` +
        `self-update only works on the installed binary, not when running from source via bun.`,
    );
  }

  console.log(`==> Updating ${NAME} (was ${VERSION}) from ${REPO}`);
  const checksums = await fetchChecksums(base);

  // 1. CLI binary (user-writable).
  console.log(`==> Downloading ${assetName}`);
  const cliBytes = await downloadWithProgress(`${base}/${assetName}`);
  verifyChecksum(checksums, assetName, cliBytes);
  await atomicReplace(dest, cliBytes, 0o755);
  let after = "";
  try {
    const r = Bun.spawnSync([dest, "version"]);
    if (r.success && r.stdout) after = new TextDecoder().decode(r.stdout).trim();
  } catch {
    // best-effort; the replace already succeeded
  }
  console.log(`==> Updated CLI: ${dest}${after ? ` (now ${after})` : ""}`);

  // 2. CoreGraphics shim dylib (user-writable; optional — Path A / --unicode).
  try {
    const dyBytes = await downloadWithProgress(`${base}/libvhidio_cg.dylib`);
    verifyChecksum(checksums, "libvhidio_cg.dylib", dyBytes);
    const dy = dylibPath();
    await atomicReplace(dy, dyBytes, 0o644);
    console.log(`==> Updated CG shim: ${dy}`);
  } catch (err: unknown) {
    console.log(`    (CG shim not updated: ${err instanceof Error ? err.message : String(err)})`);
  }

  // 3. Root helper (root-owned) — advise, since we can't touch it without sudo.
  const newCliVer = after.split(/\s+/)[1] ?? "";
  if (existsSync(HELPER_PATH)) {
    const hv = installedHelperVersion();
    if (hv && newCliVer && hv === newCliVer) {
      console.log(`==> Root helper already up to date (${hv}).`);
    } else {
      console.log("");
      console.log(`==> Root helper is ${hv ?? "an older version"}; CLI is now ${newCliVer || "newer"}.`);
      console.log(`    Update the helper to match (needs sudo):  sudo ${NAME} setup`);
    }
  } else {
    console.log("");
    console.log(`    No root helper installed — injection needs:  sudo ${NAME} setup`);
  }
  return 0;
}

function userLibDirFor(dest: string): string {
  if (process.env.VHIDIO_LIB_DIR) return libDir();
  const suffix = `/.local/bin/${NAME}`;
  return dest.endsWith(suffix) ? `${dest.slice(0, -suffix.length)}/.local/lib/${NAME}` : libDir();
}

async function uninstall(rawArgs: readonly string[]): Promise<number> {
  const args = parseArgs(rawArgs);
  if (flagBool(args.flags, "system") || flagBool(args.flags, "all")) {
    const code = await runCommand("setup", ["--uninstall", "--uninstall-kiri"], CONFIG);
    if (code !== 0 || flagBool(args.flags, "system")) return code;
  }

  const dest = process.execPath;
  if (basename(dest) !== NAME) {
    throw new Error(
      `refusing to uninstall: current executable is "${basename(dest)}", expected "${NAME}". ` +
        `uninstall only works on the installed binary, not when running from source via bun.`,
    );
  }

  console.log(`==> Uninstalling ${NAME}`);
  console.log(`    target: ${dest}`);

  const dyDir = userLibDirFor(dest);
  if (existsSync(dyDir)) {
    await rm(dyDir, { recursive: true, force: true });
    console.log(`==> Removed: ${dyDir}`);
  }
  await unlink(dest);

  console.log(`==> Removed: ${dest}`);
  return 0;
}

const CONFIG = { name: NAME, version: VERSION, repo: REPO };

async function main(args: readonly string[]): Promise<number> {
  const cmd = args[0];
  const rest = args.slice(1);
  switch (cmd) {
    case undefined:
    case "help":
    case "--help":
    case "-h":
      console.log(USAGE);
      return 0;
    case "version":
    case "--version":
    case "-v":
      console.log(`${NAME} ${VERSION}`);
      return 0;
    case "update":
    case "upgrade":
      try {
        return await update();
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        console.error(`error: update failed: ${msg}`);
        return 1;
      }
    case "uninstall":
      try {
        return await uninstall(rest);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        console.error(`error: uninstall failed: ${msg}`);
        return 1;
      }
    case "mcp":
      return runMcpServer(CONFIG);
    case "serve": {
      const a = parseArgs(rest);
      return runServer(CONFIG, { port: flagNum(a.flags, "port"), origin: flagStr(a.flags, "origin") });
    }
    default:
      if (HID_COMMANDS.has(cmd)) return runCommand(cmd, rest, CONFIG);
      console.error(`error: unknown command "${cmd}"\n`);
      console.error(USAGE);
      return 1;
  }
}

process.exit(await main(Bun.argv.slice(2)));
