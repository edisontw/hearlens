import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile, access } from "node:fs/promises";
import { createConnection } from "node:net";
import { isAbsolute, join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const execute = promisify(execFile);
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const edison = "http://127.0.0.1:8765";
export const modelId = "qwen3-asr-0.6b-vllm";

export async function readConfig(path) {
  const config = JSON.parse((await readFile(path, "utf8")).replace(/^\uFEFF/, ""));
  if (config.version !== 1 || !/^[a-f0-9]{64}$/.test(config.token) ||
      !/^[a-f0-9-]{36}$/.test(config.instanceId) || !isAbsolute(config.edisonRoot) ||
      !Number.isInteger(config.controlPort) || config.controlPort < 1024 || config.controlPort > 65532 ||
      !Number.isInteger(config.webPort) || config.webPort < 1024 || config.webPort > 65535 ||
      config.controlPort === config.webPort || config.controlPort + 2 === config.webPort || config.controlPort + 3 === config.webPort ||
      config.controlPort === 8765 || config.controlPort + 2 === 8765 || config.controlPort + 3 === 8765 || config.webPort === 8765) {
    throw new Error("HearLens 控制設定無效。");
  }
  return config;
}

async function getJson(path, timeout = 6000) {
  const response = await fetch(edison + path, { signal: AbortSignal.timeout(timeout) });
  if (!response.ok) throw new Error("Edison API 回應失敗。");
  return response.json();
}

function portOccupied(port) {
  return new Promise(resolve => {
    const socket = createConnection({ host: "127.0.0.1", port });
    socket.setTimeout(1500);
    socket.once("connect", () => { socket.destroy(); resolve(true); });
    socket.once("error", () => resolve(false));
    socket.once("timeout", () => { socket.destroy(); resolve(true); });
  });
}

export async function inspectDependencies(config, startEdison = false) {
  let health;
  try { health = await getJson("/api/v1/health"); } catch {}
  if (!health && startEdison) {
    if (await portOccupied(8765)) throw new Error("Edison 連接埠已由其他程序使用，未啟動服務。");
    const script = join(config.edisonRoot, "scripts", "start.ps1");
    try {
      await access(script);
      await access(join(config.edisonRoot, ".venv", "Scripts", "python.exe"));
      await access(join(config.edisonRoot, "frontend", "dist", "index.html"));
    } catch { throw new Error("Edison 既有環境不完整，請先依其文件修復。"); }
    const powershell = join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    try {
      await execute(powershell, ["-NoProfile", "-NonInteractive", "-File", script, "-Port", "8765"],
        { windowsHide: true, timeout: 180000, maxBuffer: 1024 * 1024 });
    } catch { throw new Error("Edison 官方啟動腳本失敗，請檢查 Edison 狀態。"); }
    try { health = await getJson("/api/v1/health"); } catch {}
  }
  if (!health || health.status !== "ok") throw new Error("Edison API 尚未就緒。");
  let status, gpu;
  try {
    [status, gpu] = await Promise.all([getJson("/api/v1/asr/status"), getJson("/v1/system/gpu")]);
  } catch { throw new Error("無法確認 Edison ASR 或 GPU 狀態。"); }
  const model = status.models?.find(item => item.id === modelId);
  const quality = status.models?.find(item => item.id === "qwen3-asr-1.7b-q8");
  if (!model?.available || gpu.available === false || !gpu.name) {
    throw new Error("Qwen3-ASR-0.6B 或 GPU 尚未就緒。");
  }
  return {
    edison: "ok", build: health.build?.source_commit_sha ?? null,
    model: modelId, modelAvailable: true, modelLoaded: status.qwen3_vllm?.loaded === true &&
      status.qwen3_vllm?.model_id === modelId,
    qualityModelAvailable: quality?.available === true,
    qualityModelLoaded: status.active_model_id === "qwen3-asr-1.7b-q8" && ["available", "busy"].includes(status.status),
    gpu: { available: true, name: String(gpu.name).slice(0, 120), totalMiB: Number.isFinite(gpu.total_mb) ? gpu.total_mb : null, usedMiB: Number.isFinite(gpu.used_mb) ? gpu.used_mb : null, freeMiB: Number.isFinite(gpu.free_mb) ? gpu.free_mb : null, utilizationPct: Number.isFinite(gpu.utilization_pct) ? gpu.utilization_pct : null },
    queueActive: health.queue?.active ?? null,
  };
}

export function launchWebWorker(config) {
  return new Promise((resolveWorker, rejectWorker) => {
    const child = spawn(process.execPath, [
      join(root, "services", "remote", "web-worker.mjs"), String(config.webPort),
    ], { cwd: root, windowsHide: true, stdio: ["ignore", "ignore", "ignore", "ipc"] });
    let ready = false;
    let finish;
    const exited = new Promise(resolve => { finish = resolve; });
    const timer = setTimeout(() => {
      if (!ready) {
        child.kill();
        rejectWorker(new Error("HearLens 網站啟動逾時。"));
      }
    }, 15000);
    child.on("message", message => {
      if (ready || message?.type !== "ready" || message.port !== config.webPort) return;
      ready = true;
      clearTimeout(timer);
      resolveWorker({
        pid: child.pid, exited,
        stop: async () => { if (child.exitCode === null) child.kill(); await exited; },
      });
    });
    child.once("error", () => {
      clearTimeout(timer);
      finish();
      if (!ready) rejectWorker(new Error("無法建立 HearLens 專用程序。"));
    });
    child.once("exit", () => {
      clearTimeout(timer);
      finish();
      if (!ready) rejectWorker(new Error("HearLens 網站無法啟動，連接埠可能已被使用。"));
    });
  });
}
