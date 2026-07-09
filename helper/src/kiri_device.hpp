#pragma once

// KiriDevice wraps the pqrs virtual_hid_device_service::client and owns all
// KIRI-facing state for the resident helper:
//   - async connection + readiness tracking (signals run on the dispatcher thread)
//   - the *held* keyboard/pointing state (modifiers, keys, buttons) that must
//     survive across separate frontend invocations (the whole point of staying
//     resident), guarded by a mutex because command handlers and the idle
//     watchdog both touch it.
//
// Every command builds a fresh HID report from `held state + transient bits`
// and posts it, so reports are always a correct snapshot (KIRI reports are a
// state snapshot, not an event). Down/up are always paired internally.

#include "log.hpp"

#include <atomic>
#include <chrono>
#include <cstdint>
#include <filesystem> // must precede the pqrs umbrellas: constants.hpp uses std::filesystem without including it
#include <memory>
#include <mutex>
#include <set>
#include <thread>
#include <utility>
#include <vector>

#include <unistd.h> // access()

#include <pqrs/dispatcher.hpp>
#include <pqrs/hid.hpp>
#include <pqrs/karabiner/driverkit/client_protocol_version.hpp>
#include <pqrs/karabiner/driverkit/driver_version.hpp>
#include <pqrs/karabiner/driverkit/virtual_hid_device_driver.hpp>
#include <pqrs/karabiner/driverkit/virtual_hid_device_service.hpp>

namespace vhidio {

namespace vhid = pqrs::karabiner::driverkit::virtual_hid_device_service;
namespace drv = pqrs::karabiner::driverkit::virtual_hid_device_driver;

// Timing tuned so emitted events are realistic and reliably recognized by apps.
struct Timing {
  static constexpr int key_dwell_ms = 12;       // key down -> up within one tap
  static constexpr int type_gap_ms = 8;         // between characters of a string
  static constexpr int click_dwell_ms = 16;     // button down -> up within one click
  static constexpr int multi_click_gap_ms = 90; // between clicks of a multi-click
  static constexpr int move_frame_gap_ms = 4;   // between relative-motion frames
  static constexpr int drag_settle_ms = 24;     // after press / before release in a drag
};

inline constexpr int kMaxFrameDelta = 127; // int8 range carried by one HID frame
inline constexpr size_t kMaxKeys = 32;     // keyboard report keys array width

struct DeviceStatus {
  bool enabled = false; // false => KIRI dir unreachable (not root / not installed); no client created
  bool connected = false;
  bool driver_connected = false;
  bool driver_version_mismatched = false;
  bool keyboard_ready = false;
  bool pointing_ready = false;
  uint16_t client_protocol_version = 0;
  uint64_t driver_version = 0;
};

class KiriDevice {
public:
  KiriDevice() {
    // The KIRI server socket lives in a rootonly directory. If we can't even
    // reach that directory (not root, or KIRI not installed), don't create the
    // client at all: the pqrs reconnect loop would throw on the inaccessible
    // path and abort the process. We still serve IPC and report "not ready".
    kiri_enabled_ = server_dir_accessible();
    if (!kiri_enabled_) {
      log_warn("KIRI server socket directory unreachable (need root + installed driver); "
               "running IPC-only, injection disabled");
      return;
    }

    client_ = std::make_unique<vhid::client>();

    client_->connected.connect([this] {
      connected_ = true;
      log_info("connected to KIRI daemon");
      vhid::virtual_hid_keyboard_parameters params;
      params.set_country_code(pqrs::hid::country_code::us);
      client_->async_virtual_hid_keyboard_initialize(params);
      client_->async_virtual_hid_pointing_initialize();
    });
    client_->connect_failed.connect([this](auto&&) { connected_ = false; });
    client_->closed.connect([this] {
      connected_ = false;
      keyboard_ready_ = false;
      pointing_ready_ = false;
    });
    client_->driver_connected.connect([this](bool v) { driver_connected_ = v; });
    client_->driver_version_mismatched.connect([this](bool v) {
      driver_version_mismatched_ = v;
      if (v) log_error("driver_version_mismatched: installed driver incompatible with client_protocol_version");
    });
    client_->virtual_hid_keyboard_ready.connect([this](bool v) { keyboard_ready_ = v; });
    client_->virtual_hid_pointing_ready.connect([this](bool v) { pointing_ready_ = v; });

    client_->async_start();
  }

  ~KiriDevice() {
    release_all(); // never leave keys/buttons stuck
    std::this_thread::sleep_for(std::chrono::milliseconds(50)); // let the dispatcher flush
    client_ = nullptr;
  }

  KiriDevice(const KiriDevice&) = delete;
  KiriDevice& operator=(const KiriDevice&) = delete;

  DeviceStatus status() const {
    DeviceStatus s;
    s.enabled = kiri_enabled_;
    s.connected = connected_;
    s.driver_connected = driver_connected_;
    s.driver_version_mismatched = driver_version_mismatched_;
    s.keyboard_ready = keyboard_ready_;
    s.pointing_ready = pointing_ready_;
    s.client_protocol_version = type_safe::get(
        pqrs::karabiner::driverkit::client_protocol_version::embedded_client_protocol_version);
    s.driver_version =
        type_safe::get(pqrs::karabiner::driverkit::driver_version::embedded_driver_version);
    return s;
  }

  bool wait_keyboard_ready(int timeout_ms) { return wait_ready(keyboard_ready_, timeout_ms); }
  bool wait_pointing_ready(int timeout_ms) { return wait_ready(pointing_ready_, timeout_ms); }

  // --- keyboard ---

  void key_tap(const std::vector<uint16_t>& keys, uint8_t modifiers) {
    post_keyboard(modifiers, keys);
    std::this_thread::sleep_for(std::chrono::milliseconds(Timing::key_dwell_ms));
    post_keyboard(0, {}); // back to held-only state
  }

  void key_down(const std::vector<uint16_t>& keys, uint8_t modifiers) {
    std::lock_guard<std::mutex> lock(mutex_);
    held_modifiers_ |= modifiers;
    for (auto k : keys)
      if (held_keys_.size() < kMaxKeys) held_keys_.insert(k);
    post_keyboard_locked(0, {});
  }

  void key_up(const std::vector<uint16_t>& keys, uint8_t modifiers) {
    std::lock_guard<std::mutex> lock(mutex_);
    held_modifiers_ &= static_cast<uint8_t>(~modifiers);
    for (auto k : keys) held_keys_.erase(k);
    post_keyboard_locked(0, {});
  }

  // For `type`: each entry is one tap (keys + modifiers) layered over held state.
  void key_seq(const std::vector<std::pair<std::vector<uint16_t>, uint8_t>>& taps) {
    for (size_t i = 0; i < taps.size(); ++i) {
      post_keyboard(taps[i].second, taps[i].first);
      std::this_thread::sleep_for(std::chrono::milliseconds(Timing::key_dwell_ms));
      post_keyboard(0, {});
      if (i + 1 < taps.size())
        std::this_thread::sleep_for(std::chrono::milliseconds(Timing::type_gap_ms));
    }
  }

  // --- pointing ---

  void move_rel(int dx, int dy) { emit_motion(dx, dy); }

  // Standalone button hold/release — lets the frontend run a closed-loop drag
  // (button_down -> feedback-corrected move_rel frames -> button_up).
  void button_down(uint8_t button) { press_button(button, true); }
  void button_up(uint8_t button) { press_button(button, false); }

  void click(uint8_t button, int count) {
    if (count < 1) count = 1;
    for (int i = 0; i < count; ++i) {
      press_button(button, true);
      std::this_thread::sleep_for(std::chrono::milliseconds(Timing::click_dwell_ms));
      press_button(button, false);
      if (i + 1 < count)
        std::this_thread::sleep_for(std::chrono::milliseconds(Timing::multi_click_gap_ms));
    }
  }

  void scroll(int vertical, int horizontal) {
    int v = vertical, h = horizontal;
    while (v != 0 || h != 0) {
      int vf = clamp_frame(v);
      int hf = clamp_frame(h);
      {
        std::lock_guard<std::mutex> lock(mutex_);
        post_pointing_locked(0, 0, vf, hf);
      }
      v -= vf;
      h -= hf;
      std::this_thread::sleep_for(std::chrono::milliseconds(Timing::move_frame_gap_ms));
    }
  }

  // Drag: hold the button down at the current cursor position (the frontend has
  // already CGWarp-ed there), move with it held to produce real mouseDragged
  // events, then release. CGWarp alone produces NO drag events, so the motion
  // MUST be KIRI relative frames.
  void drag_rel(uint8_t button, int dx, int dy) {
    press_button(button, true);
    std::this_thread::sleep_for(std::chrono::milliseconds(Timing::drag_settle_ms));
    emit_motion(dx, dy);
    std::this_thread::sleep_for(std::chrono::milliseconds(Timing::drag_settle_ms));
    press_button(button, false);
  }

  void reset() { release_all(); }

  // Idle watchdog: release everything if held and untouched beyond `threshold`.
  bool release_if_idle(std::chrono::milliseconds threshold) {
    std::lock_guard<std::mutex> lock(mutex_);
    bool held = held_modifiers_ != 0 || !held_keys_.empty() || !held_buttons_.empty();
    if (!held) return false;
    if (std::chrono::steady_clock::now() - last_activity_ < threshold) return false;
    held_modifiers_ = 0;
    held_keys_.clear();
    held_buttons_.clear();
    post_keyboard_locked(0, {});
    post_pointing_locked(0, 0, 0, 0);
    log_warn("idle-release: cleared held keys/buttons after inactivity");
    return true;
  }

  void release_all() {
    std::lock_guard<std::mutex> lock(mutex_);
    held_modifiers_ = 0;
    held_keys_.clear();
    held_buttons_.clear();
    post_keyboard_locked(0, {});
    post_pointing_locked(0, 0, 0, 0);
  }

private:
  static int clamp_frame(int v) {
    if (v > kMaxFrameDelta) return kMaxFrameDelta;
    if (v < -kMaxFrameDelta) return -kMaxFrameDelta;
    return v;
  }

  static bool server_dir_accessible() {
    auto dir = vhid::constants::get_server_socket_directory_path();
    return ::access(dir.c_str(), R_OK | X_OK) == 0;
  }

  bool wait_ready(std::atomic<bool>& flag, int timeout_ms) {
    if (!kiri_enabled_) return false;
    auto deadline = std::chrono::steady_clock::now() + std::chrono::milliseconds(timeout_ms);
    while (!flag) {
      if (std::chrono::steady_clock::now() > deadline) return false;
      std::this_thread::sleep_for(std::chrono::milliseconds(20));
    }
    return true;
  }

  void emit_motion(int dx, int dy) {
    while (dx != 0 || dy != 0) {
      int fx = clamp_frame(dx);
      int fy = clamp_frame(dy);
      {
        std::lock_guard<std::mutex> lock(mutex_);
        post_pointing_locked(fx, fy, 0, 0);
      }
      dx -= fx;
      dy -= fy;
      std::this_thread::sleep_for(std::chrono::milliseconds(Timing::move_frame_gap_ms));
    }
  }

  void press_button(uint8_t button, bool down) {
    std::lock_guard<std::mutex> lock(mutex_);
    if (down)
      held_buttons_.insert(button);
    else
      held_buttons_.erase(button);
    post_pointing_locked(0, 0, 0, 0);
  }

  void post_keyboard(uint8_t extra_modifiers, const std::vector<uint16_t>& extra_keys) {
    std::lock_guard<std::mutex> lock(mutex_);
    post_keyboard_locked(extra_modifiers, extra_keys);
  }

  // Build keyboard report = held state + transient bits. Caller holds mutex_.
  void post_keyboard_locked(uint8_t extra_modifiers, const std::vector<uint16_t>& extra_keys) {
    if (!client_) return;
    drv::hid_report::keyboard_input report;
    apply_modifiers(report, static_cast<uint8_t>(held_modifiers_ | extra_modifiers));
    for (auto k : held_keys_) report.keys.insert(k);
    for (auto k : extra_keys) report.keys.insert(k);
    client_->async_post_report(report);
    last_activity_ = std::chrono::steady_clock::now();
  }

  // Build pointing report = held buttons + given motion/wheel. Caller holds mutex_.
  void post_pointing_locked(int x, int y, int vwheel, int hwheel) {
    if (!client_) return;
    drv::hid_report::pointing_input report;
    for (auto b : held_buttons_) report.buttons.insert(b);
    report.x = static_cast<uint8_t>(static_cast<int8_t>(clamp_frame(x)));
    report.y = static_cast<uint8_t>(static_cast<int8_t>(clamp_frame(y)));
    report.vertical_wheel = static_cast<uint8_t>(static_cast<int8_t>(clamp_frame(vwheel)));
    report.horizontal_wheel = static_cast<uint8_t>(static_cast<int8_t>(clamp_frame(hwheel)));
    client_->async_post_report(report);
    last_activity_ = std::chrono::steady_clock::now();
  }

  static void apply_modifiers(drv::hid_report::keyboard_input& report, uint8_t mask) {
    using m = drv::hid_report::modifier;
    static const m all[] = {m::left_control,  m::left_shift,    m::left_option,  m::left_command,
                            m::right_control, m::right_shift,   m::right_option, m::right_command};
    for (auto mod : all)
      if (mask & static_cast<uint8_t>(mod)) report.modifiers.insert(mod);
  }

  bool kiri_enabled_ = false;
  std::unique_ptr<vhid::client> client_;

  std::atomic<bool> connected_{false};
  std::atomic<bool> driver_connected_{false};
  std::atomic<bool> driver_version_mismatched_{false};
  std::atomic<bool> keyboard_ready_{false};
  std::atomic<bool> pointing_ready_{false};

  mutable std::mutex mutex_;
  uint8_t held_modifiers_ = 0;
  std::set<uint16_t> held_keys_;
  std::set<uint8_t> held_buttons_;
  std::chrono::steady_clock::time_point last_activity_ = std::chrono::steady_clock::now();
};

} // namespace vhidio
