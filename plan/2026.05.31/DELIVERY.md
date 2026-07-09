# 交付说明 — vhidio V1 + Phase 2

按 [requirements.md](./requirements.md) 全量实现. 本文件记录交付内容、已验证项、验证边界、用户验收步骤.

## 组件

<!-- prettier-ignore -->
| 组件 | 位置 | 说明 |
|---|---|---|
| C++ root helper | `helper/` | 常驻 root, 持 KIRI client, UDS NDJSON server, 状态/分帧/成对/idle 释放/getpeereid 鉴权 |
| Bun 前端 | `src/` | CLI + MCP(stdio) + CGWarp 定位/读光标 (bun:ffi) + IPC client |
| CG / 布局 shim | `native/cg_shim.c` | 读光标 (Path A) + 当前布局字符→键码 (`type --unicode`) |
| vendored KIRI 头 | `third_party/kiri/` | v6.14.0, 离线可复现编译, 无 CPM |
| 构建 | `build.ts` + `scripts/build-native.sh` | universal helper+dylib + Bun 双架构 |
| 分发 | `install.sh` + `setup` + `.github/workflows/release.yml` (macOS) | CLI→`~/.local/bin`; helper→`/Library` root-owned + LaunchDaemon |

里程碑映射: P0 地基 / P1 CLI / P2 MCP / P3 (LaunchDaemon 免密 + Path A 闭环 + Unicode 布局 + `setup --install-kiri`) 全部落地.

## 已自验 (无需 root)

<!-- prettier-ignore -->
| 项 | 结果 |
|---|---|
| 工具链 + vendored 头编译链接 | helper 编 0 框架通过 |
| helper IPC 全链路 | status / 未知命令 / 入参校验 / 就绪门控 / 鉴权 / 干净退出 |
| CGWarp 定位 + 读光标 | warp→实测精确落点; cursor 读经 shim 精确 |
| 布局字符映射 | a/A/@/€(option+shift+2) 等正确; emoji/CJK 正确判不可达 |
| CLI 全命令 | move/status/doctor/key/click/scroll/drag/reset/setup 解析 + 错误路径 |
| MCP (源码 + 编译二进制) | initialize/tools.list/tools.call 合规, stdout 纯 JSON-RPC |
| universal + Rosetta x86_64 | helper/dylib 双架构; x64 slice 在 Rosetta 跑通 |
| 编译二进制端到端 | doctor 实测 (dext v1.8.0 / daemon / helper / cursor) |

## 已 live 验证 (用户 sudo 装 LaunchDaemon 后, 编译二进制经 root helper 实跑)

- `sudo vhidio setup --helper` 装好: helper 落 `/Library/...` (root:wheel), socket chown uid 0600, `doctor` 全 ✓ (keyboard+pointing ready).
- **键盘**: `type` 探针串经 TextEdit → `cmd+a`/`cmd+c` → 剪贴板完整回传 → 注入 + 组合键 PASS (客观).
- **鼠标**: `move --rel` 实测物理位移; `move x y` (warp) 精确; `move --hardware` (Path A 闭环) 误差 ~2px; `drag --hardware` 终点 ~2px; click/scroll ok.
- 期间发现并修复 2 个仅 live 暴露的 bug: ① 闭环步长浮点未取整 → helper 拒收; ② CGWarp 后立即发 KIRI 帧被抑制窗吞 → drag 改用 KIRI 闭环定位起点 (不用 warp).

## 仍待用户 / 真实环境验

- **LaunchDaemon 重启持久化** (KeepAlive+RunAtLoad 已设) + 新版 macOS "登录项与扩展" 批准摩擦: 须重启验.
- **`setup --install-kiri`**: 改系统 (installer + 扩展批准); 本机 KIRI 已装故未跑该路径.
- **MCP 接入真实客户端** (Claude Desktop 等): 协议+工具已验, 端到端接入须用户验.
- 拖拽在 Finder/桌面的视觉效果 (机制已验, 视觉为肉眼确认).

## 用户验收步骤

```bash
bun run build                       # 本机产出 dist/ (需 Xcode CLT + cmake)

# 1. dev 跑 root helper (免装 LaunchDaemon)
sudo ./dist/vhidio-helper --foreground --socket /tmp/vhidio-helper.sock --allow-uid "$(id -u)"

# 2. 另开终端: 应全部 ✓
./dist/vhidio-darwin-arm64 doctor

# 3. 实测注入 (焦点放到一个文本框)
./dist/vhidio-darwin-arm64 type "hello vhidio"
./dist/vhidio-darwin-arm64 key cmd a            # 全选
./dist/vhidio-darwin-arm64 move 600 400         # 绝对定位
./dist/vhidio-darwin-arm64 click                # 点击
./dist/vhidio-darwin-arm64 move --hardware 800 500   # Path A 闭环
./dist/vhidio-darwin-arm64 drag 300 300 700 500 --hardware

# 4. 产品形态 (LaunchDaemon 免密常驻)
sudo ./dist/vhidio-darwin-arm64 setup --helper ./dist/vhidio-helper
./dist/vhidio-darwin-arm64 doctor
```

发布: 版本已置 `0.2.0` + CHANGELOG 就绪; 推 `v0.2.0` tag 触发 CI → [deploy.md](../../deploy.md).
