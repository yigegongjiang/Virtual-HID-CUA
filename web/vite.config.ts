import { readFileSync } from "node:fs";

import { reactRouter } from "@react-router/dev/vite";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

// Single source of truth: the dashboard's version IS the repo's package.json
// version (same number the CLI/server binary ships). Baked in at build time so
// cli / server / dashboard always report the same version, with zero drift —
// a tag-triggered deploy rebuilds this even when web/ itself didn't change.
const version = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version as string;

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(version),
  },
  plugins: [tailwindcss(), reactRouter()],
  resolve: {
    tsconfigPaths: true,
  },
});
