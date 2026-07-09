// `vhidio doctor` — check that the whole injection path is ready:
//   KIRI dext activated -> KIRI daemon running -> helper reachable + ready
//   -> protocol/driver versions match -> (optional) Path-A cursor shim present.
// Runs entirely at user level (systemextensionsctl/pgrep are user-visible).

import { gatherStatus } from "./actions.ts";
import { HelperClient } from "./ipc.ts";

const KIRI_BUNDLE = "org.pqrs.Karabiner-DriverKit-VirtualHIDDevice";

interface Check {
  ok: boolean;
  warn?: boolean; // ok=false + warn=true => non-fatal (e.g. optional feature)
  label: string;
  detail: string;
  hint?: string;
}

function run(cmd: string[]): string {
  try {
    const r = Bun.spawnSync(cmd, { stdout: "pipe", stderr: "pipe" });
    return r.exitCode === 0 ? new TextDecoder().decode(r.stdout) : "";
  } catch {
    return "";
  }
}

function dextState(): { installed: boolean; activated: boolean; version?: string } {
  const out = run(["systemextensionsctl", "list"]);
  const line = out.split("\n").find((l) => l.includes(KIRI_BUNDLE));
  if (!line) return { installed: false, activated: false };
  const m = line.match(/\(([\d.]+)\/([\d.]+)\)/);
  return { installed: true, activated: /\[activated enabled\]/.test(line), version: m?.[1] };
}

function daemonRunning(): boolean {
  return run(["pgrep", "-f", "Karabiner-VirtualHIDDevice-Daemon"]).trim().length > 0;
}

export async function doctor(): Promise<number> {
  const checks: Check[] = [];

  const dext = dextState();
  if (!dext.installed) {
    checks.push({
      ok: false,
      label: "KIRI driver (dext)",
      detail: "not installed",
      hint: "Install via vhidio: sudo vhidio setup.",
    });
  } else if (!dext.activated) {
    checks.push({
      ok: false,
      label: "KIRI driver (dext)",
      detail: `installed (v${dext.version ?? "?"}) but not activated`,
      hint: "Approve in System Settings > General > Login Items & Extensions > Driver Extensions.",
    });
  } else {
    checks.push({ ok: true, label: "KIRI driver (dext)", detail: `activated (v${dext.version ?? "?"})` });
  }

  const daemon = daemonRunning();
  checks.push(
    daemon
      ? { ok: true, label: "KIRI daemon", detail: "running" }
      : {
          ok: false,
          label: "KIRI daemon",
          detail: "not running",
          hint: "Run sudo vhidio setup, or reboot if it was just installed.",
        },
  );

  const report = await gatherStatus(() => HelperClient.connect());

  if (!report.helper.reachable) {
    checks.push({
      ok: false,
      label: "vhidio helper",
      detail: "not reachable",
      hint: "Install driver + helper: sudo vhidio setup. Dev: sudo vhidio-helper --foreground --socket /tmp/vhidio-helper.sock --allow-uid $(id -u).",
    });
  } else {
    const s = report.helper.status!;
    checks.push({ ok: true, label: "vhidio helper", detail: "reachable" });
    if (s.driver_version_mismatched) {
      checks.push({
        ok: false,
        label: "protocol version",
        detail: `mismatch (client_protocol_version ${s.client_protocol_version})`,
        hint: "Installed KIRI driver is incompatible; install a matching KIRI release.",
      });
    }
    const ready = s.keyboard_ready && s.pointing_ready;
    checks.push(
      ready
        ? { ok: true, label: "virtual devices", detail: "keyboard + pointing ready" }
        : {
            ok: false,
            label: "virtual devices",
            detail: `keyboard_ready=${s.keyboard_ready} pointing_ready=${s.pointing_ready}` +
              (s.enabled ? "" : " (helper running without root / KIRI access)"),
            hint: "Ensure the helper runs as root with KIRI installed (sudo vhidio setup).",
          },
    );
  }

  checks.push(
    report.cursorReadAvailable
      ? { ok: true, label: "Path A cursor read", detail: "available (libvhidio_cg.dylib)" }
      : {
          ok: false,
          warn: true,
          label: "Path A cursor read",
          detail: "unavailable (optional)",
          hint: "Hardware absolute positioning needs libvhidio_cg.dylib; reinstall via install.sh.",
        },
  );

  // Render.
  const icon = (c: Check) => (c.ok ? "✓" : c.warn ? "!" : "✗");
  console.log("vhidio doctor");
  if (report.display) console.log(`  display: ${report.display.width}x${report.display.height}`);
  console.log("");
  for (const c of checks) {
    console.log(`  ${icon(c)} ${c.label}: ${c.detail}`);
    if (!c.ok && c.hint) console.log(`      -> ${c.hint}`);
  }

  const fatal = checks.filter((c) => !c.ok && !c.warn);
  console.log("");
  if (fatal.length === 0) {
    console.log("Ready. Try: vhidio move 200 200 ; vhidio key a");
    return 0;
  }
  console.log(`${fatal.length} issue(s) to resolve before injection works.`);
  return 1;
}
