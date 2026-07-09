# 通道一：浏览器操控（chrome + browser/iab）

## 为什么跨厂商能对接

Codex 与 Chrome 是不同厂商产品，靠 **两个 Chrome 公开标准**对接，无需 Google 配合：

<!-- prettier-ignore -->
| 层 | 协议 | 作用 |
|---|---|---|
| 跨进程信道 | Chrome Native Messaging | 扩展 ↔ 本地原生程序通信 |
| 页面操控 | Chrome DevTools Protocol（CDP） | 导航 / 点击 / 输入 / 截屏 |

## 三个 backend

`browser-client.mjs` 暴露统一 API `agent.browsers.get(id)`，`ClientType = "iab" | "extension" | "cdp"`：

<!-- prettier-ignore -->
| backend | 连什么 | 连接方式 | 特点 |
|---|---|---|---|
| `extension` | 用户真实 Chrome | 扩展 + native host | 复用登录态 / cookie / 已开标签 |
| `iab` | Codex 内置 Chromium | CDP over pipe（child_process，推断） | 本地开发 localhost / file:// |
| `cdp` | 外部 Chrome over CDP | 裸 CDP（需 `developer_mode_full_cdp`） | 高级 / 调试 |

> 注意「cdp」一词有两义：① 上面的 backend 类型；② 每个 tab 的可选能力 `tab.capabilities.get("cdp")`（裸 CDP 透传，`Fetch.enable/disable` 被拒）。两者不同。

## 完整链路（extension backend）

```
模型 → node_repl(JS) → browser-client.mjs
  │  named pipe / 127.0.0.1 loopback
  ▼
extension-host（native messaging host 二进制）
  │  Native Messaging：stdio，[4B 长度(本机字节序)] + [UTF-8 JSON]
  │  ↑ 进程由 Chrome 拉起；allowed_origins 锁定扩展 id
  ▼
Codex 扩展 (hehgg…majg)
  │  chrome.debugger → CDP（推断）
  ▼
用户标签页
```

## Native Messaging 协议要点（developer.chrome.com 核实）

<!-- prettier-ignore -->
| 项 | 值 |
|---|---|
| 传输 | native host 的 stdin / stdout（manifest `type:"stdio"`） |
| 帧格式 | 32-bit 长度前缀（**本机字节序**）+ UTF-8 JSON |
| 大小上限 | Chrome→host ≤ 64 MiB；host→Chrome ≤ 1 MB |
| 启动方 | 扩展 `connectNative()` → **Chrome fork host 进程**；cwd = host 目录，argv[1] = 调用方 origin |
| 信任锚 | manifest `allowed_origins`（禁通配符）双向锁定扩展 |

## 已安装 manifest（实测内容）

位置：`~/Library/Application Support/Google/Chrome/NativeMessagingHosts/com.openai.codexextension.json`

```json
{
  "allowed_origins": ["chrome-extension://hehggadaopoacecdllhhajmbjkdcmajg/"],
  "description": "Codex chrome native messaging host",
  "name": "com.openai.codexextension",
  "path": "/Users/<user>/.codex/plugins/cache/openai-bundled/chrome/latest/extension-host/macos/arm64/extension-host",
  "type": "stdio"
}
```

`path` 走 `chrome/latest`（符号链接 → 当前版本目录），**升级只换软链，manifest 不动**。该 `path` 在 macOS 必须为绝对路径（不能用 `~`），上方为实测原文。

## 三种操控范式（grounding）

<!-- prettier-ignore -->
| API | 范式 | 定位方式 | 优先级 |
|---|---|---|---|
| `tab.playwright.*` | 语义 | getByRole / testid / locator | 首选 |
| `tab.dom_cua.*` | 混合 | `get_visible_dom()` 返回带 `node_id` 的精简 DOM | 次选 |
| `tab.cua.*` | 纯视觉 | 截图坐标 `click(x,y)` / type / drag | 兜底 |

底层全部翻译为 CDP：`Page.navigate`、`Input.dispatchMouseEvent` / `dispatchKeyEvent`、`Runtime.evaluate`、`DOM.*`、`Page.captureScreenshot`、`Target.setAutoAttach`。

## 复用登录态（extension 专有）

- `browser.user.openTabs()` + `claimTab(tab)`：接管用户已开的标签
- `browser.user.history()`：读浏览历史
- `browser-client.mjs` 内 `import { ClassicLevel }` 并指向 `~/Library/Application Support/Google/Chrome`，可直读 profile 本地库（Cookies / History）
- SKILL 给模型下了「勿窥探 cookies / 本地存储」的行为约束——**能力在、策略禁**

## 为什么不直连 CDP

直连（`--remote-debugging-port`）要带 flag 重启 Chrome、且拿不到现有 profile / 登录态。走扩展才能操控「你正用着的、已登录的 Chrome」。`iab` 因是自有 Chromium 才直连 CDP-over-pipe。

## 承载方式

`control-chrome` / `control-in-app-browser` 两个 SKILL 指导模型通过 `mcp__node_repl__js` 执行：

```js
const { setupBrowserRuntime } = await import(".../scripts/browser-client.mjs");
await setupBrowserRuntime({ globals: globalThis });
globalThis.browser = await agent.browsers.get("extension"); // 或 "iab"
const tab = await browser.tabs.selected();
```

文件路径见 `paths.md`。
