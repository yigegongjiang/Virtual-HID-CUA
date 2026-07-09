cmake_minimum_required(VERSION 3.20)
project(vhidio_helper CXX)

# --- standard / target -------------------------------------------------------

set(CMAKE_CXX_STANDARD 23)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

if(NOT CMAKE_BUILD_TYPE)
  set(CMAKE_BUILD_TYPE Release CACHE STRING "" FORCE)
endif()

# Match KIRI's example deployment target. Default to a universal binary so a
# single artifact runs on Apple Silicon and Intel; CI overrides nothing.
if(NOT CMAKE_OSX_DEPLOYMENT_TARGET)
  set(CMAKE_OSX_DEPLOYMENT_TARGET "13.0" CACHE STRING "" FORCE)
endif()
if(NOT CMAKE_OSX_ARCHITECTURES)
  set(CMAKE_OSX_ARCHITECTURES "arm64;x86_64" CACHE STRING "" FORCE)
endif()

set(VHIDIO_VERSION "0.0.0-dev" CACHE STRING "version string baked into the binary")

# --- vendored KIRI headers (header-only; see ../third_party/kiri) ------------

set(KIRI_ROOT "${CMAKE_CURRENT_SOURCE_DIR}/../third_party/kiri")
if(NOT EXISTS "${KIRI_ROOT}/include/pqrs/karabiner/driverkit/virtual_hid_device_service.hpp")
  message(FATAL_ERROR "vendored KIRI headers not found at ${KIRI_ROOT}; see third_party/kiri/PROVENANCE.md")
endif()

# --- target ------------------------------------------------------------------

add_executable(vhidio-helper src/main.cpp)

# pqrs + its deps are header-only; mark them SYSTEM to silence their warnings.
target_include_directories(vhidio-helper SYSTEM PRIVATE
  "${KIRI_ROOT}/include"
  "${KIRI_ROOT}/vendor-include"
)

target_compile_definitions(vhidio-helper PRIVATE VHIDIO_HELPER_VERSION="${VHIDIO_VERSION}")
target_compile_options(vhidio-helper PRIVATE -Wall -Wextra -O2)

# The KIRI client is a pure Unix-domain-socket client (asio/std::thread); it
# needs no extra frameworks — verified against the upstream example, which links
# with zero -framework flags.

install(TARGETS vhidio-helper RUNTIME DESTINATION bin)
