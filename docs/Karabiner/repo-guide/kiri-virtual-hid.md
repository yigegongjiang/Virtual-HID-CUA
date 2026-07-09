# KIRI 虚拟 HID 集成笔记

`Karabiner-DriverKit-VirtualHIDDevice`（下称 **KIRI**）集成沉淀，供 HIDIO 复用其虚拟键鼠能力。

- 上游：<https://github.com/pqrs-org/Karabiner-DriverKit-VirtualHIDDevice>
- 版本：package `6.14.0` / driver `1.8.0` / client_protocol_version `5`
- License：驱动/Manager/Daemon = Public Domain，client 头文件库 = Boost（商用无障碍）

**定位**：KIRI 是独立的虚拟 HID 键鼠驱动，`Karabiner-Elements` 只是它的使用者之一。**任意 root 程序都能复用它**——你不必自建/签名驱动（路线 A）。

## 1. 三组件与运行形态

<!-- prettier-ignore -->
| 组件 | 运行形态 | 权限 |
| --- | --- | --- |
| Manager | dext 宿主 + 激活/停用 CLI | 用户触发，首次需系统设置批准 |
| Daemon | launchd 常驻后台，rootonly socket 服务端 | **root** |
| dext | DriverKit 系统扩展（用户态驱动，被 HID 栈当真实硬件） | `_driverkit` |
| client | 你写的程序（不在 pkg 内） | **必须 root** |

![KIRI 数据流与访问控制](assest/kiri-dataflow.svg)

## 2. 安装产物路径（PKG 落地位置）

安装：`open …/dist/Karabiner-DriverKit-VirtualHIDDevice-6.14.0.pkg`。各组件落地：

- Manager：`/Applications/.Karabiner-VirtualHIDDevice-Manager.app`（点前缀，Finder 隐藏，终端可见）
- PKG 主体：`/Library/Application Support/org.pqrs/Karabiner-DriverKit-VirtualHIDDevice/`
    - Daemon 可执行体：`…/Applications/Karabiner-VirtualHIDDevice-Daemon.app/Contents/MacOS/Karabiner-VirtualHIDDevice-Daemon`
    - 卸载脚本：`…/scripts/`
- 实际加载的 dext（激活后系统复制至此）：`/Library/SystemExtensions/<UUID>/org.pqrs.Karabiner-DriverKit-VirtualHIDDevice.dext`
- 运行期 socket（rootonly）：`/Library/Application Support/org.pqrs/tmp/rootonly/vhidd_server/*.sock`
- 日志：`/var/log/karabiner`
- PKG 源文件（重装/分发用）：本仓库 `vendor/Karabiner-DriverKit-VirtualHIDDevice/dist/`

> `<UUID>` 由 macOS 激活时随机分配，每台机不同。装了 Karabiner-Elements 的机器会随之带上整套 KIRI（`org.pqrs/` 下两目录并存），落地路径与单独装 pkg 一致。

定位与查询命令：

```shell
systemextensionsctl list                                         # dext 激活状态 + bundleID + version
plutil -convert xml1 -o - /Library/SystemExtensions/db.plist     # UUID ↔ dext 映射
ps -axo user,pid,comm | grep -i VirtualHIDDevice                 # Daemon(root)/dext(_driverkit) 进程
pkgutil --pkgs | grep -i 'pqrs\|DriverKit'                       # pkg identifier
pkgutil --files <identifier>                                     # 该 pkg 装入的所有文件
```

## 3. root 提权（必须 root，绕不开）

虚拟键鼠 = 完全控制 macOS，故 KIRI 只放行 root：socket 在 `tmp/rootonly/`（`drwx------ root`），非 root 进程连目录都进不去。**安装是一次性的、运行是每次都要 root 的**——装好 ≠ 免 root。

让 client 拿到 root 的两种方式：

<!-- prettier-ignore -->
| 方式 | 提权时机 | 用户操作 | 适用 |
| --- | --- | --- | --- |
| `sudo ./client` | 每次运行 | 每次输密码 | 开发调试 |
| `SMAppService.daemon` | 一次注册 | **系统设置批准一次（开关，非密码）** | 产品形态 |

`SMAppService` 路径：用一个 Developer ID 签名的 App/CLI 调 `SMAppService.daemon(plistName:).register()` 注册一个 LaunchDaemon；首次让用户在「系统设置 › 登录项与扩展」批准一次，之后 `launchd` 以 root 自动常驻，**无需再开 App、无需再输密码**。范例：上游 [`examples/SMAppServiceExample`](https://github.com/pqrs-org/Karabiner-DriverKit-VirtualHIDDevice/tree/main/examples/SMAppServiceExample)。daemon plist 关键字段：`KeepAlive=true`、`ProcessType=Interactive`（保低延迟）。

> 提权不可转移：连上一个 root 进程不会让你获得 root；权限取决于进程自身身份。所以 HIDIO 应把"发 HID"逻辑收进一个 root helper，上层 GUI 经 IPC（XPC/socket）转发。

## 4. client 集成（路线 A）

四步：① 装 pkg → ② `Manager activate`（首次批准）→ ③ 跑 Daemon（launchd 或 `sudo` 直跑）→ ④ 写 root client 连 socket。范例：[`examples/virtual-hid-device-service-client`](https://github.com/pqrs-org/Karabiner-DriverKit-VirtualHIDDevice/tree/main/examples/virtual-hid-device-service-client)。

client API（`virtual_hid_device_service::client`）：

- 方法：`async_start` / `async_virtual_hid_keyboard_initialize(params)` / `async_virtual_hid_pointing_initialize` / `async_post_report(report)` / `…_reset` / `…_terminate`
- 信号：`connected` / `driver_activated` / `driver_connected` / `driver_version_mismatched` / `virtual_hid_keyboard_ready` / `virtual_hid_pointing_ready`
- report 类型：`keyboard_input`（modifiers+keys）、`pointing_input`（buttons+x+y+wheel，**相对位移**）、`consumer_input`、`generic_desktop_input`、`apple_vendor_keyboard_input`、`apple_vendor_top_case_input`

最小骨架：

```cpp
namespace vhid = pqrs::karabiner::driverkit::virtual_hid_device_service;
namespace drv  = pqrs::karabiner::driverkit::virtual_hid_device_driver;

pqrs::dispatcher::extra::initialize_shared_dispatcher();          // 用前必调
auto client = std::make_unique<vhid::client>();
client->connected.connect([&] {
  vhid::virtual_hid_keyboard_parameters p;
  p.set_country_code(pqrs::hid::country_code::us);
  client->async_virtual_hid_keyboard_initialize(p);
});
client->virtual_hid_keyboard_ready.connect([&](bool ready) {
  if (!ready) return;
  drv::hid_report::keyboard_input r;
  r.modifiers.insert(drv::hid_report::modifier::left_shift);
  r.keys.insert(type_safe::get(pqrs::hid::usage::keyboard_or_keypad::keyboard_e));
  client->async_post_report(r);                                  // 按下 Shift+E
  client->async_post_report(drv::hid_report::keyboard_input{});  // 空 report = 松开
});
client->async_start();
// … 退出前
pqrs::dispatcher::extra::terminate_shared_dispatcher();          // 用后必调
```

## 5. 不要试图借道 Karabiner 上层

想"对接已提权的 Karabiner 走它的链路"——**走不通**，两道墙（见数据流图红线）：

1. **签名墙**：Karabiner-Core-Service 的 socket 只接受**同 Team ID 签名**（`G43BCU2T37`）的进程（`shared_secret_authentication::receiver` 的 `same_team_id` 校验 + 32 字节 shared secret 握手）。你的程序签名不符，第一步即被拒。
2. **接口墙**：`core_service_client` 暴露的方法全是「上报环境 / 查状态 / 设变量」，**没有任何"注入 HID"接口**。Karabiner 输入源永远是真实物理设备。

<!-- prettier-ignore -->
| | KIRI Daemon | Karabiner Core-Service |
| --- | --- | --- |
| 接入门槛 | **root**（rootonly socket） | 同 Team ID 签名 + shared secret |
| 对第三方 | **开放** | 封闭（仅 pqrs 自家进程） |
| 对外能力 | 发任意 HID | 无注入接口 |

正确复用对象是 **KIRI Daemon**（你的 root client 可与 Karabiner-Core-Service **并发共用**同一 Daemon），不是 Karabiner。

## 6. 关键坑

- client 必须 root（上述）。
- 版本匹配：编译时 `client_protocol_version`（5）须与已装 driver 兼容，不匹配触发 `driver_version_mismatched`。
- report 是**状态快照**非事件：含某键=按住，空 report=松开，须成对处理否则卡键。
- `pointing_input` 的 `x/y` 是 `uint8` 承载的**相对位移**（≈ ±127），非绝对坐标。
- 依赖整套 pqrs header-only 库（`dispatcher`/`hid`/`local_datagram`(asio)/`nod`/`type_safe`/`glob`），用 CPM.cmake 拉取。
- 升级 driver：`systemextensionsctl reset` → 重装 → 重启最可靠。
