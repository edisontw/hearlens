import test from "node:test";
import assert from "node:assert/strict";
import { createServer, request } from "node:http";
import { createHash, randomBytes } from "node:crypto";
import { createGateway } from "./gateway.mjs";

function listen(server) {
  return new Promise(resolve => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
}
function get(port, path, headers, method = "GET", body = "") {
  return new Promise((resolve, reject) => {
    const req = request({ hostname: "127.0.0.1", port, path, method, headers }, res => {
      let data = "";
      res.setEncoding("utf8"); res.on("data", chunk => { data += chunk; });
      res.on("end", () => resolve({ status: res.statusCode, body: data }));
    });
    req.on("error", reject); req.end(body);
  });
}
test("gateway forwards only the permitted operations and bridges an authenticated upgrade", async () => {
  const calls = [], sockets = new Set();
  const upstream = createServer((req, res) => {
    calls.push({ path: req.url, method: req.method, origin: req.headers.origin, authorization: req.headers.authorization });
    req.resume();
    res.setHeader("content-type", "application/json");
    if (req.url === "/api/v1/health") res.end(JSON.stringify({ status: "ok", private: "hidden" }));
    else if (req.url === "/api/v1/asr/status") res.end(JSON.stringify({
      qwen3_vllm: { loaded: true, model_id: "qwen3-asr-0.6b-vllm", state: "model_idle", private: "hidden" },
      models: [{ id: "qwen3-asr-0.6b-vllm", available: true }, { id: "other", available: true }],
    }));
    else res.end(JSON.stringify({ state: "accepted" }));
  });
  upstream.on("upgrade", (req, socket) => {
    sockets.add(socket); socket.on("close", () => sockets.delete(socket));
    calls.push({ path: req.url, origin: req.headers.origin, authorization: req.headers.authorization });
    const accept = createHash("sha1").update(req.headers["sec-websocket-key"] +
      "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
    socket.write("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: " + accept + "\r\n\r\n");
    socket.write(Buffer.from([0x81, 0x02, 0x6f, 0x6b]));
  });
  const upstreamPort = await listen(upstream);
  const origin = "https://host.example.ts.net", host = "host.example.ts.net";
  let starts = 0, stops = 0;
  const gateway = createGateway({
    config: { controlPort: 18443, remote: { origin, login: "owner@example.com" } },
    upstreamUrl: "http://127.0.0.1:" + upstreamPort,
    isEnabled: () => true, getStatus: async () => ({ state: "running" }),
    start: async () => { starts++; return { state: "running" }; },
    stop: async () => { stops++; gateway.closeConnections(); return { state: "stopped" }; },
    servePage: (req, res) => res.end("page"),
  });
  const server = createServer((req, res) => void gateway.handleHttp(req, res, "remote"));
  server.on("upgrade", (req, socket, head) => gateway.handleUpgrade(req, socket, head, "remote"));
  const port = await listen(server);
  const headers = { host, origin, "tailscale-user-login": "owner@example.com", authorization: "must-not-forward" };
  try {
    assert.equal((await get(port, "/api/control/status", { host, origin })).status, 403);
    assert.equal((await get(port, "/api/control/start", { ...headers, origin: "https://evil.example" }, "POST")).status, 403);
    assert.equal((await get(port, "/api/control/start", headers, "POST", '{"unexpected":true}')).status, 400);
    assert.equal((await get(port, "/api/control/start", headers, "POST", "{}")).status, 200);
    assert.equal(starts, 1);
    const health = await get(port, "/health", headers);
    assert.deepEqual(JSON.parse(health.body), { status: "ok" });
    const status = JSON.parse((await get(port, "/api/v1/asr/status", headers)).body);
    assert.equal(status.models.length, 1);
    assert.equal(status.qwen3_vllm.private, undefined);
    assert.equal((await get(port, "/api/v1/asr/models/unload", headers, "POST")).status, 404);
    const upgrade = await new Promise((resolve, reject) => {
      const req = request({ hostname: "127.0.0.1", port, path: "/api/v1/asr/stream/qwen3-asr-0.6b-vllm",
        headers: { ...headers, connection: "Upgrade", upgrade: "websocket",
          "sec-websocket-version": "13", "sec-websocket-key": randomBytes(16).toString("base64") } });
      req.on("upgrade", (res, socket, head) => {
        if (head.length) resolve({ socket, data: head });
        else socket.once("data", data => resolve({ socket, data }));
      });
      req.on("error", reject);
      req.on("response", res => reject(new Error("Upgrade rejected: " + res.statusCode)));
      req.end();
    });
    assert.equal(upgrade.data.subarray(-2).toString(), "ok");
    assert.equal(gateway.activeStreams, 1);
    gateway.closeConnections();
    upgrade.socket.destroy();
    assert.equal((await get(port, "/api/control/stop", headers, "POST", "{}")).status, 200);
    assert.equal(stops, 1);
    assert.ok(calls.every(call => call.origin === "http://127.0.0.1:" + upstreamPort && !call.authorization));
  } finally {
    gateway.closeConnections();
    for (const socket of sockets) socket.destroy();
    await Promise.all([new Promise(resolve => server.close(resolve)), new Promise(resolve => upstream.close(resolve))]);
  }
});
