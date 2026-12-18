// Owns only the HearLens cloudflared process. Tokens never appear in arguments or logs.
import { spawn, execFile } from "node:child_process";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, createConnection } from "node:net";
import { readFile, writeFile, rename, unlink } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { readConfig } from "./runtime.mjs";
import { validPasswordRecord } from "./password-sessions.mjs";
import { remoteSettings } from "./access-origin.mjs";

const execute = promisify(execFile);
const self = fileURLToPath(import.meta.url);
const configure = join(dirname(self), "configure-access.mjs");
export function quickOrigin(text) {
  return String(text).match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com\b/i)?.[0].toLowerCase() || null;
}
export function tunnelPaths(configPath) {
  const digest = createHash("sha256").update(resolve(configPath).toLowerCase()).digest("hex").slice(0, 24);
  return { state: join(dirname(configPath), "tunnel-state.json"), pipe: "\\\\.\\pipe\\hearlens-tunnel-" + digest };
}
function equal(a, b) {
  const x = Buffer.from(String(a || "")), y = Buffer.from(String(b || ""));
  return x.length === y.length && timingSafeEqual(x, y);
}
async function stateAt(path) {
  try { return JSON.parse(await readFile(path, "utf8")); }
  catch (error) { if (error.code === "ENOENT") return null; throw error; }
}
async function command(configPath, action) {
  const paths = tunnelPaths(configPath), state = await stateAt(paths.state);
  if (!state) return { state: "stopped" };
  return new Promise((resolveCall, reject) => {
    const socket = createConnection(paths.pipe);
    let data = "";
    socket.setTimeout(5000, () => socket.destroy(new Error("Tunnel control timeout.")));
    socket.on("error", () => reject(new Error("Tunnel state exists but its controller is unavailable. Inspect it before recovery.")));
    socket.on("connect", () => socket.write(JSON.stringify({ action, nonce: state.nonce }) + "\n"));
    socket.on("data", chunk => { data += chunk; if (data.length > 2048) socket.destroy(new Error("Invalid reply.")); });
    socket.on("end", () => { try { resolveCall(JSON.parse(data)); } catch { reject(new Error("Invalid tunnel reply.")); } });
  });
}
async function verify(configPath, mode, origin) {
  const config = await readConfig(configPath);
  if (!validPasswordRecord(config.password)) throw new Error("Set a HearLens password before starting a tunnel.");
  if (config.accessOrigin) throw new Error("An HTTPS origin is already configured. Stop its tunnel first.");
  if (mode === "managed" && !remoteSettings({ accessOrigin: origin })) throw new Error("A canonical HTTPS origin is required.");
  const local = "http://127.0.0.1:" + (config.controlPort + 2);
  const headers = { origin: local, "sec-fetch-site": "same-origin" };
  const session = await fetch(local + "/api/auth/session", { headers, signal: AbortSignal.timeout(10000) });
  if (!session.ok || (await session.json()).configured !== true) throw new Error("Password protection is unavailable.");
  const status = await fetch(local + "/api/control/status", { headers, signal: AbortSignal.timeout(10000) });
  if (status.status !== 401) throw new Error("Unauthenticated control access was not rejected.");
  const remotePort = config.controlPort + 3;
  const denied = await fetch("http://127.0.0.1:" + remotePort + "/", { signal: AbortSignal.timeout(10000) });
  if (denied.status !== 403) throw new Error("Unconfigured remote gateway must reject requests.");
  return remotePort;
}
async function worker(configPath, executable, mode, requestedOrigin) {
  const paths = tunnelPaths(configPath);
  const remotePort = await verify(configPath, mode, requestedOrigin);
  const token = process.env.HEARLENS_TUNNEL_TOKEN;
  delete process.env.HEARLENS_TUNNEL_TOKEN;
  if (mode === "managed" && !token) throw new Error("Managed tunnel token is missing.");
  const nonce = randomBytes(32).toString("hex");
  const state = { pid: process.pid, nonce, mode, origin: null, state: "starting" };
  let child, server, timer, finishing = false, configuredOrigin = null, origin = requestedOrigin, registered = false;
  const notify = value => { if (process.connected) { try { process.send(value); } catch {} } };
  async function update() {
    const tmp = paths.state + "." + nonce + ".tmp";
    await writeFile(tmp, JSON.stringify(state), { flag: "wx", mode: 0o600 });
    try { await rename(tmp, paths.state); } finally { await unlink(tmp).catch(() => {}); }
  }
  async function finish(reason) {
    if (finishing) return;
    finishing = true; clearTimeout(timer);
    if (child && child.exitCode === null) child.kill();
    if (configuredOrigin) {
      try {
        const config = await readConfig(configPath);
        if (config.accessOrigin === configuredOrigin)
          await execute(process.execPath, [configure, "clear-origin", configPath], { windowsHide: true });
      } catch { reason = "Origin cleanup failed. Clear the HearLens HTTPS origin manually."; }
    }
    try { if ((await stateAt(paths.state))?.nonce === nonce) await unlink(paths.state); } catch {}
    if (reason) notify({ error: reason });
    server?.close();
    setTimeout(() => process.exit(reason ? 1 : 0), 50);
  }
  async function activate() {
    if (!origin || !registered || configuredOrigin || finishing) return;
    configuredOrigin = origin;
    try {
      await execute(process.execPath, [configure, "origin", configPath, origin], { windowsHide: true });
      state.origin = origin; state.state = "running";
      await update(); clearTimeout(timer);
      notify({ state: "running", origin });
    } catch { await finish("Could not configure the HTTPS origin."); }
  }
  server = createServer(socket => {
    let data = "";
    socket.setTimeout(5000, () => socket.destroy());
    socket.on("data", chunk => {
      data += chunk;
      if (data.length > 2048) { socket.destroy(); return; }
      if (!data.includes("\n")) return;
      let request; try { request = JSON.parse(data.split("\n")[0]); } catch { socket.destroy(); return; }
      if (!equal(request.nonce, nonce)) { socket.destroy(); return; }
      if (request.action === "status") socket.end(JSON.stringify({ state: state.state, origin: state.origin }));
      else if (request.action === "stop") {
        socket.end(JSON.stringify({ state: "stopping" }), () => void finish());
      } else socket.destroy();
    });
  });
  await new Promise((ok, fail) => { server.once("error", fail); server.listen(paths.pipe, ok); });
  try { await writeFile(paths.state, JSON.stringify(state), { flag: "wx", mode: 0o600 }); }
  catch { server.close(); throw new Error("A tunnel state already exists. Check status first."); }
  const env = { ...process.env };
  delete env.HEARLENS_TUNNEL_TOKEN; delete env.TUNNEL_TOKEN;
  if (mode === "managed") env.TUNNEL_TOKEN = token;
  const args = mode === "quick" ? ["tunnel", "--no-autoupdate", "--url", "http://127.0.0.1:" + remotePort]
    : ["tunnel", "--no-autoupdate", "run"];
  child = spawn(executable, args, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"], env });
  for (const stream of [child.stdout, child.stderr]) {
    let tail = "";
    stream.on("data", chunk => {
      tail = (tail + chunk.toString()).slice(-16384);
      if (mode === "quick") origin ||= quickOrigin(tail);
      if (/Registered tunnel connection/i.test(tail)) registered = true;
      void activate();
    });
  }
  child.once("error", () => void finish("Could not start cloudflared."));
  child.once("exit", () => { if (!finishing) void finish("cloudflared exited."); });
  timer = setTimeout(() => void finish("Cloudflare connection timed out."), 90000);
  process.on("SIGTERM", () => void finish());
  process.on("SIGINT", () => void finish());
}
async function main() {
  const [action, configPath, executable, mode = "quick", origin = ""] = process.argv.slice(2);
  if (!configPath || !["start", "stop", "status", "worker"].includes(action)) throw new Error("Invalid tunnel command.");
  if (action === "status" || action === "stop") { console.log(JSON.stringify(await command(configPath, action))); return; }
  if (!executable || !["quick", "managed"].includes(mode)) throw new Error("Invalid tunnel configuration.");
  if (action === "worker") { await worker(configPath, executable, mode, origin); return; }
  const existing = await command(configPath, "status");
  if (existing.state !== "stopped") { console.log(JSON.stringify(existing)); return; }
  await verify(configPath, mode, origin);
  const child = spawn(process.execPath, [self, "worker", configPath, executable, mode, origin], {
    detached: true, windowsHide: true, stdio: ["ignore", "ignore", "ignore", "ipc"], env: process.env });
  delete process.env.HEARLENS_TUNNEL_TOKEN;
  const result = await new Promise((ok, fail) => {
    const timeout = setTimeout(() => fail(new Error("Tunnel startup timed out.")), 100000);
    child.once("message", message => { clearTimeout(timeout); ok(message); });
    child.once("exit", () => { clearTimeout(timeout); fail(new Error("Tunnel controller exited during startup.")); });
    child.once("error", error => { clearTimeout(timeout); fail(error); });
  });
  child.disconnect(); child.unref();
  if (result.error) throw new Error(result.error);
  console.log(JSON.stringify(result));
}
if (process.argv[1] && resolve(process.argv[1]) === self) {
  main().catch(error => { if (process.connected) { try { process.send({ error: error.message }); } catch {} }
    else console.error(error.message); process.exitCode = 1; });
}
