// vhidio-helper — the resident, root-only half of vhidio.
//
// It holds a warm connection to the KIRI (Karabiner-DriverKit-VirtualHIDDevice)
// daemon and injects hardware-level keyboard/mouse HID reports on behalf of the
// unprivileged Bun frontend, which talks to it over a Unix-domain socket.
//
// Launch forms (same binary):
//   dev      : sudo vhidio-helper --foreground --socket <path> --allow-uid <uid>
//   product  : a LaunchDaemon runs it as root at boot (see packaging/).

#include "ipc_server.hpp"
#include "kiri_device.hpp"
#include "log.hpp"

#include <atomic>
#include <csignal>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <memory>
#include <string>
#include <thread>

#include <sys/stat.h>
#include <unistd.h>

#include <pqrs/dispatcher.hpp>
#include <pqrs/karabiner/driverkit/client_protocol_version.hpp>

#ifndef VHIDIO_HELPER_VERSION
#define VHIDIO_HELPER_VERSION "0.0.0-dev"
#endif

namespace {

constexpr const char* kDefaultSocket = "/var/run/vhidio/helper.sock";

std::atomic<bool> g_stop{false};
vhidio::IpcServer* g_server = nullptr;

void on_signal(int) {
  g_stop = true;
  if (g_server) g_server->stop();
}

void print_help() {
  std::printf(
      "vhidio-helper %s\n\n"
      "Resident root helper: injects KIRI keyboard/mouse HID reports for the\n"
      "vhidio frontend over a Unix-domain socket.\n\n"
      "Usage: vhidio-helper [options]\n\n"
      "Options:\n"
      "  --socket <path>        UDS to listen on (default: %s)\n"
      "  --allow-uid <uid>      uid permitted to connect (default: $SUDO_UID, else root-only)\n"
      "  --idle-release-ms <n>  release held keys/buttons after n ms idle (0=off, default 10000)\n"
      "  --foreground           run in the foreground (default; accepted for launchd clarity)\n"
      "  --version, -v          print version\n"
      "  --help, -h             this help\n",
      VHIDIO_HELPER_VERSION, kDefaultSocket);
}

} // namespace

int main(int argc, char** argv) {
  std::string socket_path = kDefaultSocket;
  uid_t allow_uid = 0;
  long idle_release_ms = 10000;

  if (const char* su = std::getenv("SUDO_UID"))
    allow_uid = static_cast<uid_t>(std::strtoul(su, nullptr, 10));

  for (int i = 1; i < argc; ++i) {
    std::string a = argv[i];
    auto next = [&](const char* name) -> std::string {
      if (i + 1 >= argc) {
        vhidio::log_error(std::string("missing value for ") + name);
        std::exit(2);
      }
      return argv[++i];
    };
    if (a == "--socket")
      socket_path = next("--socket");
    else if (a == "--allow-uid")
      allow_uid = static_cast<uid_t>(std::strtoul(next("--allow-uid").c_str(), nullptr, 10));
    else if (a == "--idle-release-ms")
      idle_release_ms = std::strtol(next("--idle-release-ms").c_str(), nullptr, 10);
    else if (a == "--foreground")
      ; // always foreground
    else if (a == "--version" || a == "-v") {
      std::printf("vhidio-helper %s (client_protocol_version %u)\n", VHIDIO_HELPER_VERSION,
                  type_safe::get(pqrs::karabiner::driverkit::client_protocol_version::embedded_client_protocol_version));
      return 0;
    } else if (a == "--help" || a == "-h") {
      print_help();
      return 0;
    } else {
      vhidio::log_error("unknown argument: " + a);
      return 2;
    }
  }

  std::signal(SIGINT, on_signal);
  std::signal(SIGTERM, on_signal);
  std::signal(SIGHUP, on_signal);
  std::signal(SIGPIPE, SIG_IGN); // never die because a frontend hung up mid-write

  if (::geteuid() != 0)
    vhidio::log_warn("not root: KIRI socket is rootonly, injection will fail "
                     "(IPC still serviceable for testing)");
  if (allow_uid == 0)
    vhidio::log_warn("allow-uid is root only; pass --allow-uid <uid> so a normal-user frontend can connect");

  // Ensure the socket's parent directory exists (notably /var/run/vhidio).
  std::error_code ec;
  std::filesystem::path sp(socket_path);
  if (sp.has_parent_path() && !sp.parent_path().empty()) {
    std::filesystem::create_directories(sp.parent_path(), ec);
    if (::geteuid() == 0) ::chmod(sp.parent_path().c_str(), 0755);
  }

  pqrs::dispatcher::extra::initialize_shared_dispatcher();
  int rc = 0;
  {
    auto device = std::make_unique<vhidio::KiriDevice>();
    vhidio::IpcServer server(*device, socket_path, allow_uid);
    g_server = &server;

    if (!server.start()) {
      g_server = nullptr;
      device.reset();
      pqrs::dispatcher::extra::terminate_shared_dispatcher();
      return 1;
    }

    std::thread watchdog([&] {
      while (!g_stop) {
        std::this_thread::sleep_for(std::chrono::milliseconds(500));
        if (idle_release_ms > 0)
          device->release_if_idle(std::chrono::milliseconds(idle_release_ms));
      }
    });

    server.run(); // blocks until a signal calls server.stop()

    g_stop = true;
    if (watchdog.joinable()) watchdog.join();
    g_server = nullptr;
    device.reset(); // releases held state, then drops the KIRI client
  }
  pqrs::dispatcher::extra::terminate_shared_dispatcher();
  vhidio::log_info("stopped");
  return rc;
}
