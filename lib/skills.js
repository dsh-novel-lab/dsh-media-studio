/**
 * lib/skills.js —— 纯媒体技能（始终可用）与按需分镜技能（仅写作工作室会话）。
 *
 * 分镜技能只通过 ctx.skills 的 scope 查询暴露给当前 Agent；未传 scope 或双闸门
 * 未通过时连候选都不返回，避免在纯画图会话里留下任何分镜提示词。
 */
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { mediaPluginAllowed, novelBridgeAllowed } from "./session-gates.js";

export const MEDIA_SKILL_NAME = "media-studio";
export const SCREENPLAY_SKILL_NAME = "novel-screenplay";

const MEDIA_DESCRIPTION = "通用 AI 绘图与视频：用 media_generate 调本地 ComfyUI 或云端图像/视频 API；用 media_style 管理固定风格提示词，media_config 管理本地/云端模型与平台，media_workflow 管理自定义本地 API 工作流。";
const MEDIA_WHEN = "用户要画图、生成图片或视频、配图、做封面或设定图，或提到 ComfyUI、云端生图/生视频 API、切换绘图模型、固定风格提示词时";
const SCREENPLAY_DESCRIPTION = "写作工作室·剧本写作：把故事写成带 [mm:ss-mm:ss] 时间戳的镜头调度剧本，按时间控制每镜时长，并可逐镜头生成视频。";
const SCREENPLAY_WHEN = "用户要写剧本、分镜、短片/视频脚本、镜头表，或要把小说段落改成带时间戳的视频调度时";

const MEDIA_BODY_URL = new URL("../skills/media-studio/SKILL.md", import.meta.url);
const SCREENPLAY_BODY_URL = new URL("../skills/novel-screenplay/SKILL.md", import.meta.url);
const MEDIA_RESOURCE_BASE = { kind: "directory", path: fileURLToPath(new URL("../skills/media-studio/", import.meta.url)) };
const SCREENPLAY_RESOURCE_BASE = { kind: "directory", path: fileURLToPath(new URL("../skills/novel-screenplay/", import.meta.url)) };
const INVOCATION = { modelInvocable: true, userInvocable: true };

function stripFrontmatter(markdown) {
  const text = String(markdown);
  if (!text.startsWith("---")) return text;
  const end = text.indexOf("\n---", 3);
  return end === -1 ? text : text.slice(end + 4).replace(/^\s*\n/, "");
}

function makeCandidate({ name, description, whenToUse, locator, resourceBase }) {
  return {
    name,
    description,
    whenToUse,
    invocation: INVOCATION,
    source: "custom",
    provider: "media-studio",
    rank: 600,
    resourceBase,
    locator
  };
}

const MEDIA_CANDIDATE = makeCandidate({
  name: MEDIA_SKILL_NAME,
  description: MEDIA_DESCRIPTION,
  whenToUse: MEDIA_WHEN,
  locator: MEDIA_BODY_URL,
  resourceBase: MEDIA_RESOURCE_BASE
});
const SCREENPLAY_CANDIDATE = makeCandidate({
  name: SCREENPLAY_SKILL_NAME,
  description: SCREENPLAY_DESCRIPTION,
  whenToUse: SCREENPLAY_WHEN,
  locator: SCREENPLAY_BODY_URL,
  resourceBase: SCREENPLAY_RESOURCE_BASE
});

async function loadDefinition(candidate) {
  const content = stripFrontmatter(await readFile(candidate.locator, "utf8"));
  const { locator: _locator, rank: _rank, ...summary } = candidate;
  return { ...summary, content };
}

/**
 * 工厂供 ctx.skills.registerProvider 使用。config 用于 novelBridgeEnabled 开关；
 * 每个 Agent 的 visible scope 决定是否能看到 novel-screenplay。
 */
export function createSkillProvider({ config = {} } = {}) {
  return {
    name: "media-studio",
    async list(options = {}) {
      const scope = options?.scope;
      if (scope && !mediaPluginAllowed({ agent: scope })) return [];
      const candidates = [MEDIA_CANDIDATE];
      if (scope && novelBridgeAllowed({ agent: scope }, config)) candidates.push(SCREENPLAY_CANDIDATE);
      return candidates;
    },
    async get(candidate, options = {}) {
      if (!candidate || typeof candidate !== "object") return undefined;
      const scope = options?.scope;
      if (scope && !mediaPluginAllowed({ agent: scope })) return undefined;
      if (candidate.name === MEDIA_SKILL_NAME) return loadDefinition(MEDIA_CANDIDATE);
      if (candidate.name === SCREENPLAY_SKILL_NAME) {
        if (!scope || !novelBridgeAllowed({ agent: scope }, config)) return undefined;
        return loadDefinition(SCREENPLAY_CANDIDATE);
      }
      return undefined;
    }
  };
}
