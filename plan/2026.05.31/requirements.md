# vhidio · KIRI 键鼠合成 + CLI/MCP 需求

> 功能执行手册 (本轮拍板沉淀). 工程总览 -> [../../README.md](../../README.md); KIRI 集成事实 -> [../../docs/Karabiner/repo-guide/kiri-virtual-hid.md](../../docs/Karabiner/repo-guide/kiri-virtual-hid.md). 本文件只写需求 + 既定决策, 不复述 KIRI 集成细节.

## 1. 目标

- 对接 KIRI (Karabiner-DriverKit-VirtualHIDDevice) -> macOS **硬件级**虚拟键鼠输入合成 (被系统当真实硬件, 不走 CGEvent 软件合成).
- 经 **CLI + MCP** 双通道对外提供能力 (MCP transport = stdio).

## 2. 范围

<!-- prettier-ignore -->
| 状态 | 能力 |
|---|---|
| in (v1) | 键盘 down/up/修饰键/ASCII 文本; 鼠标 绝对移动(x,y)/相对位移(dx,dy)/点击/滚动/拖拽(KIRI 相对运动)/多键 |
| out (phase-2+) | 像素级闭环绝对定位 (Path A); 完整 Unicode 文本 (按当前键盘布局); 多显示器 (仅单屏); 自动安装 KIRI; 截屏/AX 快照 (非本工具职责) |

## 3. 既定架构 (root 边界推导, 不再反问)

推导链 (结论先行, 非偏好):

- KIRI socket = `rootonly` -> client **MUST root**.
- MCP server 被 host (Claude Desktop 等) **以当前用户身份**拉起 -> 拿不到 root.
- => **MUST 拆两件**: ① root helper (C++, 持 pqrs header-only client, **仅 KIRI 注入**) ② 用户态 Bun 前端 (CLI/MCP/UX + **CGWarp 定位 + 读光标**, `bun:ffi` -> CoreGraphics), 经 IPC 通信. Bun 仍单文件可执行, helper 是第二个二进制.
- CGWarp 归 Bun (用户会话, window-server 天然稳); helper 永远 root 且**不需** window-server -> **v1 与持久化形态同构, 无迁移**.
- 纯 Bun 重写 socket 序列化协议: **否决** (版本绑定 `client_protocol_version` + 逆向 + 易碎, 违背最简有效).

```
[MCP host / 终端]
      | 调用
[Bun 前端]  CLI/MCP(stdio)/update/install + CGWarp 定位 + 读光标 (bun:ffi->CoreGraphics) ; 用户会话, 无 root
      | IPC (UDS; dev 可 sudo 直跑 helper)
[C++ helper]  持 pqrs client ; 仅 KIRI 键鼠注入 ; 永远 root, 不需 window-server
      | UDS (rootonly)
[KIRI Daemon] --IOKit--> [dext] --handleReport--> macOS HID 栈 (识别为真实键鼠)
```

数据流详图 -> [../../docs/Karabiner/repo-guide/assest/kiri-dataflow.svg](../../docs/Karabiner/repo-guide/assest/kiri-dataflow.svg).

## 4. 坐标模型 (拍板: 走 B 混合)

KIRI 指针 = 标准 USB 鼠标, X/Y 为 int8 **相对位移** (`INPUT(Data,Var,Rel)`, −127..127), 无绝对定位原语 (已查上游 descriptor 实证). 四档分明:

<!-- prettier-ignore -->
| 档 | 机制 | 后端 | 硬件级 | 阶段 |
|---|---|---|---|---|
| 离散绝对定位 `move x y` | 光标瞬移到 (x,y) | CGWarp (Bun) | 否 (仅定位段) | P1 |
| 相对位移 `move --rel dx dy` | HID 相对帧 | KIRI | 是 | P1 |
| **drag 运动段** | button 持有 + 分帧 dx/dy | **KIRI 相对** (非 CGWarp) | 是 | P1 |
| 像素级闭环绝对定位 (Path A) | 读坐标->算 dx,dy->多帧+校正+关加速度 | KIRI | 是 | phase-2 |

- 绝对坐标 = (单屏) 主屏左上 (0,0) 原点; 读当前光标用 `CGEventGetLocation(CGEventCreate(NULL))` (Bun, 无需权限).
- **drag MUST 用 KIRI 相对注入**: CGWarp 只移光标**不产生事件** (含 `mouseDragged`), warp 式 按下->瞬移->抬起 会被多数 app 当成 B 点点击而非拖拽; 唯有 button 持有期间连续相对运动帧才生成真实 `mouseDragged`.
- 点击/按键/滚动恒走 KIRI (硬件级); CGWarp 仅负责离散光标定位.

## 5. 能力矩阵

<!-- prettier-ignore -->
| 设备 | 事件 | 后端 |
|---|---|---|
| 键盘 | 按下 / 抬起 / 修饰键 / ASCII 文本 | KIRI `keyboard_input` |
| 鼠标 | 绝对移动 / 相对移动 / 点击 / 滚动 / 拖拽 / 多键 | CGWarp(离散定位) + KIRI(相对/drag/点击/滚动) |

## 6. CLI 命令面 (intent 级, 内部成对管理 down/up)

<!-- prettier-ignore -->
| 命令 | 说明 |
|---|---|
| `key <name...>` | 敲键 (down+up); `--down`/`--up` 仅按/仅放; `--mod cmd,shift` |
| `type <text>` | 输入 ASCII 串 (拆 key 序列, US 布局) |
| `move <x> <y>` | 绝对移动 (CGWarp); `--rel <dx> <dy>` 相对 (KIRI) |
| `click [left\|right\|middle]` | 当前位点击; `--double` / `--count n` |
| `scroll <dy> [dx]` | 滚轮 |
| `drag <x1> <y1> <x2> <y2>` | 按下->移动->抬起; **移动段走 KIRI 相对注入** (产真实 mouseDragged), 非 CGWarp |
| `doctor` / `status` | 检测 KIRI 装/dext 激活/Daemon/版本 (见 §8) |
| `help`/`version`/`update`/`uninstall` | 已有, 不变 |

## 7. MCP 工具面 (stdio, 镜像 CLI intent)

<!-- prettier-ignore -->
| 工具 | 入参 |
|---|---|
| `key_tap` | keys[], modifiers[] |
| `type_text` | text |
| `mouse_move` | x, y / rel:{dx,dy} |
| `mouse_click` | button, count |
| `mouse_scroll` | dy, dx |
| `mouse_drag` | from{x,y}, to{x,y} |
| `status` | — (返回 KIRI 就绪态) |

## 8. KIRI 依赖供给

vhidio 依赖三态齐备: **KIRI 已装 + dext 已激活 + Daemon 在跑** (装 KIRI 步骤 -> kiri-virtual-hid.md §4).

- `doctor` MUST 检测三态: `systemextensionsctl list` (dext) + socket 存在 (`…/tmp/rootonly/vhidd_server/*.sock`) + 版本匹配; 缺失则打印引导.
- 自动安装 KIRI = phase-2; v1 仅检测 + 引导.
- 现状缺口: `install.sh` 只装 vhidio 自身, 不装 helper / 不检 KIRI -> 须扩展.

## 9. 权限 & 提权 (结论: 不需要做 App)

<!-- prettier-ignore -->
| 能力 | 需要 | 不需要 |
|---|---|---|
| KIRI 注入 (helper) | root (rootonly socket, 不可绕) | window-server / Accessibility |
| CGWarp 定位 (Bun) | window-server 会话 (用户态天然有) | root / Accessibility |

整体 **不需要 Accessibility/TCC** (点击/按键走 KIRI 非 CGEvent), **不需要 .app**:

- 分工固定: CGWarp 在 Bun (用户会话) / KIRI 在 helper (root) -> helper 永不需 window-server, **v1 与持久化同构, 无迁移**.
- **v1 (dev/个人)**: helper 以 root 跑 (sudo 直跑常驻 / dev 可由 Bun `sudo` 拉起), Bun CLI/MCP 以**普通用户**跑并连之. 无 App / 无签名要求.
- **免密持久 (phase-2)**: helper 转手动 LaunchDaemon (plist 入 `/Library/LaunchDaemons` + `launchctl bootstrap`, sudo 一次). **SMAppService 才强制要 .app -> 不采用**. helper 不变 (仍 KIRI-only), 故无迁移成本.

## 10. 关键约束 (实现期 MUST 遵守)

- report 是**状态快照非事件**: 含某键=按住, 空 report=松开 -> API **MUST intent 级** (内部成对 down/up), MUST NOT 对外暴露裸 `post_report`, 否则卡键.
- `client_protocol_version` (5) MUST 兼容已装 driver, 否则触发 `driver_version_mismatched`.
- 相对位移单帧 ≤ ±127 -> 大移动 MUST 拆帧.
- CGWarp 仅做离散定位 (Bun 用户会话, 不产生事件, 绕过加速度); **drag 运动段 MUST 用 KIRI 相对注入** (CGWarp 无 mouseDragged).
- 用前必调 `initialize_shared_dispatcher`, 退出必调 `terminate_shared_dispatcher`; 进程退出前 MUST 释放按键状态防残留.

## 11. helper 形态 / 构建 / 分发 / 安装

- **形态**: 编译出的 C++ Mach-O **常驻 root 进程** (非脚本 / 非一次性). 持 KIRI 连接保温 (异步握手) + 跨命令维护按键状态, 监听 UDS 收 Bun 的 intent 指令.
    - dev: `sudo` 起常驻 + Bun 连; 产品: **LaunchDaemon** (开机 root 常驻). 同一二进制, 仅启动方式不同.
- **构建**: CI 多一条 CMake/CPM 链 (拉 pqrs header-only 库: `dispatcher`/`hid`/`local_datagram`/`nod`/`type_safe`), 产出**第二个二进制** (arm64 + x64). 命名纳入既有耦合口径 (`pkg.name`=`bin`=`BIN_NAME`=vhidio).
- **分发**: 复用 Actions->Release, helper 作第二组发布产物, 同 tag. MUST NOT 用户机现编 (要 Xcode/CMake) / MUST NOT 嵌进 Bun 二进制 (权限混乱).
- **安装位置** (安全攸关):
    - Bun CLI -> `$HOME/.local/bin` (现状; 用户态, 免 sudo).
    - helper -> **root-owned 目录** (`/Library/PrivilegedHelperTools/` 或 `/Library/Application Support/vhidio/`); LaunchDaemon plist -> `/Library/LaunchDaemons/`. **MUST NOT 装 `/usr/local/bin` 或 `~/.local/bin`**: root 运行的二进制若处于非 root 可写目录 -> 非 root 用户替换它即提权 (经典 LPE).
    - `install.sh` 仍 curl|bash 装 Bun CLI (免 sudo); helper 特权放置抽成显式 `sudo vhidio setup` 步骤.
- **签名**: 经 curl 下载**不打 quarantine** -> 未签名 helper 直接可跑, **无需 Developer ID 公证** (仅工具链 ad-hoc 签名). 仅浏览器等会打 quarantine 的渠道才需公证.

## 12. 里程碑

<!-- prettier-ignore -->
| 阶段 | 交付 |
|---|---|
| P0 地基 | `doctor` 检测 KIRI; C++ helper 最小骨架 (start/keyboard+pointing initialize/post_report); Bun FFI CGWarp 定位 smoke test; `sudo` 跑通单次 按键 + 点击 + 定位 |
| P1 CLI | key/type/move(绝对 CGWarp + 相对 KIRI)/click/scroll/drag(KIRI 相对运动); 成对状态管理; Bun<->helper UDS 协议 |
| P2 MCP | stdio server 封装 P1 能力 (intent 级工具) |
| P3 产品化 | 持久 LaunchDaemon 免密 (helper 同构, 无迁移); 自动供给 KIRI; Path A 像素级闭环定位; Unicode 文本 |

## 13. 未决 / 风险

- P1 MUST 验证: KIRI 相对注入 (button 持有 + 分帧) 在 Finder 等能产生**真实拖拽** (非 B 点点击).
- warp-then-click 跨进程时序竞态 (定位在 Bun / 点击在 helper) -> 须确保 warp 落定再发 click; 或需 `CGAssociateMouseAndMouseCursorPosition`.
- 安全: helper 以 root 收 IPC -> MUST 校验调用方 + 严格校验入参 (命令面仅固定键鼠 intent, MUST NOT 暴露执行任意路径/脚本), 防 LPE.
- 手动 LaunchDaemon 在新版 macOS 的加载摩擦 (phase-2 再评).
