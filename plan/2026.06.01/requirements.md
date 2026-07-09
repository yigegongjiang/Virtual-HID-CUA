# vhidio · 截屏 (screenshot)

> KIRI 注入 `Cmd+Shift+3` 截屏 -> 压缩 -> base64 返回. 修订 [2026.05.31](../2026.05.31/requirements.md) §2: 截屏由 out 转 in.
>
> **走快捷键, 非编程式截屏**: 系统 WindowServer 执行 = 用户级功能, **零 TCC 权限** (实测; `screencapture` CLI 在 spawn 进程缺「屏幕录制」权限直接 `could not create image from display`). KIRI 是真实 HID, 系统不当 synthetic event, 注入 `Cmd+Shift+3` 实测出图 2880×5120.

## 需求

1. 注入 `Cmd+Shift+3` 截全屏到桌面, 自动读新生成截图 (**多屏 -> 多张**).
2. 按压缩参数 (最大边 + JPEG 质量, **带默认**) 压缩转 JPEG -> base64.
3. 读完**删除**桌面截图.
4. 多屏**全部返回** (数组), 不过滤/合并; 单屏多屏如何取用是调用方的事.

## 技术方案

- 共享层加 `screenshot(opts)`: 记起始时间戳 -> 注入快捷键 -> 轮询桌面取 mtime 更新的新文件 (N 张) -> 逐张 `sips -Z <最大边> -s format jpeg -s formatOptions <质量>` -> base64 -> 删文件 -> 返回 `string[]` (每屏一张).
- 默认压缩: 最大边 1280px / 质量 60 (调用方可覆盖).
- 返回结构: `JSON.stringify(base64[])` 经现有 `textResult` (`{content:[{type:"text"}]}`) -> **与现有 string 返回兼容, 无需引入 MCP image content**.
- 暴露面: MCP `screenshot` 工具 + computer-use `screenshot` action (由 skip 改真截) + CLI `screenshot` (smoke test).

## 约束

- 缩略图浮层致落盘延迟 (~5s) -> MUST 轮询等待, 非立即读.
- 按 `com.apple.screencapture location` 实际配置定位文件 (默认桌面).
- 快捷键路径有快门音, 无法静音 (可接受).
