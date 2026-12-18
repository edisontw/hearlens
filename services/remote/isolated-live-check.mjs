// Runs one isolated controller against the existing Edison service. Requires --live.
import { createServer } from "node:net";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, writeFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { readConfig } from "./runtime.mjs";
import { createPasswordRecord } from "./password-sessions.mjs";

if (!process.argv.includes("--live")) throw new Error("Pass --live to use the shared Edison GPU.");
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const configured = await readConfig(join(process.env.LOCALAPPDATA, "HearLens", "remote-service", "config.json"));
const password = "synthetic isolated acceptance password";
const sleep = ms => new Promise(resolveSleep => setTimeout(resolveSleep, ms));
async function health() {
  const response = await fetch("http://127.0.0.1:8765/api/v1/health", { signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error("Edison health unavailable.");
  return response.json();
}
const initial = await health();
if (initial.queue?.active || initial.queue?.queued || initial.queue?.gpu_resources?.lease)
  throw new Error("Edison must be idle before the isolated check.");

async function freePorts() {
  for (let attempt = 0; attempt < 30; attempt++) {
    const base = 25000 + Math.floor(Math.random() * 18000), servers = [];
    try {
      for (let offset = 0; offset < 4; offset++) {
        const server = createServer();
        await new Promise((resolveListen, reject) => {
          server.once("error", reject);
          server.listen(base + offset, "127.0.0.1", resolveListen);
        });
        servers.push(server);
      }
      return base;
    } catch {} finally {
      await Promise.all(servers.map(server => new Promise(resolveClose => server.close(resolveClose))));
    }
  }
  throw new Error("Could not reserve four local test ports.");
}

const port = await freePorts(), token = randomBytes(32).toString("hex"), instanceId = randomUUID();
const temp = await realpath(tmpdir()), directory = await mkdtemp(join(temp, "hearlens-live-check-"));
const configPath = join(directory, "config.json");
const config = { version: 1, instanceId, token, controlPort: port, webPort: port + 1,
  edisonRoot: configured.edisonRoot, password: await createPasswordRecord(password) };
let controller, check;
function control(action, method = "GET") {
  return fetch("http://127.0.0.1:" + port + "/control/" + action, {
    method, headers: { authorization: "Bearer " + token }, signal: AbortSignal.timeout(30000),
  });
}
try {
  await writeFile(configPath, JSON.stringify(config), { mode: 0o600 });
  controller = spawn(process.execPath, [join(root, "services", "remote", "controller.mjs"), "--config", configPath],
    { cwd: root, windowsHide: true, stdio: "ignore" });
  let ready = false;
  for (let attempt = 0; attempt < 100; attempt++) {
    if (controller.exitCode !== null) throw new Error("Isolated controller exited.");
    try {
      const response = await control("ping");
      if (response.ok && (await response.json()).instanceId === instanceId) { ready = true; break; }
    } catch {}
    await sleep(250);
  }
  if (!ready) throw new Error("Isolated controller did not start.");
  const origin = "http://127.0.0.1:" + (port + 2);
  for (let attempt = 0; attempt < 50; attempt++) {
    try { const response = await fetch(origin + "/api/auth/session", { headers: { origin } }); if (response.ok) break; }
    catch {}
    await sleep(200);
  }
  check = spawn(process.execPath, [join(root, "services", "remote", "live-stream-check.mjs"),
    "--origin", origin, "--password-stdin"], { cwd: root, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  let output = "", errors = "";
  check.stdout.on("data", chunk => { if (output.length < 4096) output += chunk.toString(); });
  check.stderr.on("data", chunk => { if (errors.length < 4096) errors += chunk.toString(); });
  check.stdin.end(password);
  const code = await new Promise((resolveExit, reject) => {
    const timer = setTimeout(() => { check.kill(); reject(new Error("Live check timed out.")); }, 900000);
    check.once("error", error => { clearTimeout(timer); reject(error); });
    check.once("exit", value => { clearTimeout(timer); resolveExit(value); });
  });
  if (code !== 0) throw new Error("Live stream check failed: " + errors.slice(0, 500));
  const result = JSON.parse(output.trim());
  const response = await control("status");
  const state = await response.json();
  if (state.state !== "stopped" || state.workerPid) throw new Error("Isolated worker did not stop.");
  let released = false;
  for (let attempt = 0; attempt < 120; attempt++) {
    const current = await health();
    if (!current.queue?.gpu_resources?.lease) { released = true; break; }
    await sleep(500);
  }
  if (!released) throw new Error("GPU lease was not released.");
  console.log(JSON.stringify({ ...result, workerStopped: true, gpuLeaseReleased: true }));
} finally {
  if (check && check.exitCode === null) check.kill();
  if (controller && controller.exitCode === null) {
    await control("shutdown", "POST").catch(() => {});
    for (let i = 0; i < 80 && controller.exitCode === null; i++) await sleep(250);
    if (controller.exitCode === null) controller.kill();
  }
  const actual = await realpath(directory).catch(() => null);
  if (actual && dirname(actual) === resolve(temp) && basename(actual).startsWith("hearlens-live-check-"))
    await rm(actual, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}
