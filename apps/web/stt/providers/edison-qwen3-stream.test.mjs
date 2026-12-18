import assert from "node:assert/strict";
import test from "node:test";
import {
  EdisonQwen3StreamProvider,
  ensureQwenVllmLoaded,
  validateEdisonQwenStreamEndpoint,
} from "./edison-qwen3-stream.mjs";
import { captionSttPrivacyNotice } from "../../stt-privacy.mjs";
import { createSttProvider, STT_PROVIDER_IDS } from "../provider.js";

test("Qwen streaming accepts only the local Edison listener and a local HearLens page", () => {
  assert.equal(validateEdisonQwenStreamEndpoint("http://127.0.0.1:8765", "http://localhost:8080/"),
    "http://127.0.0.1:8765");
  for (const [endpoint, page] of [
    ["https://127.0.0.1:8765", "http://localhost:8080/"],
    ["http://example.com:8765", "http://localhost:8080/"],
    ["http://127.0.0.1:8765", "https://example.com/"],
    ["http://127.0.0.1:8765/path", "http://localhost:8080/"],
  ]) assert.throws(() => validateEdisonQwenStreamEndpoint(endpoint, page));
});

test("Qwen streaming loads its fixed model only after local health and status checks", async () => {
  const calls = [];
  let loadedModelId = "";
  const fetchImpl = async (url, options = {}) => {
    calls.push([url, options.method || "GET"]);
    if (url.endsWith("/health")) return { ok: true, json: async () => ({ status: "ok" }) };
    if (options.method === "POST") {
      loadedModelId = "qwen3-asr-0.6b-vllm";
      return { ok: true, json: async () => ({ state: "model_idle" }) };
    }
    return { ok: true, json: async () => ({ qwen3_vllm: {
      loaded: Boolean(loadedModelId), model_id: loadedModelId,
    } }) };
  };
  const state = await ensureQwenVllmLoaded({ endpoint: "http://127.0.0.1:8765",
    fetchImpl, pollIntervalMs: 1, timeoutMs: 100 });
  assert.deepEqual(state, { loaded: true, model_id: "qwen3-asr-0.6b-vllm" });
  assert.deepEqual(calls.map(([, method]) => method), ["GET", "GET", "POST", "GET"]);
  assert.ok(calls[2][0].endsWith("/api/v1/asr/models/qwen3-asr-0.6b-vllm/load"));
});

test("Qwen streaming reports a local outage without implying cloud fallback", async () => {
  await assert.rejects(ensureQwenVllmLoaded({ endpoint: "http://127.0.0.1:8765",
    fetchImpl: async () => { throw new TypeError("Failed to fetch"); } }),
  /Edison 本機服務連線失敗；音訊未轉送雲端/);
});

test("Qwen streaming provider is selectable, local-only and disclosed before capture", () => {
  const provider = createSttProvider({ provider: STT_PROVIDER_IDS.EDISON_QWEN_STREAM,
    edisonUrl: "http://127.0.0.1:8765" });
  assert.equal(provider.id, "edison-qwen3-stream");
  assert.equal(STT_PROVIDER_IDS.EDISON_QWEN_STREAM, provider.id);
  assert.match(captionSttPrivacyNotice(provider.id), /本機 Edison Qwen3-ASR/);
  assert.match(captionSttPrivacyNotice(provider.id), /不會自動轉送雲端/);
});

test("Qwen releases buffered audio and partial text after capture", async () => {
  const provider = new EdisonQwen3StreamProvider();
  provider.buffer = new Float32Array([0.1, 0.2]);
  provider.lastPartial = "測試字幕";
  provider.totalSamples = 2;
  await provider.releaseCapture();
  assert.equal(provider.buffer.length, 0);
  assert.equal(provider.lastPartial, "");
  assert.equal(provider.totalSamples, 0);
});

test("Qwen reuses an in-progress prewarm without issuing another load", async () => {
  const calls = [];
  let statusReads = 0;
  const fetchImpl = async (url, options = {}) => {
    calls.push(options.method || "GET");
    if (url.endsWith("/health")) return { ok: true, json: async () => ({ status: "ok" }) };
    statusReads += 1;
    return { ok: true, json: async () => ({ qwen3_vllm: {
      model_id: "qwen3-asr-0.6b-vllm", state: statusReads === 1 ? "model_loading" : "model_idle",
      loaded: statusReads > 1,
    } }) };
  };
  const ready = await ensureQwenVllmLoaded({ endpoint: "http://127.0.0.1:8765", fetchImpl,
    pollIntervalMs: 1, timeoutMs: 100 });
  assert.equal(ready.loaded, true);
  assert.deepEqual(calls, ["GET", "GET", "GET"]);
});

test("Qwen bounds live preview while preserving the complete final transcript", () => {
  const partials = [], finals = [];
  const provider = new EdisonQwen3StreamProvider({
    onPartial: item => partials.push(item.text), onFinal: item => finals.push(item.text),
  });
  const text = "測".repeat(2000) + "結尾";
  provider.handleMessage({ data: JSON.stringify({ type: "partial", text }) }, 0);
  provider.handleMessage({ data: JSON.stringify({ type: "final", text }) }, 0);
  assert.ok(partials[0].length < text.length);
  assert.ok(partials[0].endsWith("結尾"));
  assert.equal(finals[0], text);
});

test("Qwen audio worklet transfers every sample and bounds pending blocks", async () => {
  const { readFile } = await import("node:fs/promises");
  const { runInNewContext } = await import("node:vm");
  const code = await readFile(new URL("./edison-qwen-capture-worklet.mjs", import.meta.url), "utf8");
  const messages = [];
  let Processor;
  class MockProcessor {
    constructor() { this.port = { postMessage: message => messages.push(message) }; }
  }
  const globals = { AudioWorkletProcessor: MockProcessor, Float32Array, currentFrame: 0, sampleRate: 48_000,
    registerProcessor: (_name, implementation) => { Processor = implementation; } };
  runInNewContext(code, globals);
  const processor = new Processor();
  for (let index = 0; index < 35; index += 1) {
    globals.currentFrame = index * 128;
    assert.equal(processor.process([[new Float32Array(128).fill(0.5)]], [[new Float32Array(128)]]), true);
  }
  processor.port.onmessage({ data: { type: "flush" } });
  const blocks = messages.filter(message => message.type === "samples");
  assert.equal(blocks.reduce((sum, block) => sum + block.channels[0].length, 0), 35 * 128);
  assert.equal(messages.at(-1).type, "flushed");
  assert.equal(messages.at(-1).stats.renderedFrames, 35 * 128);
  assert.equal(messages.at(-1).stats.gapFrames, 0);
  const stalled = new Processor();
  stalled.pending = 64;
  for (let index = 0; index < 32; index += 1) {
    globals.currentFrame = index * 128;
    stalled.process([[new Float32Array(128)]], [[new Float32Array(128)]]);
  }
  assert.equal(messages.at(-1).type, "overflow");
});


test("explicit same-origin mode accepts only the private HTTPS or local preview origin", () => {
  const privateOrigin = "https://hearlens.example.test";
  assert.equal(validateEdisonQwenStreamEndpoint(privateOrigin, privateOrigin + "/", true, privateOrigin), privateOrigin);
  assert.equal(validateEdisonQwenStreamEndpoint("http://127.0.0.1:18445", "http://127.0.0.1:18445/", true),
    "http://127.0.0.1:18445");
  for (const [endpoint, page] of [
    ["https://other.example.test", privateOrigin + "/"],
    [privateOrigin + "/api", privateOrigin + "/"],
    [privateOrigin + "?x=1", privateOrigin + "/"],
    ["https://evil.example", "https://evil.example/"],
    ["http://127.0.0.1:8765", "http://127.0.0.1:8765/"],
    ["https://user@hearlens.example.test", privateOrigin + "/"],
  ]) assert.throws(() => validateEdisonQwenStreamEndpoint(endpoint, page, true, privateOrigin));
  assert.throws(() => validateEdisonQwenStreamEndpoint(privateOrigin, privateOrigin + "/", true));
  assert.throws(() => validateEdisonQwenStreamEndpoint(privateOrigin, privateOrigin + "/"));
});

test("Safari capture is requested in the gesture and a cancelled permission stops late tracks", async () => {
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  let resolveMicrophone, requested = false, stopped = false, closed = false;
  class AudioContextMock {
    constructor() { this.state = "suspended"; }
    resume() { this.state = "running"; return Promise.resolve(); }
    close() { closed = true; this.state = "closed"; return Promise.resolve(); }
  }
  const microphone = new Promise(resolve => { resolveMicrophone = resolve; });
  Object.defineProperty(globalThis, "window", { configurable: true, value: {
    location: { href: "https://hearlens.example.test/" }, AudioContext: AudioContextMock,
  } });
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: {
    mediaDevices: { getUserMedia() { requested = true; return microphone; } },
  } });
  try {
    const provider = new EdisonQwen3StreamProvider({ endpoint: "https://hearlens.example.test", sameOrigin: true, allowedOrigin: "https://hearlens.example.test",
      WebSocketImpl: function () {},
      fetchImpl: async url => ({ ok: true, json: async () => url.endsWith("/health") ? { status: "ok" } :
        { qwen3_vllm: { loaded: true, model_id: "qwen3-asr-0.6b-vllm" } } }) });
    const starting = provider.start();
    assert.equal(requested, true);
    await provider.dispose();
    const track = { kind: "audio", stop() { stopped = true; } };
    resolveMicrophone({ getTracks: () => [track], getAudioTracks: () => [track] });
    await assert.rejects(starting, /Aborted/);
    assert.equal(stopped, true);
    assert.equal(closed, true);
  } finally {
    if (previousWindow) Object.defineProperty(globalThis, "window", previousWindow);
    else delete globalThis.window;
    if (previousNavigator) Object.defineProperty(globalThis, "navigator", previousNavigator);
    else delete globalThis.navigator;
  }
});

test("Qwen reports a gateway resource error and preserves the HTTP status", async () => {
  await assert.rejects(ensureQwenVllmLoaded({
    endpoint: "http://127.0.0.1:18445",
    fetchImpl: async () => ({ ok: false, status: 409, json: async () => ({ error: "Edison 的 Windows RAM 不足。" }) }),
  }), error => error.status === 409 && /RAM 不足/.test(error.message));
});
