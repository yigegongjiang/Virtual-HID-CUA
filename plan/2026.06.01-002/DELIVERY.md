# 交付 · Agent Loop + 远程 Dashboard

需求 → [requirements.md](./requirements.md)。已实现并发布 **v0.5.0**（中止续接修订 **v0.5.1**，2026-06-01）。

## 落地

| 件 | 位置 | 说明 |
|---|---|---|
| Server | [`src/serve.ts`](../../src/serve.ts) + `vhidio serve` | 本机 HTTP（默认 `127.0.0.1:8765`），in-process 复用 `executeAction`/`screenshot` 跑 computer-use 闭环 |
| Dashboard | [`web/`](../../web) (React Router v7 SPA) | <https://cua.<cloudflare-name>.workers.dev>（Cloudflare assets-only Worker） |

- **接口**：`GET /health`（探测 + 能力上报）；`POST /run` `{openaiKey, prompt, previousResponseId?, debug?, sessionId?}` → SSE 每步 `action`/`screenshot`/`done`/`error`；`POST /stop`（优雅中止）。单 loop 并发（第二个 `/run` → 409）。
- **优雅中止**：Stop → `POST /stop`（流不断），server 用 `tool_choice:none` 收尾当前 computer_call 得干净 response，`done` 回最终 `responseId` → 中止后同 session 下条消息仍续接。⚠ 必要：硬切流会留未应答 computer_call，API 拒后续 `previous_response_id`（实测 400 "No tool output found"）→ 上下文丢失。
- **Loop**：`gpt-5.5` + `tools:[{type:"computer"}]` + `parallel_tool_calls:false`；逐条跑 `computer_call.actions`（`screenshot` 动作交由回灌截图满足），截图回灌 `computer_call_output`，`previous_response_id` 续接；无 `computer_call` 即终止取 message 文本。坐标按截图像素尺寸（JPEG SOF 解析）缩放。
- **跨域**：回显 Origin + OPTIONS 204 preflight + `Access-Control-Allow-Private-Network`（已对真实线上 origin 实测）。
- **存储**：全浏览器 — 截图入 IndexedDB，key/会话/responseId/配置入 localStorage；OpenAI key 仅 server 内存持有，不落盘/不入日志。
- **单屏硬边界**：键鼠仅作用主屏、模型只看主屏（`screenshot()[0]`）；dashboard 明示不支持多屏。
- **版本同步**：三端 (cli/server/dashboard) 共用根 `package.json#version` — CLI/server 经 `build.ts` 注入、dashboard 经 `web/vite.config.ts` 注入 `__APP_VERSION__`；dashboard 显示自身版本，并在 server 版本落后时提示 `vhidio update`。
- **部署 (CI)**：`v*` tag push 触发两条 GitHub Actions — `Release`(二进制) + `Deploy Dashboard`(Cloudflare `wrangler deploy`)，锁步同版；后者需仓库 secrets `CLOUDFLARE_API_TOKEN` + `CLOUDFLARE_ACCOUNT_ID`。

## 已验（本机实测）

- `/health`、OPTIONS preflight（PNA header，含真实线上 origin）、`/run` SSE 全链路
- 单 loop 409、`previousResponseId` 会话续接（跨调用记忆）
- **动作执行分支**：`gpt-5.5` 实发 `keypress(CMD+SPACE)` / `type` / `keypress(ESC)` 经 KIRI 真落地、SSE `status:performed`、模型据回灌截图正确复述
- 编译二进制 `serve` 可跑；dashboard 线上 `/`、SPA fallback、资源均 200
- CI v0.5.0 绿、release 资产齐备

## 待用户验收

- **浏览器内**跨域驱动（HTTPS 页面 fetch `127.0.0.1`）：跨域 header 方案已对真实 origin 实测；浏览器 PNA 放行此前由用户实验确认，无头环境不可复验 → 终验由用户在 Mac 上完成
- 坐标点击精度：本机多屏（`first≠主屏`）下点击不可信，仅作单屏承诺；需用户单屏环境验收

## 验收步骤

```bash
vhidio update && sudo vhidio setup   # 升级到 0.5.0
vhidio serve                         # 本机起 server
```

浏览器开 <https://cua.<cloudflare-name>.workers.dev> → 填 OpenAI key → 见「Connected」即下指令。
