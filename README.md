```When Editing
本文档作用: 工程总览 (价值主张 / 使用 / 架构 / 结构); MUST NOT 写发布流程 (→ workflow.md) / LLM 约束 (→ AGENTS.md)
遵循 AGENTS.md 文档编写规范
- 章节按需增删, 只留项目真有的; 首行一行价值主张, MUST NOT 带 LLM 提示
- 短并列项用表格; 可执行步骤 fenced + `#` 注释同行
- NEVER 写「开发」段 (VibeCoding 不向人类解释 dev 命令)
```

# VirtualHIDCUA

macOS 硬件级虚拟键鼠 + computer-use agent 平台: `vhidio` 经 KIRI dext 注入真实 HID, 提供 CLI / MCP / OpenAI computer-use loop, **无需 Accessibility 授权**.

## 使用

```bash
# raw URL 由 package.json#repository 派生 — `raw.githubusercontent.com/<owner>/Virtual-HID-CUA/main/install.sh`
curl -fsSL "$INSTALL_URL" | bash
sudo vhidio setup       # 装 KIRI dext + root helper (LaunchDaemon), macOS 系统设置批准 Driver Extension 一次
vhidio doctor           # 自检: helper / KIRI / 显示器
```

要求: macOS Apple Silicon / Intel; 键鼠定位与截屏仅主显示器.

### 接口

<!-- prettier-ignore -->
| 接口 | 命令 | 用途 |
|---|---|---|
| CLI | `vhidio <command>` | 本机键鼠 / 截屏 / 诊断 |
| MCP | `vhidio mcp` | stdio JSON-RPC, 供 agent 调用 |
| Agent | `vhidio serve` | 本机 computer-use loop server, 供远程 dashboard 驱动 |

MCP 配置:

```json
{ "mcpServers": { "vhidio": { "command": "vhidio", "args": ["mcp"] } } }
```

### 命令

<!-- prettier-ignore -->
| 命令 | 说明 |
|---|---|
| `key <name...>` | 敲键 / 组合键 / 持放 |
| `type <text>` | 输入 US-ASCII; `--unicode` 按当前布局映射 |
| `move <x> <y>` | 绝对定位; `--rel` 相对; `--hardware` 真实 HID 闭环 |
| `click [left\|right\|middle]` | 点击; `--double` / `--count <n>` |
| `scroll <dy> [dx]` | 滚轮 |
| `drag <x1> <y1> <x2> <y2>` | 真实运动拖拽; `--button <b>` / `--hardware` |
| `reset` | 释放所有按住的键 / 按钮 |
| `screenshot` | 主屏 -> base64 JPEG; `--max-edge` / `--quality` / `--out` |
| `cua <json>` | 执行单条 OpenAI computer-use action |
| `serve` | 启动 agent-loop HTTP server; 默认 `0.0.0.0:8765` |
| `doctor` / `status` | 检查 helper / KIRI / 显示器 |
| `setup` | 安装 / 更新 KIRI + root helper |
| `update` | 更新 CLI + CG 定位库 |
| `uninstall` | 移除 CLI; `--system` 移除 helper + KIRI; `--all` 全部移除 |

```bash
vhidio type "hello world"
vhidio key cmd a
vhidio move 600 400 && vhidio click
vhidio move --hardware 900 300
vhidio drag 300 300 700 500 --hardware
vhidio scroll -5
```

### Agent Dashboard

`vhidio serve` 在本机跑截图 -> `gpt-5.5` -> KIRI 动作 -> 截图回灌; dashboard 托管于 Cloudflare, 仅负责浏览器 UI.

```bash
vhidio serve --origin https://cua.<workers-subdomain>.workers.dev
```

- Dashboard: 部署 URL 见 [web/wrangler.jsonc](./web/wrangler.jsonc) (worker=`cua`, host=`cua.<workers-subdomain>.workers.dev`); 源码 [web/](./web)
- 浏览器本地保存 OpenAI key / 会话 / 截图; server 仅内存持有 key, 不落盘 / 不入日志
- `GET /health` / `POST /run` / `POST /stop`; 同一时刻仅一个 loop
- `serve` 只监听 `127.0.0.1`。启动前在本机提供随机 `VHIDIO_SERVER_TOKEN`，Dashboard 输入同一 token。HTTP 请求使用 `Authorization: Bearer <token>`。
- `--origin` 指定 Dashboard 的完整 Origin。模型要求安全复核时停止执行并在页面显示原因。

### 更新 / 卸载

```bash
vhidio update && sudo vhidio setup
sudo vhidio uninstall --all    # --all 会移除共享 KIRI dext; Karabiner-Elements 仍依赖它时勿用
```

## 架构

Bun (TS) 前端 + C++ root helper + KIRI dext:

```
[终端 / MCP host / dashboard]
      |
[Bun 前端] CLI / MCP / serve / CGWarp 定位 / 截屏
      | UDS (NDJSON; getpeereid 鉴权)
[C++ helper] KIRI client; 常驻 root (LaunchDaemon)
      |
[KIRI Daemon] -> dext -> macOS HID 栈
```

坐标为主屏左上 `(0,0)` 原点. 定位由用户态 CoreGraphics 完成; 点击 / 按键 / 滚动 / 拖拽运动段由 root helper 经 KIRI 注入.

Dashboard (`web/`): React Router v7 SPA, Cloudflare Workers 托管, 数据全存浏览器 (截图入 IndexedDB), 无云存储.

## 项目结构

- [`src/`](./src) — Bun/TS 前端: CLI (`cli.ts`) / MCP (`mcp.ts`) / serve (`serve.ts`) / computer-use (`computer-use.ts`) / IPC (`ipc.ts`) / 截屏 (`screenshot.ts`)
- [`helper/`](./helper) — C++ root helper (CMake); UDS server, KIRI client
- [`native/`](./native) — `cg_shim.c`: CoreGraphics 键盘布局 shim (`UCKeyTranslate` + `LMGetKbdType`)
- [`web/`](./web) — React Router v7 SPA dashboard, Cloudflare Workers
- [`scripts/`](./scripts) — `build-native.sh` (helper + shim), `verify-injection.sh`
- [`third_party/kiri/`](./third_party/kiri) — vendored KIRI 头 (Boost License)
- [`docs/`](./docs) — KIRI 集成参考

## 更多

- KIRI 集成: [docs/Karabiner/repo-guide/kiri-virtual-hid.md](./docs/Karabiner/repo-guide/kiri-virtual-hid.md)
- vendored KIRI 头 (Boost License): [third_party/kiri/PROVENANCE.md](./third_party/kiri/PROVENANCE.md)
