#pragma once

// Tiny stderr logger. The helper never writes to stdout, so its output never
// collides with anything (the MCP JSON-RPC stream lives in the Bun frontend).

#include <cstdio>
#include <ctime>
#include <mutex>
#include <string>

namespace vhidio {

inline std::mutex& log_mutex() {
  static std::mutex m;
  return m;
}

inline void log_line(const char* level, const std::string& msg) {
  std::lock_guard<std::mutex> lock(log_mutex());
  std::time_t t = std::time(nullptr);
  char ts[32] = {0};
  std::strftime(ts, sizeof(ts), "%Y-%m-%dT%H:%M:%S", std::localtime(&t));
  std::fprintf(stderr, "[%s] [%s] vhidio-helper: %s\n", ts, level, msg.c_str());
  std::fflush(stderr);
}

inline void log_info(const std::string& m) { log_line("info", m); }
inline void log_warn(const std::string& m) { log_line("warn", m); }
inline void log_error(const std::string& m) { log_line("error", m); }

} // namespace vhidio
