# ARCHITECTURE.md — 架构与跨插件契约

## 1. 模块目录（当前实现）

```text
dsh-media-studio/
├── AGENTS.md                    # 人类与多 AI 助手共读的协作宪法
├── ARCHITECTURE.md              # 本文件：模块边界与跨插件契约
├── package.json                 # 插件清单（ESM, Node >= 22.13）
├── cordis.patch.yml             # DSH Host-only bundle 行（id=media-studio）
├── lib/
│   ├── index.js                 # 插件入口：纯媒体工具/风格段/skills 注册 + Agent 级小说工具闸门
│   ├── bridge-client.js         # bridge.v1 只读客户端与会话级双闸门
│   ├── session-gates.js         # 本插件自身开关 + 小说联动的统一判定
│   ├── skills.js                # 纯媒体技能 + 按 scope 暴露的按需分镜技能
│   ├── novel-session-tools.js   # 按 Agent 动态挂载/卸载小说联动工具（tools/change + pre-step 驱动）
│   ├── core/
│   │   ├── state.js             # state.json 唯一读写入口、公开视图脱敏
│   │   ├── styles.js            # 固定风格 CRUD、激活与生成前 applyStyle
│   │   ├── workflows.js         # 本地自定义 API 工作流 CRUD
│   │   ├── paths.js             # 输出目录/文件名/路径穿越校验
│   │   └── util.js              # 零业务依赖小工具
│   ├── providers/
│   │   ├── index.js             # generateMedia 编排：风格 → 后端解析 → 适配器
│   │   ├── comfyui.js           # 本地 ComfyUI 状态/发现/通用文生图/自定义工作流
│   │   ├── cloud.js             # 云端平台 CRUD + openai-images / async-task 适配与报错脱敏
│   │   └── shared.js            # HTTP 超时、模板替换、下载落盘
│   └── tools/
│       ├── media.js             # media_generate / media_config / media_workflow（全局、纯媒体）
│       ├── style.js             # media_style（全局、纯媒体）
│       ├── novel.js             # media_novel（仅写作工作室 Agent 作用域）
│       ├── novel-shared.js      # 只读桥与插件扩展数据目录助手
│       ├── screenplay.js        # media_screenplay + parseScript（仅写作工作室 Agent 作用域）
│       └── shared.js            # 工具输出文本渲染
├── skills/
│   ├── media-studio/SKILL.md    # 纯媒体技能（不出现小说/书库/分镜等字样）
│   └── novel-screenplay/SKILL.md # 按需分镜技能（只在通过双闸门的 Agent scope 可见）
├── client/                      # （规划）侧栏 UI 源码与构建脚本；产物严禁手改
└── test/
    ├── run-tests.mjs            # 递归发现并执行所有 *-test.mjs
    ├── bridge-client-test.mjs   # 跨插件只读桥与会话双闸门
    ├── media-engine-test.mjs    # 状态/风格/路径/本地与云端媒体引擎
    ├── media-tools-test.mjs     # 四个纯媒体工具契约与安全
    ├── novel-integration-test.mjs # Agent 级双闸门挂载、书库只读与配图归档
    └── screenplay-test.mjs      # 分镜解析、剧本 CRUD 与逐镜视频
```

## 2. 跨插件只读桥契约（`dsh-novel-writer.bridge.v1`）

本插件不直接读取或猜测 `dsh-novel-writer` 的内部磁盘实现，而是通过进程内只读 Symbol 契约被动消费其能力：

- **Symbol Key**：`Symbol.for("dsh-novel-writer.bridge.v1")`
- **期望结构**（冻结对象，全程只读）：
  - `bridgeVersion: 1`
  - `pluginVersion: string`
  - `getLibraryRoot(config?) -> string`
  - `listBooks(root?) -> Promise<Array<object>>`
  - `listChapters(book, root?) -> Promise<Array<object>>`
  - `resolveBookDir(book, root?) -> string`
  - `resolvePluginDataDir(namespace, book?, root?) -> string`
  - `readChapter(book, chapter, root?) -> Promise<object>`
  - `readSettings(book, root?) -> Promise<object>`

当 `dsh-novel-writer` 未安装或 `bridgeVersion !== 1` 时，`lib/bridge-client.js` 自动返回 `null`，本插件平滑运行于纯净媒体模式，不报错、不崩溃。

小说联动工具写入的内容只能落在只读桥为本插件分配的扩展数据目录（`resolvePluginDataDir("media-studio", book)`）内；`lib/tools/novel-shared.js` 会再次校验它位于书库根和命名空间根之内，绝不写入内核核心存储目录。

## 3. 会话级双闸门（保护本地小模型零污染）

1. **本插件自身开关**：若安装了 `dsh-plugin-picker`（`Symbol.for("dsh-plugin-picker.gate.v1")`），固定风格系统提示段先过 `pickerAllowsPlugin(MEDIA_PLUGIN_IDS, assembleContext)`；失败或回调整体契约异常时 fail-closed。
2. **小说联动双闸门**：`lib/session-gates.js` 的 `novelBridgeAllowed({ agent }, config)` 仅在以下条件全部满足时放行：
   - 本插件自身开关允许（picker 未安装时视为允许）；
   - 进程内存在合法的 `dsh-novel-writer.bridge.v1`；
   - 用户配置未显式关闭小说联动（`novelBridgeEnabled: false`，兼容 `novelBridge: false`，默认允许自动协商）；
   - 若安装了 `dsh-plugin-picker`，**当前会话必须同时勾选了 `dsh-novel-writer`**。

`media_novel` 与 `media_screenplay` 从不注册到全局工具表：`lib/novel-session-tools.js` 在 `agent/created`、`agent/pre-step`、`tools/change` 时按 Agent 检查双闸门，通过时才把工具注册进该 Agent 的 `agent.ctx.tools`；关闭后立刻卸载。因此纯画图会话的全局工具表只有 4 个 `media_*` 媒体工具，模型工具 schema 里不会出现任何小说字样。

技能同理：`lib/skills.js` 注册的唯一 provider 名称是 `media-studio`。带 scope 的查询先检查本插件自身开关：关闭时 provider 不返回任何技能；`media-studio` 技能始终是纯媒体内容，`novel-screenplay` 只有在该 Agent 通过小说双闸门时才出现。`get()` 也会再次校验，双闸门切换时 `invalidateSkills()` 清空技能目录缓存，下一次模型步骤即更新。

## 4. 工具与技能接口

| 名称 | 可见范围 | 说明 |
| --- | --- | --- |
| `media_generate` | 纯媒体（picker 本插件开启时） | 本地 ComfyUI 或云端生成图片/视频；自动套用激活的固定风格；输出限制在当前工作区内。 |
| `media_style` | 纯媒体 | 固定风格 `list/add/update/delete/use`。 |
| `media_config` | 纯媒体 | 本地状态/发现/保存，云端平台 CRUD、模型切换/刷新、默认后端。 |
| `media_workflow` | 纯媒体 | 本地自定义 API 工作流 `list/add/remove`（不内置工作流）。 |
| `media_novel` | 小说双闸门通过后的 Agent | `books` / `chapters` / `chapter` / `settings` / `illustrate`；书库与设定只读，配图归档到插件扩展目录。 |
| `media_screenplay` | 小说双闸门通过后的 Agent | `guide` / `list` / `read` / `save` / `delete` / `shots` / `render`；剧本与逐镜视频写入插件扩展目录。 |
| skill `media-studio` | 全局技能目录（picker 本插件开关控制） | 纯绘图/视频/风格/工作流使用说明，不含小说字样。 |
| skill `novel-screenplay` | 小说双闸门通过后的 Agent | 按需加载的镜头剧本格式与逐镜视频工作流。 |

小说联动数据布局（都相对 `bridge.resolvePluginDataDir("media-studio", book)`）：

- `illustrations/<chapter>/` 或 `illustrations/`：按章/按书归档的配图；`illustrate` 可选 `name` 重命名首张图。
- `screenplays/<name>.md`：剧本；`save` 用 `parseScript` 校验时间戳、重叠与时长。
- `screenplay-videos/<name>/shotNN.*`：逐镜生成的视频。

## 5. 状态、密钥与路径安全

- 状态文件：`~/.dsh/dsh-media-studio/state.json`，可用环境变量 `DSH_MEDIA_STUDIO_STATE` 或 apply 配置 `statePath` 覆盖。
- API Key 只保存在本机状态文件；`publicState()`/`providerPublic()` 只暴露 `hasApiKey`，云端请求报错前会脱敏 Key 与自定义 Header 值，绝不打印到日志或错误信息。
- 纯媒体输出：`outputDir` 相对会话工作区解析，必须落在会话工作区内；文件名/前缀拒绝路径分隔符与 `..`。
- 小说归档输出：只允许使用只读桥的插件扩展目录，并再次做目录包含校验；章节/剧本名同样拒绝路径穿越。
- 测试全部使用 `try/finally` 还原环境变量、全局 gate/bridge、HTTP 服务与临时目录，绝不读写真实 `~/.dsh/`。
