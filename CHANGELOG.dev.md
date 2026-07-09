```When Editing
本文档作用: 面向开发者的发版记录; CHANGELOG.md 的超集, 1:1 镜像 + 技术变更子项
遵循 AGENTS.md 文档编写规范
- 每条主项 = CHANGELOG.md 对应条目 (原文), 下方缩进子项承载技术变更
- 子项 MAY 写路径 / 函数 / 机制; ≤ 1 行
```

# Changelog (developer, follow [CHANGELOG.md](./CHANGELOG.md))

## [Unreleased]

## [0.14.0] - 2026-06-02

### Changed

- 改名 `Virtual-HID-CUA`: install.sh 下载源、`package.json#repository` (CLI `update`/`setup` 下载源)、README / dashboard 的 GitHub 链接与安装命令同步指向新地址。CLI 命令 `vhidio`、系统标识符 `io.vhidio.helper`、安装路径 (`~/.local/bin/vhidio` 等) 均不变。

## [0.13.0] - 2026-06-02

### Fixed

- **截屏前无等待 → 模型看到过渡/旧帧**: 动作执行完到截屏之间此前零延迟。点击触发动画、页面导航或检索加载时，截屏抓到的是尚未稳定的画面 (半截动画 / 旧内容 / 空白)，模型据此错图决策。现每个动作后、截屏前插入 settle，覆盖聚焦与动画类快速过渡 (默认 300ms); 真正的慢加载 (网络请求 / 重页面渲染) 超出任何固定值，仍由模型看到 loading 帧后自行 `wait` 兜底。v0.11.1 的批内 250ms settle 归并入此统一逻辑——「每个动作后 settle」，最后一个动作的 settle 恰好落在截屏前，一个常量覆盖批内就绪与截屏前稳定两种场景。
  - `serve.ts` 动作循环中动作后统一插入 `await sleep(settleMs)` (默认 300); 覆盖 batch 内与最后动作 → 截屏两种场景.

### Added

- **Dashboard 可配置 Settle**: 截屏前等待时长现可在 Settings → Model 调节 (数字输入 + 输入栏等宽芯片实时显示当前值)，默认 300ms，范围 0–5000 (0 关闭，服务端二次钳制)。被驱动的 app 动画 / 加载偏重时可调高，换取更稳的截屏。
  - dashboard Settings → Model 新增 `settleMs` 数字输入; `serve.ts` `/run` 请求体读取 + 钳制 `[0,5000]`.

## [0.12.0] - 2026-06-02

### Added

- **Dashboard 消息一键复制**: 用户消息与 VirtualHIDCUA 回复此前无任何复制入口，需手动选区。现用户气泡 hover 时左侧浮现复制按钮，回复卡片头部常驻复制按钮，点击即写入剪贴板 (`navigator.clipboard`，失败回退 `execCommand`)，复制后短暂显示对勾反馈。
  - `web/app/routes/index.tsx` 消息渲染层新增 `<CopyButton />`, 优先 `navigator.clipboard.writeText`, 失败回退 `document.execCommand('copy')`.

## [0.11.1] - 2026-06-02

### Fixed

- **批处理动作竞态丢键/误点**: 模型常把多个动作 (如 `cmd+space`→`type`、`type`→`Enter`/`click`) 打包进一个 `computer_call`，此前我们批内背靠背执行、零间隔零中间截图，导致 macOS UI 尚未就绪即被操作——典型表现: 用 Spotlight 打开应用时丢失首字母 (`Keychain` → `eychain`，搜索框还没拿到键盘焦点)。现批内连续动作间插入 250ms settle，覆盖整类竞态 (launcher 焦点 / 窗口与菜单动画)。单动作 `computer_call` 不受影响 (跨 turn 的截图+模型往返本就提供间隔)。
  - `serve.ts` 批处理 `computer_call` 内每两个 action 之间 `await sleep(250)`; 于 v0.13.0 归并入统一 `settleMs`.

## [0.11.0] - 2026-06-02

### Added

- **Dashboard 可配置 Max steps**: 每轮任务的步数上限 (模型未结束时循环到此值停止) 现可在 Settings → Model 调节，输入框旁等宽芯片实时显示当前值。默认由 30 提升至 50，范围 1–200 (服务端二次钳制)。此前 30 步硬编码于 `serve.ts`，长任务易被中途截停。
  - dashboard Settings → Model 新增 `maxSteps` 数字输入; `serve.ts` 读取 + 钳制 `[1,200]`, 默认 50.

## [0.10.3] - 2026-06-02

### Fixed

- **Dashboard 日志删减**: `type` 动作文本此前在控制台截断至 32 字符，长 URL (如 `https://slack.com/signin`) / 粘贴文档看不全。改为完整逐字呈现 (独立等宽文本块，超长仅滚动不裁剪)，动作 status/detail 也不再单行截断。
  - `web/app/routes/index.tsx` 动作渲染移除 32 字符截断; 独立 `<pre>` + `overflow-x: auto`.
- **中文输入法 Enter 误发**: 输入框在 IME 候选词确认 (composing 中按 Enter) 时会直接发送任务。改为 composing 期间 (`isComposing` / keyCode 229) 不触发发送，`Shift+Enter` 换行不变。
  - `<textarea>` `onKeyDown` 提前 `if (e.isComposing || e.keyCode === 229) return`.

## [0.10.2] - 2026-06-02

### Fixed

- **非 US 物理键盘 `type` 符号错位**: 逐键注入此前硬编码 US 物理键位，JIS 等键盘上 `:` 打成 `+` (`@ _ [ ] ^ \` 等同样偏移)。改为可打印 ASCII 优先经当前布局解析 (`resolveCharByLayout`: `UCKeyTranslate` + `LMGetKbdType`)，自动适配任意 kbdType，shim 不可用时回退 US 静态表; `keypress` 字面字符同此处理。`cg_shim` 补 JIS international1/3 物理键 (承载 `_ \ ¥ |`)。
  - `native/cg_shim.c` 新增 `resolveCharByLayout` (`UCKeyTranslate` + `LMGetKbdType`) + international1/3 键位表; `src/keymap.ts` 优先调 shim, 回退 US 静态表.

## [0.10.1] - 2026-06-02

### Fixed

- **serve 跨主机访问**: 恢复监听 `0.0.0.0` (v0.9.1 起误锁 `127.0.0.1`，致 HTTPS dashboard 经 PNA 从其他主机访问 `serve` 失效)。`serve` 无鉴权，请在网络层限制 `8765` 端口访问。
  - `serve.ts` `Bun.serve({hostname: '0.0.0.0'})`.

## [0.10.0] - 2026-06-01

### Added

- **Dashboard 落地引导 (门面化)**: 未连接 / 首次访问展示安装引导页 —— 产品定位 + 四步 quickstart (装 CLI → `sudo vhidio setup` → `vhidio serve` → 填 OpenAI key)，每步命令一键复制、状态随 `/health` 探测实时点亮 (连上 / helper 未就绪 / 全绿); 连不上给排查提示 (`serve` 是否运行 / 本地网络 PNA)。打开网页即知如何安装与使用，无需先读 README。
  - `web/app/onboarding.tsx` 新增落地路由; `/health` 轮询驱动状态灯; localStorage `entered` 位持久化.
- **Settings ▸ Install & manage**: 内置 `vhidio update` / `vhidio doctor` / 卸载命令 (可复制)，已连接用户随时查阅。

### Changed

- 进入控制台后不再回落引导页 (`entered` 持久化，即便清空会话 / 断连); 断连时连接卡片提供 "Setup & install guide" 入口重看引导。

## [0.9.3] - 2026-06-01

### Added

- **KIRI 安装 / 卸载接管**: `sudo vhidio setup` 默认自动装官方 KIRI pkg 后继续装 helper; 新增 `setup --helper-only`、`setup --uninstall-kiri` 与 `uninstall --system/--all`。
  - `src/setup.ts` 集成 KIRI pkg 下载 + `installer` 调用; `uninstall --system` 移除 helper + KIRI dext.

## [0.9.2] - 2026-06-01

### Changed

- **serve CORS 简化**: 移除 dashboard Origin allowlist / `VHIDIO_ALLOWED_ORIGINS`; server 仍只监听 `127.0.0.1`，保留 PNA preflight。
  - `serve.ts` CORS handler 移除 origin 白名单校验, 仅回显 `Access-Control-Allow-Origin: *`.

## [0.9.1] - 2026-06-01

### Fixed

- **Retina / HiDPI 坐标**: 新增 CG bounds shim，server 将截图像素映射到 CoreGraphics 指针坐标，避免物理像素与指针坐标混用。
  - `native/cg_shim.c` 暴露 `CGDisplayBounds` + `CGDisplayPixelsWide/High`; `serve.ts` 按比例缩放.
- **截图误读旧剪贴板**: 截图前 JXA 现在实际调用 `clearContents()`，避免轮询读到旧图。
  - `screenshot.ts` JXA 脚本 `NSPasteboard.generalPasteboard.clearContents()`.
- **serve 并发边界**: 客户端断流后保持 busy，直到 loop 释放 helper，避免第二个 loop 抢同一套 HID。
  - `serve.ts` `busy` 状态锁, 409 拒绝并发 `/run`.
- **helper 更新原子性**: `setup` 用同目录 `rename` 原子替换 root helper。
  - `setup.ts` 写临时文件 + `renameSync` 同目录替换.

### Changed

- `serve` 仅监听 `127.0.0.1`，补齐 CORS/PNA 处理 (v0.10.1 已恢复 `0.0.0.0`)。
- Release / Dashboard Actions 增加测试与 typecheck 闸门。

## [0.9.0] - 2026-06-01

### Changed

- **Dashboard 全面重设计**: 语义化设计系统 + 自动深色模式 (跟随系统 `prefers-color-scheme`，无需切换)。会话导航侧栏、按动作类型配图标的执行时间线、带框可缩放的截图卡、统一 Settings 抽屉 (连接 / 模型 / 系统提示词)、空状态引导与示例任务。
  - Tailwind v4 + CSS variables 语义化 tokens; `prefers-color-scheme` 媒体查询无 JS 切换.

### Added

- 截图灯箱: 点击任意截图全屏放大。

## [0.8.1] - 2026-06-01

### Fixed

- **中文 / 日文粘贴乱码**: `pbcopy` 子进程强制 UTF-8 locale，修复非 Terminal 启动 `vhidio serve` 时 Notes 等 app 粘贴非 ASCII 变乱码。
  - `actions.ts` `Bun.spawn(['pbcopy'], { env: { ...env, LANG: 'en_US.UTF-8' } })`.

## [0.8.0] - 2026-06-01

### Added

- **Computer-use reasoning effort**: `vhidio serve` 向 Responses API 传 `reasoning.effort`，dashboard 暴露 low / medium / high / xhigh 选择，默认 high。
  - `serve.ts` Responses API 请求体新增 `reasoning: { effort }`.

### Changed

- **system prompt 收紧任务契约**: 要求严格跟随最新用户目标，无法从截图验证时先重查再明确阻塞。

## [0.7.0] - 2026-06-01

### Fixed

- **长文本 `type` 致整个 run 崩溃**: cua 闭环里一次过长 `type` (脚本 / 长正文 / 长 URL) 会让 helper 逐键注入 (~20ms/字符) 跑满 IPC 15s 超时 —— 而 helper 单连接串行，超时的 `key_seq` 又卡住紧随其后的自动截屏注入 (Cmd+Shift+Ctrl+3)，其**未捕获**超时直接终止整个 run。这是「项目不稳定」的主因。
  - `ipc.ts` `key_seq` 超时按字符数动态放大 (`base + n*20ms`); 截屏注入路径独立 try/catch + 单次重试.

### Added

- **长文本 / 非 ASCII 经剪贴板粘贴输入**: cua `type` 超 200 字符、或含键盘布局不可达字符 (中文 / 日文 / emoji —— HID 无法直出、需 IME) 时，改 `pbcopy` 写剪贴板 + 注入 Cmd+V，瞬时完成、不超时、与语言无关; 短 ASCII 仍逐键以保留增量搜索 / 连发语义。模型不再绕道 osascript / 翻译页输入中文。
  - `computer-use.ts` `type` 分派: `len>200 || hasNonUS` → `pbcopy` + `Cmd+V`; 否则 `key_seq`.
- **截屏注入瞬态失败重试一次**: 自动截屏遇 KIRI 瞬态抖动重试，而非抛错终止 run。

### Changed

- **system prompt 强化** (dashboard 默认值): (1) Spotlight / Raycast / 地址栏等「边输入边异步重排」的搜索框，`type` 后须先 wait + 截屏确认高亮项再 Enter; (2) 声明 `type` 支持任意长度 / 任意语言，勿绕道脚本 / 翻译页。
- **CLI / MCP `type` 动态超时**: `key_seq` 超时按字符数放大，长文本不再中途超时。

## [0.6.1] - 2026-06-01

### Changed

- **截屏改走剪贴板**: 注入 **Cmd+Shift+Ctrl+3** 截主屏直入剪贴板 (不落桌面文件、无 ~5s 缩略图驻留)，经 `osascript` (JXA / NSPasteboard) 取图 → `sips` 压缩 JPEG → base64。返回值仍为数组、形态不变，但仅含 1 张 (剪贴板只放一张图)，调用方无需改动。
  - `screenshot.ts` 快捷键改 `Cmd+Shift+Ctrl+3`; JXA 从 `NSPasteboard.generalPasteboard` 读 `NSPasteboardTypePNG` 或 `com.apple.tiff` → `sips`.

## [0.6.0] - 2026-06-01

### Added

- **可配置 system prompt**: dashboard 内预览 / 编辑模型的 system prompt — 预置环境说明 (单屏 / 硬件 HID 非 CGEvent / 截图像素坐标由 server 自动缩放-勿自补偿 Retina / 一次一动作) + 用户自定义本机设置 (快捷键、launcher 等)，均支持 markdown 预览，全存浏览器。server 每个 turn (含优雅中止收尾) 作为 `instructions` 注入 —— 实证: OpenAI 不经 `previous_response_id` 续传 instructions，故须每轮重发，否则模型从第 2 步起丢失环境上下文。
  - dashboard Settings → System prompt (markdown 预览 + 编辑, localStorage); `serve.ts` 每 turn 拼装 `instructions` 传 Responses API.

### Changed

- **品牌升级 vhidio → VirtualHIDCUA**: 项目定位从硬件键鼠合成扩展为 computer-use agent 平台，README / dashboard 标题 / 文档叙述同步升级。CLI 命令仍为 `vhidio`、仓库仍为 `VirtualHIDIO`、系统标识符 / 安装路径 / 浏览器存储键均不变 (向后兼容，已安装用户无感)。
- **Dashboard worker 改名 `cua`**: 线上 URL 由 `vhidio-dashboard.<…>.workers.dev` 改为 `cua.<…>.workers.dev`。
  - `web/wrangler.jsonc` `name: "cua"`.

## [0.5.1] - 2026-06-01

### Fixed

- **中止后 session 上下文丢失**: dashboard Stop 改为 `POST /stop` 优雅收尾 —— server 用 `tool_choice:none` 应答当前 computer_call 得干净 response，故中止后同 session 下一条消息仍续接上下文。旧行为硬切流，留下未应答的 computer_call，OpenAI 拒绝后续 `previous_response_id` 续接 (400 "No tool output found") → 第二条消息丢失上下文。
  - `serve.ts` `/stop` 用 `tool_choice: 'none'` 回复挂起的 `computer_call` 后再中断.

## [0.5.0] - 2026-06-01

### Added

- **Agent 循环 server** `vhidio serve`: 本机 HTTP server 跑 OpenAI computer-use 闭环 (`gpt-5.5`，in-process 复用 `executeAction`/`screenshot`，`previous_response_id` 续接)，`GET /health` 探测、`POST /run` SSE 流式每步动作 + 截图; 单 loop 并发 (第二个 `/run` → 409)、CORS + PNA 回显供远程页面跨域访问、OpenAI key 仅内存持有不落盘。
  - `src/serve.ts` Bun.serve; SSE `Content-Type: text/event-stream`; `busy` 状态锁; PNA preflight `Access-Control-Allow-Private-Network`.
- **远程 Dashboard** ([`web/`](./web)，React Router v7 SPA，Cloudflare 托管): 探测本机 server、配 OpenAI key、按 session 下指令、实时看每步动作 + 截图、回看历史; 数据全存浏览器 (截图入 IndexedDB)，无云存储。仅支持单显示器。
- **Debug 模式** (dashboard 开关): 详细 LLM 请求/响应 + 动作 + 截图元数据按 session 写本机 `~/.vhidio/logs/serve-<sessionId>.log` (不含图像 base64 / 不含 key)，便于排查。
- **版本同步 + CI 部署**: cli / server / dashboard 共用根 `package.json#version` (dashboard 经 Vite 注入 `__APP_VERSION__`，并在 server 版本落后时提示 update); `v*` tag push 触发 GitHub Actions 双流水线 (Release 二进制 + Deploy Dashboard 到 Cloudflare)，锁步同版。

## [0.4.0] - 2026-06-01

### Added

- **截屏** `screenshot`: 注入 Cmd+Shift+3 截全部显示器 (用户级快捷键，**零 TCC 授权**)，`sips` 压缩转 JPEG → base64，每屏一张 (多屏实测出 3 张)。
- 暴露面: CLI `screenshot` (`--max-edge` / `--quality` / `--out <prefix>`)、MCP `screenshot` 工具 (返回 base64 JPEG 数组)、computer-use `screenshot` 动作由 skip 改真截 (随 `ActionResult.images` 返回)。

## [0.3.0] - 2026-06-01

### Added

- OpenAI **computer use** 支持: 承接全部 9 类动作 (click / double_click / move / scroll / keypress / type / drag / wait / screenshot)，经 KIRI 硬件级落地。
  - `src/computer-use.ts` 分派 9 类 action 到 `actions.ts` 原语.
- `cua <json>` 命令: 执行单条 computer use 动作; `--source-width`/`--source-height` 按截图尺寸缩放坐标 (Retina 必需)。

## [0.2.2] - 2026-06-01

### Fixed

- `setup` 重装 (更新) 时 `launchctl bootstrap` 偶发 `Input/output error` 并误报失败 — 改为先轮询旧实例完全卸载、清理残留 socket、bootstrap 失败自动重试，并将就绪校验延长至 ~12s。
  - `setup.ts` `launchctl bootout` + poll (`launchctl print` 消失) → 清理 socket → `bootstrap` 带重试; 就绪检查 12s.

## [0.2.1] - 2026-06-01

### Changed

- `update` 现同时更新 CG 定位库 (`libvhidio_cg.dylib`)，并检测 root helper 版本，落后时提示 `sudo vhidio setup`。
  - `download.ts` 增下载 `libvhidio_cg.dylib` 到 `~/.local/lib/vhidio/`; 版本比对提示.
- README 重写为标准开源项目结构，新增「安装位置 / 更新 / 卸载」说明。

## [0.2.0] - 2026-06-01

### Added

- 键鼠合成命令 `key` / `type` / `move` / `click` / `scroll` / `drag` / `reset` — 硬件级注入 (经 KIRI 驱动, 被系统当真实键鼠)。
- `doctor` / `status` 自检; `setup` 一键安装常驻 root helper (LaunchDaemon), `setup --install-kiri` 自动装驱动。
- MCP server (`vhidio mcp`, stdio): `key_tap` / `type_text` / `mouse_move` / `mouse_click` / `mouse_scroll` / `mouse_drag` / `status`。
- 绝对定位 (单屏) + 真实拖拽; `move --hardware` 像素级闭环定位; `type --unicode` 按当前键盘布局。

### Changed

- 默认无参命令由打印 "Hello, world!" 改为显示用法。

## [0.1.0]

### Added

- CLI 骨架: `help` / `version` / `update` / `uninstall`。
- macOS x64 + arm64 双架构编译; tag 触发 Actions 自动发布 (含 SHA256 checksums); `install.sh` 一键安装。

[Unreleased]: https://github.com/<owner>/Virtual-HID-CUA/compare/v0.14.0...HEAD
[0.14.0]: https://github.com/<owner>/Virtual-HID-CUA/compare/v0.13.0...v0.14.0
[0.13.0]: https://github.com/<owner>/Virtual-HID-CUA/compare/v0.12.0...v0.13.0
[0.12.0]: https://github.com/<owner>/Virtual-HID-CUA/compare/v0.11.1...v0.12.0
[0.11.1]: https://github.com/<owner>/Virtual-HID-CUA/compare/v0.11.0...v0.11.1
[0.11.0]: https://github.com/<owner>/Virtual-HID-CUA/compare/v0.10.3...v0.11.0
[0.10.3]: https://github.com/<owner>/Virtual-HID-CUA/compare/v0.10.2...v0.10.3
[0.10.2]: https://github.com/<owner>/Virtual-HID-CUA/compare/v0.10.1...v0.10.2
[0.10.1]: https://github.com/<owner>/Virtual-HID-CUA/compare/v0.10.0...v0.10.1
[0.10.0]: https://github.com/<owner>/Virtual-HID-CUA/compare/v0.9.3...v0.10.0
[0.9.3]: https://github.com/<owner>/Virtual-HID-CUA/compare/v0.9.2...v0.9.3
[0.9.2]: https://github.com/<owner>/Virtual-HID-CUA/compare/v0.9.1...v0.9.2
[0.9.1]: https://github.com/<owner>/Virtual-HID-CUA/compare/v0.9.0...v0.9.1
[0.9.0]: https://github.com/<owner>/Virtual-HID-CUA/compare/v0.8.1...v0.9.0
[0.8.1]: https://github.com/<owner>/Virtual-HID-CUA/compare/v0.8.0...v0.8.1
[0.8.0]: https://github.com/<owner>/Virtual-HID-CUA/compare/v0.7.0...v0.8.0
[0.7.0]: https://github.com/<owner>/Virtual-HID-CUA/compare/v0.6.1...v0.7.0
[0.6.1]: https://github.com/<owner>/Virtual-HID-CUA/compare/v0.6.0...v0.6.1
[0.6.0]: https://github.com/<owner>/Virtual-HID-CUA/compare/v0.5.1...v0.6.0
[0.5.1]: https://github.com/<owner>/Virtual-HID-CUA/compare/v0.5.0...v0.5.1
[0.5.0]: https://github.com/<owner>/Virtual-HID-CUA/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/<owner>/Virtual-HID-CUA/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/<owner>/Virtual-HID-CUA/compare/v0.2.2...v0.3.0
[0.2.2]: https://github.com/<owner>/Virtual-HID-CUA/compare/v0.2.1...v0.2.2
[0.2.1]: https://github.com/<owner>/Virtual-HID-CUA/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/<owner>/Virtual-HID-CUA/releases/tag/v0.2.0
[0.1.0]: https://github.com/<owner>/Virtual-HID-CUA/commits/main
