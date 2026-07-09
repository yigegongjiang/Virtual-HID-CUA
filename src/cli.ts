// CLI command handlers: parse args, call the shared intent layer, format output.
// Helper-backed commands run through withHelper (connect -> act -> close) with a
// friendly message when the helper isn't running.

import * as actions from "./actions.ts";
import { flagBool, flagNum, flagStr, intArg, parseArgs } from "./args.ts";
import * as cua from "./computer-use.ts";
import { doctor } from "./doctor.ts";
import { HelperClient, HelperUnavailableError, withHelper } from "./ipc.ts";
import { parseButton } from "./protocol.ts";
import { setup, type SetupConfig } from "./setup.ts";

export type CliConfig = SetupConfig;

// Commands this module owns (the HID surface + diagnostics/setup).
export const HID_COMMANDS = new Set([
  "key",
  "type",
  "move",
  "click",
  "scroll",
  "drag",
  "reset",
  "cua",
  "screenshot",
  "doctor",
  "status",
  "setup",
]);

function fail(msg: string): number {
  console.error(`error: ${msg}`);
  return 1;
}

async function viaHelper(fn: (h: HelperClient) => Promise<void>): Promise<number> {
  try {
    await withHelper(fn);
    return 0;
  } catch (e) {
    if (e instanceof HelperUnavailableError) {
      console.error(e.message);
      return 1;
    }
    return fail(e instanceof Error ? e.message : String(e));
  }
}

function csv(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export async function runCommand(cmd: string, rawArgs: string[], cfg: CliConfig): Promise<number> {
  const args = parseArgs(rawArgs);
  try {
    switch (cmd) {
      case "key": {
        const mods = csv(flagStr(args.flags, "mod"));
        if (args.positionals.length === 0 && mods.length === 0)
          return fail("key: specify key(s), e.g. `key a`, `key cmd shift a`, or `key --mod cmd a`");
        const down = flagBool(args.flags, "down");
        const up = flagBool(args.flags, "up");
        if (down && up) return fail("key: --down and --up are mutually exclusive");
        return await viaHelper((h) =>
          down
            ? actions.keyDown(h, args.positionals, mods)
            : up
              ? actions.keyUp(h, args.positionals, mods)
              : actions.keyTap(h, args.positionals, mods),
        );
      }

      case "type": {
        const text = args.positionals.join(" ");
        if (!text) return fail('type: provide text, e.g. `type "hello world"`');
        return await viaHelper((h) => actions.typeText(h, text, { unicode: flagBool(args.flags, "unicode") }));
      }

      case "move": {
        if (flagBool(args.flags, "rel")) {
          const dx = intArg(args.positionals[0], "dx");
          const dy = intArg(args.positionals[1], "dy");
          return await viaHelper(async (h) => {
            await actions.moveRel(h, dx, dy);
            console.log(`moved (rel) by ${dx},${dy}`);
          });
        }
        const x = intArg(args.positionals[0], "x");
        const y = intArg(args.positionals[1], "y");
        if (flagBool(args.flags, "hardware")) {
          return await viaHelper(async (h) => {
            const p = await actions.moveAbsHardware(h, x, y);
            console.log(`moved (hw) -> ${Math.round(p.x)},${Math.round(p.y)}`);
          });
        }
        const p = actions.moveAbs(x, y);
        console.log(`moved -> ${p.x},${p.y}`);
        return 0;
      }

      case "click": {
        const button = parseButton(args.positionals[0]);
        let count = flagNum(args.flags, "count") ?? 1;
        if (flagBool(args.flags, "double")) count = 2;
        return await viaHelper((h) => actions.click(h, button, Math.max(1, Math.round(count))));
      }

      case "scroll": {
        const v = intArg(args.positionals[0], "vertical amount");
        const hAxis = args.positionals[1] !== undefined ? intArg(args.positionals[1], "horizontal amount") : 0;
        return await viaHelper((h) => actions.scroll(h, v, hAxis));
      }

      case "drag": {
        const x1 = intArg(args.positionals[0], "x1");
        const y1 = intArg(args.positionals[1], "y1");
        const x2 = intArg(args.positionals[2], "x2");
        const y2 = intArg(args.positionals[3], "y2");
        const button = parseButton(flagStr(args.flags, "button"));
        const hardware = flagBool(args.flags, "hardware");
        return await viaHelper(async (h) => {
          await actions.drag(h, x1, y1, x2, y2, { button, hardware });
          console.log(`dragged ${x1},${y1} -> ${x2},${y2}`);
        });
      }

      case "reset":
        return await viaHelper((h) => actions.reset(h));

      case "cua": {
        // Execute one OpenAI computer-use action (JSON). The full agent loop
        // imports `executeAction`; this command is the bridge / smoke test.
        const json = args.positionals.join(" ");
        if (!json) return fail('cua: provide one action as JSON, e.g. cua \'{"type":"click","x":100,"y":200}\'');
        let raw: unknown;
        try {
          raw = JSON.parse(json);
        } catch (e) {
          return fail(`cua: invalid JSON (${e instanceof Error ? e.message : String(e)})`);
        }
        const opts = {
          sourceWidth: flagNum(args.flags, "source-width"),
          sourceHeight: flagNum(args.flags, "source-height"),
        };
        return await viaHelper(async (h) => {
          const res = await cua.executeAction(h, cua.parseAction(raw), opts);
          console.log(`${res.status}: ${res.type}${res.detail ? ` (${res.detail})` : ""}`);
        });
      }

      case "screenshot": {
        // Inject Cmd+Shift+Ctrl+3 (main display -> clipboard), compress, return a
        // single base64 JPEG. Smoke test: prints its size; --out <prefix> writes
        // <prefix>-0.jpg to eyeball the result.
        const maxEdge = flagNum(args.flags, "max-edge");
        const quality = flagNum(args.flags, "quality");
        const outPrefix = flagStr(args.flags, "out");
        return await viaHelper(async (h) => {
          const shots = await actions.screenshot(h, { maxEdge, quality });
          for (let i = 0; i < shots.length; i++) {
            const b64 = shots[i]!;
            const kb = Math.round((b64.length * 3) / 4 / 1024);
            console.log(`  [${i}] base64 ${b64.length} chars (~${kb} KB JPEG)`);
            if (outPrefix) {
              const path = `${outPrefix}-${i}.jpg`;
              await Bun.write(path, Buffer.from(b64, "base64"));
              console.log(`      wrote ${path}`);
            }
          }
          console.log(`screenshot: ${shots.length} screen(s)`);
        });
      }

      case "doctor":
        return await doctor();

      case "status":
        return await cmdStatus(flagBool(args.flags, "json"));

      case "setup":
        return await setup(args, cfg);

      default:
        return fail(`unknown command "${cmd}"`);
    }
  } catch (e) {
    return fail(e instanceof Error ? e.message : String(e));
  }
}

async function cmdStatus(asJson: boolean): Promise<number> {
  const report = await actions.gatherStatus(() => HelperClient.connect());
  if (asJson) {
    console.log(JSON.stringify(report, null, 2));
    return report.helper.reachable ? 0 : 1;
  }
  console.log("vhidio status");
  if (report.display) console.log(`  display:        ${report.display.width}x${report.display.height}`);
  console.log(`  cursor read:    ${report.cursorReadAvailable ? "yes" : "no"} (Path A)`);
  console.log(`  layout typing:  ${report.layoutTypingAvailable ? "yes" : "no"} (unicode)`);
  if (!report.helper.reachable) {
    console.log(`  helper:         not reachable`);
    if (report.helper.error) console.log(`                  ${report.helper.error.split("\n")[0]}`);
    return 1;
  }
  const s = report.helper.status!;
  console.log(`  helper:         reachable`);
  console.log(`  KIRI enabled:   ${s.enabled}`);
  console.log(`  connected:      ${s.connected}`);
  console.log(`  keyboard ready: ${s.keyboard_ready}`);
  console.log(`  pointing ready: ${s.pointing_ready}`);
  console.log(`  protocol/driver: ${s.client_protocol_version} / ${s.driver_version}`);
  if (s.driver_version_mismatched) console.log(`  ! driver version mismatch`);
  return 0;
}
