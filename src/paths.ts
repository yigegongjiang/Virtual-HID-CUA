// Canonical install locations — the single source of truth shared by setup,
// update, and the dylib resolver, and mirrored in the README.
//
//   CLI binary        ~/.local/bin/vhidio                                  (install.sh, user)
//   CG shim dylib     ~/.local/lib/vhidio/libvhidio_cg.dylib               (install.sh, user)
//   root helper       /Library/Application Support/vhidio/vhidio-helper    (sudo vhidio setup)
//   LaunchDaemon      /Library/LaunchDaemons/io.vhidio.helper.plist        (sudo vhidio setup)
//   runtime socket    /var/run/vhidio/helper.sock                          (helper, at startup)
//   helper log        /var/log/vhidio-helper.log                           (LaunchDaemon)

import { homedir } from "node:os";
import { join } from "node:path";

export const HELPER_DIR = "/Library/Application Support/vhidio";
export const HELPER_PATH = join(HELPER_DIR, "vhidio-helper");
export const PLIST_LABEL = "io.vhidio.helper";
export const PLIST_PATH = `/Library/LaunchDaemons/${PLIST_LABEL}.plist`;
export const SOCKET_PATH = "/var/run/vhidio/helper.sock";
export const HELPER_LOG_PATH = "/var/log/vhidio-helper.log";

// User-side library dir; overridable (mirrors install.sh's LIB_DIR).
export function libDir(): string {
  return process.env.VHIDIO_LIB_DIR || join(homedir(), ".local/lib/vhidio");
}

export function dylibPath(): string {
  return join(libDir(), "libvhidio_cg.dylib");
}
