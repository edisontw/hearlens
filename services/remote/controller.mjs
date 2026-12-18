import { createServer } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { appendFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ServiceManager } from "./service-manager.mjs";
import { readConfig, inspectDependencies, launchWebWorker } from "./runtime.mjs";

const index = process.argv.indexOf("--config");
if (index < 0 || !process.argv[index + 1]) throw new Error("Missing --config.");
const configPath = process.argv[index + 1];
const config = await readConfig(configPath);
const logPath = join(dirname(configPath), "controller.log");
function log(event) {
  try { appendFileSync(logPath, new Date().toISOString() + " " + event + "\n", { mode: 0o600 }); } catch {}
}
function equalSecret(value, expected) {
  const a = Buffer.from(String(value || ""));
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
const manager = new ServiceManager({
  checkDependencies: start => inspectDependencies(config, start),
  launchWorker: () => launchWebWorker(config),
  onChange: state => log("state=" + state.state),
});
function json(response, status, value) {
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8", "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  response.end(JSON.stringify(value));
}
function localControl(request) {
  const host = request.headers.host;
  return ["127.0.0.1", "::1"].includes(request.socket.remoteAddress) &&
    host === "127.0.0.1:" + config.controlPort && !request.headers.origin &&
    equalSecret(request.headers.authorization, "Bearer " + config.token);
}
let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  await manager.stop();
  server.close(() => process.exit(0));
  server.closeIdleConnections?.();
}
const server = createServer(async (request, response) => {
  if (!localControl(request)) return json(response, 403, { error: "Forbidden" });
  if (request.url === "/control/ping" && request.method === "GET")
    return json(response, 200, { instanceId: config.instanceId, pid: process.pid });
  if (request.url === "/control/status" && request.method === "GET") {
    let dependencies = null, dependencyError = null;
    try { dependencies = await inspectDependencies(config, false); }
    catch (error) { dependencyError = error.message; }
    return json(response, 200, { ...manager.snapshot(), dependencies, dependencyError,
      localUrl: "http://127.0.0.1:" + config.webPort + "/" });
  }
  if (request.method !== "POST" || Number(request.headers["content-length"] || 0) !== 0)
    return json(response, 405, { error: "Method not allowed" });
  try {
    if (request.url === "/control/start") return json(response, 200, await manager.start());
    if (request.url === "/control/stop") return json(response, 200, await manager.stop());
    if (request.url === "/control/shutdown") {
      json(response, 200, { state: "shutting_down" });
      void shutdown();
      return;
    }
    return json(response, 404, { error: "Not found" });
  } catch (error) {
    return json(response, 503, { error: error.message || "HearLens 操作失敗。" });
  }
});
server.requestTimeout = 200000;
server.on("error", error => {
  log("listen_error=" + (error.code || "unknown"));
  process.exitCode = 1;
});
server.listen(config.controlPort, "127.0.0.1", () => log("controller_started"));
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => void shutdown());
