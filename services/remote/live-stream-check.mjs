// Live acceptance uses an existing synthetic input or generated silence. No audio is written.
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { createHash, randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import { spawnSync } from "node:child_process";

const args = process.argv.slice(2);
function option(name, fallback = null) {
  const index = args.indexOf(name);
  return index < 0 ? fallback : args[index + 1];
}
const base = new URL(option("--origin", "http://127.0.0.1:18445"));
if (!((base.protocol === "http:" && base.hostname === "127.0.0.1") ||
      (base.protocol === "https:" && base.hostname.endsWith(".ts.net"))) ||
    base.pathname !== "/" || base.search || base.hash || base.username || base.password) {
  throw new Error("Invalid test origin");
}
const origin = base.origin;
const headers = { origin, "sec-fetch-site": "same-origin", "content-type": "application/json" };
async function api(path, method = "GET", timeout = 15000) {
  const result = await fetch(origin + path, { method, headers, redirect: "error",
    ...(method === "POST" ? { body: "{}" } : {}), signal: AbortSignal.timeout(timeout) });
  if (!result.ok) throw new Error(path + " returned " + result.status);
  return result.json();
}
function frame(opcode, payload = Buffer.alloc(0)) {
  const data = Buffer.from(payload);
  const mask = randomBytes(4);
  let header;
  if (data.length < 126) header = Buffer.from([0x80 | opcode, 0x80 | data.length]);
  else if (data.length <= 65535) {
    header = Buffer.alloc(4); header[0] = 0x80 | opcode; header[1] = 0xfe; header.writeUInt16BE(data.length, 2);
  } else throw new Error("Frame too large");
  const encoded = Buffer.alloc(data.length);
  for (let i = 0; i < data.length; i++) encoded[i] = data[i] ^ mask[i % 4];
  return Buffer.concat([header, mask, encoded]);
}
function connect() {
  return new Promise((resolve, reject) => {
    const key = randomBytes(16).toString("base64");
    const accept = createHash("sha1").update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
    const sendRequest = base.protocol === "https:" ? httpsRequest : httpRequest;
    const request = sendRequest({ hostname: base.hostname, port: base.port || undefined,
      path: "/api/v1/asr/stream/qwen3-asr-0.6b-vllm", headers: { origin, connection: "Upgrade",
        upgrade: "websocket", "sec-websocket-version": "13", "sec-websocket-key": key } });
    request.setTimeout(180000, () => request.destroy(new Error("Handshake timeout")));
    request.once("response", response => { response.resume(); reject(new Error("Upgrade returned " + response.statusCode)); });
    request.once("error", reject);
    request.once("upgrade", (response, socket, head) => {
      if (response.headers["sec-websocket-accept"] !== accept) { socket.destroy(); reject(new Error("Invalid handshake")); return; }
      socket.setTimeout(0);
      const events = new EventEmitter(), messages = [];
      let buffer = Buffer.alloc(0), closed = false;
      function consume(chunk) {
        buffer = Buffer.concat([buffer, chunk]);
        while (buffer.length >= 2) {
          const opcode = buffer[0] & 15, masked = (buffer[1] & 128) !== 0;
          let size = buffer[1] & 127, offset = 2;
          if (masked || size === 127) { socket.destroy(new Error("Unexpected server frame")); return; }
          if (size === 126) {
            if (buffer.length < 4) return;
            size = buffer.readUInt16BE(2); offset = 4;
          }
          if (buffer.length < offset + size) return;
          const payload = buffer.subarray(offset, offset + size);
          buffer = buffer.subarray(offset + size);
          if (opcode === 9) socket.write(frame(10, payload));
          else if (opcode === 8) { socket.end(frame(8, payload)); return; }
          else if (opcode === 1) {
            let message;
            try { message = JSON.parse(payload.toString("utf8")); } catch { continue; }
            messages.push(message); events.emit("message", message);
          }
        }
      }
      socket.on("data", consume);
      socket.on("error", () => {});
      socket.on("close", () => { closed = true; events.emit("closed"); });
      if (head.length) consume(head);
      function waitFor(type, timeout) {
        const previous = messages.find(message => message.type === type);
        if (previous) return Promise.resolve(previous);
        const error = messages.find(message => message.type === "error");
        if (error) return Promise.reject(new Error("Stream returned an error"));
        if (closed) return Promise.reject(new Error("Stream closed"));
        return new Promise((resolveMessage, rejectMessage) => {
          const timer = setTimeout(() => finish(new Error("Timed out waiting for " + type)), timeout);
          function finish(error, value) {
            clearTimeout(timer); events.off("message", onMessage); events.off("closed", onClose);
            if (error) rejectMessage(error); else resolveMessage(value);
          }
          function onMessage(message) {
            if (message.type === type) finish(null, message);
            else if (message.type === "error") finish(new Error("Stream returned an error"));
          }
          function onClose() { finish(new Error("Stream closed")); }
          events.on("message", onMessage); events.once("closed", onClose);
        });
      }
      resolve({ socket, messages, waitFor,
        text: value => socket.write(frame(1, Buffer.from(JSON.stringify(value)))),
        audio: value => socket.write(frame(2, value)) });
    });
    request.end();
  });
}
function audio() {
  const input = option("--input"), ffmpeg = option("--ffmpeg");
  if (!input) return Buffer.alloc(16000 * 4 * 3);
  if (!ffmpeg) throw new Error("--ffmpeg is required with --input");
  const result = spawnSync(ffmpeg, ["-v", "error", "-i", input, "-t", "6", "-ac", "1",
    "-ar", "16000", "-f", "f32le", "pipe:1"], { maxBuffer: 2 * 1024 * 1024, windowsHide: true });
  if (result.status !== 0 || !result.stdout?.length || result.stdout.length % 4) throw new Error("Audio conversion failed");
  return result.stdout;
}
let startedService = false, stream, pcm;
try {
  const initial = await api("/api/control/status");
  if (!initial.enabled) {
    await api("/api/control/start", "POST", 240000);
    startedService = true;
  }
  const begin = Date.now();
  await api("/api/v1/asr/models/qwen3-asr-0.6b-vllm/load", "POST", 600000);
  const loadMs = Date.now() - begin;
  pcm = audio();
  stream = await connect();
  stream.text({ op: "start", language: "zh", context: "" });
  await stream.waitFor("started", 180000);
  for (let offset = 0; offset < pcm.length; offset += 32000) {
    stream.audio(pcm.subarray(offset, Math.min(offset + 32000, pcm.length)));
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  stream.text({ op: "stop" });
  const final = await stream.waitFor("final", 180000);
  console.log(JSON.stringify({ loadMs, started: true, seconds: pcm.length / 64000,
    partials: stream.messages.filter(message => message.type === "partial").length,
    finalReceived: true, finalHasText: Boolean(final.text) }));
} finally {
  stream?.socket.destroy();
  pcm?.fill(0);
  if (startedService) await api("/api/control/stop", "POST", 30000).catch(() => {});
}
