# ARCHITECTURE.md — 架构与跨插件契约

## 1. 模块目录规划（物理分工）

```text
dsh-media-studio/
├── AGENTS.md                  # 人类与多 AI 助手共读的协作宪法
├── ARCHITECTURE.md            # 本文件：模块边界与跨插件契约
├── package.json               # 插件清单（ESM, Node >= 22.13）
├── lib/
│   ├── index.js               # DSH 插件入口（工具、提示词与面板注册）
│   ├── bridge-client.js       # 对接 dsh-novel-writer.bridge.v1 与会话级双闸门
│   ├── core/                  # （规划）状态读写、密钥脱敏、安全路径校验
│   ├── providers/             # （规划）本地 ComfyUI 与云端生图/生视频适配器
│   └── tools/                 # （规划）media / style / screenplay 工具实现
├── client/                    # （规划）侧栏 Web UI 模块化源码与构建脚本
├── skills/                    # （规划）独立媒体技能与按需激活的分镜技能
└── test/
    ├── run-tests.mjs          # 递归发现并执行所有 *-test.mjs
    └── bridge-client-test.mjs # 跨插件只读桥与会话双闸门回归测试
```

## 2. 跨插件只读桥契约（`dsh-novel-writer.bridge.v1`）

本插件不直接读取或猜测 `dsh-novel-writer` 的内部磁盘实现，而是通过进程内只读 Symbol 契约被动消费其能力：

- **Symbol Key**：`Symbol.for("dsh-novel-writer.bridge.v1")`
- **期望结构**（冻结对象，全程只读）：
  - `bridgeVersion: 1`
  - `pluginVersion: string`
  - `getLibraryRoot(config?) -> string`
  - `listBooks(root?) -> Array<object>`
  - `listChapters(book, root?) -> Array<object>`
  - `resolveBookDir(book, root?) -> string`
  - `resolvePluginDataDir(namespace, book?, root?) -> string`
  - `readChapter(book, chapter, root?) -> object`
  - `readSettings(book, root?) -> object`

当 `dsh-novel-writer` 未安装或 `bridgeVersion !== 1` 时，`lib/bridge-client.js` 自动返回 `null`，本插件平滑运行于纯净媒体模式，不报错、不崩溃。

## 3. 会话级双闸门（保护本地小模型零污染）

为了避免用户只想纯画图时被小说技能/上下文分散本地小模型注意力，本插件同时遵循：

1. **自身开关**：若安装了 `dsh-plugin-picker`（`Symbol.for("dsh-plugin-picker.gate.v1")`），本插件自身的系统提示词先过 `pickerAllowsPlugin(["dsh-media-studio", "media-studio"], assembleContext)`；
2. **小说联动双闸门**：`canUseNovelBridge(assembleContext, options)` 仅在同时满足以下条件时返回 `true`：
   - 进程内存在合法的 `dsh-novel-writer.bridge.v1`；
   - 本插件用户配置未显式关闭 `novelBridge`（默认允许自动协商）；
   - 若安装了 `dsh-plugin-picker`，**当前会话必须同时勾选了 `dsh-novel-writer`**（未勾选则立刻关闭小说联动，退回 100% 纯净画图模式）。
