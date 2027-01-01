/**
 * test/bridge-client-test.mjs —— 跨插件只读桥与会话级双闸门回归测试。
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  MEDIA_PLUGIN_IDS,
  NOVEL_BRIDGE_KEY,
  NOVEL_PLUGIN_IDS,
  PICKER_GATE_KEY,
  apply,
  canUseNovelBridge,
  getNovelBridge,
  inject,
  name,
  pickerAllowsPlugin,
  resolveNovelBridge
} from "../lib/index.js";

function makeValidBridge() {
  return Object.freeze({
    bridgeVersion: 1,
    pluginVersion: "9.1.0",
    getLibraryRoot: () => "/tmp/novels",
    listBooks: () => [],
    listChapters: () => [],
    resolveBookDir: () => "/tmp/novels/demo",
    resolvePluginDataDir: () => "/tmp/novels/.novel-writer/media/demo",
    readChapter: () => ({ text: "" }),
    readSettings: () => ({})
  });
}

function withGlobals(fn) {
  const hadBridge = Object.prototype.hasOwnProperty.call(globalThis, NOVEL_BRIDGE_KEY);
  const prevBridge = globalThis[NOVEL_BRIDGE_KEY];
  const hadGate = Object.prototype.hasOwnProperty.call(globalThis, PICKER_GATE_KEY);
  const prevGate = globalThis[PICKER_GATE_KEY];
  try {
    delete globalThis[NOVEL_BRIDGE_KEY];
    delete globalThis[PICKER_GATE_KEY];
    return fn();
  } finally {
    if (hadBridge) globalThis[NOVEL_BRIDGE_KEY] = prevBridge;
    else delete globalThis[NOVEL_BRIDGE_KEY];
    if (hadGate) globalThis[PICKER_GATE_KEY] = prevGate;
    else delete globalThis[PICKER_GATE_KEY];
  }
}

test("1. 未安装写作助手时平滑降级为纯净媒体模式", () => withGlobals(() => {
  assert.equal(getNovelBridge(), null);
  assert.equal(canUseNovelBridge({ session: { id: "s1" } }), false);
  assert.equal(resolveNovelBridge({ session: { id: "s1" } }), null);
  assert.equal(pickerAllowsPlugin(MEDIA_PLUGIN_IDS, { session: { id: "s1" } }), true);
}));

test("2. bridge 版本不符或缺少方法时拒绝放行", () => withGlobals(() => {
  globalThis[NOVEL_BRIDGE_KEY] = { ...makeValidBridge(), bridgeVersion: 2 };
  assert.equal(getNovelBridge(), null);
  assert.equal(canUseNovelBridge({ session: { id: "s1" } }), false);

  const incomplete = { bridgeVersion: 1, getLibraryRoot: () => "/" };
  globalThis[NOVEL_BRIDGE_KEY] = incomplete;
  assert.equal(getNovelBridge(), null);
}));

test("3. 无 picker 时可正常联动，且尊重用户显式关闭选项", () => withGlobals(() => {
  const bridge = makeValidBridge();
  globalThis[NOVEL_BRIDGE_KEY] = bridge;
  assert.equal(getNovelBridge(), bridge);
  assert.equal(canUseNovelBridge({ session: { id: "s1" } }), true);
  assert.equal(resolveNovelBridge({ session: { id: "s1" } }), bridge);
  assert.equal(canUseNovelBridge({ session: { id: "s1" } }, { novelBridgeEnabled: false }), false);
  assert.equal(resolveNovelBridge({ session: { id: "s1" } }, { novelBridgeEnabled: false }), null);
}));

test("4. 会话级双闸门：本会话仅勾选绘图未勾选写作助手时 0 联动 0 污染", () => withGlobals(() => {
  const bridge = makeValidBridge();
  globalThis[NOVEL_BRIDGE_KEY] = bridge;
  globalThis[PICKER_GATE_KEY] = {
    version: 1,
    isPluginEnabled(ids) {
      return ids.some((id) => MEDIA_PLUGIN_IDS.includes(id));
    }
  };
  const ctx = { session: { id: "pure-draw-session" } };
  assert.equal(pickerAllowsPlugin(MEDIA_PLUGIN_IDS, ctx), true);
  assert.equal(pickerAllowsPlugin(NOVEL_PLUGIN_IDS, ctx), false);
  assert.equal(canUseNovelBridge(ctx), false);
  assert.equal(resolveNovelBridge(ctx), null);
}));

test("5. 会话级双闸门：本会话同时勾选绘图与写作助手时解锁工作室联动", () => withGlobals(() => {
  const bridge = makeValidBridge();
  globalThis[NOVEL_BRIDGE_KEY] = bridge;
  const seenIds = [];
  globalThis[PICKER_GATE_KEY] = {
    version: 1,
    isPluginEnabled(ids, ctx) {
      seenIds.push([...ids]);
      return Boolean(ctx?.session?.id);
    }
  };
  const ctx = { session: { id: "studio-session" } };
  assert.equal(resolveNovelBridge(ctx), bridge);
  assert.deepEqual(seenIds[0], ["dsh-novel-writer", "novel-writer"]);
}));

test("6. picker 契约异常或抛错时 fail-closed", () => withGlobals(() => {
  globalThis[NOVEL_BRIDGE_KEY] = makeValidBridge();
  globalThis[PICKER_GATE_KEY] = { version: 0, isPluginEnabled: () => true };
  assert.equal(canUseNovelBridge({ session: { id: "s1" } }), false);

  globalThis[PICKER_GATE_KEY] = { version: 1, isPluginEnabled() { throw new Error("boom"); } };
  assert.equal(canUseNovelBridge({ session: { id: "s1" } }), false);
  assert.equal(pickerAllowsPlugin(MEDIA_PLUGIN_IDS, { session: { id: "s1" } }), false);
}));

test("7. 插件入口协议导出完整", () => {
  assert.equal(name, "media-studio");
  assert.deepEqual(inject, ["tools", "systemPrompt"]);
  assert.equal(typeof apply, "function");
  assert.doesNotThrow(() => apply({}, {}));
});
