/**
 * lib/novel-session-tools.js —— 按 Agent 动态挂载/卸载小说联动工具的生命周期协调器。
 *
 * 关键点：
 * - media_novel / media_screenplay 从不注册到全局工具表；只有双闸门通过的 Agent 才在
 *   自己的 agent.ctx.tools 里看到它们，所以纯画图会话的工具 schema 里 0 小说字样。
 * - picker 保存勾选后会通过 tools.restrict() 触发 tools/change；这里据此同步，无需用户
 *   重启会话。没有 tools/change 时，agent/pre-step 还会兜底同步。
 */
import { mediaPluginAllowed, novelBridgeAllowed } from "./session-gates.js";
import { createNovelToolDefinitions } from "./tools/novel.js";
import { createScreenplayToolDefinition } from "./tools/screenplay.js";

export function installNovelSessionTools(ctx, { statePath, config = {}, invalidateSkills } = {}) {
  const toolDisposers = new Map();
  const skillSignature = new WeakMap();
  let disposed = false;
  let queued = false;

  function agentsList() {
    try {
      const service = typeof ctx.get === "function" ? ctx.get("agents") : undefined;
      const list = service && typeof service.list === "function" ? service.list() : [];
      return Array.isArray(list) ? list : [];
    } catch {
      return [];
    }
  }

  function allowedFor(agent) {
    try { return novelBridgeAllowed({ agent }, config); } catch { return false; }
  }

  function releaseAgent(agent) {
    const disposers = toolDisposers.get(agent);
    if (!disposers) return;
    toolDisposers.delete(agent);
    for (const dispose of [...disposers].reverse()) {
      try { dispose(); } catch { /* Agent 作用域可能已经回收 */ }
    }
  }

  function registerFor(agent) {
    let tools;
    try { tools = agent?.ctx?.tools; } catch { return false; }
    if (!tools || typeof tools.register !== "function") return false;
    const definitions = [
      ...createNovelToolDefinitions({ agent, statePath, config }),
      createScreenplayToolDefinition({ agent, statePath, config })
    ];
    const disposers = [];
    try {
      for (const definition of definitions) {
        const dispose = tools.register(definition);
        if (typeof dispose === "function") disposers.push(dispose);
      }
    } catch {
      for (const dispose of disposers.reverse()) { try { dispose(); } catch { /* ignore */ } }
      return false;
    }
    toolDisposers.set(agent, disposers);
    return true;
  }

  function syncAgent(agent) {
    if (disposed || !agent) return;
    try {
      const allowed = allowedFor(agent);
      let mediaAllowed = false;
      try { mediaAllowed = mediaPluginAllowed({ agent }); } catch { mediaAllowed = false; }
      const hadTools = toolDisposers.has(agent);
      if (allowed && !hadTools) registerFor(agent);
      else if (!allowed && hadTools) releaseAgent(agent);
      // 技能目录只看两种可见性：本插件是否开启、分镜技能是否通过双闸门。
      const signature = (mediaAllowed ? "1" : "0") + ":" + (allowed ? "1" : "0");
      const previous = skillSignature.get(agent);
      if (previous !== undefined && previous !== signature) {
        try { invalidateSkills?.(); } catch { /* skill registry optional */ }
      }
      skillSignature.set(agent, signature);
    } catch { /* 单个 Agent 异常不能影响其他会话 */ }
  }

  function syncAll() {
    for (const agent of agentsList()) syncAgent(agent);
  }

  function scheduleSyncAll() {
    if (disposed || queued) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      if (!disposed) syncAll();
    });
  }

  function cleanup() {
    if (disposed) return;
    disposed = true;
    for (const agent of [...toolDisposers.keys()]) releaseAgent(agent);
  }

  if (typeof ctx.on === "function") {
    ctx.on("agent/created", ({ agent } = {}) => { syncAgent(agent); });
    ctx.on("agent/disposed", ({ agent } = {}) => {
      if (!agent) return;
      releaseAgent(agent);
      skillSignature.delete(agent);
    });
    ctx.on("agent/pre-step", (payload, next) => {
      syncAgent(payload?.agent);
      return next();
    }, { global: true, prepend: true });
    ctx.on("tools/change", scheduleSyncAll);
  }

  if (typeof ctx.effect === "function") {
    try { ctx.effect(() => cleanup, "media-studio: novel session tool gating"); } catch { /* ignore */ }
  } else if (typeof ctx.on === "function") {
    try { ctx.on("dispose", cleanup); } catch { /* ignore */ }
  }

  syncAll();
  return { cleanup, syncAgent, syncAll };
}
