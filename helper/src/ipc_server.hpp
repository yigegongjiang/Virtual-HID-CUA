#pragma once

// IpcServer is the UDS front door of the root helper. It is deliberately small
// and strict because it runs as root:
//   - peer is authenticated by uid (getpeereid) — only the allowed user (or
//     root) may connect; the socket file is also chmod 0600 + chown allow_uid.
//   - the wire protocol is newline-delimited JSON, one request per line, with a
//     fixed command set carrying only key/mouse intents — never a path or shell
//     string. Anything unexpected is rejected, not guessed.
//
// Connections are served one at a time (a second client waits in the listen
// backlog), which naturally serializes concurrent `vhidio` invocations.

#include "kiri_device.hpp"
#include "log.hpp"

#include <atomic>
#include <cerrno>
#include <cstdint>
#include <cstring>
#include <string>
#include <utility>
#include <vector>

#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <unistd.h>

#include <nlohmann/json.hpp>

namespace vhidio {

using json = nlohmann::json;

// How long a command waits for KIRI readiness before failing (covers the brief
// async window right after the helper starts).
inline constexpr int kReadyTimeoutMs = 3000;
// Sane bound on a single relative delta / scroll magnitude per request.
inline constexpr int kMaxDelta = 1000000;

class IpcServer {
public:
  IpcServer(KiriDevice& device, std::string socket_path, uid_t allow_uid)
      : device_(device), socket_path_(std::move(socket_path)), allow_uid_(allow_uid) {}

  ~IpcServer() {
    stop();
    if (!socket_path_.empty()) ::unlink(socket_path_.c_str());
  }

  bool start() {
    listen_fd_ = ::socket(AF_UNIX, SOCK_STREAM, 0);
    if (listen_fd_ < 0) {
      log_error(std::string("socket(): ") + std::strerror(errno));
      return false;
    }

    sockaddr_un addr{};
    addr.sun_family = AF_UNIX;
    if (socket_path_.size() >= sizeof(addr.sun_path)) {
      log_error("socket path too long: " + socket_path_);
      return false;
    }
    std::strncpy(addr.sun_path, socket_path_.c_str(), sizeof(addr.sun_path) - 1);

    ::unlink(socket_path_.c_str()); // clear any stale socket

    if (::bind(listen_fd_, reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) < 0) {
      log_error("bind(" + socket_path_ + "): " + std::strerror(errno));
      return false;
    }

    // Restrict who can connect: owner-only, owned by the allowed uid.
    ::chmod(socket_path_.c_str(), 0600);
    if (allow_uid_ != 0 && ::chown(socket_path_.c_str(), allow_uid_, static_cast<gid_t>(-1)) != 0)
      log_warn("chown socket to uid " + std::to_string(allow_uid_) + " failed: " + std::strerror(errno));

    if (::listen(listen_fd_, 8) < 0) {
      log_error(std::string("listen(): ") + std::strerror(errno));
      return false;
    }

    log_info("listening on " + socket_path_ + " (allow uid=" + std::to_string(allow_uid_) + ")");
    return true;
  }

  // Blocks until stop() closes the listen socket.
  void run() {
    while (!stop_requested_) {
      int fd = ::accept(listen_fd_, nullptr, nullptr);
      if (fd < 0) {
        if (stop_requested_) break;
        if (errno == EINTR) continue;
        log_warn(std::string("accept(): ") + std::strerror(errno));
        continue;
      }
      if (peer_authorized(fd))
        handle_connection(fd);
      else
        log_warn("rejected connection from unauthorized peer");
      ::close(fd);
    }
  }

  void stop() {
    stop_requested_ = true;
    if (listen_fd_ >= 0) {
      ::shutdown(listen_fd_, SHUT_RDWR);
      ::close(listen_fd_);
      listen_fd_ = -1;
    }
  }

private:
  bool peer_authorized(int fd) {
    uid_t euid = 0;
    gid_t egid = 0;
    if (::getpeereid(fd, &euid, &egid) != 0) {
      log_warn(std::string("getpeereid(): ") + std::strerror(errno));
      return false;
    }
    return euid == allow_uid_ || euid == 0;
  }

  void handle_connection(int fd) {
    std::string buf;
    char tmp[4096];
    constexpr size_t kMaxBuffered = 1u << 20; // 1 MiB safety cap
    for (;;) {
      ssize_t n = ::recv(fd, tmp, sizeof(tmp), 0);
      if (n <= 0) break; // EOF or error
      buf.append(tmp, static_cast<size_t>(n));
      if (buf.size() > kMaxBuffered) {
        log_warn("connection buffer overflow; closing");
        break;
      }
      size_t pos;
      while ((pos = buf.find('\n')) != std::string::npos) {
        std::string line = buf.substr(0, pos);
        buf.erase(0, pos + 1);
        if (line.empty()) continue;
        std::string resp = handle_line(line);
        resp.push_back('\n');
        if (!write_all(fd, resp)) return;
      }
    }
  }

  bool write_all(int fd, const std::string& s) {
    size_t off = 0;
    while (off < s.size()) {
      ssize_t n = ::send(fd, s.data() + off, s.size() - off, 0);
      if (n <= 0) return false;
      off += static_cast<size_t>(n);
    }
    return true;
  }

  std::string handle_line(const std::string& line) {
    json res;
    long long id = -1;
    try {
      json req = json::parse(line);
      if (req.contains("id") && req["id"].is_number_integer()) id = req["id"].get<long long>();
      res = dispatch(req);
    } catch (const std::exception& e) {
      res = err(std::string("bad request: ") + e.what());
    }
    res["id"] = id;
    return res.dump();
  }

  json dispatch(const json& req) {
    if (!req.contains("cmd") || !req["cmd"].is_string()) return err("missing cmd");
    const std::string cmd = req["cmd"].get<std::string>();

    if (cmd == "status") {
      auto s = device_.status();
      return json{{"ok", true},
                  {"enabled", s.enabled},
                  {"connected", s.connected},
                  {"driver_connected", s.driver_connected},
                  {"driver_version_mismatched", s.driver_version_mismatched},
                  {"keyboard_ready", s.keyboard_ready},
                  {"pointing_ready", s.pointing_ready},
                  {"client_protocol_version", s.client_protocol_version},
                  {"driver_version", s.driver_version}};
    }

    if (cmd == "reset") {
      device_.reset();
      return ok();
    }

    if (cmd == "key_tap" || cmd == "key_down" || cmd == "key_up") {
      std::vector<uint16_t> keys;
      uint8_t mods = 0;
      if (auto e = parse_keys_mods(req, keys, mods); !e.empty()) return err(e);
      if (!device_.wait_keyboard_ready(kReadyTimeoutMs)) return err("keyboard not ready (KIRI connected?)");
      if (cmd == "key_tap")
        device_.key_tap(keys, mods);
      else if (cmd == "key_down")
        device_.key_down(keys, mods);
      else
        device_.key_up(keys, mods);
      return ok();
    }

    if (cmd == "key_seq") {
      if (!req.contains("taps") || !req["taps"].is_array()) return err("missing taps[]");
      std::vector<std::pair<std::vector<uint16_t>, uint8_t>> taps;
      for (const auto& t : req["taps"]) {
        std::vector<uint16_t> keys;
        uint8_t mods = 0;
        if (auto e = parse_keys_mods(t, keys, mods); !e.empty()) return err(e);
        taps.emplace_back(std::move(keys), mods);
      }
      if (!device_.wait_keyboard_ready(kReadyTimeoutMs)) return err("keyboard not ready (KIRI connected?)");
      device_.key_seq(taps);
      return ok();
    }

    if (cmd == "move_rel") {
      int dx = 0, dy = 0;
      if (auto e = parse_int(req, "dx", dx); !e.empty()) return err(e);
      if (auto e = parse_int(req, "dy", dy); !e.empty()) return err(e);
      if (!in_delta(dx) || !in_delta(dy)) return err("dx/dy out of range");
      if (!device_.wait_pointing_ready(kReadyTimeoutMs)) return err("pointing not ready (KIRI connected?)");
      device_.move_rel(dx, dy);
      return ok();
    }

    if (cmd == "button_down" || cmd == "button_up") {
      int button = 1;
      parse_int_default(req, "button", button, 1);
      if (button < 1 || button > 32) return err("button out of range (1..32)");
      if (!device_.wait_pointing_ready(kReadyTimeoutMs)) return err("pointing not ready (KIRI connected?)");
      if (cmd == "button_down")
        device_.button_down(static_cast<uint8_t>(button));
      else
        device_.button_up(static_cast<uint8_t>(button));
      return ok();
    }

    if (cmd == "click") {
      int button = 1, count = 1;
      parse_int_default(req, "button", button, 1);
      parse_int_default(req, "count", count, 1);
      if (button < 1 || button > 32) return err("button out of range (1..32)");
      if (count < 1 || count > 64) return err("count out of range (1..64)");
      if (!device_.wait_pointing_ready(kReadyTimeoutMs)) return err("pointing not ready (KIRI connected?)");
      device_.click(static_cast<uint8_t>(button), count);
      return ok();
    }

    if (cmd == "scroll") {
      int v = 0, h = 0;
      parse_int_default(req, "v", v, 0);
      parse_int_default(req, "h", h, 0);
      if (!in_delta(v) || !in_delta(h)) return err("v/h out of range");
      if (v == 0 && h == 0) return err("scroll requires nonzero v or h");
      if (!device_.wait_pointing_ready(kReadyTimeoutMs)) return err("pointing not ready (KIRI connected?)");
      device_.scroll(v, h);
      return ok();
    }

    if (cmd == "drag_rel") {
      int button = 1, dx = 0, dy = 0;
      parse_int_default(req, "button", button, 1);
      if (auto e = parse_int(req, "dx", dx); !e.empty()) return err(e);
      if (auto e = parse_int(req, "dy", dy); !e.empty()) return err(e);
      if (button < 1 || button > 32) return err("button out of range (1..32)");
      if (!in_delta(dx) || !in_delta(dy)) return err("dx/dy out of range");
      if (!device_.wait_pointing_ready(kReadyTimeoutMs)) return err("pointing not ready (KIRI connected?)");
      device_.drag_rel(static_cast<uint8_t>(button), dx, dy);
      return ok();
    }

    return err("unknown cmd: " + cmd);
  }

  static json ok() { return json{{"ok", true}}; }
  static json err(const std::string& m) { return json{{"ok", false}, {"error", m}}; }
  static bool in_delta(int v) { return v >= -kMaxDelta && v <= kMaxDelta; }

  static std::string parse_int(const json& o, const char* key, int& out) {
    if (!o.contains(key) || !o[key].is_number_integer()) return std::string("missing/invalid ") + key;
    out = o[key].get<int>();
    return {};
  }

  static void parse_int_default(const json& o, const char* key, int& out, int dflt) {
    out = (o.contains(key) && o[key].is_number_integer()) ? o[key].get<int>() : dflt;
  }

  static std::string parse_keys_mods(const json& o, std::vector<uint16_t>& keys, uint8_t& mods) {
    mods = 0;
    if (o.contains("modifiers")) {
      if (!o["modifiers"].is_number_integer()) return "invalid modifiers";
      int m = o["modifiers"].get<int>();
      if (m < 0 || m > 255) return "modifiers out of range (0..255)";
      mods = static_cast<uint8_t>(m);
    }
    if (o.contains("keys")) {
      if (!o["keys"].is_array()) return "invalid keys[]";
      for (const auto& k : o["keys"]) {
        if (!k.is_number_integer()) return "invalid key value";
        int v = k.get<int>();
        if (v < 1 || v > 0xFFFF) return "key usage out of range (1..65535)";
        keys.push_back(static_cast<uint16_t>(v));
      }
      if (keys.size() > kMaxKeys) return "too many keys (max 32)";
    }
    if (keys.empty() && mods == 0) return "no keys or modifiers given";
    return {};
  }

  KiriDevice& device_;
  std::string socket_path_;
  uid_t allow_uid_;
  int listen_fd_ = -1;
  std::atomic<bool> stop_requested_{false};
};

} // namespace vhidio
