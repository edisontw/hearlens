import { createServer } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { appendFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ServiceManager } from "./service-manager.mjs";
import { readConfig, inspectDependencies, launchWebWorker } from "./runtime.mjs";
import { createGateway } from "./gateway.mjs";
import { selectRemoteAssetRenderer } from "./static-assets.mjs";
import { shouldStopForIdle } from "./idle-policy.mjs";
import { readSettings, writeSettings } from "./settings.mjs";

const index = process.argv.indexOf("--config");
if (index < 0 || !process.argv[index + 1]) throw new Error("Missing --config.");
const configPath = process.argv[index + 1];
const config = await readConfig(configPath);
const servePageAsset = selectRemoteAssetRenderer(config);
const logPath = join(dirname(configPath), "controller.log");
const settingsPath = join(dirname(configPath), "settings.json");
function log(event) {
  try { appendFileSync(logPath, new Date().toISOString() + " " + event + "\n", { mode: 0o600 }); } catch {}
}
function equalSecret(value, expected) {
  const a = Buffer.from(String(value || ""));
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
function json(response, status, value) {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store",
    "x-content-type-options": "nosniff" });
  response.end(JSON.stringify(value));
}
function localControl(request) {
  return ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(request.socket.remoteAddress) &&
    request.headers.host === "127.0.0.1:" + config.controlPort && !request.headers.origin &&
    !Object.keys(request.headers).some(key => key === "forwarded" || key.startsWith("x-forwarded-")) &&
    equalSecret(request.headers.authorization, "Bearer " + config.token);
}
let gateway;
let lastActivity = Date.now();
const manager = new ServiceManager({
  checkDependencies: start => inspectDependencies(config, start),
  launchWorker: () => launchWebWorker(config),
  onChange: state => {
    log("state=" + state.state);
    if (state.state === "running") lastActivity = Date.now();
    if (["stopping", "stopped"].includes(state.state)) gateway?.closeConnections({ preserveOwnedModel: true });
    if (["recovering", "error"].includes(state.state)) gateway?.closeConnections();
  },
});
async function status() {
  let dependencies = null, dependencyError = null;
  try { dependencies = await inspectDependencies(config, false); }
  catch (error) { dependencyError = error.message; }
  const state = manager.snapshot();
  return { state: state.state, enabled: state.enabled, error: state.error, dependencies, dependencyError };
}
async function stop() {
  gateway?.closeConnections({ preserveOwnedModel: true });
  const state = await manager.stop();
  return { state: state.state, enabled: false };
}
async function start() {
  const state = await manager.start();
  return { state: state.state, enabled: state.enabled };
}
function servePage(request, response, mode, path, origin) {
  if (!origin) return false;
  return servePageAsset(request, response, path, origin);
}
gateway = createGateway({ config, getAuthConfig: () => readConfig(configPath), isEnabled: () => manager.state === "running",
  getStatus: status, start, stop, servePage, getSettings: () => readSettings(settingsPath),
  saveSettings: (language, mode) => writeSettings(settingsPath, language, mode), onActivity: () => { lastActivity = Date.now(); } });
const idleTimer = setInterval(() => {
  if (shouldStopForIdle({ state: manager.state, activeStreams: gateway.activeStreams, lastActivity })) {
    log("idle_stop");
    void stop().catch(() => log("idle_stop_failed"));
  }
  void gateway.refreshAccess().catch(() => gateway.closeConnections());
}, 30000);
idleTimer.unref();
let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  clearInterval(idleTimer);
  await stop();
  let remaining = 3;
  const closed = () => { if (--remaining === 0) process.exit(0); };
  server.close(closed);
  browserServer.close(closed);
  remoteServer.close(closed);
  server.closeIdleConnections?.();
  browserServer.closeIdleConnections?.();
  remoteServer.closeIdleConnections?.();
}
const server = createServer(async (request, response) => {
  if (!localControl(request)) return json(response, 403, { error: "Forbidden" });
  if (request.url === "/control/ping" && request.method === "GET")
    return json(response, 200, { instanceId: config.instanceId, pid: process.pid });
  if (request.url === "/control/status" && request.method === "GET")
    return json(response, 200, { ...await status(), workerPid: manager.worker?.pid ?? null,
      localUrl: "http://127.0.0.1:" + gateway.localPort + "/" });
  if (request.method !== "POST" || Number(request.headers["content-length"] || 0) !== 0)
    return json(response, 405, { error: "Method not allowed" });
  try {
    if (request.url === "/control/start") return json(response, 200, { ...await manager.start() });
    if (request.url === "/control/stop") return json(response, 200, await stop());
    if (request.url === "/control/shutdown") {
      json(response, 200, { state: "shutting_down" });
      void shutdown();
      return;
    }
    return json(response, 404, { error: "Not found" });
  } catch (error) { return json(response, 503, { error: error.message || "HearLens 操作失敗。" }); }
});
const browserServer = createServer((request, response) => void gateway.handleHttp(request, response, "local"));
const remoteServer = createServer((request, response) => void gateway.handleHttp(request, response, "remote"));
server.on("upgrade", (_request, socket) => socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n"));
browserServer.on("upgrade", (request, socket, head) => void gateway.handleUpgrade(request, socket, head, "local"));
remoteServer.on("upgrade", (request, socket, head) => void gateway.handleUpgrade(request, socket, head, "remote"));
for (const listener of [server, browserServer, remoteServer]) {
  listener.requestTimeout = 660000;
  listener.on("error", error => {
    log("listen_error=" + (error.code || "unknown"));
    server.close();
    browserServer.close();
    remoteServer.close();
    process.exitCode = 1;
  });
}
server.listen(config.controlPort, "127.0.0.1", () => {
  browserServer.listen(gateway.localPort, "127.0.0.1", () => {
    remoteServer.listen(gateway.remotePort, "127.0.0.1", () => log("controller_started"));
  });
});
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => void shutdown());
