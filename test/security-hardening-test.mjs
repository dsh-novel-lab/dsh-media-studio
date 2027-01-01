/**
 * test/security-hardening-test.mjs —— 安全边界与竞态加固回归测试（PR #2）。
 */
import assert from "node:assert/strict";
import http from "node:http";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { isInsideDir, resolveSafeInputImage } from "../lib/core/paths.js";
import { loadState } from "../lib/core/state.js";
import { styleAdd } from "../lib/core/styles.js";
import { assertHttpUrl, downloadResult, joinUrl } from "../lib/providers/shared.js";
import { providerAdd, providerUpdate } from "../lib/providers/cloud.js";
import { generateMedia, localRefresh, localUpdate } from "../lib/providers/index.js";
import { renderScreenplayOutput } from "../lib/tools/screenplay.js";

const PREV_STATE_ENV = process.env.DSH_MEDIA_STUDIO_STATE;
let tempDir = null;
let workDir = null;
let outsideDir = null;
let statePath = null;
let server = null;
let base = "";
let lastVideoPayload = null;
let delayObjectInfo = false;

test.before(async () => {
  tempDir = realpathSync.native(mkdtempSync(path.join(tmpdir(), "dsh-media-hardening-")));
  workDir = path.join(tempDir, "workspace");
  outsideDir = path.join(tempDir, "outside");
  mkdirSync(workDir, { recursive: true });
  mkdirSync(outsideDir, { recursive: true });
  statePath = path.join(tempDir, "state.json");
  process.env.DSH_MEDIA_STUDIO_STATE = statePath;

  writeFileSync(path.join(workDir, "ref.png"), Buffer.from("FAKEPNG"));
  writeFileSync(path.join(workDir, "secret.json"), JSON.stringify({ apiKey: "sk-secret" }), "utf8");
  writeFileSync(path.join(outsideDir, "escape.png"), Buffer.from("OUTSIDEPNG"));

  server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString("utf8");
    const route = new URL(req.url, "http://127.0.0.1").pathname;
    const sendJson = (status, value) => {
      res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify(value));
    };
    if (route === "/comfy/system_stats") return sendJson(200, { system: { comfyui_version: "1.0" }, devices: [] });
    if (route.startsWith("/comfy/object_info/")) {
      if (delayObjectInfo) await new Promise((r) => setTimeout(r, 80));
      const node = route.slice("/comfy/object_info/".length);
      return sendJson(200, { [node]: { input: { required: { ckpt_name: [["ckpt-a.safetensors"]] } } } });
    }
    if (route === "/v1/video/submit") {
      lastVideoPayload = JSON.parse(body || "{}");
      return sendJson(200, { id: "vid-1" });
    }
    if (route === "/v1/tasks/vid-1") {
      return sendJson(200, { status: "succeeded", data: [{ video_url: base + "/out.mp4" }] });
    }
    if (route === "/out.mp4") {
      res.writeHead(200, { "content-type": "video/mp4" });
      return res.end(Buffer.from("MP4BYTES"));
    }
    if (route === "/huge.bin") {
      res.writeHead(200, { "content-type": "application/octet-stream", "content-length": "999999" });
      return res.end(Buffer.alloc(1024));
    }
    return sendJson(404, { error: "not found" });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  if (PREV_STATE_ENV === undefined) delete process.env.DSH_MEDIA_STUDIO_STATE;
  else process.env.DSH_MEDIA_STUDIO_STATE = PREV_STATE_ENV;
  if (server) await new Promise((resolve) => { server.close(resolve); server.closeAllConnections?.(); });
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
});

test("1. input.image 沙箱拦截越界文件与非图片敏感文件", () => {
  const ok = resolveSafeInputImage("ref.png", [workDir]);
  assert.equal(ok, path.join(workDir, "ref.png"));

  assert.throws(() => resolveSafeInputImage(path.join(outsideDir, "escape.png"), [workDir]), /越界/);
  assert.throws(() => resolveSafeInputImage("../outside/escape.png", [workDir]), /越界/);
  assert.throws(() => resolveSafeInputImage("secret.json", [workDir]), /常见图片格式/);
  assert.throws(() => resolveSafeInputImage(statePath, [workDir]), /越界/);
  assert.throws(() => resolveSafeInputImage(workDir, [workDir]), /常见图片格式|普通文件/);
});

test("2. Windows 盘符大小写一致性检查", () => {
  if (process.platform === "win32") {
    const upperRoot = workDir[0].toUpperCase() + workDir.slice(1);
    const lowerChild = workDir[0].toLowerCase() + workDir.slice(1) + path.sep + "ref.png";
    assert.equal(isInsideDir(upperRoot, lowerChild), true);
  }
  assert.equal(isInsideDir(workDir, path.join(workDir, "ref.png")), true);
  assert.equal(isInsideDir(workDir, path.join(outsideDir, "escape.png")), false);
});

test("3. URL 协议校验拦截 file:// 等非法协议，且下载强制体积上限", async () => {
  assert.equal(assertHttpUrl("https://example.com/api"), "https://example.com/api");
  assert.throws(() => assertHttpUrl("file:///etc/passwd"), /仅支持 http:\/\/ 或 https:\/\//);
  assert.throws(() => joinUrl("file:///etc", "/passwd"), /仅支持 http:\/\/ 或 https:\/\//);
  assert.throws(() => joinUrl("https://example.com", "file:///etc/passwd"), /仅支持 http:\/\/ 或 https:\/\//);

  assert.throws(() => providerAdd(statePath, { kind: "image", protocol: "openai-images", baseUrl: "file:///tmp" }), /仅支持 http/);
  const p = providerAdd(statePath, { kind: "image", protocol: "openai-images", baseUrl: base, model: "m1" });
  assert.throws(() => providerUpdate(statePath, p.id, { baseUrl: "ftp://example.com" }), /仅支持 http/);
  assert.throws(() => localUpdate(statePath, { baseUrl: "file:///127.0.0.1" }), /仅支持 http/);

  await assert.rejects(() => downloadResult("file:///etc/passwd", "image", workDir, "bad", 0), /仅支持 http/);
  await assert.rejects(() => downloadResult(base + "/huge.bin", "image", workDir, "big", 0, undefined, 100), /体积上限/);
});

test("4. 云端图生视频将本地参考图转为 Data URL、透传 HTTP URL 且拒绝越界路径", async () => {
  const vp = providerAdd(statePath, {
    name: "video-cloud",
    kind: "video",
    protocol: "async-task",
    baseUrl: base,
    apiKey: "sk-vid-key",
    model: "vid-1",
    extra: {
      submitUrl: "/v1/video/submit",
      submitBody: { model: "{{model}}", prompt: "{{prompt}}", image: "{{image}}" },
      pollUrl: "/v1/tasks/{{taskId}}",
      pollIntervalMs: 1000
    }
  });

  // 越界文件必须被拦截
  await assert.rejects(() => generateMedia(statePath, {
    kind: "video",
    provider: vp.id,
    prompt: "animate",
    image: path.join(outsideDir, "escape.png"),
    cwd: workDir,
    outputRoot: workDir
  }), /越界/);

  // 合法本地参考图转为 data URL（不暴露本机绝对路径）
  lastVideoPayload = null;
  await generateMedia(statePath, {
    kind: "video",
    provider: vp.id,
    prompt: "animate",
    image: "ref.png",
    cwd: workDir,
    outputRoot: workDir
  });
  assert.ok(String(lastVideoPayload?.image).startsWith("data:image/png;base64,"));
  assert.ok(!String(lastVideoPayload?.image).includes(workDir));

  // 云端参考图 HTTP URL 透传，file:// 拦截
  lastVideoPayload = null;
  await generateMedia(statePath, {
    kind: "video",
    provider: vp.id,
    prompt: "animate url",
    image: "https://example.com/ref.png",
    cwd: workDir,
    outputRoot: workDir
  });
  assert.equal(lastVideoPayload?.image, "https://example.com/ref.png");

  await assert.rejects(() => generateMedia(statePath, {
    kind: "video",
    provider: vp.id,
    prompt: "bad scheme",
    image: "file:///etc/passwd",
    cwd: workDir,
    outputRoot: workDir
  }), /仅支持 http/);
});

test("5. localRefresh 局部合并写盘，不覆盖并发新增的固定风格", async () => {
  localUpdate(statePath, { baseUrl: base + "/comfy" });
  delayObjectInfo = true;
  try {
    const refreshing = localRefresh(statePath);
    await new Promise((r) => setTimeout(r, 20));
    const addedStyle = styleAdd(statePath, { name: "并发新增画风", prompt: "watercolor" });
    await refreshing;
    const latest = loadState(statePath);
    assert.ok(latest.styles.some((s) => s.id === addedStyle.id), "并发写入的风格不应被 localRefresh 覆盖");
    assert.deepEqual(latest.local.available.checkpoints, ["ckpt-a.safetensors"]);
  } finally {
    delayObjectInfo = false;
  }
});

test("6. renderScreenplayOutput 准确统计成功与失败镜头数", () => {
  const blocks = renderScreenplayOutput({}, {
    name: "雨夜",
    rendered: [
      { shot: 1, duration: 4, ok: true, files: ["/tmp/shot01.mp4"] },
      { shot: 2, duration: 4, ok: false, error: "超时" },
      { shot: 3, duration: 5, ok: false, error: "配额不足" }
    ],
    errors: [
      { shot: 2, ok: false, error: "超时" },
      { shot: 3, ok: false, error: "配额不足" }
    ]
  });
  const text = blocks.map((b) => b.text).join("\n");
  assert.ok(text.includes("1 镜成功，2 镜失败"), `unexpected summary: ${text}`);
});
