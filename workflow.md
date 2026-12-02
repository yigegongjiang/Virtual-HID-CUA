```When Editing
本文档作用: 工程工作流程 (可用工具 / 调试 / 发布); MUST NOT 写工程说明 (→ README.md) / LLM 约束 (→ AGENTS.md)
遵循 AGENTS.md 文档编写规范
- 所有段落均为条件段, 根据工程实际决定保留或删除; 存在即为明确流程, MUST NOT 附加强度标记
- 发布内按顺序编号步骤; 顶部 TL;DR ≤ 5 行; 删除子段后重编号保持连续
- 风险点 / 不可逆操作用 `>` 引用块; 高危操作 MUST 标禁用条件
```

# 可用工具

- `gh` 已登录 (双账号可切换)
- `npx wrangler` 已登录 (OAuth; `npx wrangler whoami` 查账号)

# 调试

## CLI / helper

```bash
bun run start -- <command>       # 直接跑 src, 无需 build; e.g. bun run start -- doctor
bun run typecheck                # tsc --noEmit
bun test                         # src/*.test.ts
VHIDIO_SKIP_NATIVE=1 bun run build   # 跳过 helper + libvhidio_cg 重编, 只出 CLI 二进制
./dist/vhidio-darwin-arm64 doctor    # 验证发布态二进制
```

> `bun test` 覆盖 actions / computer-use / screenshot / serve; 涉及 helper IPC / KIRI 注入的实机验证走 `dist/vhidio-*` + 系统权限.

## Dashboard (`web/`)

```bash
cd web
bun run dev            # 本机 http://localhost:5173, hot reload
bun run typecheck      # react-router typegen && tsc
```

设置本机 `VHIDIO_SERVER_TOKEN` 后运行 `bun run start -- serve --origin http://localhost:5173`。打开 Dashboard，在页面输入相同 token，再检查 `http://127.0.0.1:8765/health` 的连接状态。

# 发布

`v*` tag push 同触双 Actions: [`release.yml`](./.github/workflows/release.yml) 构建 CLI + helper + `libvhidio_cg.dylib` 上传 GitHub Release; [`deploy-dashboard.yml`](./.github/workflows/deploy-dashboard.yml) 构建 `web/` `wrangler deploy` 到 Cloudflare (worker=`cua`, 部署配置见 [web/wrangler.jsonc](./web/wrangler.jsonc)). 三端 (cli / server / dashboard) 共用 `package.json#version`, 锁步同步.

## TL;DR

依序执行：

1. 验证：`bun run typecheck && bun test && bun run build && ./dist/vhidio-darwin-arm64 version`
2. 写版本：`package.json#version` + `CHANGELOG.md` + `CHANGELOG.dev.md` 同步 (与 tag 一致)
3. 发布：commit + annotated tag (`-a -m`) + push branch + tag
4. 修上版 bug：amend + 删远程 tag + 重打 + force push

## 1. 验证

```bash
bun run typecheck
bun test
bun run build
./dist/vhidio-darwin-arm64 version
```

> `build` 需 Xcode CLT + cmake (产 universal `vhidio-helper` + `libvhidio_cg.dylib`). CI 用 macOS runner; Bun 由 arm64 host 交叉编 darwin x64/arm64.

## 2. 写版本

- 版本号: 默认递增 PATCH (第三位); 新功能 → MINOR; 不兼容改动 → MAJOR
- `package.json#version` + `CHANGELOG.md` + `CHANGELOG.dev.md` 三处同步 (与 tag 一致, tag 含 `v`, version 不含)
- 三端同版: 根 `package.json#version` 是唯一真源 — CLI/server 经 `build.ts` 注入二进制 (`BUILD_VERSION`); dashboard 经 `web/vite.config.ts` 读根 `package.json` 注入 `__APP_VERSION__`; 两条 Actions 各校验 `tag==version`, 不一致直接 fail
- CHANGELOG.md = 用户向精简摘要; CHANGELOG.dev.md = 技术子项 (路径 / 机制); commit 详情由 Actions `generate_release_notes` 自动汇总到 Release

## 3. 发布

```bash
git add .
git commit -m "release: vX.Y.Z"
git tag -a vX.Y.Z -m "vX.Y.Z"
git push origin main vX.Y.Z
```

> 用 annotated tag (`-a -m`) 而非 lightweight: 兼容 `tag.gpgsign=true` (开启时 lightweight tag 会被强制升为 signed 但缺 message → fail).

## 4. 修上版 bug

上版发布后立即发现的缺陷 (信号: 反馈指向刚 push 的 tag / 改动极小仅修缺陷 / 语气暗示是上版延续如「刚那个」「刚发的」) → amend + 重打 tag, 不占新版本号.

> commit + tag 必须同步更新: amend 后 commit hash 变了, 远程 tag 仍指向旧 hash → Release artifact 与 main HEAD 分离. 只 force push commit 不够, 必须删远程 tag 后重打, 否则 Actions 不会重跑构建.

```bash
git commit -a --amend --no-edit
git tag -d vX.Y.Z
git push origin :refs/tags/vX.Y.Z
git tag -a vX.Y.Z -m "vX.Y.Z"
git push --force-with-lease origin main
git push origin vX.Y.Z
```

## Cloudflare Dashboard

- Secrets (仓库 Settings → Secrets and variables → Actions): `CLOUDFLARE_API_TOKEN` (Workers 编辑权限) + `CLOUDFLARE_ACCOUNT_ID`
- 手动重部署: Actions → Deploy Dashboard → Run workflow (`workflow_dispatch`)
- 线上 URL: `cua.<workers-subdomain>.workers.dev` (worker name = `cua`, subdomain 见 `npx wrangler whoami` 或 [web/wrangler.jsonc](./web/wrangler.jsonc))
