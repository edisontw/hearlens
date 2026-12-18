import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createGateway } from "./gateway.mjs";
import { createPasswordRecord } from "./password-sessions.mjs";
import { CaptionDiagnostics } from "../../apps/web/remote/diagnostics.mjs";
import { EdisonQwen3StreamProvider } from "../../apps/web/stt/providers/edison-qwen3-stream.mjs";
import { encodeWav16kMono, submitEdisonAudio, validateEdisonGatewayEndpoint } from "../../apps/web/stt/providers/edison-local-asr.mjs";

const listen = server => new Promise(resolve => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
const close = server => new Promise(resolve => { server.close(resolve); server.closeAllConnections?.(); });
const wav = () => encodeWav16kMono([new Float32Array(16000)]);
function form({ model = "qwen3-asr-1.7b-q8", transient = "true", audio = wav() } = {}) {
  const body = new FormData();
  body.append("file", audio, "fixture.wav");
  for (const [key, value] of Object.entries({ model, language: "zh", response_format: "verbose_json",
    task_class: "interactive", transient })) body.append(key, value);
  return body;
}

test("quality gateway restricts audio and requires confirmed transient cleanup", async () => {
  let capable = true, marker = true, deleted = false, uploads = 0, enabled = true, disableAfterHealth = false;
  const upstream = createServer(async (req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.url === "/api/v1/health") {
      if (disableAfterHealth) enabled = false;
      return res.end(JSON.stringify({ status: "ok",
        capabilities: { transient_transcription: { available: capable, purged_before_response: capable } } }));
    }
    if (req.url === "/v1/audio/transcriptions") {
      uploads++;
      assert.equal(req.headers.cookie, undefined);
      assert.equal(req.headers.authorization, undefined);
      const chunks = []; for await (const chunk of req) chunks.push(chunk);
      const data = await new Response(Buffer.concat(chunks), { headers: { "content-type": req.headers["content-type"] } }).formData();
      assert.equal(data.get("model"), "qwen3-asr-1.7b-q8");
      assert.equal(data.get("transient"), "true");
      if (marker) res.setHeader("x-edison-transient", "true");
      else res.setHeader("x-edison-task-id", "a".repeat(32));
      return res.end(JSON.stringify({ model: "qwen3-asr-1.7b-q8", text: "測試。",
        segments: [{ start: 0, end: 1, text: "測試。", private: "hidden" }], duration: 1, private: "hidden" }));
    }
    if (req.url === "/api/v1/tasks/" + "a".repeat(32)) {
      if (req.method === "DELETE") { deleted = true; return res.end("{}"); }
      res.statusCode = deleted ? 404 : 200; return res.end("{}");
    }
    res.statusCode = 404; res.end("{}");
  });
  const upstreamPort = await listen(upstream);
  let gateway;
  const server = createServer((req, res) => void gateway.handleHttp(req, res, "local"));
  const port = await listen(server), origin = "http://127.0.0.1:" + port;
  const password = "synthetic fixture password 123";
  gateway = createGateway({ config: { controlPort: port - 2, password: await createPasswordRecord(password) },
    upstreamUrl: "http://127.0.0.1:" + upstreamPort, isEnabled: () => enabled,
    getStatus: async () => ({}), start: async () => ({}), stop: async () => ({}), servePage: () => false });
  let cookie;
  const call = (path, body, extra = {}) => fetch(origin + path, { method: body ? "POST" : "GET",
    headers: { origin, ...(cookie ? { cookie } : {}), ...extra }, ...(body ? { body } : {}) });
  try {
    assert.equal((await call("/v1/audio/transcriptions", form())).status, 401);
    const login = await call("/api/auth/login", JSON.stringify({ password }), { "content-type": "application/json" });
    cookie = login.headers.get("set-cookie").split(";")[0];
    assert.equal((await call("/v1/audio/transcriptions", form(), { origin: "https://evil.example" })).status, 403);
    assert.equal((await call("/v1/audio/transcriptions", form({ model: "other" }))).status, 400);
    assert.equal((await call("/v1/audio/transcriptions", form({ transient: "false" }))).status, 400);
    assert.equal((await call("/v1/audio/transcriptions", form({ audio: new Blob(["bad"]) }))).status, 400);
    capable = false;
    assert.equal((await call("/v1/audio/transcriptions", form())).status, 503);
    assert.equal(uploads, 0);
    capable = true;
    disableAfterHealth = true;
    assert.equal((await call("/v1/audio/transcriptions", form())).status, 409);
    assert.equal(uploads, 0);
    enabled = true; disableAfterHealth = false;
    const result = await call("/v1/audio/transcriptions", form());
    assert.equal(result.status, 200);
    assert.equal(result.headers.get("x-edison-transient"), "true");
    const data = await result.json();
    assert.equal(data.text, "測試。");
    assert.equal(data.private, undefined);
    assert.equal(data.segments[0].private, undefined);
    marker = false;
    assert.equal((await call("/v1/audio/transcriptions", form())).status, 503);
    assert.equal(deleted, true);
    assert.equal(uploads, 2);
  } finally {
    gateway.closeConnections();
    await Promise.all([close(server), close(upstream)]);
  }
});

test("quality client requires cleanup capability and confirmation", async () => {
  let posts = 0;
  const fetchImpl = async (url, options) => {
    if (url.endsWith("/health")) return { ok: true, json: async () => ({
      capabilities: { transient_transcription: { available: true, purged_before_response: true } } }) };
    posts++;
    assert.equal(options.body.get("transient"), "true");
    return { ok: true, headers: new Headers(), json: async () => ({ text: "測試。" }) };
  };
  await assert.rejects(submitEdisonAudio({ endpoint: "https://hearlens.example.test",
    model: "qwen3-asr-1.7b-q8", wav: wav(), transient: true, fetchImpl }), /未確認暫存清理/);
  assert.equal(posts, 1);
  assert.throws(() => validateEdisonGatewayEndpoint("https://evil.example", "https://hearlens.example.test/",
    "https://hearlens.example.test"));
});

test("diagnostics keep only bounded codes and numeric latency", () => {
  let now = 0;
  const diagnostics = new CaptionDiagnostics({ now: () => now, limit: 3 });
  diagnostics.record("start", { code: "quality", text: "private" });
  now = 1000; diagnostics.record("caption", { latencyMs: 900, partial: true });
  now = 1100; diagnostics.record("caption", { latencyMs: 800, partial: true });
  diagnostics.record("interruption", { code: "qwen-stream-closed-1006" });
  diagnostics.record("interruption", { code: "private transcript with spaces" });
  assert.equal(diagnostics.events.length, 3);
  assert.equal(diagnostics.events.at(-1).code, "");
  assert.equal(JSON.stringify(diagnostics.events).includes("private"), false);
  assert.deepEqual(diagnostics.summary(), { count: 1, p95: 900 });
});

test("an unexpected WebSocket close stops capture even with normal close code", async () => {
  const oldWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  const oldNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  let socket, stopped = 0;
  const track = { kind: "audio", enabled: true, stop() { stopped++; }, addEventListener() {} };
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] };
  class Socket {
    static OPEN = 1;
    static CLOSING = 2;
    constructor() { socket = this; this.readyState = 1; queueMicrotask(() => this.onopen?.()); }
    send(value) {
      if (typeof value !== "string") return;
      const op = JSON.parse(value).op;
      if (op === "start" || op === "stop") queueMicrotask(() => this.onmessage?.({
        data: JSON.stringify({ type: op === "start" ? "started" : "final", text: "" }) }));
    }
    close(code = 1000) { this.readyState = 3; this.onclose?.({ code }); }
  }
  class AudioNode {
    constructor() {
      this.port = { close() {}, postMessage: message => queueMicrotask(() =>
        this.port.onmessage?.({ data: { type: message.type === "flush" ? "flushed" : "discarded" } })) };
    }
    connect() {} disconnect() {}
  }
  class Context {
    constructor() { this.state = "running"; this.sampleRate = 16000; this.audioWorklet = { addModule: async () => {} }; }
    createMediaStreamSource() { return new AudioNode(); }
    createGain() { const node = new AudioNode(); node.gain = { value: 1 }; return node; }
    close() { this.state = "closed"; return Promise.resolve(); }
  }
  Object.defineProperty(globalThis, "window", { configurable: true, value: {
    location: { href: "https://hearlens.example.test/" }, AudioContext: Context, AudioWorkletNode: AudioNode } });
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: {
    mediaDevices: { getUserMedia: async () => stream } } });
  try {
    for (const code of [1000, 1006]) {
      const errors = [];
      const provider = new EdisonQwen3StreamProvider({ endpoint: "https://hearlens.example.test",
        sameOrigin: true, allowedOrigin: "https://hearlens.example.test", WebSocketImpl: Socket,
        fetchImpl: async url => ({ ok: true, json: async () => url.endsWith("/health")
          ? { status: "ok" } : { qwen3_vllm: { loaded: true, model_id: "qwen3-asr-0.6b-vllm" } } }),
        onError: error => errors.push(error) });
      await provider.start();
      assert.equal(provider.active, true);
      socket.close(code);
      await new Promise(resolve => setTimeout(resolve, 0));
      assert.equal(provider.active, false);
      assert.equal(errors.length, 1);
      assert.equal(errors[0].code, "qwen-stream-closed-" + code);
      await provider.dispose();
    }
    assert.ok(stopped >= 2);
  } finally {
    if (oldWindow) Object.defineProperty(globalThis, "window", oldWindow); else delete globalThis.window;
    if (oldNavigator) Object.defineProperty(globalThis, "navigator", oldNavigator); else delete globalThis.navigator;
  }
});
