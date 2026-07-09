# Codex Computer Use 技术沉淀

OpenAI Codex 在 macOS 上「操作电脑 / 浏览器」能力的实现原理。采集自本机 Codex 安装，2026-05-31。

## 一句话

「Computer Use」不是单一能力，而是 **3 个官方捆绑插件**（`openai-bundled`），分属两类实现：

<!-- prettier-ignore -->
| 插件 | 操作对象 | 进程载体 | 底层协议 | 暴露形式 |
|---|---|---|---|---|
| `computer-use` | 任意原生 App（按 app 定向） | 独立签名 App（Sky / CUA 栈） | Accessibility API + 截屏，坐标 / 键盘合成兜底（受 TCC） | 独立 MCP server（10 工具） |
| `chrome` | 用户真实 Chrome（带登录态） | Chrome 扩展 + native host | Native Messaging + CDP | node_repl 跑 JS SDK |
| `browser` | Codex 内置浏览器（iab） | App 内嵌 Chromium | CDP over pipe | node_repl 跑 JS SDK |

## 两个核心设计

1. **混合 grounding（结构优先、坐标兜底）**：两侧都不靠纯视觉坐标打天下。浏览器三级降级 `playwright`（语义）→ `dom_cua`（带 `node_id` 的精简 DOM）→ `cua`（截图坐标）；macOS MCP 以 `get_app_state` 的 accessibility tree + `element_index` 定位，`set_value` / `select_text` / `perform_secondary_action` 是纯 AX-API 调用——**对应浏览器的 `dom_cua` 层**，纯像素仅作兜底。传输不同（CDP `Input.dispatch*` / AX-API + CGEvent），范式一致：先取结构化快照、再定位、必要时才退到坐标。
2. **Code-as-action**：浏览器操作不做成 N 个 MCP 工具，而是「一个通用 JS REPL（node_repl）+ 一套富 SDK（`browser-client.mjs`）」，模型写代码调用。组合性强、省 token。

## 关键边界认知

- `chrome` / `browser` 通道**完全不依赖** computer-use App；浏览器任务无需那个原生 App。
- computer-use App 是 **macOS 桌面级 GUI 自动化的必需底座**（受 TCC 约束），但对浏览器自动化非必需。
- 三条通道分属三个信任域：Codex 进程 / Google Chrome / macOS 系统。

## 文档索引

<!-- prettier-ignore -->
| 文件 | 内容 |
|---|---|
| `channel-1-browser.md` | 通道一：Chrome / 内置浏览器对接（Native Messaging + CDP） |
| `channel-2-computer-use.md` | 通道二：macOS GUI 操控（Sky 栈、为何必须原生 App） |
| `paths.md` | **全部关键路径速查**（已逐条验证） |
| `assest/architecture.d2` | 总架构图 d2 源（编译：`d2 assest/architecture.d2 architecture.svg`） |

## 版本与标识

<!-- prettier-ignore -->
| 项 | 值 |
|---|---|
| chrome / browser 插件 | `26.527.31326` |
| computer-use 插件 / App | `1.0.799`（CFBundleVersion 799） |
| Chrome 扩展 id | `hehggadaopoacecdllhhajmbjkdcmajg` |
| native host name | `com.openai.codexextension` |
| App bundle id | `com.openai.sky.CUAService` |

> 标注约定：未标注 = 从本机文件直接读到的事实；标「推断」= 合理推断但本地无源码证据（扩展本体、Rust CLI、原生二进制内部未反编译）。
