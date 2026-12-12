import assert from "node:assert/strict";
import test from "node:test";
import {
  encodeWav16kMono,
  ensureEdisonModelLoaded,
  removeTranscriptOverlap,
  resampleLinear,
  submitEdisonAudio,
  validateEdisonLocalEndpoint,
  validateEdisonLocalSelection,
} from "./edison-local-asr.mjs";
import { EdisonLocalAsrProvider } from "./edison-local-asr.mjs?v=20261212-edison-outcome-unknown3";
import { createSttProvider, describeSttCapabilities, resolveSttProviderId, STT_PROVIDER_IDS } from "../provider.js";

function speechLikeSamples(length = 4096, amplitude = 0.2, phase = 0) {
  const envelope = [0.22, 0.62, 1, 0.32, 0.78, 0.12, 0.54, 0.28];
  return Float32Array.from({ length }, (_, i) =>
    Math.sin(i * 0.12 + phase) * amplitude * envelope[Math.floor(i / 320) % envelope.length]);
}

test("Edison endpoint matches its configured IPv4 loopback listener", () => {
  assert.equal(validateEdisonLocalEndpoint("http://127.0.0.1:8765", "http://localhost:8080/"),
    "http://127.0.0.1:8765");
  for (const [endpoint, page] of [
    ["https://127.0.0.1:8765", "http://localhost:8080/"],
    ["http://example.com:8765", "http://localhost:8080/"],
    ["http://localhost:8765", "http://localhost:8080/"],
    ["http://[::1]:8765", "http://localhost:8080/"],
    ["http://127.0.0.1:8765", "https://example.com/"],
    ["http://user@127.0.0.1:8765", "http://localhost:8080/"],
    ["http://127.0.0.1:8765/path", "http://localhost:8080/"],
    ["http://127.0.0.1:8765/?token=x", "http://localhost:8080/"],
  ]) {
    assert.throws(() => validateEdisonLocalEndpoint(endpoint, page));
  }
});

test("Edison CrispASR is GPU-checked and preloaded before local microphone capture", async () => {
  const requests = [];
  let reads = 0;
  const fetchImpl = async (url, options = {}) => {
    requests.push({ url, options });
    if (options.method === "POST") return { ok: true, json: async () => ({ state: "loading" }) };
    reads += 1;
    return { ok: true, json: async () => reads === 1
      ? { status: "not_started", active_model_id: null }
      : { status: "available", active_model_id: "breeze-asr-26-q5" } };
  };
  const states = [];
  const state = await ensureEdisonModelLoaded({ endpoint: "http://127.0.0.1:8765", model: "breeze-asr-26-q5",
    fetchImpl, onStatus: value => states.push(value), pollIntervalMs: 1, timeoutMs: 100 });
  assert.equal(state.status, "available");
  assert.deepEqual(requests.map(request => request.options.method || "GET"), ["GET", "POST", "GET"]);
  assert.equal(requests[1].url, "http://127.0.0.1:8765/api/v1/asr/models/breeze-asr-26-q5/load");
  assert.ok(states.some(value => value.state === "loading"));
});

test("Edison preload refuses unavailable models and defers Whisper to its managed worker", async () => {
  await assert.rejects(() => ensureEdisonModelLoaded({ endpoint: "http://127.0.0.1:8765",
    model: "qwen3-asr-1.7b-q8", fetchImpl: async () => ({ ok: false, json: async () => ({ detail: "VRAM不足" }) }) }), /VRAM不足/);
  const whisper = await ensureEdisonModelLoaded({ endpoint: "http://127.0.0.1:8765", model: "whisper-large-v3-turbo" });
  assert.equal(whisper.state, "deferred");
});

test("a stalled Edison model-status request times out and can be cancelled", async () => {
  const signals = [];
  const pending = ensureEdisonModelLoaded({
    endpoint: "http://127.0.0.1:8765",
    model: "breeze-asr-26-q5",
    requestTimeoutMs: 10,
    timeoutMs: 1_000,
    fetchImpl: (_url, options = {}) => {
      signals.push(options.signal);
      if (!options.signal) return new Promise(() => {});
      return new Promise((_resolve, reject) => {
        options.signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), { once: true });
      });
    },
  });
  let guard;
  const deadline = new Promise((_resolve, reject) => { guard = setTimeout(() => reject(new Error("test guard expired")), 250); });
  try {
    await assert.rejects(Promise.race([pending, deadline]), /Edison 本機服務回應逾時/);
    assert.equal(signals.length, 1, "a timed-out status read must not continue to a model-load POST");
    assert.equal(signals[0].aborted, true);
  } finally {
    clearTimeout(guard);
  }
});

test("the Edison model-status response body remains covered by its request timeout", async () => {
  let signal;
  const pending = ensureEdisonModelLoaded({
    endpoint: "http://127.0.0.1:8765",
    model: "breeze-asr-26-q5",
    requestTimeoutMs: 10,
    timeoutMs: 1_000,
    fetchImpl: async (_url, options = {}) => {
      signal = options.signal;
      return {
        ok: true,
        json: () => new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), { once: true });
        }),
      };
    },
  });
  let guard;
  const deadline = new Promise((_resolve, reject) => { guard = setTimeout(() => reject(new Error("test guard expired")), 250); });
  try {
    await assert.rejects(Promise.race([pending, deadline]), /Edison 本機服務回應逾時/);
    assert.equal(signal.aborted, true);
  } finally {
    clearTimeout(guard);
  }
});

test("stopping startup aborts a stalled Edison model-status response body", async () => {
  const previousWindow = globalThis.window;
  const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const previousFetch = globalThis.fetch;
  let statusSignal;
  let statusBodyStartedResolve;
  const statusBodyStarted = new Promise(resolve => { statusBodyStartedResolve = resolve; });
  let microphoneRequests = 0;
  globalThis.window = { location: { href: "http://localhost:8080/" }, AudioContext: class {}, setTimeout, clearTimeout };
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { mediaDevices: { getUserMedia: async () => { microphoneRequests += 1; throw new Error("must not request microphone"); } } },
  });
  const requests = [];
  globalThis.fetch = async (url, options = {}) => {
    requests.push(url);
    if (url.endsWith("/health")) return { ok: true };
    if (url.endsWith("/api/v1/asr/status")) {
      statusSignal = options.signal;
      return { ok: true, json: () => {
        statusBodyStartedResolve();
        return new Promise((_resolve, reject) => statusSignal.addEventListener("abort",
          () => reject(new DOMException("aborted", "AbortError")), { once: true }));
      } };
    }
    throw new Error(`unexpected request: ${url}`);
  };
  const errors = [];
  const statuses = [];
  const provider = new EdisonLocalAsrProvider({
    endpoint: "http://127.0.0.1:8765",
    model: "breeze-asr-26-q5",
    onError: error => errors.push(error),
    onStatus: status => statuses.push(status),
  });
  try {
    const starting = provider.start();
    await statusBodyStarted;
    await provider.stop();
    await starting;
    assert.equal(statusSignal.aborted, true);
    assert.deepEqual(requests, ["http://127.0.0.1:8765/health", "http://127.0.0.1:8765/api/v1/asr/status"]);
    assert.equal(microphoneRequests, 0);
    assert.equal(errors.length, 0);
    assert.ok(statuses.some(status => status.state === "stopped"));
  } finally {
    await provider.dispose();
    globalThis.fetch = previousFetch;
    globalThis.window = previousWindow;
    if (previousNavigator) Object.defineProperty(globalThis, "navigator", previousNavigator);
    else delete globalThis.navigator;
  }
});

test("browser audio is linearly resampled and encoded as mono 16 kHz PCM WAV", async () => {
  const output = resampleLinear(new Float32Array([0, 0.5, 1, 0.5, 0, -0.5]), 48_000);
  assert.equal(output.length, 2);
  const wav = encodeWav16kMono([new Float32Array([-1, 0, 1])]);
  assert.equal(wav.type, "audio/wav");
  const view = new DataView(await wav.arrayBuffer());
  assert.equal(view.getUint32(24, true), 16_000);
  assert.equal(view.getUint16(22, true), 1);
  assert.equal(view.getUint16(34, true), 16);
  assert.equal(view.getUint32(40, true), 6);
  assert.deepEqual([view.getInt16(44, true), view.getInt16(46, true), view.getInt16(48, true)],
    [-32768, 0, 32767]);
});

test("overlap dedupe removes repeated Chinese and English text without changing new words", () => {
  assert.equal(removeTranscriptOverlap("世界再見", "你好世界"), "再見");
  assert.equal(removeTranscriptOverlap("again today", "hello again"), "today");
  assert.equal(removeTranscriptOverlap("全新句子", "上一句"), "全新句子");
});

test("Edison submit sends a complete WAV with an allowlisted model and language", async () => {
  const requests = [];
  const fetchImpl = async (url, options = {}) => {
    requests.push({ url, options });
    return url.endsWith("/health")
      ? { ok: true }
      : { ok: true, json: async () => ({ text: "本機測試", duration: 1, segments: [{ start: 0, end: 1, text: "本機測試" }] }) };
  };
  const wav = encodeWav16kMono([new Float32Array([0, 0.25])]);
  const result = await submitEdisonAudio({ endpoint: "http://127.0.0.1:8765", model: "breeze-asr-26-q5",
    wav, language: "auto", fetchImpl });
  assert.equal(result.text, "本機測試");
  assert.deepEqual(requests.map(request => request.url), [
    "http://127.0.0.1:8765/health", "http://127.0.0.1:8765/v1/audio/transcriptions",
  ]);
  const form = requests[1].options.body;
  assert.equal(form.get("model"), "breeze-asr-26-q5");
  assert.equal(form.get("language"), "auto");
  assert.equal(form.get("response_format"), "verbose_json");
  assert.equal(form.get("task_class"), "interactive");
  assert.equal(form.get("file").type, "audio/wav");
  await assert.rejects(() => submitEdisonAudio({ endpoint: "http://127.0.0.1:8765",
    model: "arbitrary-model", wav, fetchImpl }), /不支援所選的 Edison ASR 模型/);
});

test("Edison submit accepts an explicit no-speech result without inventing caption text", async () => {
  const fetchImpl = async url => url.endsWith("/health")
    ? { ok: true }
    : { ok: true, json: async () => ({ text: "", segments: [], no_speech: true }) };
  const result = await submitEdisonAudio({ endpoint: "http://127.0.0.1:8765", model: "breeze-asr-26-q5",
    wav: encodeWav16kMono([new Float32Array([0, 0])]), fetchImpl });
  assert.equal(result.no_speech, true);
  assert.equal(result.text, "");
});

test("Edison incomplete 2xx transcription results are uncertain except supported no-speech", async () => {
  const wav = encodeWav16kMono([new Float32Array([0, 0])]);
  const cases = [
    { name: "missing text", payload: { segments: [] }, expected: "uncertain" },
    { name: "non-string text", payload: { text: 42, segments: [] }, expected: "uncertain" },
    { name: "empty text without no-speech", payload: { text: "", segments: [] }, expected: "uncertain" },
    { name: "blank text without no-speech", payload: { text: " \t", segments: [] }, expected: "uncertain" },
    { name: "non-string text with no-speech flag", payload: { text: null, segments: [], no_speech: true }, expected: "uncertain" },
    { name: "supported no-speech", payload: { text: "", segments: [], no_speech: true }, expected: "no-speech" },
    { name: "valid transcript", payload: { text: "本機測試", segments: [{ start: 0, end: 1, text: "本機測試" }] }, expected: "transcript" },
  ];

  for (const scenario of cases) {
    let transcriptionPosts = 0;
    const fetchImpl = async url => {
      if (url.endsWith("/health")) return { ok: true };
      transcriptionPosts += 1;
      return { ok: true, status: 200, json: async () => scenario.payload };
    };
    const request = submitEdisonAudio({ endpoint: "http://127.0.0.1:8765", model: "breeze-asr-26-q5", wav, fetchImpl });

    if (scenario.expected === "uncertain") {
      await assert.rejects(request, error => {
        assert.equal(error.code, "edison-request-outcome-unknown", scenario.name);
        assert.match(error.message, /逐字稿結果不完整，無法確認辨識結果/);
        assert.match(error.message, /不會自動重送/);
        assert.match(error.message, /未轉送雲端/);
        return true;
      });
    } else {
      const result = await request;
      if (scenario.expected === "no-speech") {
        assert.equal(result.no_speech, true, scenario.name);
        assert.equal(result.text, "", scenario.name);
      } else {
        assert.equal(result.text, "本機測試", scenario.name);
      }
    }
    assert.equal(transcriptionPosts, 1, `${scenario.name} must not trigger a retry`);
  }
});

test("an explicit HTTP 4xx refusal remains rejected when its response body times out", async () => {
  const callerAbort = new AbortController();
  let requestSignal;
  let transcriptionPosts = 0;
  const pending = submitEdisonAudio({
    endpoint: "http://127.0.0.1:8765",
    model: "breeze-asr-26-q5",
    wav: encodeWav16kMono([new Float32Array([0, 0])]),
    signal: callerAbort.signal,
    requestTimeoutMs: 10,
    fetchImpl: async (url, options = {}) => {
      if (url.endsWith("/health")) return { ok: true };
      transcriptionPosts += 1;
      requestSignal = options.signal;
      return { ok: false, status: 422, json: () => new Promise((_resolve, reject) => {
        requestSignal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), { once: true });
      }) };
    },
  });
  try {
    await assert.rejects(pending, error => {
      assert.equal(error.code, "edison-request-rejected");
      assert.match(error.message, /明確拒絕.*HTTP 422/);
      assert.match(error.message, /未自動重送/);
      assert.match(error.message, /未轉送雲端/);
      return true;
    });
    assert.equal(requestSignal.aborted, true);
    assert.equal(transcriptionPosts, 1);
  } finally {
    callerAbort.abort();
    await pending.catch(() => {});
  }
});

test("an Edison HTTP 409 can follow acceptance and remains outcome-unknown", async () => {
  for (const bodyTimesOut of [false, true]) {
    let transcriptionPosts = 0;
    await assert.rejects(submitEdisonAudio({
      endpoint: "http://127.0.0.1:8765",
      model: "breeze-asr-26-q5",
      wav: encodeWav16kMono([new Float32Array([0, 0])]),
      requestTimeoutMs: 10,
      fetchImpl: async (url, options = {}) => {
        if (url.endsWith("/health")) return { ok: true };
        transcriptionPosts += 1;
        return { ok: false, status: 409, json: bodyTimesOut
          ? () => new Promise((_resolve, reject) => options.signal.addEventListener("abort",
            () => reject(new DOMException("aborted", "AbortError")), { once: true }))
          : async () => ({ detail: "轉錄未完成。" }) };
      },
    }), error => {
      assert.equal(error.code, "edison-request-outcome-unknown");
      assert.match(error.message, /無法確認這段音訊是否已受理/);
      assert.match(error.message, /不會自動重送/);
      return true;
    });
    assert.equal(transcriptionPosts, 1);
  }
});

test("an Edison transcription response body remains covered by its request timeout", async () => {
  const callerAbort = new AbortController();
  let requestSignal;
  const pending = submitEdisonAudio({
    endpoint: "http://127.0.0.1:8765",
    model: "breeze-asr-26-q5",
    wav: encodeWav16kMono([new Float32Array([0, 0])]),
    signal: callerAbort.signal,
    requestTimeoutMs: 10,
    fetchImpl: async (url, options = {}) => {
      if (url.endsWith("/health")) return { ok: true };
      requestSignal = options.signal;
      return { ok: true, json: () => new Promise((_resolve, reject) => {
        requestSignal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), { once: true });
      }) };
    },
  });
  let guard;
  const deadline = new Promise((_resolve, reject) => { guard = setTimeout(() => reject(new Error("test guard expired")), 250); });
  try {
    await assert.rejects(Promise.race([pending, deadline]), error => {
      assert.equal(error.code, "edison-request-outcome-unknown");
      assert.match(error.message, /無法確認這段音訊是否已受理/);
      assert.match(error.message, /不會自動重送/);
      return true;
    });
    assert.equal(requestSignal.aborted, true);
  } finally {
    clearTimeout(guard);
    callerAbort.abort();
    await pending.catch(() => {});
  }
});

test("cancelling an Edison transcription while reading its body preserves AbortError", async () => {
  const callerAbort = new AbortController();
  let requestSignal;
  let rejectBody;
  let bodyStartedResolve;
  const bodyStarted = new Promise(resolve => { bodyStartedResolve = resolve; });
  const pending = submitEdisonAudio({
    endpoint: "http://127.0.0.1:8765",
    model: "breeze-asr-26-q5",
    wav: encodeWav16kMono([new Float32Array([0, 0])]),
    signal: callerAbort.signal,
    requestTimeoutMs: 1_000,
    fetchImpl: async (url, options = {}) => {
      if (url.endsWith("/health")) return { ok: true };
      requestSignal = options.signal;
      return { ok: true, json: () => new Promise((_resolve, reject) => {
        rejectBody = reject;
        bodyStartedResolve();
        requestSignal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), { once: true });
      }) };
    },
  });
  let guard;
  const deadline = new Promise((_resolve, reject) => { guard = setTimeout(() => reject(new Error("test guard expired")), 250); });
  try {
    await Promise.race([bodyStarted, deadline]);
    callerAbort.abort();
    await assert.rejects(Promise.race([pending, deadline]), error => error?.name === "AbortError");
    assert.equal(requestSignal.aborted, true);
  } finally {
    clearTimeout(guard);
    callerAbort.abort();
    rejectBody?.(new DOMException("aborted", "AbortError"));
    await pending.catch(() => {});
  }
});

test("Edison segment timestamps stay within the submitted audio window", async () => {
  const previousWindow = globalThis.window;
  const previousFetch = globalThis.fetch;
  const finals = [];
  globalThis.window = { setTimeout, clearTimeout };
  globalThis.fetch = async url => url.endsWith("/health")
    ? { ok: true }
    : { ok: true, json: async () => ({ text: "alpha bravo charlie", duration: 1, segments: [
      { start: "invalid", text: "alpha" },
      { start: -2, text: "bravo" },
      { start: 2, text: "charlie" },
    ] }) };
  const provider = new EdisonLocalAsrProvider({ onFinal: value => finals.push(value) });
  provider.pendingSegments.push({ chunks: [new Float32Array([0.25])], duration: 1, timestamp: 1234 });
  try {
    await provider.drainQueue();
    assert.deepEqual(finals.map(value => value.text), ["alpha", "bravo", "charlie"]);
    assert.deepEqual(finals.map(value => value.timestamp), [1234, 1234, 2234]);
  } finally {
    await provider.dispose();
    globalThis.fetch = previousFetch;
    globalThis.window = previousWindow;
  }
});

test("Edison offline errors are actionable and never trigger a cloud fallback", async () => {
  await assert.rejects(() => submitEdisonAudio({ endpoint: "http://127.0.0.1:8765", model: "breeze-asr-26-q5",
    wav: encodeWav16kMono([new Float32Array([0, 0])]), fetchImpl: async () => { throw new TypeError("Failed to fetch"); } }),
  /無法連線至 Edison 本機服務.*未轉送雲端/);
  let count = 0;
  await assert.rejects(() => submitEdisonAudio({ endpoint: "http://127.0.0.1:8765", model: "breeze-asr-26-q5",
    wav: encodeWav16kMono([new Float32Array([0, 0])]), fetchImpl: async () => {
      count += 1;
      if (count === 1) return { ok: true };
      throw new TypeError("Failed to fetch");
    } }), error => {
      assert.equal(error.code, "edison-request-outcome-unknown");
      assert.match(error.message, /無法確認這段音訊是否已受理/);
      assert.match(error.message, /不會自動重送/);
      assert.match(error.message, /未轉送雲端/);
      return true;
    });
  assert.equal(count, 2, "transport loss gets one health check and one audio POST");

  let rejectionPosts = 0;
  await assert.rejects(() => submitEdisonAudio({ endpoint: "http://127.0.0.1:8765", model: "breeze-asr-26-q5",
    wav: encodeWav16kMono([new Float32Array([0, 0])]), fetchImpl: async url => {
      if (url.endsWith("/health")) return { ok: true };
      rejectionPosts += 1;
      return { ok: false, status: 422, json: async () => ({ detail: "language is not supported" }) };
    } }), error => {
      assert.equal(error.code, "edison-request-rejected");
      assert.match(error.message, /明確拒絕.*HTTP 422/);
      assert.match(error.message, /language is not supported/);
      assert.match(error.message, /未轉送雲端/);
      return true;
    });
  assert.equal(rejectionPosts, 1, "an explicit HTTP rejection is not retried");
});

test("HearLens exposes Edison only as an opt-in batch provider and preserves Gemini AUTO", () => {
  assert.equal(resolveSttProviderId("auto", "https://example.test/token"), STT_PROVIDER_IDS.GEMINI);
  assert.equal(resolveSttProviderId("edison-local-asr", "https://example.test/token"), "edison-local-asr");
  const provider = createSttProvider({ provider: "edison-local-asr", edisonModel: "qwen3-asr-1.7b-q8",
    inputMode: "adaptive", captureMode: "voice", inputDeviceId: "selected-device",
    normalizationConfig: { maxGain: 4 } });
  assert.ok(provider instanceof EdisonLocalAsrProvider);
  assert.equal(provider.model, "qwen3-asr-1.7b-q8");
  assert.equal(provider.inputMode, "adaptive");
  assert.equal(provider.captureMode, "voice");
  assert.equal(provider.inputDeviceId, "selected-device");
  assert.equal(provider.normalizationConfig.maxGain, 4);
  assert.equal(validateEdisonLocalSelection({ endpoint: "http://127.0.0.1:8765", model: "breeze-asr-26-q5",
    languageMode: "auto", pageUrl: "http://localhost:8080/" }), "http://127.0.0.1:8765");
  assert.throws(() => validateEdisonLocalSelection({ endpoint: "http://127.0.0.1:8765", model: "unknown",
    languageMode: "auto", pageUrl: "http://localhost:8080/" }));
  globalThis.window = {};
  try {
    const capabilities = describeSttCapabilities();
    assert.equal(capabilities.edisonLocalBatch, true);
    assert.equal(capabilities.edisonLocalStreaming, false);
  } finally {
    delete globalThis.window;
  }
});

test("Edison local provider sends VAD-delimited microphone segments while listening", async () => {
  const previousWindow = globalThis.window;
  const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  let processor;
  const stoppedTracks = { count: 0 };
  const microphone = { kind: "audio", readyState: "live", stop: () => { stoppedTracks.count += 1; },
    getSettings: () => ({ deviceId: "private-mic-id", channelCount: 2, sampleRate: 48_000 }) };
  let requestedConstraints;
  class FakeNode {
    connect() {}
    disconnect() {}
  }
  class FakeAudioContext {
    constructor() { this.sampleRate = 16_000; this.state = "running"; }
    createMediaStreamSource() { return new FakeNode(); }
    createScriptProcessor() { processor = new FakeNode(); return processor; }
    createGain() { const node = new FakeNode(); node.gain = { value: 1 }; return node; }
    async resume() {}
    async close() { this.state = "closed"; }
  }
  globalThis.window = {
    location: { href: "http://localhost:8080/" },
    AudioContext: FakeAudioContext,
    setTimeout,
    clearTimeout,
  };
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { mediaDevices: { getUserMedia: async constraints => {
      requestedConstraints = constraints.audio;
      return { getTracks: () => [microphone], getAudioTracks: () => [microphone] };
    } } },
  });
  const requests = [];
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async (url, options = {}) => {
    requests.push({ url, options });
    if (url.endsWith("/health")) return { ok: true };
    if (url.endsWith("/api/v1/asr/status")) return { ok: true, json: async () => ({ status: "available",
      active_model_id: "breeze-asr-26-q5" }) };
    return { ok: true, json: async () => ({ text: "本機字幕測試", duration: 1.5,
        segments: [{ start: 0, end: 1.5, text: "本機字幕測試" }] }) };
  };
  const finals = [];
  const statuses = [];
  const debugEvents = [];
  try {
    const provider = new EdisonLocalAsrProvider({
      endpoint: "http://127.0.0.1:8765",
      model: "breeze-asr-26-q5",
      inputDeviceId: "private-mic-id",
      inputMode: "adaptive",
      captureMode: "raw",
      onFinal: value => finals.push(value),
      onStatus: value => statuses.push(value),
      onDebug: value => debugEvents.push(value),
    });
    await provider.start();
    const voice = speechLikeSamples();
    const silence = new Float32Array(4096);
    const emit = samples => processor.onaudioprocess({ inputBuffer: {
      numberOfChannels: 1, getChannelData: () => samples,
    } });
    for (let i = 0; i < 4; i += 1) emit(voice);
    emit(silence);
    emit(silence);
    await provider.stop();
    assert.equal(requests.filter(item => item.url.endsWith("/v1/audio/transcriptions")).length, 1);
    assert.equal(requests.filter(item => item.url.endsWith("/api/v1/asr/status")).length, 1);
    assert.deepEqual(requestedConstraints.deviceId, { exact: "private-mic-id" });
    assert.equal(debugEvents.find(item => item.event === "capture-settings")?.detail.includes('"selectedDeviceMatched":true'), true);
    assert.match(debugEvents.find(item => item.event === "input-profile")?.detail || "", /adaptive/);
    assert.equal(requests.filter(item => item.url.includes("/models/") && item.url.endsWith("/load")).length, 0);
    assert.equal(finals[0]?.text, "本機字幕測試");
    assert.ok(statuses.some(value => value.state === "processing"));
    assert.ok(statuses.some(value => value.state === "stopped"));
    assert.equal(stoppedTracks.count, 1);
  } finally {
    globalThis.fetch = previousFetch;
    globalThis.window = previousWindow;
    if (previousNavigator) Object.defineProperty(globalThis, "navigator", previousNavigator);
    else delete globalThis.navigator;
  }
});

test("sustained digital silence does not create Edison ASR tasks", async () => {
  const previousWindow = globalThis.window;
  const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const previousFetch = globalThis.fetch;
  let processor;
  class FakeNode { connect() {} disconnect() {} }
  class FakeAudioContext {
    constructor() { this.sampleRate = 16_000; this.state = "running"; this.destination = {}; }
    createMediaStreamSource() { return new FakeNode(); }
    createScriptProcessor() { processor = new FakeNode(); return processor; }
    createGain() { return Object.assign(new FakeNode(), { gain: { value: 0 } }); }
    async resume() {}
    async close() { this.state = "closed"; }
  }
  globalThis.window = { location: { href: "http://localhost:8080/" }, AudioContext: FakeAudioContext,
    setTimeout, clearTimeout };
  Object.defineProperty(globalThis, "navigator", { configurable: true,
    value: { mediaDevices: { getUserMedia: async () => ({
      getTracks: () => [{ stop() {} }],
    }) } } });
  const requests = [];
  globalThis.fetch = async (url, options = {}) => {
    requests.push({ url, options });
    if (url.endsWith("/health")) return { ok: true };
    if (url.endsWith("/api/v1/asr/status")) return { ok: true, json: async () => ({ status: "available",
      active_model_id: "breeze-asr-26-q5" }) };
    return { ok: true, json: async () => ({ text: "unexpected" }) };
  };
  try {
    const provider = new EdisonLocalAsrProvider({ endpoint: "http://127.0.0.1:8765",
      model: "breeze-asr-26-q5" });
    await provider.start();
    const silence = new Float32Array(4096);
    for (let i = 0; i < 32; i += 1) {
      processor.onaudioprocess({ inputBuffer: { numberOfChannels: 1,
        getChannelData: () => silence } });
    }
    await provider.stop();
    assert.equal(requests.filter(item => item.url.endsWith("/v1/audio/transcriptions")).length, 0);
    assert.equal(provider.pendingSegments.length, 0);
  } finally {
    globalThis.fetch = previousFetch;
    globalThis.window = previousWindow;
    if (previousNavigator) Object.defineProperty(globalThis, "navigator", previousNavigator);
    else delete globalThis.navigator;
  }
});

test("a repeated phrase after VAD silence is not removed as cross-segment overlap", async () => {
  const previousWindow = globalThis.window;
  const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const previousFetch = globalThis.fetch;
  let processor;
  let transcriptionCalls = 0;
  class FakeNode { connect() {} disconnect() {} }
  class FakeAudioContext {
    constructor() { this.sampleRate = 16_000; this.state = "running"; this.destination = {}; }
    createMediaStreamSource() { return new FakeNode(); }
    createScriptProcessor() { processor = new FakeNode(); return processor; }
    createGain() { return Object.assign(new FakeNode(), { gain: { value: 1 } }); }
    async resume() {}
    async close() { this.state = "closed"; }
  }
  globalThis.window = { location: { href: "http://localhost:8080/" }, AudioContext: FakeAudioContext, setTimeout, clearTimeout };
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }) } },
  });
  globalThis.fetch = async url => {
    if (url.endsWith("/health")) return { ok: true };
    if (url.endsWith("/api/v1/asr/status")) {
      return { ok: true, json: async () => ({ status: "available", active_model_id: "breeze-asr-26-q5" }) };
    }
    if (url.endsWith("/v1/audio/transcriptions")) {
      transcriptionCalls += 1;
      return { ok: true, json: async () => ({ text: "yes", duration: 0.5,
        segments: [{ start: 0, end: 0.5, text: "yes" }] }) };
    }
    throw new Error(`unexpected request: ${url}`);
  };
  const finals = [];
  const provider = new EdisonLocalAsrProvider({ endpoint: "http://127.0.0.1:8765", model: "breeze-asr-26-q5",
    onFinal: item => finals.push(item.text) });
  const voice = speechLikeSamples(4096, 0.25);
  const silence = new Float32Array(4096);
  const emit = samples => processor.onaudioprocess({ inputBuffer: { getChannelData: () => samples } });
  try {
    await provider.start();
    for (let utterance = 0; utterance < 2; utterance += 1) {
      emit(voice);
      emit(voice);
      emit(silence);
      emit(silence);
      emit(silence);
      await provider.drainQueue();
    }
    assert.equal(transcriptionCalls, 2);
    assert.deepEqual(finals, ["yes", "yes"], "a VAD-separated repeated word is new speech, not overlap");
  } finally {
    await provider.dispose();
    globalThis.fetch = previousFetch;
    globalThis.window = previousWindow;
    if (previousNavigator) Object.defineProperty(globalThis, "navigator", previousNavigator);
    else delete globalThis.navigator;
  }
});

test("overlap dedupe remains active across max-duration splits of one utterance", async () => {
  const previousWindow = globalThis.window;
  const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const previousFetch = globalThis.fetch;
  let processor;
  let transcriptionCalls = 0;
  class FakeNode { connect() {} disconnect() {} }
  class FakeAudioContext {
    constructor() { this.sampleRate = 16_000; this.state = "running"; this.destination = {}; }
    createMediaStreamSource() { return new FakeNode(); }
    createScriptProcessor() { processor = new FakeNode(); return processor; }
    createGain() { return Object.assign(new FakeNode(), { gain: { value: 1 } }); }
    async resume() {}
    async close() { this.state = "closed"; }
  }
  globalThis.window = { location: { href: "http://localhost:8080/" }, AudioContext: FakeAudioContext, setTimeout, clearTimeout };
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }) } },
  });
  globalThis.fetch = async url => {
    if (url.endsWith("/health")) return { ok: true };
    if (url.endsWith("/api/v1/asr/status")) {
      return { ok: true, json: async () => ({ status: "available", active_model_id: "breeze-asr-26-q5" }) };
    }
    if (url.endsWith("/v1/audio/transcriptions")) {
      transcriptionCalls += 1;
      const text = transcriptionCalls === 1 ? "hello there" : "there again";
      return { ok: true, json: async () => ({ text, duration: 1, segments: [{ start: 0, end: 1, text }] }) };
    }
    throw new Error(`unexpected request: ${url}`);
  };
  const finals = [];
  const provider = new EdisonLocalAsrProvider({ endpoint: "http://127.0.0.1:8765", model: "breeze-asr-26-q5",
    onFinal: item => finals.push(item.text) });
  const voice = speechLikeSamples(4096, 0.25);
  const silence = new Float32Array(4096);
  const emit = samples => processor.onaudioprocess({ inputBuffer: { getChannelData: () => samples } });
  try {
    await provider.start();
    for (let i = 0; i < 10; i += 1) emit(voice);
    emit(voice);
    emit(silence);
    emit(silence);
    emit(silence);
    await provider.drainQueue();
    assert.equal(transcriptionCalls, 2);
    assert.deepEqual(finals, ["hello there", "again"], "the intentional 250 ms split overlap is still deduplicated");
  } finally {
    await provider.dispose();
    globalThis.fetch = previousFetch;
    globalThis.window = previousWindow;
    if (previousNavigator) Object.defineProperty(globalThis, "navigator", previousNavigator);
    else delete globalThis.navigator;
  }
});

test("an ended Edison microphone track fail-stops and releases the active capture", async () => {
  const previousWindow = globalThis.window;
  const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const previousFetch = globalThis.fetch;
  let endedListener;
  let stoppedTracks = 0;
  let closedContexts = 0;
  let resolveError;
  const errorReceived = new Promise(resolve => { resolveError = resolve; });
  class FakeNode { connect() {} disconnect() {} }
  class FakeAudioContext {
    constructor() { this.sampleRate = 16_000; this.state = "running"; }
    createMediaStreamSource() { return new FakeNode(); }
    createScriptProcessor() { return new FakeNode(); }
    createGain() { return Object.assign(new FakeNode(), { gain: { value: 1 } }); }
    async resume() {}
    async close() { this.state = "closed"; closedContexts += 1; }
  }
  const track = {
    readyState: "live",
    addEventListener(type, listener) { if (type === "ended") endedListener = listener; },
    removeEventListener(type, listener) { if (type === "ended" && endedListener === listener) endedListener = null; },
    stop() { stoppedTracks += 1; this.readyState = "ended"; },
  };
  globalThis.window = { location: { href: "http://localhost:8080/" }, AudioContext: FakeAudioContext, setTimeout, clearTimeout };
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [track] }) } },
  });
  globalThis.fetch = async url => url.endsWith("/health")
    ? { ok: true }
    : { ok: true, json: async () => ({ status: "available", active_model_id: "breeze-asr-26-q5" }) };
  let provider;
  const errors = [];
  const statuses = [];
  try {
    provider = new EdisonLocalAsrProvider({
      endpoint: "http://127.0.0.1:8765",
      model: "breeze-asr-26-q5",
      onError: value => { errors.push(value); resolveError(); },
      onStatus: value => statuses.push(value),
    });
    await provider.start();
    assert.equal(provider.active, true);
    assert.equal(typeof endedListener, "function", "provider subscribes to the microphone track ended event");

    track.readyState = "ended";
    endedListener();
    await errorReceived;

    assert.equal(provider.active, false);
    assert.equal(provider.fatalError, true);
    assert.equal(errors.length, 1);
    assert.equal(errors[0].fatal, true);
    assert.match(errors[0].message, /麥克風串流已中斷/);
    assert.equal(stoppedTracks, 1);
    assert.equal(closedContexts, 1);
    assert.ok(statuses.some(value => value.state === "error"));
  } finally {
    await provider?.dispose();
    globalThis.fetch = previousFetch;
    globalThis.window = previousWindow;
    if (previousNavigator) Object.defineProperty(globalThis, "navigator", previousNavigator);
    else delete globalThis.navigator;
  }
});

test("an already-ended Edison microphone track is rejected before creating an AudioContext", async () => {
  const previousWindow = globalThis.window;
  const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const previousFetch = globalThis.fetch;
  let contextsCreated = 0;
  let stoppedTracks = 0;
  class FakeNode { connect() {} disconnect() {} }
  class FakeAudioContext {
    constructor() { contextsCreated += 1; this.sampleRate = 16_000; this.state = "running"; this.destination = {}; }
    createMediaStreamSource() { return new FakeNode(); }
    createScriptProcessor() { return new FakeNode(); }
    createGain() { return Object.assign(new FakeNode(), { gain: { value: 1 } }); }
    async close() { this.state = "closed"; }
  }
  const track = {
    readyState: "ended",
    stop() { stoppedTracks += 1; },
  };
  globalThis.window = { location: { href: "http://localhost:8080/" }, AudioContext: FakeAudioContext, setTimeout, clearTimeout };
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [track] }) } },
  });
  globalThis.fetch = async url => url.endsWith("/health")
    ? { ok: true }
    : { ok: true, json: async () => ({ status: "available", active_model_id: "breeze-asr-26-q5" }) };
  const provider = new EdisonLocalAsrProvider({ endpoint: "http://127.0.0.1:8765", model: "breeze-asr-26-q5" });
  try {
    await assert.rejects(() => provider.start(), /麥克風串流已中斷/);
    assert.equal(contextsCreated, 0, "an unusable track must be rejected before allocating an audio graph");
    assert.equal(stoppedTracks, 1, "the rejected stream is released");
    assert.equal(provider.active, false);
  } finally {
    await provider.dispose();
    globalThis.fetch = previousFetch;
    globalThis.window = previousWindow;
    if (previousNavigator) Object.defineProperty(globalThis, "navigator", previousNavigator);
    else delete globalThis.navigator;
  }
});

test("a muted Edison microphone track pauses capture and resumes without ending the session", async () => {
  const previousWindow = globalThis.window;
  const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const previousFetch = globalThis.fetch;
  const listeners = new Map();
  let processor;
  let stoppedTracks = 0;
  let transcriptionRequests = 0;
  class FakeNode { connect() {} disconnect() {} }
  class FakeAudioContext {
    constructor() { this.sampleRate = 16_000; this.state = "running"; this.destination = {}; }
    createMediaStreamSource() { return new FakeNode(); }
    createScriptProcessor() { processor = new FakeNode(); return processor; }
    createGain() { return Object.assign(new FakeNode(), { gain: { value: 1 } }); }
    async resume() {}
    async close() { this.state = "closed"; }
  }
  const track = {
    kind: "audio",
    readyState: "live",
    muted: false,
    addEventListener(type, listener) { listeners.set(type, listener); },
    removeEventListener(type, listener) { if (listeners.get(type) === listener) listeners.delete(type); },
    stop() { stoppedTracks += 1; this.readyState = "ended"; },
  };
  globalThis.window = { location: { href: "http://localhost:8080/" }, AudioContext: FakeAudioContext, setTimeout, clearTimeout };
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [track], getAudioTracks: () => [track] }) } },
  });
  globalThis.fetch = async url => {
    if (url.endsWith("/health")) return { ok: true };
    if (url.endsWith("/api/v1/asr/status")) {
      return { ok: true, json: async () => ({ status: "available", active_model_id: "breeze-asr-26-q5" }) };
    }
    if (url.endsWith("/v1/audio/transcriptions")) {
      transcriptionRequests += 1;
      return { ok: true, json: async () => ({ text: "unexpected", segments: [{ start: 0, text: "unexpected" }] }) };
    }
    throw new Error(`unexpected request: ${url}`);
  };
  const statuses = [];
  const provider = new EdisonLocalAsrProvider({ endpoint: "http://127.0.0.1:8765", model: "breeze-asr-26-q5",
    onStatus: value => statuses.push(value) });
  try {
    await provider.start();
    assert.equal(statuses.at(-1).state, "listening");
    assert.equal(typeof listeners.get("mute"), "function", "provider observes a temporary track mute");
    assert.equal(typeof listeners.get("unmute"), "function", "provider observes input recovery");

    track.muted = true;
    listeners.get("mute")();
    assert.equal(statuses.at(-1).state, "processing");
    assert.match(statuses.at(-1).label, /麥克風.*暫停/);
    const voice = speechLikeSamples(4096, 0.25);
    const samplesBeforeMute = provider.totalCaptureSamples;
    processor.onaudioprocess({ inputBuffer: { getChannelData: () => voice } });
    assert.equal(provider.currentSpeechSamples, 0, "muted input is not appended to an ASR segment");
    assert.ok(provider.preRoll.every(sample => sample === 0), "muted audio is replaced with silence");
    assert.equal(provider.pendingSegments.length, 0);
    assert.equal(transcriptionRequests, 0, "the fake voice present during mute is never submitted to Edison");
    assert.equal(provider.totalCaptureSamples, samplesBeforeMute + voice.length,
      "synthetic silence advances the sample clock so later captions keep session time");
    assert.equal(provider.active, true, "a temporary mute does not fail-stop the local session");

    track.muted = false;
    listeners.get("unmute")();
    assert.equal(statuses.at(-1).state, "listening");
    assert.equal(provider.active, true);
    await provider.dispose();
    assert.equal(stoppedTracks, 1);
    assert.equal(listeners.size, 0, "track state listeners are removed during teardown");
  } finally {
    await provider.dispose();
    globalThis.fetch = previousFetch;
    globalThis.window = previousWindow;
    if (previousNavigator) Object.defineProperty(globalThis, "navigator", previousNavigator);
    else delete globalThis.navigator;
  }
});

test("a long pause after a maximum segment does not prepend stale speech to the next utterance", async () => {
  const previousWindow = globalThis.window;
  const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const previousFetch = globalThis.fetch;
  let processor;
  const submittedFirstSamples = [];
  class FakeNode { connect() {} disconnect() {} }
  class FakeAudioContext {
    constructor() { this.sampleRate = 16_000; this.state = "running"; }
    createMediaStreamSource() { return new FakeNode(); }
    createScriptProcessor() { processor = new FakeNode(); return processor; }
    createGain() { return Object.assign(new FakeNode(), { gain: { value: 1 } }); }
    async resume() {}
    async close() { this.state = "closed"; }
  }
  globalThis.window = {
    location: { href: "http://localhost:8080/" },
    AudioContext: FakeAudioContext,
    setTimeout,
    clearTimeout,
  };
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }) } },
  });
  globalThis.fetch = async (url, options = {}) => {
    if (url.endsWith("/health")) return { ok: true };
    if (url.endsWith("/api/v1/asr/status")) {
      return { ok: true, json: async () => ({ status: "available", active_model_id: "breeze-asr-26-q5" }) };
    }
    if (url.endsWith("/v1/audio/transcriptions")) {
      const wav = options.body.get("file");
      const view = new DataView(await wav.arrayBuffer());
      submittedFirstSamples.push(view.getInt16(44, true));
      return { ok: true, json: async () => ({ text: "合成字幕", segments: [{ start: 0, end: 1, text: "合成字幕" }] }) };
    }
    throw new Error(`unexpected request: ${url}`);
  };
  let provider;
  try {
    provider = new EdisonLocalAsrProvider({ endpoint: "http://127.0.0.1:8765", model: "breeze-asr-26-q5" });
    await provider.start();
    const voice = speechLikeSamples(4096, 0.25);
    const silence = new Float32Array(4096);
    const emit = samples => processor.onaudioprocess({ inputBuffer: { getChannelData: () => samples } });

    for (let i = 0; i < 10; i += 1) emit(voice);
    await provider.drainQueue();
    emit(silence);
    emit(silence);
    emit(silence);
    emit(silence);
    emit(voice);
    emit(silence);
    emit(silence);
    emit(silence);
    emit(silence);
    await provider.drainQueue();

    assert.ok(submittedFirstSamples.length >= 2);
    assert.equal(submittedFirstSamples.at(-1), 0,
      "a new utterance after the VAD hangover starts with its silent pre-roll, not the prior segment overlap");
  } finally {
    await provider?.dispose();
    globalThis.fetch = previousFetch;
    globalThis.window = previousWindow;
    if (previousNavigator) Object.defineProperty(globalThis, "navigator", previousNavigator);
    else delete globalThis.navigator;
  }
});

test("stopping during startup aborts health checks without reporting an error", async () => {
  const previousWindow = globalThis.window;
  const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const previousFetch = globalThis.fetch;
  let healthSignal;
  let healthStartedResolve;
  const healthStarted = new Promise(resolve => { healthStartedResolve = resolve; });
  globalThis.window = { location: { href: "http://localhost:8080/" }, AudioContext: class {}, setTimeout, clearTimeout };
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { mediaDevices: { getUserMedia: async () => { throw new Error("must not request microphone"); } } },
  });
  globalThis.fetch = (url, options = {}) => {
    if (url.endsWith("/health")) {
      healthSignal = options.signal;
      healthStartedResolve();
      return new Promise((resolve, reject) => options.signal.addEventListener("abort", () => {
        reject(new DOMException("aborted", "AbortError"));
      }, { once: true }));
    }
    throw new Error(`unexpected request: ${url}`);
  };
  const statuses = [];
  const errors = [];
  try {
    const provider = new EdisonLocalAsrProvider({
      endpoint: "http://127.0.0.1:8765",
      model: "breeze-asr-26-q5",
      onStatus: value => statuses.push(value),
      onError: value => errors.push(value),
    });
    const starting = provider.start();
    await healthStarted;
    await provider.stop();
    await starting;
    assert.equal(healthSignal.aborted, true);
    assert.equal(provider.active, false);
    assert.ok(statuses.some(value => value.state === "stopped"));
    assert.equal(errors.length, 0);
  } finally {
    globalThis.fetch = previousFetch;
    globalThis.window = previousWindow;
    if (previousNavigator) Object.defineProperty(globalThis, "navigator", previousNavigator);
    else delete globalThis.navigator;
  }
});

test("stopping during microphone permission stops a stream granted later", async () => {
  const previousWindow = globalThis.window;
  const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const previousFetch = globalThis.fetch;
  let resolveStream;
  let getUserMediaStartedResolve;
  const getUserMediaStarted = new Promise(resolve => { getUserMediaStartedResolve = resolve; });
  let stoppedTracks = 0;
  let contextsCreated = 0;
  class FakeNode { connect() {} disconnect() {} }
  class FakeAudioContext {
    constructor() { contextsCreated += 1; this.sampleRate = 16_000; this.state = "running"; }
    createMediaStreamSource() { return new FakeNode(); }
    createScriptProcessor() { return new FakeNode(); }
    createGain() { return Object.assign(new FakeNode(), { gain: { value: 1 } }); }
    async resume() {}
    async close() { this.state = "closed"; }
  }
  globalThis.window = { location: { href: "http://localhost:8080/" }, AudioContext: FakeAudioContext, setTimeout, clearTimeout };
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { mediaDevices: { getUserMedia: () => {
      getUserMediaStartedResolve();
      return new Promise(resolve => { resolveStream = resolve; });
    } } },
  });
  globalThis.fetch = async url => url.endsWith("/health")
    ? { ok: true }
    : { ok: true, json: async () => ({ status: "available", active_model_id: "breeze-asr-26-q5" }) };
  const statuses = [];
  try {
    const provider = new EdisonLocalAsrProvider({
      endpoint: "http://127.0.0.1:8765",
      model: "breeze-asr-26-q5",
      onStatus: value => statuses.push(value),
    });
    const starting = provider.start();
    await getUserMediaStarted;
    await provider.stop();
    resolveStream({ getTracks: () => [{ stop: () => { stoppedTracks += 1; } }] });
    await starting;
    assert.equal(stoppedTracks, 1);
    assert.equal(contextsCreated, 0);
    assert.equal(provider.active, false);
    assert.ok(statuses.some(value => value.state === "stopped"));
    assert.equal(statuses.some(value => value.state === "listening"), false);
  } finally {
    if (resolveStream && stoppedTracks === 0) resolveStream({ getTracks: () => [{ stop: () => { stoppedTracks += 1; } }] });
    globalThis.fetch = previousFetch;
    globalThis.window = previousWindow;
    if (previousNavigator) Object.defineProperty(globalThis, "navigator", previousNavigator);
    else delete globalThis.navigator;
  }
});

test("dispose drains an aborted generation before restart and ignores its late transcript", async () => {
  const previousWindow = globalThis.window;
  const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const previousFetch = globalThis.fetch;
  let rejectTranscriptionBody;
  let requestStartedResolve;
  const requestStarted = new Promise(resolve => { requestStartedResolve = resolve; });
  let transcriptionSignal;
  let stoppedTracks = 0;
  let disposeFinished = false;
  let drainPromise;
  let disposePromise;
  class FakeNode { connect() {} disconnect() {} }
  class FakeAudioContext {
    constructor() { this.sampleRate = 16_000; this.state = "running"; }
    createMediaStreamSource() { return new FakeNode(); }
    createScriptProcessor() { return new FakeNode(); }
    createGain() { return Object.assign(new FakeNode(), { gain: { value: 1 } }); }
    async resume() {}
    async close() { this.state = "closed"; }
  }
  globalThis.window = { location: { href: "http://localhost:8080/" }, AudioContext: FakeAudioContext, setTimeout, clearTimeout };
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { mediaDevices: { getUserMedia: async () => ({
      getTracks: () => [{ stop: () => { stoppedTracks += 1; } }],
    }) } },
  });
  globalThis.fetch = async (url, options = {}) => {
    if (url.endsWith("/health")) return { ok: true };
    if (url.endsWith("/api/v1/asr/status")) {
      return { ok: true, json: async () => ({ status: "available", active_model_id: "breeze-asr-26-q5" }) };
    }
    if (url.endsWith("/v1/audio/transcriptions")) {
      transcriptionSignal = options.signal;
      return { ok: true, json: () => new Promise((_resolve, reject) => {
        rejectTranscriptionBody = reject;
        requestStartedResolve();
        options.signal.addEventListener("abort", () => {
          setTimeout(() => reject(new DOMException("aborted", "AbortError")), 10);
        }, { once: true });
      }) };
    }
    throw new Error(`unexpected request: ${url}`);
  };
  const finals = [];
  const errors = [];
  try {
    const provider = new EdisonLocalAsrProvider({
      endpoint: "http://127.0.0.1:8765",
      model: "breeze-asr-26-q5",
      onFinal: value => finals.push(value),
      onError: value => errors.push(value),
    });
    provider.pendingSegments.push({
      chunks: [new Float32Array([0.25, 0.5])],
      duration: 2 / 16_000,
      timestamp: 1234,
    });
    drainPromise = provider.drainQueue();
    await requestStarted;
    disposePromise = provider.dispose().then(() => { disposeFinished = true; });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(transcriptionSignal.aborted, true);
    assert.equal(disposeFinished, false);

    await Promise.all([drainPromise, disposePromise]);
    assert.equal(provider.drainPromise, null);
    assert.deepEqual(finals, []);
    assert.deepEqual(errors, [], "disposing a cancelled request must not report a local service failure");

    await provider.start();
    assert.equal(provider.active, true);
    assert.deepEqual(finals, []);
    assert.deepEqual(errors, []);
    await provider.dispose();
    assert.equal(stoppedTracks, 1);
  } finally {
    rejectTranscriptionBody?.(new DOMException("aborted", "AbortError"));
    if (disposePromise) await disposePromise;
    if (drainPromise) await drainPromise;
    globalThis.fetch = previousFetch;
    globalThis.window = previousWindow;
    if (previousNavigator) Object.defineProperty(globalThis, "navigator", previousNavigator);
    else delete globalThis.navigator;
  }
});

test("a failed local request fail-stops without retry, then an explicit restart recovers cleanly", async () => {
  const previousWindow = globalThis.window;
  const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const previousFetch = globalThis.fetch;
  let transcriptionCalls = 0;
  let getUserMediaCalls = 0;
  let stoppedTracks = 0;
  let closedContexts = 0;
  class FakeNode { connect() {} disconnect() {} }
  class FakeAudioContext {
    constructor() { this.sampleRate = 16_000; this.state = "running"; }
    createMediaStreamSource() { return new FakeNode(); }
    createScriptProcessor() { return new FakeNode(); }
    createGain() { return Object.assign(new FakeNode(), { gain: { value: 1 } }); }
    async resume() {}
    async close() { this.state = "closed"; closedContexts += 1; }
  }
  globalThis.window = { location: { href: "http://localhost:8080/" }, AudioContext: FakeAudioContext, setTimeout, clearTimeout };
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { mediaDevices: { getUserMedia: async () => {
      getUserMediaCalls += 1;
      return { getTracks: () => [{ stop: () => { stoppedTracks += 1; } }] };
    } } },
  });
  globalThis.fetch = async (url) => {
    if (url.endsWith("/health")) return { ok: true };
    if (url.endsWith("/api/v1/asr/status")) {
      return { ok: true, json: async () => ({ status: "available", active_model_id: "breeze-asr-26-q5" }) };
    }
    if (url.endsWith("/v1/audio/transcriptions")) {
      transcriptionCalls += 1;
      if (transcriptionCalls === 1) {
        return { ok: true, json: async () => ({ text: "上一段字幕", segments: [{ start: 0, end: 1, text: "上一段字幕" }] }) };
      }
      if (transcriptionCalls === 2) {
        throw new TypeError("connection reset after Edison accepted the task");
      }
      return { ok: true, json: async () => ({ text: "上一段字幕與新內容", segments: [{ start: 0, end: 1, text: "上一段字幕與新內容" }] }) };
    }
    throw new Error(`unexpected request: ${url}`);
  };
  const finals = [];
  const errors = [];
  const statuses = [];
  try {
    const provider = new EdisonLocalAsrProvider({
      endpoint: "http://127.0.0.1:8765",
      model: "breeze-asr-26-q5",
      onFinal: value => finals.push(value),
      onError: value => errors.push(value),
      onStatus: value => statuses.push(value),
    });
    const queueSegment = text => provider.pendingSegments.push({
      chunks: [new Float32Array([0.25, 0.5])],
      duration: 2 / 16_000,
      timestamp: 1234 + text.length,
    });

    await provider.start();
    queueSegment("first");
    await provider.drainQueue();
    assert.deepEqual(finals.map(item => item.text), ["上一段字幕"]);

    queueSegment("failure");
    await provider.drainQueue();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(transcriptionCalls, 2, "a failed segment is not automatically retried");
    assert.equal(provider.active, false);
    assert.equal(provider.fatalError, true);
    assert.equal(provider.pendingSegments.length, 0);
    assert.equal(stoppedTracks, 1, "the failed session releases its capture");
    assert.equal(errors.length, 1);
    assert.equal(errors[0].fatal, true);
    assert.equal(errors[0].code, "edison-request-outcome-unknown");
    assert.match(errors[0].message, /本機連線中斷/);
    assert.match(errors[0].message, /無法確認這段音訊是否已受理/);
    const failureStatus = statuses.at(-1);
    assert.equal(failureStatus.state, "error");
    await provider.stop();
    assert.equal(statuses.at(-1), failureStatus,
      "a later stop response must not replace the acceptance-uncertain error");

    await provider.start();
    assert.equal(provider.active, true);
    queueSegment("recovered");
    await provider.drainQueue();
    assert.deepEqual(finals.map(item => item.text), ["上一段字幕", "上一段字幕與新內容"],
      "the new session does not deduplicate against the prior session's transcript");
    assert.equal(transcriptionCalls, 3);
    assert.equal(getUserMediaCalls, 2, "capture resumes only after explicit start");
    assert.equal(errors.length, 1, "recovery does not erase the prior failure evidence");

    await provider.dispose();
    assert.equal(stoppedTracks, 2);
    assert.equal(closedContexts, 2);
  } finally {
    globalThis.fetch = previousFetch;
    globalThis.window = previousWindow;
    if (previousNavigator) Object.defineProperty(globalThis, "navigator", previousNavigator);
    else delete globalThis.navigator;
  }
});

test("Edison fatal cleanup still reports failure when track and AudioContext teardown throw", async () => {
  const errors = [];
  const statuses = [];
  let trackStopCalls = 0;
  let contextCloseCalls = 0;
  const provider = new EdisonLocalAsrProvider({
    onError: value => errors.push(value),
    onStatus: value => statuses.push(value),
  });
  provider.stream = { getTracks: () => [{ stop() {
    trackStopCalls += 1;
    throw new Error("synthetic track stop failure");
  } }] };
  provider.audioContext = {
    state: "running",
    async close() {
      contextCloseCalls += 1;
      throw new Error("synthetic AudioContext close failure");
    },
  };

  await provider.fail("synthetic-capture-failure", "synthetic capture failure", true);

  assert.equal(trackStopCalls, 1, "capture track cleanup is attempted");
  assert.equal(contextCloseCalls, 1, "AudioContext cleanup continues after track cleanup fails");
  assert.equal(errors.length, 1);
  assert.equal(errors[0].code, "synthetic-capture-failure");
  assert.equal(errors[0].fatal, true);
  assert.equal(statuses.at(-1).state, "error");
  assert.equal(statuses.at(-1).label, "synthetic capture failure");
  await provider.dispose();
});

test("cancelling microphone startup still stops later tracks after one stop throws", async () => {
  const previousWindow = globalThis.window;
  const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const previousFetch = globalThis.fetch;
  let resolveStream;
  let getUserMediaStartedResolve;
  const getUserMediaStarted = new Promise(resolve => { getUserMediaStartedResolve = resolve; });
  let firstStopCalls = 0;
  let secondStopCalls = 0;
  let contextsCreated = 0;
  class FakeAudioContext {
    constructor() { contextsCreated += 1; this.sampleRate = 16_000; this.state = "running"; }
  }
  globalThis.window = { location: { href: "http://localhost:8080/" }, AudioContext: FakeAudioContext, setTimeout, clearTimeout };
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { mediaDevices: { getUserMedia: () => {
      getUserMediaStartedResolve();
      return new Promise(resolve => { resolveStream = resolve; });
    } } },
  });
  globalThis.fetch = async url => url.endsWith("/health")
    ? { ok: true }
    : { ok: true, json: async () => ({ status: "available", active_model_id: "breeze-asr-26-q5" }) };
  const statuses = [];
  const errors = [];
  const provider = new EdisonLocalAsrProvider({
    endpoint: "http://127.0.0.1:8765",
    model: "breeze-asr-26-q5",
    onStatus: value => statuses.push(value),
    onError: value => errors.push(value),
  });
  try {
    const starting = provider.start();
    await getUserMediaStarted;
    await provider.stop();
    resolveStream({ getTracks: () => [
      { stop() { firstStopCalls += 1; throw new Error("synthetic stop failure"); } },
      { stop() { secondStopCalls += 1; } },
    ] });
    await starting;

    assert.equal(firstStopCalls, 1);
    assert.equal(secondStopCalls, 1, "one failed track does not skip later capture tracks");
    assert.equal(contextsCreated, 0, "cancelled startup never allocates an AudioContext");
    assert.equal(provider.active, false);
    assert.equal(errors.length, 0, "cancellation is not reclassified as a provider error");
    assert.equal(statuses.at(-1).state, "stopped");
  } finally {
    if (resolveStream && firstStopCalls === 0) {
      resolveStream({ getTracks: () => [{ stop() {} }] });
    }
    globalThis.fetch = previousFetch;
    globalThis.window = previousWindow;
    if (previousNavigator) Object.defineProperty(globalThis, "navigator", previousNavigator);
    else delete globalThis.navigator;
  }
});

test("Edison falls back to top-level text when response segments have no usable text", async () => {
  const previousWindow = globalThis.window;
  const previousFetch = globalThis.fetch;
  const finals = [];
  globalThis.window = { setTimeout, clearTimeout };
  globalThis.fetch = async url => url.endsWith("/health")
    ? { ok: true }
    : { ok: true, json: async () => ({
      text: "完整的頂層逐字稿",
      duration: 1,
      segments: [{ start: 0.2, text: 42 }, { start: 0.6, text: "   " }],
    }) };
  const provider = new EdisonLocalAsrProvider({ onFinal: value => finals.push(value) });
  provider.pendingSegments.push({ chunks: [new Float32Array([0.25])], duration: 1, timestamp: 4321 });
  try {
    await provider.drainQueue();

    assert.equal(finals.length, 1);
    assert.equal(finals[0].text, "完整的頂層逐字稿");
    assert.equal(finals[0].timestamp, 4321, "the canonical text uses the submitted audio segment start");
  } finally {
    await provider.dispose();
    globalThis.fetch = previousFetch;
    globalThis.window = previousWindow;
  }
});
