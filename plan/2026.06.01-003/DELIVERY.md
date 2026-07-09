# 交付 · 可配置 system prompt + 品牌升级 VirtualHIDCUA

需求 → [requirements.md](./requirements.md)。已实现并发布 **v0.6.0**（2026-06-01）。

## 落地

| 件 | 位置 | 说明 |
|---|---|---|
| 预置 prompt | [`web/app/lib/system-prompt.ts`](../../web/app/lib/system-prompt.ts) | `DEFAULT_SYSTEM_PROMPT`（编码环境实证）+ `composeSystemPrompt(base, append)` 拼接 |
| Dashboard UI | [`web/app/routes/home.tsx`](../../web/app/routes/home.tsx) | System prompt 面板：base / append 两段，各 Edit / Preview（markdown）tab |
| Server 注入 | [`src/serve.ts`](../../src/serve.ts) | `callOpenAI` 加 `instructions`；runLoop 每 turn（含 close-out）重发 |

- **架构**：system prompt 真相在 client（预置常量 + 浏览器 override），server 无状态接收拼接后的 `systemPrompt`，每 turn 作为 OpenAI `instructions` 发送。
- **关键实证**（直连 API，不驱动机器）：`instructions` 与 computer tool 兼容且生效；**`instructions` 不经 `previous_response_id` 续传**（B1 法语 → B2 不带 instructions 即回英语）→ 必须每 turn 重发，含优雅中止的 close-out 调用，否则模型从第 2 步起丢失环境上下文。
- **只存 override**：浏览器仅持久化用户对 base 的修改（`vhidio.systemPromptBase`；缺省 = 跟随预置默认，便于未来升级默认值）+ append（`vhidio.systemPromptAppend`）。新增存储键，不动既有键（不清用户数据）。
- **markdown preview**：`react-markdown` + `remark-gfm`，作用域 `.md` 样式（app.css），无第三方排版插件。
- **预置 prompt 内容**：单屏 / 硬件 HID 非 CGEvent / 截图像素坐标由 server 自动缩放-勿自补偿 Retina / 一次一动作 / 每动作后自动回灌截图 / macOS 操作模式 / append 承载用户本机快捷键。

## 品牌 + worker

- `vhidio` → `VirtualHIDCUA`：仅品牌表层（README / dashboard 标题 / 文档）。**CLI 命令 `vhidio`、仓库 `VirtualHIDIO`、系统标识符 / 安装路径 / 浏览器存储键均不变** —— 不破坏已安装用户，无发版 404 风险。
- worker `vhidio-dashboard` → `cua`：线上 `https://cua.<cloudflare-name>.workers.dev`；新 worker 部署后删旧 worker。

## 已验

- server / web typecheck；web 本地 `bun run build`（react-markdown 在 RR7 SPA 干净构建，SPA index.html 生成）；server 编译。
- `instructions` 兼容性 + 不续传行为：直连 OpenAI API 实测（gpt-5.5）。

## 待用户验收

- **行为改进**（模型是否因 system prompt 更准下发 actions）：须驱动 live 机器，未在用户活动会话内测试 —— 由用户验收。
- 验收：dashboard 填 key → 见 Connected → 打开 System prompt 预览预置 / 写 append → 下指令观察。
