/**
 * lib/tools/screenplay.js —— media_screenplay：带时间戳的镜头剧本与逐镜视频生成。
 * 剧本与渲染结果全部写入只读桥为本插件分配的扩展数据目录；工具按 Agent 双闸门挂载。
 */
import { mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { assertInsideDir } from "../core/paths.js";
import { generateMedia } from "../providers/index.js";
import { pluginBookDir, requireNovelBridge, safePathSegment } from "./novel-shared.js";
import { pretty, textBlock } from "./shared.js";

const GUIDE = [
  "剧本/分镜格式（每镜必须以时间戳开头，时间即视频时长控制）：",
  "[00:00-00:05] 镜头 1 | 景别: 特写 | 机位: 平视 | 运镜: 缓推 | 人物: 角色A",
  "画面：这一镜具体拍到什么（主体、动作、环境、光线）",
  "台词：角色A：「……」  或 旁白：「……」（可省略）",
  "音效：环境声/配乐/音效（可省略）",
  "视频提示词：给视频生成模型的英文或中文提示词（可省略；省略时由画面等字段拼出）",
  "",
  "规则：",
  "1. 只写镜头调度与视频内容，不写普通小说段落；人物是画面主体。",
  "2. 每镜一行以 [mm:ss-mm:ss] 或 [hh:mm:ss-hh:mm:ss] 开头；相邻镜头时间应首尾相接，从 00:00 开始。",
  "3. 一镜时长建议 2-10 秒（遵循所用视频模型的最小时长/最大时长限制）；总时长与用户要求一致。",
  "4. 字段顺序固定：景别 / 机位 / 运镜 / 人物 写在时间戳同一行，用 | 分隔；画面/台词/音效/视频提示词 各占下一行。",
  "5. 保存与读取用 media_screenplay 工具（save/read/shots/list），保存时工具会校验时间戳与总时长。",
  "6. 逐镜头生成视频用 media_screenplay action=render（需先配置好视频后端；默认逐镜只渲染指定的 shot 或 all:true）。",
  "",
  "示例：",
  "[00:00-00:04] 镜头 1 | 景别: 大远景 | 机位: 俯拍 | 运镜: 缓推 | 人物: 林渊",
  "画面：雨夜霓虹街道，林渊撑伞站在路口，车灯在积水里拉出长影",
  "音效：雨声、远处车流、低沉合成器",
  "视频提示词：cinematic rainy neon street at night, a young man holding an umbrella at a crossroad, slow push-in, shallow depth of field",
  "[00:04-00:08] 镜头 2 | 景别: 特写 | 机位: 平视 | 运镜: 固定 | 人物: 林渊",
  "画面：林渊抬起眼睛看向镜头，雨滴从睫毛滑落",
  "台词：林渊：「这一次，我不会再迟到。」",
  "音效：雨声渐弱，心跳声",
  "视频提示词：close-up of a young man looking up in the rain, raindrops on eyelashes, fixed camera, moody lighting"
].join("\n");

function toSeconds(first, second, third) {
  const a = Number(first);
  const b = Number(second);
  const c = third === undefined ? undefined : Number(third);
  if (!Number.isFinite(a) || !Number.isFinite(b) || (c !== undefined && !Number.isFinite(c))) return NaN;
  if (c === undefined) return b < 60 ? a * 60 + b : NaN;
  return b < 60 && c < 60 ? a * 3600 + b * 60 + c : NaN;
}

function fmtTime(seconds) {
  const total = Math.round(seconds);
  const minutes = Math.floor(total / 60);
  const secondsPart = total % 60;
  return String(minutes).padStart(2, "0") + ":" + String(secondsPart).padStart(2, "0");
}

/** 解析带时间戳的分镜文本，返回 shots/errors/warnings/totalDuration。 */
export function parseScript(content) {
  const lines = String(content ?? "").split(/\r?\n/);
  const shots = [];
  const warnings = [];
  const errors = [];
  let current = null;
  const timestamp = /^\s*\[(\d{1,3}):(\d{2})(?::(\d{2}))?\s*[-–—~至]\s*(\d{1,3}):(\d{2})(?::(\d{2}))?\]\s*(.*)$/;
  for (let lineNumber = 0; lineNumber < lines.length; lineNumber += 1) {
    const raw = lines[lineNumber];
    const match = raw.match(timestamp);
    if (match) {
      const start = toSeconds(match[1], match[2], match[3]);
      const end = toSeconds(match[4], match[5], match[6]);
      current = {
        start,
        end,
        duration: end - start,
        title: (match[7] || "").trim(),
        shotSize: "", camera: "", movement: "", characters: "",
        visual: "", dialogue: "", sfx: "", videoPrompt: "", line: lineNumber + 1
      };
      const parts = current.title.split(/[|｜]/).map((x) => x.trim()).filter(Boolean);
      current.title = parts.shift() || "";
      for (const part of parts) {
        const pair = part.match(/^([^:：]+)[:：]\s*(.*)$/);
        if (!pair) continue;
        const key = pair[1].trim().toLowerCase();
        const value = pair[2].trim();
        if (/景别|shot/.test(key)) current.shotSize = value;
        else if (/机位|angle|camera/.test(key)) current.camera = value;
        else if (/运镜|move|motion/.test(key)) current.movement = value;
        else if (/人物|角色|character|cast/.test(key)) current.characters = value;
        else current.characters = [current.characters, value].filter(Boolean).join("；");
      }
      shots.push(current);
      continue;
    }
    if (!current) continue;
    const text = raw.trim();
    if (!text) continue;
    const field = text.match(/^([^:：]+)[:：]\s*(.*)$/);
    if (field) {
      const key = field[1].trim().toLowerCase();
      const value = field[2].trim();
      if (/画面|visual|scene/.test(key)) current.visual = current.visual ? current.visual + "\n" + value : value;
      else if (/台词|对白|旁白|dialogue/.test(key)) current.dialogue = current.dialogue ? current.dialogue + "\n" + value : value;
      else if (/音效|声音|sfx|audio/.test(key)) current.sfx = current.sfx ? current.sfx + "\n" + value : value;
      else if (/视频提示词|提示词|prompt/.test(key)) current.videoPrompt = current.videoPrompt ? current.videoPrompt + "\n" + value : value;
      else if (/人物|角色|character/.test(key)) current.characters = current.characters ? current.characters + "；" + value : value;
      else current.visual = current.visual ? current.visual + "\n" + text : text;
    } else {
      current.visual = current.visual ? current.visual + "\n" + text : text;
    }
  }
  if (shots.length === 0) errors.push("没有找到任何以 [mm:ss-mm:ss] 开头的镜头行");
  for (let i = 0; i < shots.length; i += 1) {
    const shot = shots[i];
    if (!Number.isFinite(shot.start) || !Number.isFinite(shot.end)) {
      errors.push(`第 ${i + 1} 镜（行 ${shot.line}）时间格式非法`);
    } else {
      if (!(shot.end > shot.start)) errors.push(`第 ${i + 1} 镜（行 ${shot.line}）结束时间必须大于开始时间`);
      if (shot.duration > 60) warnings.push(`第 ${i + 1} 镜时长 ${shot.duration}s 超过 60 秒，请确认视频模型支持`);
      if (i === 0 && shot.start !== 0) warnings.push(`第一镜从 ${fmtTime(shot.start)} 开始，不是 00:00`);
    }
    if (i > 0) {
      const previous = shots[i - 1];
      if (Number.isFinite(shot.start) && Number.isFinite(previous.end)) {
        if (shot.start < previous.end) {
          errors.push(`第 ${i + 1} 镜开始时间 ${fmtTime(shot.start)} 早于上一镜结束 ${fmtTime(previous.end)}（重叠）`);
        } else if (shot.start > previous.end) {
          warnings.push(`第 ${i + 1} 镜与上一镜之间有 ${shot.start - previous.end}s 空档`);
        }
      }
    }
    if (!shot.videoPrompt) {
      shot.videoPrompt = [shot.title, shot.shotSize, shot.camera, shot.movement, shot.characters, shot.visual, shot.dialogue].filter(Boolean).join(", ");
    }
  }
  return {
    shots,
    errors,
    warnings,
    totalDuration: shots.length ? shots[shots.length - 1].end : 0
  };
}

function scriptsDir(bridge, book) {
  const bookDir = pluginBookDir(bridge, book);
  const dir = path.join(bookDir, "screenplays");
  return { bookDir, dir: assertInsideDir(bookDir, dir, "剧本目录") };
}

function scriptFile(bridge, book, name) {
  const { bookDir, dir } = scriptsDir(bridge, book);
  const file = path.join(dir, safePathSegment(name, "name") + ".md");
  return { bookDir, dir, file: assertInsideDir(dir, file, "剧本文件") };
}

async function loadScript(bridge, book, name) {
  const { file } = scriptFile(bridge, book, name);
  let content;
  try { content = await readFile(file, "utf8"); } catch { throw new Error(`找不到剧本：${name}`); }
  return { file, content, parsed: parseScript(content) };
}

async function listScripts(bridge, book) {
  const { dir } = scriptsDir(bridge, book);
  let entries;
  try { entries = await readdir(dir, { withFileTypes: true }); } catch { return []; }
  const out = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".md")) continue;
    const file = assertInsideDir(dir, path.join(dir, entry.name), "剧本文件");
    try {
      const info = await stat(file);
      out.push({ name: entry.name.replace(/\.md$/, ""), file, size: info.size, mtime: info.mtime.toISOString() });
    } catch { /* 文件在枚举期间消失则忽略 */ }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

export async function runMediaScreenplay(args = {}, { agent, statePath, config = {}, signal } = {}) {
  const action = String(args?.action || "");
  const allowed = ["guide", "list", "read", "save", "delete", "shots", "render"];
  if (!allowed.includes(action)) throw new Error("不支持的 action：" + action);
  const bridge = requireNovelBridge(agent, config);
  if (action === "guide") return { guide: GUIDE };
  const book = typeof args.book === "string" ? args.book.trim() : "";
  if (!book) throw new Error("media_screenplay 需要 book");
  if (action === "list") return { book, scripts: await listScripts(bridge, book) };
  const name = typeof args.name === "string" ? args.name.trim() : "";
  if (!name) throw new Error(`${action} 需要 name`);
  if (action === "read" || action === "shots") {
    const loaded = await loadScript(bridge, book, name);
    return action === "read" ? { ...loaded.parsed, file: loaded.file, content: loaded.content } : { ...loaded.parsed, file: loaded.file };
  }
  if (action === "save") {
    const content = String(args.content ?? "");
    if (!content.trim()) throw new Error("content 不能为空");
    const parsed = parseScript(content);
    if (parsed.errors.length) throw new Error("剧本格式错误：" + parsed.errors.join("；"));
    const { dir, file } = scriptFile(bridge, book, name);
    await mkdir(dir, { recursive: true });
    await writeFile(file, content, "utf8");
    return { saved: true, file, shots: parsed.shots.length, totalDuration: parsed.totalDuration, warnings: parsed.warnings };
  }
  if (action === "delete") {
    const { file } = scriptFile(bridge, book, name);
    await rm(file, { force: true });
    return { deleted: true, file };
  }
  const loaded = await loadScript(bridge, book, name);
  if (loaded.parsed.errors.length) throw new Error("剧本格式错误：" + loaded.parsed.errors.join("；"));
  const targets = [];
  if (args.all === true) targets.push(...loaded.parsed.shots.map((shot, index) => ({ ...shot, index: index + 1 })));
  else if (Number.isInteger(args.shot)) {
    const shot = loaded.parsed.shots[args.shot - 1];
    if (!shot) throw new Error(`没有第 ${args.shot} 镜（共 ${loaded.parsed.shots.length} 镜）`);
    targets.push({ ...shot, index: args.shot });
  } else throw new Error("render 需要指定 shot 或 all:true");
  const bookDir = pluginBookDir(bridge, book);
  let outputDir = path.join(bookDir, "screenplay-videos", safePathSegment(name, "name"));
  if (typeof args.outputDir === "string" && args.outputDir.trim() !== "") {
    outputDir = path.resolve(bookDir, args.outputDir.trim());
  }
  outputDir = assertInsideDir(bookDir, outputDir, "分镜视频目录");
  const rendered = [];
  for (const shot of targets) {
    try {
      const result = await generateMedia(statePath, {
        kind: "video",
        prompt: shot.videoPrompt,
        provider: args.provider,
        styleId: args.styleId,
        workflowId: args.workflowId,
        duration: shot.duration,
        cwd: agent?.session?.header?.cwd ?? process.cwd(),
        outputRoot: bookDir,
        outputDir,
        filenamePrefix: `shot${String(shot.index).padStart(2, "0")}`
      }, signal);
      rendered.push({ shot: shot.index, duration: shot.duration, ok: true, files: result.files, backend: result.backend, providerName: result.providerName, model: result.model, style: result.style });
    } catch (error) {
      rendered.push({ shot: shot.index, duration: shot.duration, ok: false, error: String(error?.message ?? error) });
    }
  }
  return { name, rendered, errors: rendered.filter((item) => !item.ok) };
}

export function renderScreenplayOutput(_args, value) {
  if (value && value.rendered) {
    const okCount = value.rendered.filter((item) => item.ok).length;
    const failCount = value.rendered.length - okCount;
    return textBlock([
      `剧本 ${value.name} 渲染完成：${okCount} 镜成功，${failCount} 镜失败`,
      ...value.rendered.flatMap((item) => ["- 第" + item.shot + "镜（" + item.duration + "s）：" + (item.ok ? (item.files || []).join(", ") : "失败：" + item.error)])
    ].join("\n"));
  }
  if (value && Array.isArray(value.shots)) {
    return textBlock((value.file ? "文件：" + value.file + "\n" : "") + `镜头数：${value.shots.length}，总时长：${value.totalDuration}s`
      + (value.errors?.length ? "\n错误：" + value.errors.join("；") : "")
      + (value.warnings?.length ? "\n提示：" + value.warnings.join("；") : "")
      + "\n" + value.shots.map((shot, index) => `#${index + 1} [${shot.start}-${shot.end}s] ${shot.title || ""} | ${shot.shotSize || ""} | ${shot.camera || ""} | ${shot.movement || ""} | ${shot.characters || ""}\n  画面：${shot.visual || ""}\n  台词：${shot.dialogue || ""}\n  视频提示词：${shot.videoPrompt || ""}`).join("\n"));
  }
  return textBlock(pretty(value));
}

export function createScreenplayToolDefinition({ agent, statePath, config = {} }) {
  return {
    name: "media_screenplay",
    description: "剧本写作与逐镜视频：把故事写成带 [mm:ss-mm:ss] 时间戳的镜头调度剧本（镜头=景别/机位/运镜/人物 + 画面/台词/音效/视频提示词），不是普通小说段落。guide 查看格式；list/read/save/shots 管理；render 按时间戳逐镜生成视频（需配置视频后端）。剧本与视频写入只读桥为本插件分配的扩展数据目录。仅在当前会话同时启用写作助手时可用。",
    parameters: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["guide", "list", "read", "save", "delete", "shots", "render"] },
        book: { type: "string", description: "书名（guide 以外必填）。" },
        name: { type: "string", description: "剧本名（不含扩展名）。" },
        content: { type: "string", description: "save 时的剧本文本。" },
        shot: { type: "integer", description: "render：只渲染第 N 镜（1 起）。" },
        all: { type: "boolean", description: "render：渲染全部镜头。" },
        provider: { type: "string" },
        styleId: { type: "string" },
        workflowId: { type: "string" },
        outputDir: { type: "string", description: "render 输出目录（只能位于本书的扩展数据目录内）；省略为 screenplay-videos/<剧本名>/。" }
      },
      required: ["action"],
      additionalProperties: false
    },
    output: { schema: { type: "object", additionalProperties: true }, render: (_args, value) => renderScreenplayOutput(_args, value) },
    async execute(args, exec) {
      const scopeAgent = agent || exec?.agent;
      return runMediaScreenplay(args, { agent: scopeAgent, statePath, config, signal: exec?.signal });
    }
  };
}
