# dsh-media-studio

面向 **DeepSeek Harness（DSH）** 的独立 AI 绘图、视频生成、固定风格提示词与分镜剧本插件，由 **DSH Novel Lab**（[@siweina](https://github.com/siweina) & [@herlzimay-sudo](https://github.com/herlzimay-sudo)）共同维护。

## 双模式设计（核心特色）

1. **纯净媒体模式（单开，零污染本地小模型）**：
   - 仅启用本插件（或在 `dsh-plugin-picker` 中未勾选写作助手）时，只暴露绘图/视频相关工具与风格设置；
   - 不注入任何小说写作提示词或分镜上下文，本地小模型也能专注出图、零干扰。
2. **个人创作工作室模式（与 `dsh-novel-writer` 双开联动）**：
   - 当本会话同时启用了官方写作内核 [siweina/dsh-novel-writer](https://github.com/siweina/dsh-novel-writer) 且检测到只读扩展桥 `dsh-novel-writer.bridge.v1` 时，自动解锁按书/按章归档配图、读取人物设定卡画立绘以及小说转分镜剧本能力；
   - 无需 fork 魔改或停用原版写作助手，两个插件各自独立升级、无缝协同。

## 开发与协作规范

- 本仓库为双人 + 多 AI 助手（Gemini / DeepSeek 等）共建项目，动手前请先阅读：
  - [`AGENTS.md`](./AGENTS.md) —— 协作者与 AI 助手共同遵守的分支、代码、安全与测试红线
  - [`ARCHITECTURE.md`](./ARCHITECTURE.md) —— 模块边界、`bridge.v1` 跨插件契约与会话级双闸门设计
- 本地验证命令：

```sh
npm run check
```

## 许可

[MIT](./LICENSE)
