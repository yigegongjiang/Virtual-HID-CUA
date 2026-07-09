# third_party/kiri — vendored KIRI client headers

Header-only C++ client library for `Karabiner-DriverKit-VirtualHIDDevice` (KIRI),
vendored so the helper builds offline/reproducibly (no CPM fetch at build time).

<!-- prettier-ignore -->
| | |
|---|---|
| Upstream | https://github.com/pqrs-org/Karabiner-DriverKit-VirtualHIDDevice |
| Tag / commit | `v6.14.0` / `533b4b697962fe0e9671c1c494cf288b23112847` |
| package / driver / client_protocol_version | 6.14.0 / 1.8.0 / 5 |

## Layout

<!-- prettier-ignore -->
| Path | Source in upstream | Contents |
|---|---|---|
| `include/` | `include/` | `pqrs::karabiner::driverkit::*` (client, hid_report types, versions) |
| `vendor-include/` | `vendor/vendor/include/` | header-only deps: asio, nod, type_safe, gsl, glob, nlohmann, pqrs/{dispatcher,hid,local_datagram,...} |

`helper/CMakeLists.txt` adds both as SYSTEM include roots.

## Licenses

- KIRI client headers (`include/`): Boost Software License 1.0 (commercial-friendly).
- Bundled deps under `vendor-include/` retain their own licenses (asio = Boost, nlohmann/json = MIT, type_safe = MIT, etc.).

## Updating

Re-copy `include/` and `vendor/vendor/include/` from a checkout of the target
tag, then bump the table above. The vendored `client_protocol_version` MUST stay
compatible with the KIRI driver users install.
