/**
 * lib/core/workflows.js —— 本地 ComfyUI 自定义 API 工作流（不内置任何工作流）。
 */
import { loadState, normalizeState, withState } from "./state.js";
import { uid } from "./util.js";

const clean = (v) => (typeof v === "string" ? v.trim() : "");

export function workflowList(state) {
  return normalizeState(state).workflows.map((w) => ({
    id: w.id,
    name: w.name,
    kind: w.kind,
    note: w.note,
    nodeCount: Object.keys(w.graph || {}).length
  }));
}

export function workflowAdd(statePath, input = {}) {
  let graph = input.graph;
  if (typeof graph === "string") {
    try { graph = JSON.parse(graph); } catch { throw new Error("工作流 graph 不是合法 JSON"); }
  }
  if (!graph || typeof graph !== "object" || Array.isArray(graph)) {
    throw new Error("graph 必须是 API 格式的节点对象");
  }
  let id = "";
  withState(statePath, (s) => {
    const item = {
      id: uid("workflow"),
      name: clean(input.name) || "未命名工作流",
      kind: input.kind === "video" ? "video" : "image",
      graph,
      note: String(input.note ?? "")
    };
    s.workflows.push(item);
    id = item.id;
  });
  return loadState(statePath).workflows.find((w) => w.id === id);
}

export function workflowRemove(statePath, id) {
  withState(statePath, (s) => { s.workflows = s.workflows.filter((w) => w.id !== id); });
  return { removed: id };
}
