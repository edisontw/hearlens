// TLS transport test with an in-memory, short-lived test certificate.
// The identity injection simulates Tailscale Serve and does not validate Tailscale itself.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createServer as httpServer } from "node:http";
import { createServer as httpsServer, request as httpsRequest } from "node:https";
import { createHash, randomBytes } from "node:crypto";
import { createGateway } from "./gateway.mjs";

const certificateScript = "$ErrorActionPreference = 'Stop'\n$rsa = [Security.Cryptography.RSA]::Create(2048)\n$request = [Security.Cryptography.X509Certificates.CertificateRequest]::new('CN=host.example.ts.net', $rsa, [Security.Cryptography.HashAlgorithmName]::SHA256, [Security.Cryptography.RSASignaturePadding]::Pkcs1)\n$san = [Security.Cryptography.X509Certificates.SubjectAlternativeNameBuilder]::new()\n$san.AddDnsName('host.example.ts.net')\n$request.CertificateExtensions.Add($san.Build())\n$cert = $request.CreateSelfSigned([DateTimeOffset]::UtcNow.AddMinutes(-5), [DateTimeOffset]::UtcNow.AddDays(1))\ntry {\n  $result = @{ pfx = [Convert]::ToBase64String($cert.Export([Security.Cryptography.X509Certificates.X509ContentType]::Pfx)); der = [Convert]::ToBase64String($cert.Export([Security.Cryptography.X509Certificates.X509ContentType]::Cert)) }\n  $result | ConvertTo-Json -Compress\n} finally { $cert.Dispose(); $rsa.Dispose() }";
function listen(server) {
  return new Promise(resolve => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
}
function close(server) { return new Promise(resolve => server.close(resolve)); }
function certificate() {
  const result = spawnSync("pwsh", ["-NoProfile", "-NonInteractive", "-Command", certificateScript],
    { encoding: "utf8", windowsHide: true, timeout: 30000 });
  if (result.error?.code === "ENOENT") return null;
  assert.equal(result.status, 0, "Temporary TLS certificate generation failed");
  const { pfx, der } = JSON.parse(result.stdout);
  return { pfx: Buffer.from(pfx, "base64"), ca: "-----BEGIN CERTIFICATE-----\n" +
    der.match(/.{1,64}/g).join("\n") + "\n-----END CERTIFICATE-----\n" };
}

test("HTTPS and WSS pass through the authenticated gateway with certificate verification", async t => {
  const cert = certificate();
  if (!cert) { t.skip("PowerShell 7 is required to generate the temporary certificate"); return; }
  const sockets = new Set();
  const upstream = httpServer((req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ status: "ok" }));
  });
  upstream.on("upgrade", (req, socket) => {
    sockets.add(socket); socket.once("close", () => sockets.delete(socket));
    const accept = createHash("sha1").update(req.headers["sec-websocket-key"] +
      "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
    socket.write("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n" +
      "Sec-WebSocket-Accept: " + accept + "\r\n\r\n");
    let bytes = Buffer.alloc(0);
    socket.on("data", chunk => {
      bytes = Buffer.concat([bytes, chunk]);
      if (bytes.length < 6) return;
      const size = bytes[1] & 127;
      if (!(bytes[1] & 128) || size > 125 || bytes.length < size + 6) return;
      const data = Buffer.alloc(size);
      for (let i = 0; i < size; i++) data[i] = bytes[i + 6] ^ bytes[2 + i % 4];
      socket.write(Buffer.concat([Buffer.from([0x82, size]), data]));
      bytes = Buffer.alloc(0);
    });
  });
  const upstreamPort = await listen(upstream);
  const origin = "https://host.example.ts.net";
  const gateway = createGateway({ config: { controlPort: 18443, remote: { origin, login: "owner@example.com" } },
    upstreamUrl: "http://127.0.0.1:" + upstreamPort, isEnabled: () => true,
    getStatus: async () => ({ state: "running" }), start: async () => ({}), stop: async () => ({}),
    servePage: (_req, res) => res.end("page") });
  function identity(req) {
    req.headers["tailscale-user-login"] = req.headers["x-test-identity"] || "owner@example.com";
    delete req.headers["x-test-identity"];
  }
  const tls = httpsServer({ pfx: cert.pfx }, (req, res) => {
    identity(req); void gateway.handleHttp(req, res, "remote");
  });
  tls.on("upgrade", (req, socket, head) => {
    identity(req); gateway.handleUpgrade(req, socket, head, "remote");
  });
  const port = await listen(tls);
  const options = { hostname: "127.0.0.1", port, servername: "host.example.ts.net",
    ca: cert.ca, rejectUnauthorized: true, agent: false, headers: { host: "host.example.ts.net", origin } };
  function get(path, headers = {}) {
    return new Promise((resolve, reject) => {
      const req = httpsRequest({ ...options, path, headers: { ...options.headers, ...headers } }, res => {
        const authorized = res.socket.authorized;
        let body = ""; res.setEncoding("utf8"); res.on("data", chunk => { body += chunk; });
        res.on("end", () => resolve({ status: res.statusCode, body, authorized }));
      });
      req.on("error", reject); req.end();
    });
  }
  let client;
  try {
    const health = await get("/health");
    assert.equal(health.authorized, true);
    assert.equal(health.status, 200);
    assert.deepEqual(JSON.parse(health.body), { status: "ok" });
    assert.equal((await get("/health", { "x-test-identity": "other@example.com" })).status, 403);
    assert.equal((await get("/health", { origin: "https://evil.example" })).status, 403);
    client = await new Promise((resolve, reject) => {
      const req = httpsRequest({ ...options, path: "/api/v1/asr/stream/qwen3-asr-0.6b-vllm",
        headers: { ...options.headers, connection: "Upgrade", upgrade: "websocket",
          "sec-websocket-version": "13", "sec-websocket-key": randomBytes(16).toString("base64") } });
      req.on("upgrade", (res, socket) => {
        if (!socket.authorized || res.statusCode !== 101) { socket.destroy(); reject(new Error("WSS not verified")); }
        else resolve(socket);
      });
      req.on("response", res => { res.resume(); reject(new Error("WSS rejected: " + res.statusCode)); });
      req.on("error", reject); req.end();
    });
    const payload = Buffer.from([1, 2, 3, 4, 5]), mask = randomBytes(4);
    const encoded = Buffer.from(payload);
    for (let i = 0; i < encoded.length; i++) encoded[i] ^= mask[i % 4];
    const echoed = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("WSS echo timed out")), 10000);
      client.once("data", data => { clearTimeout(timer); resolve(data); });
      client.once("error", error => { clearTimeout(timer); reject(error); });
    });
    client.write(Buffer.concat([Buffer.from([0x82, 0x80 | payload.length]), mask, encoded]));
    const frame = await echoed;
    assert.deepEqual(frame, Buffer.concat([Buffer.from([0x82, payload.length]), payload]));
  } finally {
    client?.destroy(); gateway.closeConnections();
    for (const socket of sockets) socket.destroy();
    await Promise.all([close(tls), close(upstream)]);
  }
});
