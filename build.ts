import { readdir, unlink } from "node:fs/promises";

import pkg from "./package.json" with { type: "json" };

const TARGETS = ["bun-darwin-x64", "bun-darwin-arm64"] as const;

async function cleanLeftovers(): Promise<void> {
  // `bun build --compile` leaves `.<hash>-<index>.bun-build` intermediates in cwd.
  const entries = await readdir(".");
  await Promise.all(
    entries.filter((n) => n.endsWith(".bun-build")).map((n) => unlink(n).catch(() => {})),
  );
}

// Build the native artifacts (universal vhidio-helper + libvhidio_cg.dylib) into
// dist/. macOS-only; set VHIDIO_SKIP_NATIVE=1 for quick Bun-only iteration.
function buildNative(): void {
  if (process.env.VHIDIO_SKIP_NATIVE) {
    console.log("skipping native build (VHIDIO_SKIP_NATIVE set)");
    return;
  }
  const r = Bun.spawnSync(["bash", "scripts/build-native.sh"], {
    stdout: "inherit",
    stderr: "inherit",
    env: { ...process.env, VHIDIO_VERSION: pkg.version },
  });
  if (!r.success) throw new Error("native build failed (scripts/build-native.sh)");
}

buildNative();

try {
  for (const target of TARGETS) {
    const suffix = target.replace(/^bun-/, "");
    const outfile = `./dist/${pkg.name}-${suffix}`;
    const result = await Bun.build({
      entrypoints: ["./src/index.ts"],
      minify: true,
      // No sidecar sourcemap: keeps dist/ to just the release assets.
      sourcemap: "none",
      define: {
        BUILD_NAME: JSON.stringify(pkg.name),
        BUILD_VERSION: JSON.stringify(pkg.version),
        BUILD_REPO: JSON.stringify(pkg.repository ?? ""),
      },
      compile: { outfile, target },
    });
    if (!result.success) {
      for (const log of result.logs) console.error(log);
      throw new Error(`build failed for ${target}`);
    }
    console.log(`built: ${outfile}`);
  }
} finally {
  await cleanLeftovers();
}
