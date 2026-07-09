// Tiny argv parser: positionals + `--flag value` / `--flag=value` / boolean
// `--flag`. Single-dash tokens (e.g. negative numbers like -5) are positionals.

export interface ParsedArgs {
  positionals: string[];
  flags: Record<string, string | true>;
}

// Flags that never take a value, so the following token stays a positional
// (e.g. `move --rel -5 -10`).
const BOOLEAN_FLAGS = new Set([
  "down",
  "up",
  "double",
  "hardware",
  "unicode",
  "rel",
  "force",
  "yes",
  "json",
  "uninstall",
  "install-kiri",
  "uninstall-kiri",
  "helper-only",
  "system",
  "all",
]);

export function parseArgs(argv: readonly string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags: Record<string, string | true> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--") {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      if (eq >= 0) {
        flags[a.slice(2, eq)] = a.slice(eq + 1);
        continue;
      }
      const name = a.slice(2);
      const nextIsValue = i + 1 < argv.length && !argv[i + 1]!.startsWith("--");
      if (!BOOLEAN_FLAGS.has(name) && nextIsValue) {
        flags[name] = argv[++i]!;
      } else {
        flags[name] = true;
      }
    } else {
      positionals.push(a);
    }
  }
  return { positionals, flags };
}

export function flagStr(flags: ParsedArgs["flags"], name: string): string | undefined {
  const v = flags[name];
  return typeof v === "string" ? v : undefined;
}

export function flagBool(flags: ParsedArgs["flags"], name: string): boolean {
  return flags[name] === true || typeof flags[name] === "string";
}

export function flagNum(flags: ParsedArgs["flags"], name: string): number | undefined {
  const v = flagStr(flags, name);
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`--${name} must be a number (got "${v}")`);
  return n;
}

// Parse a required integer positional.
export function intArg(value: string | undefined, label: string): number {
  if (value === undefined) throw new Error(`missing ${label}`);
  const n = Number(value);
  if (!Number.isFinite(n)) throw new Error(`${label} must be a number (got "${value}")`);
  return Math.round(n);
}
