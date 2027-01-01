import assert from "node:assert/strict";
import http from "node:http";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { apply, NOVEL_BRIDGE_KEY, PICKER_GATE_KEY } from "../lib/index.js";
import { providerAdd } from "../lib/providers/cloud.js";
import { styleAdd } from "../lib/core/styles.js";
import { novelBridgeAllowed } from "../lib/session-gates.js";
import { runMediaNovel } from "../lib/tools/novel.js";
import { runMediaScreenplay } from "../lib/tools/screenplay.js";

const PREV_STATE_ENV = process.env.DSH_MEDIA_STUDIO_STATE;
const HAD_BRIDGE = Object.prototype.hasOwnProperty.call(globalThis, NOVEL_BRIDGE_KEY);
const PREV_BRIDGE = globalThis[NOVEL_BRIDGE_KEY];
const HAD_GATE = Object.prototype.hasOwnProperty.call(globalThis, PICKER_GATE_KEY);
const PREV_GATE = globalThis[PICKER_GATE_KEY];
const SECRET = "sk-novel-secret-123456";
let tempDir = null;
let server = null;
const cleanups = [];

try {
  tempDir = realpathSync.native(mkdtempSync(path.join(tmpdir(), "dsh-media-novel-")));
  const statePath = path.join(tempDir, "state.json");
  process.env.DSH_MEDIA_STUDIO_STATE = statePath;
  const libraryRoot = path.join(tempDir, "library");
  const namespaceRoot = path.join(libraryRoot, ".novel-writer", "extensions", "media-studio");
  styleAdd(statePath, { name: "固定画风", prompt: "fixed_style, {{prompt}}", negative: "bad", activate: true });

  let base = "";
  server = http.createServer(async (req, res) => {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    const route = new URL(req.url, "http://localhost").pathname;
    if (route === "/v1/images/generations") {
      assert.equal(req.headers.authorization, "Bearer " + SECRET);
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ data: [{ url: base + "/img.png" }] }));
    }
    if (route === "/img.png") { res.writeHead(200, { "content-type": "image/png" }); return res.end(Buffer.from("NOVELIMG")); }
    res.writeHead(404, { "content-type": "application/json" }); res.end(JSON.stringify({ error: "not found" }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  const imageProvider = providerAdd(statePath, { name: "novel image", kind: "image", protocol: "openai-images", baseUrl: base + "/v1", apiKey: SECRET, model: "m1" });

  const bridge = Object.freeze({
    bridgeVersion: 1,
    pluginVersion: "9.1.0",
    getLibraryRoot: () => libraryRoot,
    listBooks: async () => [{ name: "青岚录", path: path.join(libraryRoot, "novels", "青岚录"), chapters: 2 }],
    listChapters: async (book) => [{ file: "第01章.md", title: "第01章", number: 1 }],
    resolveBookDir: (book) => path.join(libraryRoot, "novels", book),
    resolvePluginDataDir: (namespace, book) => book ? path.join(libraryRoot, ".novel-writer", "extensions", namespace, book) : path.join(libraryRoot, ".novel-writer", "extensions", namespace),
    readChapter: async (book, chapter) => ({ book, chapter: String(chapter), title: "第01章", text: "夜雨落瓦。" }),
    readSettings: async (book) => ({ book, characters: [{ name: "林晚", traits: "青衫佩剑" }], locations: [], items: [], timeline: [], worldview: [] })
  });
  globalThis[NOVEL_BRIDGE_KEY] = bridge;
  let allowNovel = false;
  let allowMedia = true;
  globalThis[PICKER_GATE_KEY] = {
    version: 1,
    isPluginEnabled(ids, context) {
      if (!context?.agent?.session?.id) return false;
      if (ids.includes("dsh-novel-writer")) return allowNovel;
      if (ids.includes("dsh-media-studio")) return allowMedia;
      return false;
    }
  };

  const globalTools = [];
  const sections = [];
  const handlers = new Map();
  const agents = [];
  let skillProvider = null;
  let invalidateCount = 0;
  const ctx = {
    tools: { register(definition) { globalTools.push(definition.name); return () => {}; } },
    systemPrompt: { section(section) { sections.push(section); } },
    inject(services, callback) {
      if (!services.includes("skills")) return;
      callback({ skills: { registerProvider(factory) {
        const control = { invalidate() { invalidateCount += 1; } };
        skillProvider = factory(control);
        return () => {};
      } } });
    },
    on(event, handler) {
      if (!handlers.has(event)) handlers.set(event, []);
      handlers.get(event).push(handler);
    },
    get(name) { return name === "agents" ? { list: () => agents } : undefined; },
    effect(factory) { const dispose = factory(); if (typeof dispose === "function") cleanups.push(dispose); }
  };
  const emit = (event, payload) => { for (const handler of handlers.get(event) || []) handler(payload); };

  apply(ctx, { statePath, novelBridgeEnabled: true });
  assert.deepEqual(globalTools.slice().sort(), ["media_config", "media_generate", "media_style", "media_workflow"]);
  assert.equal(typeof skillProvider?.list, "function");
  assert.equal(sections.length, 1);
  let sectionText = sections[0].text({ agent: null });
  assert.equal(sectionText, ""); // 未安装 picker 时 agent=null 也不影响媒体场景；这里 picker 存在但无会话，应关闭

  const scopedDefs = new Map();
  const agent = {
    id: "agent-studio",
    session: { id: "studio-session", header: { cwd: tempDir } },
    ctx: { tools: { register(definition) {
      scopedDefs.set(definition.name, definition);
      return () => { if (scopedDefs.get(definition.name) === definition) scopedDefs.delete(definition.name); };
    } } }
  };
  agents.push(agent);
  emit("agent/created", { agent });
  assert.deepEqual([...scopedDefs.keys()], []);
  const pureSkillList = await skillProvider.list({ scope: agent });
  assert.deepEqual(pureSkillList.map((skill) => skill.name), ["media-studio"]);
  const pureSkill = await skillProvider.get(pureSkillList[0], { scope: agent });
  assert.ok(pureSkill.content.includes("media_generate"));
  assert.equal(/小说|书库|章节|分镜|剧本|novel|bridge/i.test(pureSkill.content), false);
  assert.equal(await skillProvider.get({ name: "novel-screenplay" }, { scope: agent }), undefined);
  sectionText = sections[0].text({ agent });
  assert.ok(sectionText.includes("fixed_style"));
  assert.equal(/小说|书库|章节|分镜|剧本|novel|bridge/i.test(sectionText), false);
  await assert.rejects(() => runMediaNovel({ action: "books" }, { agent, statePath, config: {} }), /未开启小说联动/);
  await assert.rejects(() => runMediaScreenplay({ action: "guide" }, { agent, statePath, config: {} }), /未开启小说联动/);

  // 在 picker 中打开写作助手：tools/change 触发按 Agent 挂载小说工具，并让技能缓存失效。
  allowNovel = true;
  emit("tools/change", {});
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual([...scopedDefs.keys()].sort(), ["media_novel", "media_screenplay"]);
  assert.ok(invalidateCount > 0);
  const studioSkills = await skillProvider.list({ scope: agent });
  assert.deepEqual(studioSkills.map((skill) => skill.name).sort(), ["media-studio", "novel-screenplay"]);
  const screenplaySkill = await skillProvider.get({ name: "novel-screenplay" }, { scope: agent });
  assert.ok(screenplaySkill.content.includes("media_screenplay"));

  const novelTool = scopedDefs.get("media_novel");
  const booksResult = await novelTool.execute({ action: "books" }, { agent });
  assert.deepEqual(booksResult.books.map((book) => book.name), ["青岚录"]);
  const chaptersResult = await novelTool.execute({ action: "chapters", book: "青岚录" }, { agent });
  assert.equal(chaptersResult.chapters[0].title, "第01章");
  const chapterResult = await novelTool.execute({ action: "chapter", book: "青岚录", chapter: "第01章" }, { agent });
  assert.equal(chapterResult.text, "夜雨落瓦。");
  const settingsResult = await novelTool.execute({ action: "settings", book: "青岚录" }, { agent });
  assert.equal(settingsResult.characters[0].name, "林晚");

  const illustrated = await novelTool.execute({ action: "illustrate", book: "青岚录", chapter: "第01章", prompt: "林晚撑伞站在雨里", name: "cover", provider: imageProvider.id, styleId: "none" }, { agent });
  assert.equal(illustrated.backend, "cloud");
  const expectedDir = path.join(namespaceRoot, "青岚录", "illustrations", "第01章");
  assert.ok(illustrated.files[0].startsWith(expectedDir + path.sep));
  assert.ok(illustrated.files[0].endsWith("cover.png"));
  assert.equal(readFileSync(illustrated.files[0], "utf8"), "NOVELIMG");
  assert.equal(existsSync(path.join(libraryRoot, "novels", "青岚录")), false);
  await assert.rejects(() => novelTool.execute({ action: "illustrate", book: "../escape", prompt: "x", provider: imageProvider.id }, { agent }), /越界|路径/);
  await assert.rejects(() => novelTool.execute({ action: "illustrate", book: "青岚录", chapter: "../../escape", prompt: "x", provider: imageProvider.id }, { agent }), /路径片段/);

  // 关闭写作助手后，小说工具立刻从 Agent 作用域卸载，旧定义直接执行也会重新过闸门。
  allowNovel = false;
  emit("tools/change", {});
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual([...scopedDefs.keys()], []);
  assert.deepEqual((await skillProvider.list({ scope: agent })).map((skill) => skill.name), ["media-studio"]);
  await assert.rejects(() => novelTool.execute({ action: "books" }, { agent }), /未开启小说联动/);

  // 媒体插件自身被 picker 关闭时：固定风格提示词为空，小说技能/工具也不出现。
  allowNovel = true;
  allowMedia = false;
  emit("tools/change", {});
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual([...scopedDefs.keys()], []);
  assert.equal(sections[0].text({ agent }), "");
  assert.deepEqual(await skillProvider.list({ scope: agent }), []);
  assert.equal(await skillProvider.get({ name: "media-studio" }, { scope: agent }), undefined);

  // 配置、桥缺失与未装 picker 的闸门行为。
  allowMedia = true;
  allowNovel = true;
  assert.equal(novelBridgeAllowed({ agent }, { novelBridgeEnabled: false }), false);
  assert.equal(novelBridgeAllowed({ agent }, { novelBridge: false }), false);
  delete globalThis[NOVEL_BRIDGE_KEY];
  assert.equal(novelBridgeAllowed({ agent }, {}), false);
  globalThis[NOVEL_BRIDGE_KEY] = bridge;
  delete globalThis[PICKER_GATE_KEY];
  assert.equal(novelBridgeAllowed({ agent }, {}), true);
  globalThis[PICKER_GATE_KEY] = { version: 1, isPluginEnabled(ids, context) { return Boolean(context?.agent?.session?.id) && allowNovel && (ids.includes("dsh-novel-writer") || ids.includes("dsh-media-studio")); } };
  console.log("novel integration tests passed");
} finally {
  for (const cleanup of cleanups) { try { cleanup(); } catch { /* ignore */ } }
  if (PREV_STATE_ENV === undefined) delete process.env.DSH_MEDIA_STUDIO_STATE;
  else process.env.DSH_MEDIA_STUDIO_STATE = PREV_STATE_ENV;
  if (HAD_BRIDGE) globalThis[NOVEL_BRIDGE_KEY] = PREV_BRIDGE;
  else delete globalThis[NOVEL_BRIDGE_KEY];
  if (HAD_GATE) globalThis[PICKER_GATE_KEY] = PREV_GATE;
  else delete globalThis[PICKER_GATE_KEY];
  if (server) await new Promise((resolve) => { server.close(resolve); server.closeAllConnections?.(); });
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
}
