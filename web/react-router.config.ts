import type { Config } from "@react-router/dev/config";

export default {
  // SPA mode: pure client-side app, no server. Builds to a static `build/client`
  // (index.html + assets) that Cloudflare serves directly. The dashboard talks to
  // the local `vhidio serve` from the browser; there is no web backend.
  ssr: false,
  future: {
    v8_middleware: true,
    v8_passThroughRequests: true,
    v8_splitRouteModules: true,
    v8_trailingSlashAwareDataRequests: true,
    v8_viteEnvironmentApi: true,
  },
} satisfies Config;
