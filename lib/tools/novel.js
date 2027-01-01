/**
 * lib/tools/novel.js —— 写作工作室联动的 media_novel 工具。
 *
 * 仅在当前 Agent 同时启用写作助手与本插件（双闸门通过）时，由 index.js 按 Agent
 * 作用域注册；纯画图会话里不会出现这个工具的任何 schema 或提示词。
 */
import { renameSync } from "node:fs";
import path from "node:path";
import { assertInsideDir, uniqueFilePath } from "../core/paths.js";
import { generateMedia } from "../providers/index.js";
import { pluginBookDir, requireNovelBridge, safePathSegment } from "./novel-shared.js";
import { pretty, renderGenerationSummary } from "./shared.js";

const ACTIONS = ["books", "chapters", "chapter", "settings", "illustrate"];

/** 配图归档：<插件数据目录>/<书名>/illustrations[/<章节>]/。 */
export function illustrationDir(bridge, book, chapter) {
  const bookDir = pluginBookDir(bridge, book);
  let dir = path.join(bookDir, "illustrations");
  if (chapter !== undefined && chapter !== null && String(chapter).trim() !== "") {
    dir = path.join(dir, safePathSegment(chapter, "chapter"));
  }
  return { bookDir, dir: assertInsideDir(bookDir, dir, "配图目录") };
}

export async function runMediaNovel(args = {}, { agent, statePath, config = {}, signal } = {}) {
  const action = String(args?.action || "");
  if (!ACTIONS.includes(action)) throw new Error("不支持的 action：" + action);
  const bridge = requireNovelBridge(agent, config);
  const book = typeof args.book === "string" ? args.book.trim() : "";
  if (action === "books") return { books: await bridge.listBooks() };
  if (!book) throw new Error(`${action} 需要 book`);
  if (action === "chapters") return { book, chapters: await bridge.listChapters(book) };
  if (action === "chapter") {
    if (args.chapter === undefined || args.chapter === null || String(args.chapter).trim() === "") throw new Error("chapter 需要 chapter");
    return bridge.readChapter(book, typeof args.chapter === "number" ? args.chapter : String(args.chapter));
  }
  if (action === "settings") return bridge.readSettings(book);
  const prompt = String(args.prompt ?? "").trim();
  if (!prompt) throw new Error("illustrate 需要 prompt");
  const chapter = args.chapter === undefined || args.chapter === null || String(args.chapter).trim() === "" ? undefined : String(args.chapter);
  const { bookDir, dir } = illustrationDir(bridge, book, chapter);
  const cwd = agent?.session?.header?.cwd ?? process.cwd();
  const result = await generateMedia(statePath, {
    kind: "image",
    prompt,
    negative: args.negative,
    provider: args.provider,
    workflowId: args.workflowId,
    styleId: args.styleId,
    seed: args.seed,
    width: args.width,
    height: args.height,
    steps: args.steps,
    cfg: args.cfg,
    sampler: args.sampler,
    scheduler: args.scheduler,
    image: args.image,
    filenamePrefix: args.filenamePrefix || "插图",
    cwd,
    outputRoot: bookDir,
    outputDir: dir
  }, signal);
  if (args.name && Array.isArray(result.files) && result.files.length > 0) {
    const first = path.resolve(String(result.files[0]));
    assertInsideDir(dir, first, "配图文件");
    const ext = path.extname(first) || ".png";
    const target = uniqueFilePath(dir, safePathSegment(args.name, "name") + ext);
    assertInsideDir(dir, target, "配图文件名");
    renameSync(first, target);
    result.files[0] = target;
    result.renamedTo = target;
  }
  return { ...result, book, ...(chapter ? { chapter } : {}) };
}

export function createNovelToolDefinitions({ agent, statePath, config = {} }) {
  const tool = {
    name: "media_novel",
    description: "写作工作室联动：读取书库书单、章节目录、章节正文与人物设定卡（只读），并可按书/按章给小说生成配图；配图归档到只读桥为本插件分配的扩展数据目录，不修改正文和写作助手的数据。仅在当前会话同时启用写作助手时可用。",
    parameters: {
      type: "object",
      properties: {
        action: { type: "string", enum: ACTIONS },
        book: { type: "string", description: "书名（除 books 外必填）。" },
        chapter: { type: "string", description: "章节标识（chapter 读取正文用）；illustrate 时作为归档子目录。" },
        prompt: { type: "string", description: "illustrate 的配图提示词。" },
        negative: { type: "string" },
        name: { type: "string", description: "illustrate 时把第一张图重命名为该名称（不含扩展名）。" },
        provider: { type: "string", description: "平台 ID 或 local；省略用图片默认后端。" },
        workflowId: { type: "string" },
        styleId: { type: "string", description: "固定风格 ID；省略用当前激活风格，\"none\" 跳过。" },
        seed: { type: "integer" },
        width: { type: "integer" },
        height: { type: "integer" },
        steps: { type: "integer" },
        cfg: { type: "number" },
        sampler: { type: "string" },
        scheduler: { type: "string" },
        image: { type: "string", description: "输入图片路径（图生图/工作流参考图）。" },
        filenamePrefix: { type: "string" }
      },
      required: ["action"],
      additionalProperties: false
    },
    output: {
      schema: { type: "object", additionalProperties: true },
      render: (_args, value) => value && Array.isArray(value.files)
        ? renderGenerationSummary(value)
        : [{ type: "text", text: pretty(value) }]
    },
    async execute(args, exec) {
      const scopeAgent = agent || exec?.agent;
      return runMediaNovel(args, { agent: scopeAgent, statePath, config, signal: exec?.signal });
    }
  };
  return [tool];
}
