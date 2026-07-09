# vhidio · Agent Loop + 远程 Dashboard

> 补齐 computer-use 承接面有意未做的 **agent 循环**。`parseAction`/`executeAction`/`screenshot` 承接面已就绪 (v0.3/v0.4)，本期补三块：本机 **server (loop)** + 远程 **web dashboard** + **session**。
>
> 远程 web 下指令 → 本机 server 协调 OpenAI computer-use 与 KIRI 落地 → 截图回灌闭环，从而让现有 device 能力真正可被远程驱动。

## 架构

```
Cloudflare 托管 Web (React Router v7, SPA)  ──HTTP/SSE──>  本机 `vhidio serve`
  探测 / 配置 key / 发指令 / 回看                              │ in-process 复用承接面 (非 spawn CLI)
  (状态全存浏览器, 无云存储)                                   ├──> OpenAI computer-use API
                                                             └──> KIRI helper (键鼠 / 截屏)
```

## Server — `vhidio serve`

Bun HTTP server，本机运行，新增子命令；默认端口 `8765`（探测与服务同端口），**无状态**（两请求间不持 session）。loop 内直接 in-process 调 `executeAction`/`screenshot`，非 spawn `vhidio cua`。

- `GET /health` → `{version, display:{w,h}, helper}`，供 web 探测/能力上报。
- `POST /run`（流式 SSE；因带 body，web 端用 `fetch`+`ReadableStream` 而非 `EventSource`）→ 入参 `{openaiKey, prompt, previousResponseId?}`；跑一轮 loop，流式推每步事件，结束回新 `responseId`；web 断流即中止 loop。
- **单 loop 并发**：本机仅一套物理光标/键盘 → 同时最多一个 loop；进行中第二个 `/run` 直接拒绝（409）。
- **跨域**（server 走明文 HTTP；loopback 豁免 mixed-content，**无需 TLS**——自签证书反触发浏览器警告）：响应回显 `Access-Control-Allow-Origin: <请求 Origin>`；OPTIONS preflight → `204` + `Allow-Methods: GET,POST,OPTIONS` + `Allow-Headers: Content-Type`；请求带 `Access-Control-Request-Private-Network` 时回 `Access-Control-Allow-Private-Network: true`（无凭证，免 `Allow-Credentials`）。
- `openaiKey` 仅内存持有、用完即弃，不落盘 / 不入日志。

## Loop（computer-use 标准循环，server 端）

1. 截屏（多屏取 first，见约束）→ 调 OpenAI（`tool=computer`、`display`=该图像素尺寸、`previous_response_id`）。
2. 回 `computer_call(action)` → `executeAction`（传 `sourceWidth/Height`=截图像素尺寸）→ 重新截屏 → `computer_call_output` 回灌 → 续接。
3. 回 `message`（无 action）→ 推最终文本 → `done(responseId)`。
4. 每步经 SSE 推 `{action, 执行结果, 主屏截图}`；步数超上限即停；`pending_safety_checks` 无人值守默认自动 ack（后续可上报 web 确认）。

> model/tool 名与动作 schema 以实现时 OpenAI 官方文档为准：现有 adapter 按旧 `computer_use_preview` schema，官方已演进（`gpt-5.5` + `computer` tool），实现首步对齐校验。

## Web Dashboard（React Router v7 / Cloudflare）

React Router v7 **SPA 模式**（`ssr:false`，纯前端无后端），Cloudflare 静态托管。

- **探测**：轮询 `http://127.0.0.1:8765/health`（**字面 loopback，非 `localhost`**），通即"已连接"，显示 display/helper 状态。
- **配置**：OpenAI key 输入框，存浏览器。
- **session**：纯 web 侧概念 = 共享一条 `previous_response_id` 链的一组消息；可建/切 session，session 内多次发 prompt 续接同一上下文。
- **交互**：发 prompt → `/run` → 实时渲染每步 action + 截图 + 最终文本；运行中可中止。
- **回看**：从本地存储重渲历史会话。
- **存储**（全浏览器，无云存储）：截图 → **IndexedDB**（localStorage ~5MB 几张即爆）；key / responseId / session / 配置 → localStorage。

## 约束 / 风险

- 跨域可行性**已实测确认**（Cloudflare HTTPS 页面可 fetch 本机 `127.0.0.1`，用户验证）；server header 方案见上。连接一律用字面 `127.0.0.1`（非 `localhost`）。
- **仅单屏**（产品硬边界，dashboard 明示不支持多屏）：键鼠合成仅作用主屏；`screenshot()` 多屏返回数组时 loop **取 first** 喂模型。⚠ 成立前提 = 用户仅接单屏（first 即主屏）；接多屏时 first 未必是主屏、与键鼠作用屏错位 → 故明示不支持，不另加显示器标识。
- 坐标缩放：`executeAction` 必传 `sourceWidth/Height` = 所截图（first）像素尺寸，否则 Retina 落点错位。
- loop 步数上限防失控。

## 不做（本期）

API 鉴权、Cloudflare 云存储、多机 / 多屏自动化、集成测试自动化。
