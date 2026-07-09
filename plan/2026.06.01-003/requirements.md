# VirtualHIDCUA · 可配置 system prompt

让 OpenAI computer-use 模型更懂本机环境，从而更准地下发 actions。

## 需求

1. **预置 system prompt**：让模型懂环境（macOS / KIRI 硬件 HID / 单屏 / 坐标缩放 / 动作语义），内容由 AI 制定。
2. **dashboard 预览 + 编辑**：编辑写入浏览器存储。
3. **append 入口**：用户自写本机设置（如快捷键），追加到预置之后。
4. 两个入口均支持 **markdown preview**。

## other

- a. 品牌升级 `vhidio` → `VirtualHIDCUA`（有了 serve + dashboard 后整体定位升级）。
- b. dashboard cloudflare worker 改名 → `cua.<cloudflare-name>.workers.dev`。
