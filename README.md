# dsh-media-studio

面向 **DeepSeek Harness（DSH）** 的独立 AI 绘图、视频生成、固定风格提示词与分镜剧本插件，由 **DSH Novel Lab**（[@siweina](https://github.com/siweina) & [@herlzimay-sudo](https://github.com/herlzimay-sudo)）共同维护。

## 能力

- **绘图**：本地 ComfyUI 当前 checkpoint 的通用文生图链路，或云端 `openai-images` 平台；支持自定义 ComfyUI API 工作流。
- **生视频**：云端 `async-task`（提交 + 轮询）平台，或本地自定义 API 工作流（不内置任何工作流）。
- **固定风格提示词集**：`media_style` 管理、`media_generate` 自动套用；当前激活风格另以纯媒体系统提示段提醒模型。
- **按需分镜**：`media_screenplay` 写带时间戳的镜头剧本，校验镜头时长/重叠，并按镜头时长逐镜生成视频；`novel-screenplay` 分镜技能只在写作工作室会话出现。
- **小说只读联动**：通过官方 `dsh-novel-writer.bridge.v1` 只读扩展桥读取书库/章节/人物设定卡并归档配图；不读取内部磁盘实现、不修改写作助手正文。

## 双模式设计（核心特色）

1. **纯净媒体模式（单开，零污染本地小模型）**：
   - 只暴露 `media_generate` / `media_style` / `media_config` / `media_workflow` 四个纯媒体工具与 `media-studio` 技能；
   - 不注入任何小说写作提示词、分镜上下文，也不挂载 `media_novel` / `media_screenplay` 及其 skill；本地小模型也能专注出图。
2. **个人创作工作室模式（与 `dsh-novel-writer` 双开联动）**：
   - 当本会话同时启用了官方写作内核 [siweina/dsh-novel-writer](https://github.com/siweina/dsh-novel-writer) 且检测到 `dsh-novel-writer.bridge.v1` 时，按 Agent 自动解锁 `media_novel`（书库/章节/设定读取与按书章归档配图）与 `media_screenplay`；
   - 无需 fork 魔改或停用原版写作助手，两个插件各自独立升级、无缝协同。

纯/工作室切换完全按 `dsh-plugin-picker` 的会话开关和只读桥是否存在判断；未安装 picker 时，只要存在合法 `bridge.v1` 且未在配置中关闭 `novelBridgeEnabled`，就按工作室模式运行。

## 工具

| 工具 | 作用 |
| --- | --- |
| `media_generate` | 生成图片或视频；自动套用当前固定风格；返回本地文件绝对路径。 |
| `media_style` | 固定风格提示词集：list / add / update / delete / use（激活）。 |
| `media_config` | 本地 ComfyUI 状态/模型发现与切换/默认参数；云端平台增删改、模型切换/刷新；默认后端设置。 |
| `media_workflow` | 本地自定义 ComfyUI API 格式工作流 list / add / remove。 |
| `media_novel` | 仅在工作室会话可见：书单、章节、章节正文、人物设定只读读取，以及按书/章生成并归档配图。 |
| `media_screenplay` | 仅在工作室会话可见：分镜剧本 guide/list/read/save/delete/shots/render，逐镜生成视频。 |

纯媒体输出默认保存在会话工作区的 `media-output/<日期>/`；`outputDir` 只能指向当前工作区内部。小说书库和设定只经只读桥读取，插图、剧本、分镜视频写入只读桥为本插件分配的扩展数据目录，不触碰写作助手的正文与核心数据。

## 配置与状态

- 状态文件默认 `~/.dsh/dsh-media-studio/state.json`，可用环境变量 `DSH_MEDIA_STUDIO_STATE` 或插件配置 `statePath` 覆盖；云端 API Key 只保存在该本机状态文件，不会出现在工具输出或错误信息里。
- 小说联动默认开启自动协商；如只想使用媒体能力，可在插件配置中设 `novelBridgeEnabled: false`（旧的 `novelBridge: false` 也兼容）或在 `dsh-plugin-picker` 的本会话开关中取消勾选写作助手。
- 未安装 `dsh-novel-writer` 或没有合法 `bridge.v1` 时，小说联动工具不会挂载，分镜技能也不会出现在技能目录，插件自动保持纯媒体模式。

## 开发与协作规范

- 本仓库为双人 + 多 AI 助手（Gemini / DeepSeek 等）共建项目，动手前请先阅读：
  - [`AGENTS.md`](./AGENTS.md) —— 协作者与 AI 助手共同遵守的分支、代码、安全与测试红线
  - [`ARCHITECTURE.md`](./ARCHITECTURE.md) —— 分层边界、`bridge.v1` 契约、会话双闸门与工具/技能接口
- 本地验证命令：

```sh
npm run check
```

## 许可

[MIT](./LICENSE)
