# 通道二：macOS GUI 操控（computer-use / Sky 栈）

唯一以 **MCP server** 形态接入（`computer-use/1.0.799/.mcp.json`）：

```
command: ./…/SkyComputerUseClient.app/Contents/MacOS/SkyComputerUseClient
args: ["mcp"]
```

内部代号 **Sky / CUA**（Computer Use Agent）。Swift 编写，bundle 内含 SwiftProtobuf（service ↔ client 用 protobuf IPC）。授权插件署名 "Software Applications Incorporated"（OpenAI 收购的 macOS 自动化团队，即 "Sky" 来源）。

## MCP 工具（10 个）

`tools/list` 实测（serverInfo `name: "Computer Use"`；server 仅声明 `tools` capability，`resources/list` / `prompts/list` 实测返回 `-32601 Method not found`）：

<!-- prettier-ignore -->
| 工具 | 作用 | 定位 / 关键参数 | 范式 |
|---|---|---|---|
| `list_apps` | 列运行中 + 近 14 天用过的 app（含使用频率） | 无参 | 只读 |
| `get_app_state` | 启动 app session，返回 key window 的**截图 + accessibility tree** | `app` | 只读；**每 turn 交互前必须先调一次** |
| `click` | 点击元素 | `element_index` 或像素 `x`/`y`；`click_count`、`mouse_button`(left/right/middle) | AX 定位优先，坐标兜底 |
| `perform_secondary_action` | 触发元素暴露的次级 AX action | `element_index`、`action` | 纯 AX |
| `set_value` | 给可写 AX 元素赋值 | `element_index`、`value` | 纯 AX（无坐标） |
| `select_text` | 选中文本 / 把光标置于其前后 | `element_index`、`text`、`prefix`/`suffix`、`selection`(text/cursor_before/cursor_after) | 纯 AX |
| `scroll` | 按方向滚动元素若干页 | `element_index`、`direction`、`pages`(支持小数) | AX 定位 |
| `drag` | 像素坐标拖拽 | `from_x`/`from_y` → `to_x`/`to_y` | 纯坐标 |
| `press_key` | 按键 / 组合键（xdotool key 语法：`Return`、`super+c`、`KP_0`） | `key` | 合成键盘 |
| `type_text` | 输入字面文本 | `text` | 合成键盘 |

除 `list_apps` 外**每个工具都要 `app` 参数**（app 名 / 全路径 / bundle id）→ 操作按 app 定向（AX-scoped），非全屏盲操作。

**核心范式 = accessibility-tree 优先、像素坐标兜底**：`get_app_state` 同时给截图与 a11y 树，元素带 `element_index`；click / scroll / select_text / set_value / perform_secondary_action 均以 `element_index` 定位，其中 `set_value` / `perform_secondary_action` / `select_text` 是**纯 AX-API 调用**（无坐标、非事件注入）。纯像素仅 `drag` 与 `click` 的兜底。这对应通道一浏览器侧的 **`dom_cua`** 层，不是纯视觉 `cua`。

### 从哪里看（清单非静态文件）

`.mcp.json` 只有启动命令，工具名编译在二进制内。权威来源 = 运行 server 发 `tools/list`（server 收到 stdin EOF 自动退出，无需手动 kill）：

```bash
BIN="$HOME/.codex/computer-use/Codex Computer Use.app/Contents/SharedSupport/SkyComputerUseClient.app/Contents/MacOS/SkyComputerUseClient"
printf '%s\n' \
 '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"p","version":"0"}}}' \
 '{"jsonrpc":"2.0","method":"notifications/initialized"}' \
 '{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}' \
 | "$BIN" mcp
```

`serverInfo.version` 是与插件版本（`1.0.799`）绑定的 hash，升级后工具可能变，以查询结果为准。

## App 组件（除 MCP 外还提供什么）

<!-- prettier-ignore -->
| 组件 | 类型 | 作用 |
|---|---|---|
| `SkyComputerUseService` | LSUIElement 后台主服务 | 持权 + 读写 AX 树 + 截屏，合成事件兜底 |
| `SkyComputerUseClient.app` | 子 App | MCP server 入口（`mcp`） |
| `CUALockScreenGuardian.app` | 子 App | 防 / 管屏幕锁定打断 |
| `CodexComputerUseAuthorizationPlugin.bundle` | macOS 授权插件 | **已装入** `/Library/Security/SecurityAgentPlugins/` |
| `…AuthorizationPluginInstallerTool` | 特权安装器 | 安装上面的授权插件 |
| `*_Parent.coderequirement` | 代码签名要求 | 反向校验父进程是合法签名 Codex（防冒充驱动） |
| `Package_Appshot.bundle/Appshot.wav` | 音效 | 操作 / 截屏提示音 |
| `AppInstructions/*.md` | 数据 | Spotify / AppleMusic / Notion / Numbers / Clock / iPhone Mirroring 专用操作手册 |
| `LensSequence/*.png` | 资源 | 屏幕浮层动画（"Codex is using your computer"，配 `config.json` 文案 + Esc 取消） |
| Sparkle（`SUFeedURL` / `SUPublicEDKey`） | 框架 | 独立于 Codex 主体的自更新 |

## 授权插件（已确认安装）

- 位置：`/Library/Security/SecurityAgentPlugins/CodexComputerUseAuthorizationPlugin.bundle`（root:wheel）
- bundle id：`com.openai.sky.CUAService.AuthorizationPlugin`
- 机制：macOS 允许把 bundle 注册进 authorization database，介入 loginwindow / SecurityAgent 的认证流程，可在特权上下文运行
- **推断用途**：配合 `CUALockScreenGuardian`，使桌面锁定时 agent 会话能继续 / 处理解锁——纯脚本无法做到的系统集成

## 为什么必须是原生 App（根因 = macOS TCC）

1. **TCC 只认签名 App**：读写 accessibility 树 + 合成鼠键都要「辅助功能」、截屏要「屏幕录制」，授予对象是特定签名 + 稳定 bundle id 的 `.app`（写入 TCC.db）；CLI / 脚本路径易变、无稳定签名身份，更新或移动即失效，无法稳定持权。
2. **常驻 agent**：LSUIElement 后台服务长期在线接指令、维持注入会话。
3. **强制可见性**：浮层指示器 + Esc 取消 + 提示音须真 Cocoa App 渲染——让用户随时看到「AI 在操作」并能打断，本身是安全要求。
4. **系统级集成**：防锁屏、授权插件，CLI 完全做不到。
5. **签名 / 公证 + 双向身份校验**：受 TCC 保护的能力须签名公证；`_Parent.coderequirement` 反向锁定驱动方身份。

## 是否必须

<!-- prettier-ignore -->
| 操作目标 | 需要此 App |
|---|---|
| 原生 macOS App / 整个桌面 | **必须** |
| 浏览器内任务 | **不需要**（走通道一） |

`control-chrome` SKILL 明确告诫模型：勿因 Computer Use 工具可见就拿它当浏览器 fallback。即此 App 是桌面级 GUI 自动化的必需底座，但对浏览器自动化非必需。

文件路径见 `paths.md`。
