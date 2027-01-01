import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { defaultState, loadState, providerPublic, publicState, saveState } from "../lib/core/state.js";
import { applyStyle, listStyles, styleAdd, styleRemove, styleUpdate } from "../lib/core/styles.js";
import { workflowAdd, workflowList, workflowRemove } from "../lib/core/workflows.js";
import { resolveSafeOutputDir, sanitizeSegment } from "../lib/core/paths.js";
import { providerAdd, providerRefreshModels, providerRemove, providerSelectModel, providerUpdate } from "../lib/providers/cloud.js";
import { generateMedia, localRefresh, localStatus, localUpdate } from "../lib/providers/index.js";

const PREV_STATE_ENV = process.env.DSH_MEDIA_STUDIO_STATE;
const SECRET_IMAGE = "sk-image-secret-123456";
const SECRET_VIDEO = "sk-video-secret-abcdef";
let base = "";
let server = null;
let dir = null;
let lastComfyPrompt = null;

const readBody = async (req) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
};
const sendJson = (res, status, value) => {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(value));
};

async function handle(req, res) {
  const url = new URL(req.url, "http://localhost");
  const route = url.pathname;
  const body = await readBody(req);
  if (route === "/comfy/system_stats") return sendJson(res, 200, { system: { comfyui_version: "test" }, devices: [] });
  if (route.startsWith("/comfy/object_info/")) {
    const node = route.slice("/comfy/object_info/".length);
    const required = {
      CheckpointLoaderSimple: { ckpt_name: [["m1", "m2"]] },
      UNETLoader: { unet_name: [["u1"]] },
      CLIPLoader: { clip_name: [["clip"]], type: [["sd"]] },
      VAELoader: { vae_name: [["vae"]] },
      LoraLoader: { lora_name: [["lora"]] }
    }[node] || {};
    return sendJson(res, 200, { [node]: { input: { required } } });
  }
  if (route === "/comfy/prompt") {
    lastComfyPrompt = JSON.parse(body || "{}");
    return sendJson(res, 200, { prompt_id: "p1" });
  }
  if (route === "/comfy/history/p1") {
    return sendJson(res, 200, { p1: { status: { status_str: "success" }, outputs: { "8": { images: [{ filename: "local.png", subfolder: "", type: "output" }] } } } });
  }
  if (route === "/comfy/view") {
    res.writeHead(200, { "content-type": "image/png" });
    return res.end(Buffer.from("LOCALPNG"));
  }
  if (route === "/v1/images/generations" && req.method === "POST") {
    const payload = JSON.parse(body || "{}");
    if (req.headers.authorization !== "Bearer " + SECRET_IMAGE) return sendJson(res, 401, { error: "bad auth" });
    if (!String(payload.prompt || "").includes("fixed_style")) return sendJson(res, 400, { error: "fixed style missing" });
    if (!payload.model) return sendJson(res, 400, { error: "model missing" });
    return sendJson(res, 200, { data: [{ url: base + "/file.png" }], echoedSize: payload.size });
  }
  if (route === "/v1/images/fail" && req.method === "POST") {
    return sendJson(res, 400, { error: "provider echoed " + SECRET_IMAGE });
  }
  if (route === "/v1/models") return sendJson(res, 200, { data: [{ id: "m1" }, { id: "m2" }] });
  if (route === "/v1/generate" && req.method === "POST") {
    const payload = JSON.parse(body || "{}");
    if (payload.model !== "vid-model") return sendJson(res, 400, { error: "wrong model " + payload.model });
    if (!String(payload.prompt || "").includes("fixed_style")) return sendJson(res, 400, { error: "style missing" });
    return sendJson(res, 200, { data: { task_id: "task-1" } });
  }
  if (route === "/v1/tasks/task-1") return sendJson(res, 200, { data: { status: "succeeded", video_url: base + "/file.mp4" } });
  if (route === "/file.png") {
    res.writeHead(200, { "content-type": "image/png" });
    return res.end(Buffer.from("PNGDATA"));
  }
  if (route === "/file.mp4") {
    res.writeHead(200, { "content-type": "video/mp4" });
    return res.end(Buffer.from("MP4DATA"));
  }
  return sendJson(res, 404, { error: "not found " + route });
}

try {
  dir = realpathSync.native(mkdtempSync(path.join(tmpdir(), "dsh-media-engine-")));
  const statePath = path.join(dir, "state.json");
  process.env.DSH_MEDIA_STUDIO_STATE = statePath;
  server = http.createServer((req, res) => { handle(req, res).catch((error) => sendJson(res, 500, { error: String(error?.message ?? error) })); });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;

  // 状态与固定风格
  assert.equal(defaultState().version, 1);
  const mainStyle = styleAdd(statePath, { name: "固定画风", prompt: "fixed_style, soft light, {{prompt}}", negative: "lowres", activate: true });
  assert.ok(mainStyle.id);
  const tempStyle = styleAdd(statePath, { name: "临时风格", prompt: "temp_style" });
  styleUpdate(statePath, tempStyle.id, { name: "临时风格-改" });
  assert.equal(listStyles(loadState(statePath)).styles.find((style) => style.id === tempStyle.id).name, "临时风格-改");
  styleRemove(statePath, tempStyle.id);
  const listed = listStyles(loadState(statePath));
  assert.equal(listed.activeStyleId, mainStyle.id);
  assert.equal(listed.styles.length, 1);
  const applied = applyStyle(loadState(statePath), { prompt: "a cat", negative: "blurry" });
  assert.equal(applied.prompt, "fixed_style, soft light, a cat");
  assert.equal(applied.negative, "lowres, blurry");
  const skipped = applyStyle(loadState(statePath), { prompt: "a cat", negative: "blurry", styleId: "none" });
  assert.equal(skipped.prompt, "a cat");
  assert.equal(skipped.style, null);
  assert.throws(() => applyStyle(loadState(statePath), { prompt: "x", styleId: "missing" }));

  // 工作流 CRUD 与 graph 校验
  const workflow = workflowAdd(statePath, { name: "wf image", kind: "image", graph: { "1": { class_type: "X", inputs: { t: "{{prompt}}", w: "{{width}}", p: "{{filenamePrefix}}" } } } });
  assert.equal(workflowList(loadState(statePath)).length, 1);
  assert.throws(() => workflowAdd(statePath, { name: "bad", graph: [] }));
  const tempWorkflow = workflowAdd(statePath, { name: "temp", graph: { "1": {} } });
  workflowRemove(statePath, tempWorkflow.id);
  assert.equal(workflowList(loadState(statePath)).length, 1);

  // 路径与文件名边界
  assert.throws(() => resolveSafeOutputDir("../../escape", dir, "media-output"));
  const safeDir = resolveSafeOutputDir("sub/dir", dir, "media-output");
  assert.ok(safeDir.startsWith(dir + path.sep));
  assert.throws(() => sanitizeSegment("../evil", "name"));
  assert.equal(sanitizeSegment("第1章：雨夜", "chapter"), "第1章：雨夜");

  // 本地 ComfyUI：状态、发现、通用文生图
  localUpdate(statePath, { baseUrl: base + "/comfy" });
  const localStatusResult = await localStatus(loadState(statePath));
  assert.equal(localStatusResult.online, true);
  const refreshed = await localRefresh(statePath);
  assert.deepEqual(refreshed.available.checkpoints, ["m1", "m2"]);
  localUpdate(statePath, { model: "m1", modelKind: "checkpoint", params: { steps: 12, cfg: 5, sampler: "euler", scheduler: "normal", width: 512, height: 512 } });
  const outDir = path.join(dir, "out");
  const localImage = await generateMedia(statePath, { kind: "image", provider: "local", prompt: "a cat", negative: "blurry", outputDir: outDir, outputRoot: dir, cwd: dir, filenamePrefix: "cat" });
  assert.equal(localImage.backend, "local");
  assert.equal(localImage.provider, "local");
  assert.equal(localImage.style.name, "固定画风");
  assert.ok(localImage.files[0].endsWith("cat.png"));
  assert.equal(readFileSync(localImage.files[0], "utf8"), "LOCALPNG");
  assert.match(lastComfyPrompt.prompt["3"].inputs.text, /fixed_style/);

  // 本地自定义工作流：占位符替换
  const customImage = await generateMedia(statePath, { kind: "image", workflowId: workflow.id, prompt: "a dog", width: 640, outputDir: outDir, outputRoot: dir, cwd: dir, filenamePrefix: "dog" });
  assert.equal(customImage.workflow, "wf image");
  assert.match(lastComfyPrompt.prompt["1"].inputs.t, /fixed_style/);
  assert.equal(lastComfyPrompt.prompt["1"].inputs.w, 640);
  assert.equal(lastComfyPrompt.prompt["1"].inputs.p, "dog");
  assert.equal(readFileSync(customImage.files[0], "utf8"), "LOCALPNG");

  // 路径穿越在生成前即被拦截
  await assert.rejects(() => generateMedia(statePath, { prompt: "x", provider: "local", outputDir: path.join(dir, "..", "escape"), outputRoot: dir, cwd: dir }), /outputDir/);
  await assert.rejects(() => generateMedia(statePath, { prompt: "x", provider: "local", outputDir: outDir, outputRoot: dir, cwd: dir, filenamePrefix: "../evil" }), /filenamePrefix/);

  // 云端平台：鉴权脱敏、模型刷新、模型切换与图片生成
  const HEADER_SECRET = "sk-header-secret-abcdef";
  const imageProvider = providerAdd(statePath, { name: "cloud image", kind: "image", protocol: "openai-images", baseUrl: base + "/v1", apiKey: SECRET_IMAGE, model: "m1", extra: { headers: { "X-Trace-Key": HEADER_SECRET } } });
  assert.equal(imageProvider.hasApiKey, true);
  assert.equal(imageProvider.apiKey, undefined);
  assert.ok(!JSON.stringify(publicState(loadState(statePath))).includes(SECRET_IMAGE));
  assert.ok(!JSON.stringify(publicState(loadState(statePath))).includes(HEADER_SECRET));
  const publicProvider = providerPublic(loadState(statePath).providers.find((item) => item.id === imageProvider.id));
  assert.equal(publicProvider.extra.headers["X-Trace-Key"], "***");
  const refreshedModels = await providerRefreshModels(statePath, imageProvider.id);
  assert.deepEqual(refreshedModels.models, ["m1", "m2"]);
  providerSelectModel(statePath, imageProvider.id, "m2");
  const selected = providerPublic(loadState(statePath).providers.find((item) => item.id === imageProvider.id));
  assert.equal(selected.model, "m2");
  assert.equal(providerUpdate(statePath, imageProvider.id, { apiKey: "" }).hasApiKey, true);
  assert.equal(providerUpdate(statePath, imageProvider.id, { clearApiKey: true }).hasApiKey, false);
  assert.equal(providerUpdate(statePath, imageProvider.id, { apiKey: SECRET_IMAGE }).hasApiKey, true);
  const cloudImage = await generateMedia(statePath, { kind: "image", provider: imageProvider.id, prompt: "a cat", outputDir: outDir, outputRoot: dir, cwd: dir, filenamePrefix: "cloudcat" });
  assert.equal(cloudImage.backend, "cloud");
  assert.equal(cloudImage.model, "m2");
  assert.equal(cloudImage.style.name, "固定画风");
  assert.ok(cloudImage.files[0].endsWith("cloudcat.png"));
  assert.equal(readFileSync(cloudImage.files[0], "utf8"), "PNGDATA");

  // 云端错误回显：不得泄露 API Key
  const failingProvider = providerAdd(statePath, { name: "fail image", kind: "image", protocol: "openai-images", baseUrl: base + "/v1", apiKey: SECRET_IMAGE, model: "m1", extra: { endpoint: "/images/fail" } });
  let failure = null;
  try { await generateMedia(statePath, { kind: "image", provider: failingProvider.id, prompt: "a cat", outputDir: outDir, outputRoot: dir, cwd: dir }); } catch (error) { failure = error; }
  assert.ok(failure);
  assert.ok(!failure.message.includes(SECRET_IMAGE));
  providerRemove(statePath, failingProvider.id);

  // 云端 async-task 视频
  const videoProvider = providerAdd(statePath, { name: "cloud video", kind: "video", protocol: "async-task", baseUrl: base, apiKey: SECRET_VIDEO, model: "vid-model", extra: { submitUrl: "/v1/generate", submitBody: { model: "{{model}}", prompt: "{{prompt}}", duration: "{{duration}}" }, taskIdPath: "data.task_id", pollUrl: "/v1/tasks/{{taskId}}", statusPath: "data.status", successValues: ["succeeded"], resultPath: "data.video_url", pollIntervalMs: 1000 } });
  const cloudVideo = await generateMedia(statePath, { kind: "video", provider: videoProvider.id, prompt: "a running horse", duration: 5, outputDir: outDir, outputRoot: dir, cwd: dir, filenamePrefix: "horse" });
  assert.equal(cloudVideo.backend, "cloud");
  assert.ok(cloudVideo.files[0].endsWith("horse.mp4"));
  assert.equal(readFileSync(cloudVideo.files[0], "utf8"), "MP4DATA");

  // 保存后的状态可以重新读回，且公开视图始终不含 Key
  const saved = saveState(statePath, loadState(statePath));
  assert.equal(saved.version, 1);
  assert.ok(!JSON.stringify(publicState(loadState(statePath))).includes(SECRET_VIDEO));
  console.log("media engine tests passed");
} finally {
  if (PREV_STATE_ENV === undefined) delete process.env.DSH_MEDIA_STUDIO_STATE;
  else process.env.DSH_MEDIA_STUDIO_STATE = PREV_STATE_ENV;
  if (server) {
    await new Promise((resolve) => { server.close(resolve); server.closeAllConnections?.(); });
  }
  if (dir) rmSync(dir, { recursive: true, force: true });
}
