# Karabiner-Elements 工程形态速览

上游仓库：<https://github.com/pqrs-org/Karabiner-Elements>

单仓库（monorepo）多进程工程。一次构建产出十余个二进制，但仅 **2 个**进入 `/Applications`：

- `Karabiner-Elements.app` —— 设置 GUI
- `Karabiner-EventViewer.app` —— 按键/HID 事件查看器

其余按权限边界拆分的后台进程与 helper app 全部装入 `/Library/Application Support/org.pqrs/Karabiner-Elements/`，Finder 不可见。这就是「装完只看到两个 app」的原因。

## 源码分层

各子工程并列、可独立构建（各自带 `project.yml` + `Makefile`），通过 `src/share` 头文件库共享核心逻辑。

<!-- prettier-ignore -->
| 目录 | 形态 | 角色 |
| --- | --- | --- |
| [`src/apps/`](https://github.com/pqrs-org/Karabiner-Elements/tree/main/src/apps) | Swift / SwiftUI | 带界面的 app，每个独立 Xcode 工程 |
| [`src/core/`](https://github.com/pqrs-org/Karabiner-Elements/tree/main/src/core) | C++ / Swift | 3 个后台核心进程 |
| [`src/share/`](https://github.com/pqrs-org/Karabiner-Elements/tree/main/src/share) | C++ header-only | 共享核心：`manipulator`（改键管线）、`event_queue`、`types`、`core_configuration` |
| [`src/lib/libkrbn/`](https://github.com/pqrs-org/Karabiner-Elements/tree/main/src/lib/libkrbn) | C ABI 桥接库 | 把 C++ 核心暴露给 Swift GUI 调用 |
| [`src/bin/cli/`](https://github.com/pqrs-org/Karabiner-Elements/tree/main/src/bin/cli) | C++ | `karabiner_cli` |

顶层其余：`vendor/`（第三方依赖 + 预编译驱动）、`appendix/`（调试小工具，**不进发行包**）、`tests/`、`pkginfo/`（pkg 元数据）、`docs/`、`scripts/`、`tools/`。

## 安装产物分布

![安装产物分布](assest/artifacts-layout.svg)

可见（`/Applications`）：

<!-- prettier-ignore -->
| 产物 | 源码 | 角色 |
| --- | --- | --- |
| `Karabiner-Elements.app` | [`apps/SettingsWindow`](https://github.com/pqrs-org/Karabiner-Elements/tree/main/src/apps/SettingsWindow) | 设置 GUI |
| `Karabiner-EventViewer.app` | [`apps/EventViewer`](https://github.com/pqrs-org/Karabiner-Elements/tree/main/src/apps/EventViewer) | 事件查看器 |

隐藏（`/Library/Application Support/org.pqrs/Karabiner-Elements/`）：

<!-- prettier-ignore -->
| 产物 | 源码 | 角色 |
| --- | --- | --- |
| `Karabiner-Core-Service.app` | [`core/CoreService`](https://github.com/pqrs-org/Karabiner-Elements/tree/main/src/core/CoreService) | 核心改键引擎 |
| `…Privileged Daemons v2.app` | [`apps/ServiceManager-Privileged-Daemons`](https://github.com/pqrs-org/Karabiner-Elements/tree/main/src/apps/ServiceManager-Privileged-Daemons) | 注册/管理 root daemon |
| `…Non-Privileged Agents v2.app` | [`apps/ServiceManager-Non-Privileged-Agents`](https://github.com/pqrs-org/Karabiner-Elements/tree/main/src/apps/ServiceManager-Non-Privileged-Agents) | 注册/管理用户 agent |
| `Karabiner-Menu.app` | [`apps/Menu`](https://github.com/pqrs-org/Karabiner-Elements/tree/main/src/apps/Menu) | 菜单栏图标 |
| `Karabiner-NotificationWindow.app` | [`apps/NotificationWindow`](https://github.com/pqrs-org/Karabiner-Elements/tree/main/src/apps/NotificationWindow) | 通知浮窗 |
| `Karabiner-MultitouchExtension.app` | [`apps/MultitouchExtension`](https://github.com/pqrs-org/Karabiner-Elements/tree/main/src/apps/MultitouchExtension) | 触控板多指手势 |
| `Karabiner-AppIconSwitcher.app` | [`apps/AppIconSwitcher`](https://github.com/pqrs-org/Karabiner-Elements/tree/main/src/apps/AppIconSwitcher) | 切换 App 图标 |
| `Karabiner-Updater.app` | [`apps/Updater`](https://github.com/pqrs-org/Karabiner-Elements/tree/main/src/apps/Updater) | Sparkle 自动更新 |
| `bin/karabiner_console_user_server` | [`core/console_user_server`](https://github.com/pqrs-org/Karabiner-Elements/tree/main/src/core/console_user_server) | 用户态服务进程 |
| `bin/karabiner_session_monitor` | [`core/session_monitor`](https://github.com/pqrs-org/Karabiner-Elements/tree/main/src/core/session_monitor) | console user 检测 |
| `bin/karabiner_cli` | [`bin/cli`](https://github.com/pqrs-org/Karabiner-Elements/tree/main/src/bin/cli) | 命令行工具 |

> 虚拟键鼠驱动本身不在本仓库，而是 [`vendor/Karabiner-DriverKit-VirtualHIDDevice`](https://github.com/pqrs-org/Karabiner-Elements/tree/main/vendor) 的预编译 `.pkg`，打包时直接拷入。

## 运行期多进程模型

按**权限边界**拆分进程，相互通过 UNIX domain socket 通信（要求同一代码签名，否则通信中断）。

![运行期多进程架构](assest/process-architecture.svg)

- **`Karabiner-Core-Service`（daemon · root）**：用 `kIOHIDOptionsTypeSeizeDevice` 独占抓取待改键设备，改键后经虚拟 HID 驱动重发。需 root。
- **`Karabiner-Core-Service`（agent · 用户）**：同一二进制以 agent 身份运行，用 Accessibility API 监控 app 切换与焦点元素。
- **`karabiner_session_monitor`（root）**：唯一可靠检测 console user 的 `CGSessionCopyCurrentDictionary` 必须从 GUI session（LaunchAgents）启动，无法并入 daemon，故独立成进程；用 root 防止伪造 console user。
- **`karabiner_console_user_server`（console user）**：连接 Core-Service 的 socket 请求开始处理事件；执行 `shell_command`、`software_function`、`select_input_source`；上报前台 app 与输入源。

关键设计：

- 改键不用 `CGEventPost`（`fn` 等键行为受限），而走虚拟 HID 驱动重发，使事件行为与真实硬件一致。
- 服务注册拆成 **Privileged-Daemons** 与 **Non-Privileged-Agents** 两个 app：`SMAppService` 中 daemon 需用户审批、agent 自动启用，审批状态不同；合用一个 app 会导致 System Settings → Login Items 复选框状态显示错误。

## 构建与打包

![构建与打包链](assest/build-pipeline.svg)

- 每个子工程 `project.yml` 经 **XcodeGen** 生成 `.xcodeproj`。
- `src/Makefile` 递归 `make` 所有 `apps/*` 与 `core/*` 到 `build/Release`。
- `make-package.sh` 收集全部产物 → `pkgroot`（`/Applications` + `/Library`）→ Developer ID 签名 → `.dmg`。
- 替换单个二进制需先整包同签名重装（否则 socket 通信因签名不符中断），之后可在各子目录 `make install` 快速替换。

---

## 相关文档

- [`kiri-virtual-hid.md`](kiri-virtual-hid.md) —— Karabiner-DriverKit-VirtualHIDDevice (KIRI) 虚拟 HID 集成：PKG 安装路径 / root 提权 / client API / 数据流图。HIDIO 复用其虚拟键鼠能力的落地参考。

延伸：上游 [`DEVELOPMENT.md`](https://github.com/pqrs-org/Karabiner-Elements/blob/main/DEVELOPMENT.md) 的 *Core Processes* 与 *macOS Service Management* 两节。图源见 [`assest/`](assest/)（D2，`d2 assest/x.d2 assest/x.svg` 重新渲染）。
