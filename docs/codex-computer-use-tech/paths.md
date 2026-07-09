# 路径速查（全部已逐条验证，2026-05-31）

> `~` = `/Users/<user>`。本机均已存在。版本号直接写在路径里，便于升级后比对。

## 1. 插件缓存（三插件本体）

根：`~/.codex/plugins/cache/openai-bundled/`

<!-- prettier-ignore -->
| 相对根的路径 | 说明 |
|---|---|
| `computer-use/1.0.799/.mcp.json` | MCP 启动定义（指向 SkyComputerUseClient）；**仅启动命令，10 个工具清单不在此**——运行 server 查 `tools/list`，见 channel-2 |
| `computer-use/1.0.799/.codex-plugin/plugin.json` | 插件清单 |
| `computer-use/1.0.799/skills/computer-use/SKILL.md` | 模型可见说明 + 操作确认策略 |
| `chrome/26.527.31326/` | chrome 插件（`chrome/latest` 软链 → 此目录） |
| `chrome/26.527.31326/scripts/browser-client.mjs` | **核心 SDK**（3171 行，iab/extension/cdp 统一层） |
| `chrome/26.527.31326/scripts/installManifest.mjs` | 写 native messaging manifest |
| `chrome/26.527.31326/scripts/check-native-host-manifest.js` | 校验 manifest |
| `chrome/26.527.31326/scripts/check-extension-installed.js` | 校验扩展安装 / 启用 |
| `chrome/26.527.31326/scripts/chrome-is-running.js` | 检测 Chrome 是否运行 |
| `chrome/26.527.31326/scripts/installed-browsers.js` | 检测已装浏览器 |
| `chrome/26.527.31326/scripts/open-chrome-window.js` | 打开指定 profile 的 Chrome 窗口 |
| `chrome/26.527.31326/scripts/extension-id.json` | 扩展 id + host name |
| `chrome/26.527.31326/extension-host/macos/arm64/extension-host` | native messaging host 二进制（约 1.1 MB） |
| `chrome/26.527.31326/skills/control-chrome/SKILL.md` | chrome 使用说明 + API 参考 |
| `browser/26.527.31326/scripts/browser-client.mjs` | 同款 SDK（iab 用，与 chrome 版同内容） |
| `browser/26.527.31326/skills/control-in-app-browser/SKILL.md` | iab 使用说明 |
| `browser/26.527.31326/docs/capabilities/tab/cdp.md` | 裸 CDP 透传能力文档 |
| `browser/26.527.31326/docs/capabilities/tab/pageAssets.md` | 页面资源抓取 / 打包能力文档 |

## 2. computer-use App

根：`~/.codex/computer-use/Codex Computer Use.app/`（**目录名含空格**，shell 内需引号）

<!-- prettier-ignore -->
| 相对根的路径 | 说明 |
|---|---|
| `Contents/Info.plist` | id `com.openai.sky.CUAService`、LSUIElement、Sparkle 自更新配置 |
| `Contents/MacOS/SkyComputerUseService` | 后台主服务可执行 |
| `Contents/SharedSupport/SkyComputerUseClient.app/Contents/MacOS/SkyComputerUseClient` | MCP server 入口（`mcp` 参数） |
| `Contents/SharedSupport/CUALockScreenGuardian.app` | 防锁屏守卫 |
| `Contents/SharedSupport/Codex Computer Use Installer.app` | 安装器 |
| `Contents/SharedSupport/Codex Computer Use Installer.app/Contents/Resources/CodexComputerUseAuthorizationPlugin.bundle` | 待安装的授权插件源 |
| `Contents/SharedSupport/Codex Computer Use Installer.app/Contents/Resources/CodexComputerUseAuthorizationPluginInstallerTool` | 授权插件安装工具 |
| `Contents/Resources/Package_ComputerUseClient.bundle/Contents/Resources/AppInstructions/` | App 专用操作手册（6 个 .md） |
| `Contents/Resources/Package_ComputerUse.bundle/Contents/Resources/LensSequence/` | 浮层动画帧（Lens_frame_00..44.png） |
| `Contents/Resources/Package_Appshot.bundle/Contents/Resources/Appshot.wav` | 操作提示音 |

## 3. Codex 配置 / 运行状态

<!-- prettier-ignore -->
| 路径 | 说明 |
|---|---|
| `~/.codex/chrome-native-hosts.json` | 已注册 native host 清单（含 `proxyHost 127.0.0.1` / `proxyPort 0` / codexCliPath / nodePath 等运行时配置） |
| `~/.codex/browser/config.toml` | 浏览器审批开关（本机已设 `approval_mode = "never_ask"`） |
| `~/.codex/computer-use/config.json` | 浮层文案 / 配色（"Codex is using your computer" / "Esc to cancel"） |
| `~/.codex/process_manager/chat_processes.json` | 子进程生命周期记录（空闲时为 `[]`） |

## 4. 运行时安装到系统的产物（关键，二者均已装）

<!-- prettier-ignore -->
| 路径 | 说明 |
|---|---|
| `~/Library/Application Support/Google/Chrome/NativeMessagingHosts/com.openai.codexextension.json` | native messaging manifest；`path` 指向 `chrome/latest/...extension-host`（走软链） |
| `/Library/Security/SecurityAgentPlugins/CodexComputerUseAuthorizationPlugin.bundle` | macOS 授权插件（root:wheel，需特权安装器装入） |

## 5. 标识符速查

<!-- prettier-ignore -->
| 项 | 值 |
|---|---|
| Chrome 扩展 id | `hehggadaopoacecdllhhajmbjkdcmajg` |
| native host name | `com.openai.codexextension` |
| MCP server 名 | `computer-use` |
| App bundle id | `com.openai.sky.CUAService` |
| 授权插件 bundle id | `com.openai.sky.CUAService.AuthorizationPlugin` |

## 6. 升级注意

- `chrome/latest` 是符号链接，升级后指向新版本目录；native messaging manifest 因引用 `latest` 而无需改写。
- 版本号目录（`26.527.31326` / `1.0.799`）会随更新变化；查阅时先 `ls ~/.codex/plugins/cache/openai-bundled/{chrome,browser,computer-use}/` 确认当前版本。
