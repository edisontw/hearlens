// Live Windows acceptance. The input must be a synthetic speech sample.
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { api, connect, option } from "./stream-check-client.mjs";

if (!process.argv.includes("--live")) throw new Error("Pass --live to run the GPU integration check.");
for (const name of ["--meetingflow-root", "--python", "--ffmpeg", "--input"]) {
  if (!option(name)) throw new Error("Missing " + name);
}
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const helper = join(dirname(fileURLToPath(import.meta.url)), "meetingflow-adapter-check.py");
const liveModel = "qwen3-asr-0.6b-vllm", batchModel = "qwen3-asr-1.7b-vllm";
async function health() {
  const response = await fetch("http://127.0.0.1:8765/api/v1/health", { signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error("Edison health unavailable.");
  return (await response.json()).queue;
}
async function waitFor(check, timeout, description) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await sleep(175 + Math.floor(Math.random() * 90));
  }
  throw new Error("Timed out: " + description);
}
function startBatch() {
  const child = spawn(option("--python"), [helper, "--meetingflow-root", option("--meetingflow-root"),
    "--ffmpeg", option("--ffmpeg"), "--input", option("--input")],
    { windowsHide: true, env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" }, stdio: ["ignore", "pipe", "ignore"] });
  let output = "", finished = false;
  child.stdout.on("data", chunk => { if (output.length < 4096) output += chunk.toString("utf8"); });
  const done = new Promise(resolve => {
    child.once("error", () => { finished = true; resolve({ code: -1, events: [] }); });
    child.once("close", code => {
      finished = true;
      const events = output.trim().split(/\r?\n/).filter(Boolean).flatMap(line => {
        try { return [JSON.parse(line)]; } catch { return []; }
      });
      resolve({ code, events });
    });
  });
  return { done, get finished() { return finished; } };
}

const initial = await api("/api/control/status");
const initialQueue = await health();
if (initial.state !== "stopped" || initial.activeStreams || initialQueue.active ||
    initialQueue.queued || initialQueue.gpu_resources?.lease) {
  throw new Error("HearLens and Edison must be idle before this check.");
}
let stream, batch, timer, started = false, queuedObserved = false, batchLeaseObserved = false;
try {
  started = true;
  await api("/api/control/start", "POST", 200000);
  await api("/api/v1/asr/models/" + liveModel + "/load", "POST", 600000);
  stream = await connect();
  stream.text({ op: "start", language: "zh", context: "" });
  await stream.waitFor("started", 180000);
  const silence = Buffer.alloc(32000);
  timer = setInterval(() => { try { stream.audio(silence); } catch {} }, 500);
  batch = startBatch();
  await waitFor(async () => {
    if (batch.finished) return true;
    const resources = (await health()).gpu_resources;
    if (resources?.lease?.model_id === liveModel &&
        resources.waiting?.some(row => row.model_id === batchModel)) {
      queuedObserved = true;
      return true;
    }
    return false;
  }, 60000, "MeetingFlow waiting for the live GPU lease");
  clearInterval(timer); timer = null;
  stream.text({ op: "stop" });
  await stream.waitFor("final", 180000);
  stream.socket.destroy(); stream = null;
  await waitFor(async () => {
    if (batch.finished) return true;
    const lease = (await health()).gpu_resources?.lease;
    if (lease?.model_id === batchModel) { batchLeaseObserved = true; return true; }
    return false;
  }, 120000, "MeetingFlow GPU lease");
  await api("/api/control/stop", "POST", 30000);
  started = false;
  const result = await batch.done;
  const completed = result.events.find(event => event.event === "completed");
  if (result.code !== 0 || !completed?.segments) {
    const failure = result.events.find(event => event.event === "failed");
    throw new Error("MeetingFlow adapter failed: " + (failure?.errorType || result.code));
  }
  if (!queuedObserved || !batchLeaseObserved) throw new Error("GPU serialization was not fully observed.");
  await waitFor(async () => !(await health()).gpu_resources?.lease, 30000, "GPU lease release");
  const final = await api("/api/control/status");
  if (final.state !== "stopped" || final.activeStreams) throw new Error("HearLens did not stop.");
  console.log(JSON.stringify({ liveLeaseObserved: true, batchWaitObserved: queuedObserved,
    batchLeaseObserved, batchCompleted: true, segmentCount: completed.segments,
    hearLensStopped: true, gpuLeaseReleased: true }));
} finally {
  if (timer) clearInterval(timer);
  stream?.socket.destroy();
  if (started) await api("/api/control/stop", "POST", 30000).catch(() => {
    console.error("HearLens cleanup failed."); process.exitCode = 1;
  });
  if (batch && !batch.finished) await batch.done;
}
