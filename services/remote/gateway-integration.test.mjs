import test from "node:test";
import assert from "node:assert/strict";
import { createServer, request } from "node:http";
import { createHash, randomBytes } from "node:crypto";
import { createGateway } from "./gateway.mjs";
import { createPasswordRecord } from "./password-sessions.mjs";

function listen(server) {
  return new Promise(resolve => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
}
function send(port, path, headers, method = "GET", body = "") {
  return new Promise((resolve, reject) => {
    const req = request({ hostname: "127.0.0.1", port, path, method, headers }, res => {
      let data = "";
      res.setEncoding("utf8"); res.on("data", chunk => { data += chunk; });
      res.on("end", () => resolve({ status: res.statusCode, body: data, headers: res.headers }));
    });
    req.on("error", reject); req.end(body);
  });
}

test("password protects control, ASR and WebSocket while the gateway limits upstream access", async () => {
  const calls = [], sockets = new Set();
  let loadFailure = null;
  const upstream = createServer((req, res) => {
    calls.push({ path: req.url, origin: req.headers.origin, cookie: req.headers.cookie, authorization: req.headers.authorization });
    req.resume();
    res.setHeader("content-type", "application/json");
    if (req.url.endsWith("/load") && loadFailure) {
      res.writeHead(loadFailure.status); return res.end(JSON.stringify({ detail: loadFailure.detail }));
    }
    if (req.url === "/api/v1/asr/status") res.end(JSON.stringify({
      qwen3_vllm: { loaded: true, model_id: "qwen3-asr-0.6b-vllm", state: "model_idle", private: "hidden" },
      models: [{ id: "qwen3-asr-0.6b-vllm", available: true }, { id: "other", available: true }],
    }));
    else res.end(JSON.stringify({ status: "ok", state: "accepted", private: "hidden" }));
  });
  upstream.on("upgrade", (req, socket) => {
    sockets.add(socket); socket.on("close", () => sockets.delete(socket));
    calls.push({ path: req.url, origin: req.headers.origin, cookie: req.headers.cookie, authorization: req.headers.authorization });
    const accept = createHash("sha1").update(req.headers["sec-websocket-key"] +
      "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
    socket.write("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: " + accept + "\r\n\r\n");
    socket.write(Buffer.from([0x81, 0x02, 0x6f, 0x6b]));
  });
  const upstreamPort = await listen(upstream);
  const origin = "https://hearlens.example.test", host = "hearlens.example.test";
  const password = "synthetic fixture password 123";
  let config = { controlPort: 18443, accessOrigin: origin, password: await createPasswordRecord(password) };
  let starts = 0, stops = 0, languageMode = "zh", captionMode = "live";
  const gateway = createGateway({ config, getAuthConfig: async () => config,
    upstreamUrl: "http://127.0.0.1:" + upstreamPort, isEnabled: () => true,
    getStatus: async () => ({ state: "running" }),
    getSettings: async () => ({ languageMode, captionMode }),
    saveSettings: async (value, mode) => { languageMode = value; captionMode = mode; return { languageMode, captionMode }; },
    start: async () => { starts++; return { state: "running" }; },
    stop: async () => { stops++; gateway.closeConnections(); return { state: "stopped" }; },
    servePage: (req, res) => res.end("page"),
  });
  const server = createServer((req, res) => void gateway.handleHttp(req, res, "remote"));
  server.on("upgrade", (req, socket, head) => void gateway.handleUpgrade(req, socket, head, "remote"));
  const port = await listen(server);
  const base = { host, origin, "content-type": "application/json" };
  const streamPath = "/api/v1/asr/stream/qwen3-asr-0.6b-vllm";
  function upgrade(headers) {
    return new Promise((resolve, reject) => {
      const req = request({ hostname: "127.0.0.1", port, path: streamPath,
        headers: { ...headers, connection: "Upgrade", upgrade: "websocket",
          "sec-websocket-version": "13", "sec-websocket-key": randomBytes(16).toString("base64") } });
      req.on("upgrade", (_res, socket, head) => {
        if (head.length) resolve({ status: 101, socket, data: head });
        else socket.once("data", data => resolve({ status: 101, socket, data }));
      });
      req.on("response", res => { res.resume(); resolve({ status: res.statusCode }); });
      req.on("error", reject); req.end();
    });
  }
  let stream;
  try {
    assert.equal((await send(port, "/api/control/status", base)).status, 401);
    assert.equal((await upgrade(base)).status, 401);
    assert.equal((await send(port, "/api/auth/login", { ...base, origin: "https://evil.example" }, "POST", JSON.stringify({ password }))).status, 403);
    assert.equal((await send(port, "/api/auth/login", base, "POST", JSON.stringify({ password: "wrong" }))).status, 401);
    const login = await send(port, "/api/auth/login", base, "POST", JSON.stringify({ password }));
    assert.equal(login.status, 200);
    const cookie = login.headers["set-cookie"][0].split(";")[0];
    assert.match(login.headers["set-cookie"][0], /; Secure$/);
    const headers = { ...base, cookie, authorization: "must-not-forward" };
    assert.equal((await send(port, "/api/control/start", { ...headers, origin: "https://evil.example" }, "POST", "{}")).status, 403);
    assert.equal((await send(port, "/api/control/start", headers, "POST", '{"unexpected":true}')).status, 400);
    assert.equal((await send(port, "/api/control/start", headers, "POST", "{}")).status, 200);
    assert.equal(starts, 1);
    assert.equal((await send(port, "/api/control/settings", headers, "POST",
      JSON.stringify({ languageMode: "en", password: "wrong" }))).status, 401);
    assert.equal(languageMode, "zh");
    assert.equal((await send(port, "/api/control/settings", headers, "POST",
      JSON.stringify({ languageMode: "invalid", password }))).status, 400);
    const saved = await send(port, "/api/control/settings", headers, "POST", JSON.stringify({ languageMode: "en", password }));
    assert.equal(saved.status, 200);
    assert.deepEqual(JSON.parse(saved.body), { languageMode: "en", captionMode: "live" });
    assert.equal((await send(port, "/api/control/settings", headers, "POST",
      JSON.stringify({ languageMode: "en", captionMode: "quality", password: "wrong" }))).status, 401);
    assert.equal(captionMode, "live");
    assert.equal((await send(port, "/api/control/settings", headers, "POST",
      JSON.stringify({ languageMode: "en", captionMode: "quality", password }))).status, 200);
    assert.equal(captionMode, "quality");
    assert.equal(JSON.parse((await send(port, "/api/control/settings", headers)).body).languageMode, "en");
    const loadPath = "/api/v1/asr/models/qwen3-asr-0.6b-vllm/load";
    loadFailure = { status: 409, detail: "available physical RAM 不足（RAM 100/1000 MiB）；拒絕模型工作。" };
    const blocked = await send(port, loadPath, headers, "POST", "{}");
    assert.equal(blocked.status, 409);
    assert.match(JSON.parse(blocked.body).error, /RAM/);
    loadFailure = { status: 403, detail: "private upstream detail" };
    const denied = await send(port, loadPath, headers, "POST", "{}");
    assert.equal(denied.status, 502);
    assert.match(JSON.parse(denied.body).error, /來源/);
    assert.ok(!denied.body.includes("private upstream detail"));
    loadFailure = null;
    const health = await send(port, "/health", headers);
    assert.deepEqual(JSON.parse(health.body), { status: "ok" });
    const status = JSON.parse((await send(port, "/api/v1/asr/status", headers)).body);
    assert.equal(status.models.length, 1);
    assert.equal(status.qwen3_vllm.private, undefined);
    assert.equal((await send(port, "/api/v1/asr/models/unload", headers, "POST")).status, 404);
    stream = await upgrade(headers);
    assert.equal(stream.status, 101);
    assert.equal(stream.data.subarray(-2).toString(), "ok");
    assert.equal(gateway.activeStreams, 1);
    assert.equal((await send(port, "/api/control/stop", headers, "POST", "{}")).status, 200);
    assert.equal(stops, 1);
    assert.ok(calls.every(call => call.origin === "http://127.0.0.1:" + upstreamPort && !call.authorization && !call.cookie));
    config = { ...config, password: await createPasswordRecord("another synthetic password 456") };
    assert.equal((await send(port, "/api/control/status", headers)).status, 401);
  } finally {
    stream?.socket?.destroy(); gateway.closeConnections();
    for (const socket of sockets) socket.destroy();
    await Promise.all([new Promise(resolve => server.close(resolve)), new Promise(resolve => upstream.close(resolve))]);
  }
});
