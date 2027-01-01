import assert from "node:assert/strict";
import http from "node:http";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { NOVEL_BRIDGE_KEY, PICKER_GATE_KEY } from "../lib/bridge-client.js";
import { parseScript, runMediaScreenplay, createScreenplayToolDefinition } from "../lib/tools/screenplay.js";
import { providerAdd } from "../lib/providers/cloud.js";

const PREV_STATE_ENV = process.env.DSH_MEDIA_STUDIO_STATE;
const HAD_BRIDGE = Object.prototype.hasOwnProperty.call(globalThis, NOVEL_BRIDGE_KEY);
const PREV_BRIDGE = globalThis[NOVEL_BRIDGE_KEY];
const HAD_GATE = Object.prototype.hasOwnProperty.call(globalThis, PICKER_GATE_KEY);
const PREV_GATE = globalThis[PICKER_GATE_KEY];
let tempDir = null;
let server = null;

const SCRIPT = [
  "[00:00-00:04] 镜头 1 | 景别: 大远景 | 机位: 俯拍 | 运镜: 缓推 | 人物: 林渊",
  "画面：雨夜霓虹街道，林渊撑伞站在路口",
  "音效：雨声、远处车流",
  "视频提示词：cinematic rainy neon street at night, slow push-in",
  "[00:04-00:08] 镜头 2 | 景别: 特写 | 机位: 平视 | 运镜: 固定 | 人物: 林渊",
  "画面：林渊抬起眼睛看向镜头",
  "台词：林渊：「这一次，我不会再迟到。」"
].join("\n");

try {
  tempDir = realpathSync.native(mkdtempSync(path.join(tmpdir(), "dsh-media-screenplay-")));
  const statePath = path.join(tempDir, "state.json");
  process.env.DSH_MEDIA_STUDIO_STATE = statePath;
  const libraryRoot = path.join(tempDir, "library");
  const namespaceRoot = path.join(libraryRoot, ".novel-writer", "extensions", "media-studio");
  const bridge = Object.freeze({
    bridgeVersion: 1,
    pluginVersion: "9.1.0",
    getLibraryRoot: () => libraryRoot,
    listBooks: async () => [],
    listChapters: async () => [],
    resolveBookDir: (book) => path.join(libraryRoot, "novels", book),
    resolvePluginDataDir: (namespace, book) => book ? path.join(libraryRoot, ".novel-writer", "extensions", namespace, book) : path.join(libraryRoot, ".novel-writer", "extensions", namespace),
    readChapter: async () => ({ text: "" }),
    readSettings: async () => ({})
  });
  globalThis[NOVEL_BRIDGE_KEY] = bridge;
  globalThis[PICKER_GATE_KEY] = {
    version: 1,
    isPluginEnabled(ids, context) {
      if (!context?.agent?.session?.id) return false;
      return ids.includes("dsh-novel-writer") || ids.includes("dsh-media-studio");
    }
  };
  const agent = { id: "agent-screenplay", session: { id: "screenplay-session", header: { cwd: tempDir } } };

  // 解析：镜头、字段、时长与错误/提示
  const parsed = parseScript(SCRIPT);
  assert.equal(parsed.errors.length, 0);
  assert.equal(parsed.shots.length, 2);
  assert.equal(parsed.totalDuration, 8);
  assert.equal(parsed.shots[0].shotSize, "大远景");
  assert.equal(parsed.shots[0].movement, "缓推");
  assert.equal(parsed.shots[0].characters, "林渊");
  assert.match(parsed.shots[0].videoPrompt, /cinematic rainy/);
  assert.match(parsed.shots[1].videoPrompt, /林渊/);
  assert.equal(parsed.warnings.length, 0);
  const hourParsed = parseScript("[00:00:00-00:00:05] 镜头 | 景别: 近景\n画面：测试");
  assert.equal(hourParsed.errors.length, 0);
  assert.equal(hourParsed.shots[0].duration, 5);
  assert.ok(parseScript("").errors.length > 0);
  const bad = parseScript("[00:00-00:05] 镜头 1 | 人物: A\n[00:04-00:06] 镜头 2 | 人物: B");
  assert.ok(bad.errors.some((message) => message.includes("重叠")));
  const gap = parseScript("[00:02-00:05] 镜头 1 | 人物: A\n[00:07-00:12] 镜头 2 | 人物: B");
  assert.ok(gap.warnings.some((message) => message.includes("不是 00:00")));
  assert.ok(gap.warnings.some((message) => message.includes("空档")));
  assert.ok(parseScript("[00:00-00:00] 镜头") .errors.some((message) => message.includes("结束时间")));
  assert.ok(parseScript("[00:00-00:61] 镜头").errors.some((message) => message.includes("时间格式非法")));

  // 工具外壳与 guide
  const tool = createScreenplayToolDefinition({ agent, statePath, config: {} });
  assert.equal(tool.name, "media_screenplay");
  const guide = await tool.execute({ action: "guide" }, { agent });
  assert.ok(guide.guide.includes("media_screenplay"));

  // 保存、读取、列出、轨迹统计与删除
  const saved = await runMediaScreenplay({ action: "save", book: "青岚录", name: "雨夜", content: SCRIPT }, { agent, statePath, config: {} });
  assert.equal(saved.saved, true);
  assert.equal(saved.shots, 2);
  assert.equal(saved.totalDuration, 8);
  const expectedBookDir = path.join(namespaceRoot, "青岚录");
  assert.ok(saved.file.startsWith(path.join(expectedBookDir, "screenplays") + path.sep));
  assert.ok(saved.file.endsWith("雨夜.md"));
  assert.equal(readFileSync(saved.file, "utf8"), SCRIPT);
  const listed = await runMediaScreenplay({ action: "list", book: "青岚录" }, { agent, statePath, config: {} });
  assert.deepEqual(listed.scripts.map((script) => script.name), ["雨夜"]);
  const read = await runMediaScreenplay({ action: "read", book: "青岚录", name: "雨夜" }, { agent, statePath, config: {} });
  assert.equal(read.content, SCRIPT);
  const shots = await runMediaScreenplay({ action: "shots", book: "青岚录", name: "雨夜" }, { agent, statePath, config: {} });
  assert.equal(shots.shots.length, 2);
  await assert.rejects(() => runMediaScreenplay({ action: "save", book: "青岚录", name: "bad", content: "[00:00-00:02] 镜头 1\n[00:02-00:01] 镜头 2" }, { agent, statePath, config: {} }), /格式错误/);
  await assert.rejects(() => runMediaScreenplay({ action: "read", book: "青岚录", name: "missing" }, { agent, statePath, config: {} }), /找不到剧本/);
  await assert.rejects(() => runMediaScreenplay({ action: "save", book: "青岚录", name: "../escape", content: SCRIPT }, { agent, statePath, config: {} }), /路径片段/);
  await assert.rejects(() => runMediaScreenplay({ action: "list", book: "../escape" }, { agent, statePath, config: {} }), /越界|路径/);

  // 逐镜视频：仅允许写入本书扩展目录（默认 screenplay-videos/<剧本名>/）
  let base = "";
  let lastVideoBody = null;
  server = http.createServer(async (req, res) => {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString("utf8");
    const route = new URL(req.url, "http://localhost").pathname;
    const json = (status, value) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(value)); };
    if (route === "/v1/generate") {
      lastVideoBody = JSON.parse(raw || "{}");
      if (lastVideoBody.model !== "vid-model") return json(400, { error: "wrong model" });
      return json(200, { data: { task_id: "t1" } });
    }
    if (route === "/v1/tasks/t1") return json(200, { data: { status: "succeeded", video_url: base + "/file.mp4" } });
    if (route === "/file.mp4") { res.writeHead(200, { "content-type": "video/mp4" }); return res.end(Buffer.from("SCREENVIDEO")); }
    return json(404, { error: "not found" });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  const videoProvider = providerAdd(statePath, { name: "screenplay video", kind: "video", protocol: "async-task", baseUrl: base, apiKey: "sk-screenplay-secret-123456", model: "vid-model", extra: { submitUrl: "/v1/generate", submitBody: { model: "{{model}}", prompt: "{{prompt}}", duration: "{{duration}}" }, taskIdPath: "data.task_id", pollUrl: "/v1/tasks/{{taskId}}", statusPath: "data.status", successValues: ["succeeded"], resultPath: "data.video_url", pollIntervalMs: 1000 } });
  await assert.rejects(() => runMediaScreenplay({ action: "render", book: "青岚录", name: "雨夜", shot: 1, provider: videoProvider.id, outputDir: "../../escape" }, { agent, statePath, config: {} }), /越界|目录|outputDir/);
  const rendered = await runMediaScreenplay({ action: "render", book: "青岚录", name: "雨夜", shot: 1, provider: videoProvider.id }, { agent, statePath, config: {} });
  assert.equal(rendered.rendered.length, 1);
  assert.equal(rendered.rendered[0].ok, true);
  assert.equal(lastVideoBody.duration, 4);
  assert.ok(rendered.rendered[0].files[0].startsWith(path.join(expectedBookDir, "screenplay-videos", "雨夜") + path.sep));
  assert.ok(rendered.rendered[0].files[0].endsWith("shot01.mp4"));
  assert.equal(readFileSync(rendered.rendered[0].files[0], "utf8"), "SCREENVIDEO");

  const deleted = await runMediaScreenplay({ action: "delete", book: "青岚录", name: "雨夜" }, { agent, statePath, config: {} });
  assert.equal(deleted.deleted, true);
  assert.equal(existsSync(saved.file), false);
  assert.deepEqual((await runMediaScreenplay({ action: "list", book: "青岚录" }, { agent, statePath, config: {} })).scripts, []);
  console.log("screenplay tests passed");
} finally {
  if (PREV_STATE_ENV === undefined) delete process.env.DSH_MEDIA_STUDIO_STATE;
  else process.env.DSH_MEDIA_STUDIO_STATE = PREV_STATE_ENV;
  if (HAD_BRIDGE) globalThis[NOVEL_BRIDGE_KEY] = PREV_BRIDGE;
  else delete globalThis[NOVEL_BRIDGE_KEY];
  if (HAD_GATE) globalThis[PICKER_GATE_KEY] = PREV_GATE;
  else delete globalThis[PICKER_GATE_KEY];
  if (server) await new Promise((resolve) => { server.close(resolve); server.closeAllConnections?.(); });
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
}
