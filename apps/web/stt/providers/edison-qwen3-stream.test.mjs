import assert from "node:assert/strict";
import test from "node:test";
import {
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
