import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createMediaToolDefinitions } from "../lib/tools/media.js";
import { createStyleToolDefinition } from "../lib/tools/style.js";
import { localUpdate } from "../lib/providers/index.js";

const PREV_STATE_ENV = process.env.DSH_MEDIA_STUDIO_STATE;
let tempDir = null;
try {
  tempDir = realpathSync.native(mkdtempSync(path.join(tmpdir(), "dsh-media-tools-")));
  const statePath = path.join(tempDir, "state.json");
  process.env.DSH_MEDIA_STUDIO_STATE = statePath;
  const mediaDefs = createMediaToolDefinitions(statePath);
  const styleDef = createStyleToolDefinition(statePath);
  const allDefs = [...mediaDefs, styleDef];
  assert.deepEqual(mediaDefs.map((definition) => definition.name).sort(), ["media_config", "media_generate", "media_workflow"]);
  assert.equal(styleDef.name, "media_style");
  assert.equal(allDefs.length, 4);

  // 纯媒体工具的定义、参数与说明里不得混入任何小说联动词汇（不依赖系统提示的硬检查）。
  const pureSurface = JSON.stringify(allDefs.map((definition) => ({
    name: definition.name, description: definition.description, properties: definition.parameters?.properties, required: definition.parameters?.required
  })));
  assert.equal(/小说|书库|章节|分镜|剧本|写作|novel|bridge/i.test(pureSurface), false);

  const styleTool = styleDef;
  const add = await styleTool.execute({ action: "add", name: "固定风格", prompt: "style_prefix, {{prompt}}", negative: "bad", activate: true });
  assert.ok(add.id);
  const list1 = await styleTool.execute({ action: "list" });
  assert.equal(list1.activeStyleId, add.id);
  assert.equal(list1.styles.length, 1);
  assert.ok(list1.usage.includes("media_generate"));
  await styleTool.execute({ action: "use", id: "none" });
  assert.equal((await styleTool.execute({ action: "list" })).activeStyleId, "");
  await styleTool.execute({ action: "use", id: add.id });
  assert.equal((await styleTool.execute({ action: "list" })).activeStyleId, add.id);
  await styleTool.execute({ action: "update", id: add.id, name: "固定风格-改" });
  assert.equal((await styleTool.execute({ action: "list" })).styles[0].name, "固定风格-改");
  await styleTool.execute({ action: "delete", id: add.id });
  assert.equal((await styleTool.execute({ action: "list" })).styles.length, 0);

  const workflowTool = mediaDefs.find((definition) => definition.name === "media_workflow");
  const workflow = await workflowTool.execute({ action: "add", name: "test workflow", kind: "video", graph: { "1": { class_type: "X", inputs: {} } } });
  assert.ok(workflow.id);
  assert.equal((await workflowTool.execute({ action: "list" })).workflows[0].nodeCount, 1);
  await workflowTool.execute({ action: "remove", id: workflow.id });
  assert.equal((await workflowTool.execute({ action: "list" })).workflows.length, 0);

  const configTool = mediaDefs.find((definition) => definition.name === "media_config");
  // 将本地地址指向不可达的短端口，state 动作不必真的连上 ComfyUI。
  localUpdate(statePath, { baseUrl: "http://127.0.0.1:9" });
  const secret = "sk-tool-secret-do-not-print";
  const added = await configTool.execute({ action: "provider_add", name: "工具测试平台", kind: "image", protocol: "openai-images", baseUrl: "https://example.invalid/v1", apiKey: secret, model: "m1" });
  assert.equal(added.hasApiKey, true);
  assert.equal(added.apiKey, undefined);
  assert.ok(!JSON.stringify(added).includes(secret));
  const kept = await configTool.execute({ action: "provider_update", id: added.id, patch: { apiKey: "" } });
  assert.equal(kept.hasApiKey, true);
  const cleared = await configTool.execute({ action: "provider_update", id: added.id, patch: { clearApiKey: true } });
  assert.equal(cleared.hasApiKey, false);
  await configTool.execute({ action: "provider_update", id: added.id, patch: { apiKey: secret } });
  const stateResult = await configTool.execute({ action: "state" });
  assert.equal(stateResult.state.providers[0].hasApiKey, true);
  assert.ok(!JSON.stringify(stateResult).includes(secret));

  const generateTool = mediaDefs.find((definition) => definition.name === "media_generate");
  const exec = { agent: { session: { header: { cwd: tempDir } } } };
  await assert.rejects(() => generateTool.execute({ prompt: "x", outputDir: "../../escape" }, exec), /outputDir/);
  await assert.rejects(() => generateTool.execute({ prompt: "x", outputDir: path.join(tempDir, "..", "escape") }, exec), /outputDir/);
  assert.equal(typeof generateTool.output.render, "function");
  const rendered = generateTool.output.render({}, { kind: "image", backend: "local", seed: 1, style: null, files: ["/tmp/a.png"], outputDir: "/tmp" });
  assert.ok(rendered[0].text.includes("/tmp/a.png"));
  console.log("media tools tests passed");
} finally {
  if (PREV_STATE_ENV === undefined) delete process.env.DSH_MEDIA_STUDIO_STATE;
  else process.env.DSH_MEDIA_STUDIO_STATE = PREV_STATE_ENV;
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
}
