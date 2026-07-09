# cua-dashboard

远程 dashboard：浏览器跨域驱动本机 `vhidio serve` 跑 OpenAI computer-use 闭环。React Router v7 **SPA**（`ssr:false`，纯前端无后端），数据全存浏览器（截图入 IndexedDB，余存 localStorage），无云存储。设计与接口见根 [README](../README.md) 的 Agent Dashboard 段。

## 开发

```bash
bun install
bun run dev         # 本地 dev server
bun run typecheck
```

## 部署（Cloudflare）

```bash
bun run deploy      # = react-router build && wrangler deploy
```

assets-only Worker（配置见 `wrangler.jsonc`，SPA fallback）。线上：`https://cua.<cloudflare-name>.workers.dev`
