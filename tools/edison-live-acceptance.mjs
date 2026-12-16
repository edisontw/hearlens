// Optional Windows acceptance runner. It needs Playwright and either its
// managed Chromium or a configured local Chromium-based browser.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { scoreBenchmarkReport, scrubBenchmarkScore } from "./score-benchmark-report.mjs";
import { applyMaxSegmentSecondsOverride, DEFAULT_MAX_SEGMENT_SECONDS } from "./asr-lab/acceptance-overrides.mjs";
import { summarizeWarmWorkerRtf } from "./asr-lab/worker-rtf.mjs";

const { chromium } = createRequire(import.meta.url)("playwright");

const REPO_ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const WEB_ROOT = resolve(REPO_ROOT, "apps/web");
const argValue = name => {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
};
const FIXTURE_PATH = resolve(REPO_ROOT, argValue("--audio") || "testdata/audio/hearlens-zh-tw-regression-v2.wav");
const BENCHMARK_PATH = resolve(REPO_ROOT, "testdata/benchmark/zh-tw-regression-v2.json");
const PLAY_SECONDS = Number(argValue("--play-seconds") || 12);
const MAX_SEGMENT_SECONDS = Number(argValue("--max-segment-seconds") || DEFAULT_MAX_SEGMENT_SECONDS);
const MODEL = argValue("--model") || "whisper-large-v3-turbo";
const PROVIDER = argValue("--provider") || "edison-local-asr";
const STREAMING = PROVIDER === "edison-qwen3-stream";
const STREAM_PROFILE = argValue("--stream-profile");
if (STREAM_PROFILE && !["baseline", "responsive", "low_latency"].includes(STREAM_PROFILE)) {
  throw new Error("Unsupported Qwen stream profile");
}
const INPUT_SCALE = Number(argValue("--input-scale") || 1);
const ALLOW_BUSY = process.argv.includes("--allow-busy");
const BROWSER_EXECUTABLE = argValue("--browser-executable") || process.env.HEARLENS_BROWSER_EXECUTABLE || null;
const REPORT_PATH = argValue("--report") ? resolve(argValue("--report")) : null;
if (REPORT_PATH) {
  const candidate = process.platform === "win32" ? REPORT_PATH.toLowerCase() : REPORT_PATH;
  const root = process.platform === "win32" ? REPO_ROOT.toLowerCase() : REPO_ROOT;
  if (candidate === root || candidate.startsWith(`${root}${sep}`)) {
    throw new Error("--report must be outside the HearLens checkout");
  }
}
if (!Number.isFinite(PLAY_SECONDS) || PLAY_SECONDS <= 0 || PLAY_SECONDS > 14_400) {
  throw new Error("--play-seconds must be between 0 and 14400");
}
const FIXTURE_URL = "/__acceptance/hearlens-zh-tw-regression-v2.wav";
const ORIGIN = "http://localhost:8080";
const EDISON = argValue("--edison-url") || "http://127.0.0.1:8765";
const EDISON_ORIGIN = new URL(EDISON).origin;
const DISCONNECTED_EDISON = argValue("--disconnected-edison-url") ||
  (EDISON === "http://127.0.0.1:8765" ? "http://127.0.0.1:18765" :
    `http://127.0.0.1:${Number(new URL(EDISON).port || 80) + 1}`);
const MODEL_ENGINES = new Map([
  ["whisper-large-v3-turbo", "faster-whisper"],
  ["qwen3-asr-1.7b-q8", "crispasr"],
  ["qwen3-asr-1.7b-vllm", "vllm"],
  ["qwen3-asr-0.6b-vllm", "vllm"],
  ["breeze-asr-26-q5", "crispasr"],
]);
if (!MODEL_ENGINES.has(MODEL)) throw new Error("--model is not an Edison-supported HearLens model");
if (!new Set(["edison-local-asr", "edison-qwen3-stream"]).has(PROVIDER)) {
  throw new Error("--provider must be edison-local-asr or edison-qwen3-stream");
}
if (STREAMING && MODEL !== "qwen3-asr-0.6b-vllm") {
  throw new Error("edison-qwen3-stream uses the fixed qwen3-asr-0.6b-vllm model");
}
if (!Number.isFinite(MAX_SEGMENT_SECONDS) || MAX_SEGMENT_SECONDS < 0.5 || MAX_SEGMENT_SECONDS > DEFAULT_MAX_SEGMENT_SECONDS) {
  throw new Error("--max-segment-seconds must be between 0.5 and 2.5");
}
if (!Number.isFinite(INPUT_SCALE) || INPUT_SCALE <= 0 || INPUT_SCALE > 2) {
  throw new Error("--input-scale must be greater than 0 and no more than 2");
}
function readBuildMetadata() {
  const runGit = args => execFileSync("git", ["-C", REPO_ROOT, ...args], {
    encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
  }).trim();
  try {
    return {
      commit: runGit(["rev-parse", "HEAD"]),
      dirty: Boolean(runGit(["status", "--porcelain=v1", "--untracked-files=all"])),
    };
  } catch {
    return { commit: null, dirty: null };
  }
}

const MIME_TYPES = new Map([
  [".css", "text/css; charset=utf-8"], [".html", "text/html; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"], [".json", "application/json; charset=utf-8"],
  [".mjs", "text/javascript; charset=utf-8"], [".svg", "image/svg+xml"],
]);

function percentile(values, fraction) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return Number(sorted[Math.max(0, Math.ceil(fraction * sorted.length) - 1)].toFixed(1));
}

async function waitForEdisonIdle(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const response = await fetch(`${EDISON}/health`);
    if (response.ok) {
      const { queue } = await response.json();
      if (queue?.active === 0 && queue?.queued === 0) return;
    }
    await new Promise(resolveSleep => setTimeout(resolveSleep, 500));
  }
  throw new Error("Edison queue did not drain before the acceptance timeout");
}

function startEdisonTelemetry(samples, intervalMs = 500) {
  let stopped = false;
  let timer;
  const sample = async () => {
    if (stopped) return;
    try {
      const [healthResponse, gpuResponse] = await Promise.all([
        fetch(`${EDISON}/health`), fetch(`${EDISON}/v1/system/gpu`),
      ]);
      const health = healthResponse.ok ? await healthResponse.json() : null;
      const gpu = gpuResponse.ok ? await gpuResponse.json() : null;
      if (health && gpu) samples.push({
        at: Date.now(), active: Number(health.queue?.active || 0),
        queued: Number(health.queue?.queued || 0),
        gpuUsedMiB: Number(gpu.used_mb), gpuFreeMiB: Number(gpu.free_mb),
        gpuUtilizationPct: Number(gpu.utilization_pct),
      });
    } catch {
      // A missing sample is retained as a gap; it never changes ASR routing.
    }
    if (!stopped) timer = setTimeout(sample, intervalMs);
  };
  void sample();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}

async function readWebFile(pathname) {
  if (pathname === "/__acceptance/fixture-activity.mjs") {
    return { path: resolve(REPO_ROOT, "tools/asr-lab/fixture-activity.mjs"), type: "text/javascript; charset=utf-8" };
  }
  if (pathname === FIXTURE_URL) return { path: FIXTURE_PATH, type: "audio/wav" };
  const decoded = decodeURIComponent(pathname);
  const candidate = resolve(WEB_ROOT, `.${decoded}`);
  if (candidate !== WEB_ROOT && !candidate.startsWith(WEB_ROOT + sep)) return null;
  const path = decoded.endsWith("/") ? resolve(candidate, "index.html") : candidate;
  if (path !== WEB_ROOT && !path.startsWith(WEB_ROOT + sep)) return null;
  return { path, type: MIME_TYPES.get(extname(path).toLowerCase()) || "application/octet-stream" };
}

async function main() {
  const fixture = await readFile(FIXTURE_PATH);
  const fixtureSha256 = createHash("sha256").update(fixture).digest("hex");
  const benchmark = JSON.parse(await readFile(BENCHMARK_PATH, "utf8"));
  const taskIds = new Set();
  let report;
  const server = createServer(async (request, response) => {
    if (request.method !== "GET" && request.method !== "HEAD") {
      response.writeHead(405).end();
      return;
    }
    try {
      const url = new URL(request.url, ORIGIN);
      const file = await readWebFile(url.pathname);
      if (!file) {
        response.writeHead(404).end();
        return;
      }
      let body = await readFile(file.path);
      if (!STREAMING && url.pathname === "/stt/providers/edison-local-asr.mjs") {
        body = Buffer.from(applyMaxSegmentSecondsOverride(body.toString("utf8"), MAX_SEGMENT_SECONDS));
      }
      response.writeHead(200, {
        "Content-Type": file.type,
        "Content-Length": body.length,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      });
      response.end(request.method === "HEAD" ? undefined : body);
    } catch (error) {
      response.writeHead(error?.code === "ENOENT" ? 404 : 500).end();
    }
  });

  let browser;
  let primaryPage;
  let serverStarted = false;
  let stopTelemetry = () => {};
  const telemetrySamples = [];
  try {
    await new Promise((resolveListen, rejectListen) => {
      server.once("error", rejectListen);
      // localhost is in Edison's exact CORS allowlist. Bind this web runner
      // to IPv6 loopback only; Edison itself remains bound to IPv4 loopback.
      server.listen(8080, "::1", resolveListen);
    });
    serverStarted = true;
    const healthResponse = await fetch(`${EDISON}/health`);
    assert.equal(healthResponse.status, 200, "Edison health must be reachable on IPv4 loopback");
    const health = await healthResponse.json();
    assert.equal(health.host, "127.0.0.1");
    assert.equal(health.queue?.gpu_concurrency_limit, 1, "Edison GPU concurrency must remain single-flight");
    if (!ALLOW_BUSY) {
      assert.equal(health.queue?.active, 0, "Edison must be idle before this acceptance run");
      assert.equal(health.queue?.queued, 0, "Edison queue must be empty before this acceptance run");
    } else {
      assert.ok(health.queue?.active <= 1, "Edison may have one active task during contention acceptance");
    }
    const gpuBefore = await (await fetch(`${EDISON}/v1/system/gpu`)).json();
    assert.equal(gpuBefore.available, true, "Edison GPU diagnostics must be available before ASR");
    stopTelemetry = startEdisonTelemetry(telemetrySamples);
    let outagePortRefused = false;
    try {
      await fetch(`${DISCONNECTED_EDISON}/health`);
    } catch {
      outagePortRefused = true;
    }
    assert.equal(outagePortRefused, true, "the interruption endpoint must be closed before the fail-stop check");

    browser = await chromium.launch({
      headless: true,
      ...(BROWSER_EXECUTABLE ? { executablePath: resolve(BROWSER_EXECUTABLE) } : {}),
    });
    const context = await browser.newContext({ viewport: { width: 1280, height: 960 } });
    const locallyStubbedStaticAssets = [];
    await context.route("https://cdn.jsdelivr.net/**", async route => {
      locallyStubbedStaticAssets.push(route.request().url());
      await route.fulfill({ status: 200, contentType: "text/javascript; charset=utf-8",
        body: "export default { Converter: () => text => text };" });
    });
    await context.addInitScript(({ fixtureUrl, fixturePlaySeconds, fixtureInputScale, streamProfile }) => {
      window.__fixtureGetUserMediaCalls = 0;
      window.__fixtureContexts = [];
      window.__fixtureSourceEnded = false;
      window.__fixturePlaybackStartedAt = null;
      window.__qwenStreamEvents = [];
      window.__qwenSocketMessages = [];
      window.__qwenCaptureStats = null;
      if (typeof window.AudioWorkletNode === "function") {
        const NativeAudioWorkletNode = window.AudioWorkletNode;
        window.AudioWorkletNode = new Proxy(NativeAudioWorkletNode, {
          construct(target, args) {
            const node = new target(...args);
            if (args[1] === "edison-qwen-capture") {
              const context = args[0];
              const initialAt = performance.now();
              const initialTime = context.currentTime;
              const transitions = [];
              context.addEventListener("statechange", () => transitions.push({
                state: context.state, atMs: performance.now() - initialAt, time: context.currentTime,
              }));
              node.port.addEventListener("message", event => {
                if (event.data?.type !== "flushed") return;
                window.__qwenCaptureStats = { ...event.data.stats, contextTime: context.currentTime,
                  wallMs: performance.now() - initialAt, initialTime, transitions };
              });
            }
            return node;
          },
        });
      }
      const NativeWebSocket = window.WebSocket;
      window.WebSocket = new Proxy(NativeWebSocket, {
        construct(target, args) {
          const socket = new target(...args);
          const originalSend = socket.send.bind(socket);
          socket.send = data => {
            const entry = { direction: "sent", at: performance.now(),
              bytes: typeof data === "string" ? data.length : data?.byteLength ?? null };
            if (typeof data === "string") {
              try {
                entry.message = JSON.parse(data);
                if (entry.message.op === "start" && streamProfile) {
                  entry.message.profile = streamProfile;
                  data = JSON.stringify(entry.message);
                }
              } catch {}
            } else {
              entry.binary = true;
              window.__qwenStreamEvents.push({ type: "audio-frame", at: entry.at, bytes: entry.bytes });
            }
            window.__qwenSocketMessages.push(entry);
            return originalSend(data);
          };
          socket.addEventListener("message", event => {
            if (typeof event.data !== "string") return;
            try {
              const message = JSON.parse(event.data);
              window.__qwenSocketMessages.push({ direction: "received", at: performance.now(),
                message: { type: message.type, timings: message.timings } });
              if (["started", "partial", "final", "error"].includes(message.type)) {
                window.__qwenStreamEvents.push({ type: message.type, text: Boolean(message.text),
                  at: performance.now(), captionRenderAt: null });
              }
            } catch {}
          });
          return socket;
        },
      });
      const device = navigator.mediaDevices;
      Object.defineProperty(device, "getUserMedia", {
        configurable: true,
        value: async constraints => {
          if (!constraints?.audio || constraints.video) throw new Error("Unexpected media constraints");
          window.__fixtureGetUserMediaCalls += 1;
          const audioContext = new AudioContext({ latencyHint: "interactive" });
          window.__fixtureContexts.push(audioContext);
          const response = await fetch(fixtureUrl, { cache: "no-store" });
          if (!response.ok) throw new Error("Cannot load the HearLens acceptance WAV fixture");
          const audioBuffer = await audioContext.decodeAudioData(await response.arrayBuffer());
          const { detectFixtureActivity } = await import("/__acceptance/fixture-activity.mjs");
          window.__fixtureActivity = detectFixtureActivity(
            Array.from({ length: audioBuffer.numberOfChannels }, (_, index) => audioBuffer.getChannelData(index)),
            audioBuffer.sampleRate,
            { maximumSeconds: fixturePlaySeconds },
          );
          const source = audioContext.createBufferSource();
          const destination = audioContext.createMediaStreamDestination();
          const inputScale = audioContext.createGain();
          inputScale.gain.value = fixtureInputScale;
          source.buffer = audioBuffer;
          source.connect(inputScale);
          inputScale.connect(destination);
          await audioContext.resume();
          if (window.__fixtureGetUserMediaCalls === 2) {
            window.__fixtureDurationSeconds = audioBuffer.duration;
            source.addEventListener("ended", () => { window.__fixtureSourceEnded = true; }, { once: true });
            source.loop = fixturePlaySeconds > audioBuffer.duration + 0.25;
            if (source.loop) source.loopEnd = audioBuffer.duration;
            window.setTimeout(() => {
              // Leave a small tail so the runner can stop cleanly before the
              // virtual microphone track itself ends.
              const playbackStartedAt = performance.now();
              const audioStartTime = audioContext.currentTime;
              source.start(0, 0, source.loop ? fixturePlaySeconds + 5 :
                Math.min(audioBuffer.duration, fixturePlaySeconds + 5));
              window.__fixturePlaybackPosition = () => {
                const observedAt = performance.now();
                const position = Math.max(0, audioContext.currentTime - audioStartTime);
                const duration = audioBuffer.duration;
                const cycles = source.loop ? Math.floor(position / duration) : 0;
                const remainder = source.loop ? position % duration : Math.min(position, duration);
                const channels = Array.from({ length: audioBuffer.numberOfChannels },
                  (_, index) => audioBuffer.getChannelData(index));
                const tail = remainder > 0 ? detectFixtureActivity(channels, audioBuffer.sampleRate,
                  { maximumSeconds: remainder }) : null;
                const last = tail?.detected ? cycles * duration + tail.lastActiveEndSeconds :
                  cycles > 0 ? (cycles - 1) * duration + window.__fixtureActivity.lastActiveEndSeconds : null;
                return { observedAt, position, sampleRate: audioContext.sampleRate,
                  lastActivityEnd: last };
              };
              window.__fixturePlaybackStartedAt = playbackStartedAt;
              window.__fixturePlaybackStarted = true;
            }, 750);
          }
          for (const track of destination.stream.getTracks()) {
            const stop = track.stop.bind(track);
            track.stop = () => {
              stop();
              if (audioContext.state !== "closed") void audioContext.close();
            };
          }
          return destination.stream;
        },
      });
    }, { fixtureUrl: FIXTURE_URL, fixturePlaySeconds: PLAY_SECONDS, fixtureInputScale: INPUT_SCALE, streamProfile: STREAM_PROFILE });

    primaryPage = await context.newPage();
    const remoteRequests = [];
    primaryPage.on("request", request => {
      const url = new URL(request.url());
      if (!new Set(["localhost", "127.0.0.1", "::1"]).has(url.hostname) &&
          url.origin !== "https://cdn.jsdelivr.net") remoteRequests.push(url.origin);
    });
    await primaryPage.goto(`${ORIGIN}/?edison=${encodeURIComponent(EDISON)}&edisonModel=${MODEL}&edisonLanguage=zh`);
    await primaryPage.locator("#stt-provider").waitFor();
    const defaultProvider = await primaryPage.locator("#stt-provider").inputValue();
    assert.equal(defaultProvider, "gemini-live-transcribe", "Gemini must remain the default provider");
    await Promise.all([
      primaryPage.waitForURL(url => url.searchParams.get("stt") === PROVIDER),
      primaryPage.locator("#stt-provider").selectOption(PROVIDER),
    ]);
    if (!STREAMING) assert.equal(await primaryPage.locator("#edison-model").inputValue(), MODEL);
    assert.equal(await primaryPage.locator("#stt-privacy-notice").innerText().then(text => text.includes("本機 Edison")), true);

    await primaryPage.evaluate(edisonOrigin => {
      window.__captionChanges = 0;
      window.__captionMutationAt = [];
      window.__captionRenderSamples = [];
      window.__edisonTranscriptions = [];
      window.__pendingDepthSamples = [];
      window.__queuedSegmentAudioSeconds = 0;
      window.__seenPendingLogLines = new Set();
      window.__qwenCaptureWorklet = false;
      window.__statusChanges = [];
      const sttLog = document.querySelector("#stt-log");
      new MutationObserver(() => {
        if (/\bcapture-worklet(?!-unavailable)\b/.test(sttLog?.textContent || "")) {
          window.__qwenCaptureWorklet = true;
        }
        for (const line of (sttLog?.textContent || "").split("\n")) {
          if (window.__seenPendingLogLines.has(line)) continue;
          window.__seenPendingLogLines.add(line);
          const event = line.match(/seg\d+ (segment-queued|segment-submit|segment-complete)\b/);
          const pending = line.match(/pending=(\d+)/);
          if (!event || !pending) continue;
          const depth = Number(pending[1]);
          const segment = line.match(/seg(\d+)\b/);
          window.__pendingDepthSamples.push({
            event: event[1], depth, at: performance.now(),
            segmentIndex: segment ? Number(segment[1]) : null,
          });
          if (event[1] === "segment-queued") {
            const duration = line.match(/duration=([\d.]+)s/);
            if (duration) window.__queuedSegmentAudioSeconds += Number(duration[1]);
          }
        }
      }).observe(sttLog, { childList: true, characterData: true, subtree: true });
      const status = document.querySelector("#status");
      new MutationObserver(() => window.__statusChanges.push({
        at: performance.now(), state: status.dataset.state, text: status.innerText,
      })).observe(status, { attributes: true, childList: true, characterData: true, subtree: true });
      const caption = document.querySelector("#caption");
      new MutationObserver(() => {
        window.__captionChanges += 1;
        const at = performance.now();
        window.__captionMutationAt.push(at);
        const captionText = caption?.innerText || "";
        const streamEvent = [...window.__qwenStreamEvents].reverse().find(item =>
          ["partial", "final"].includes(item.type) && item.text && item.captionRenderAt === null);
        if (streamEvent && captionText) streamEvent.captionRenderAt = at;
        const waiting = window.__edisonTranscriptions.find(item =>
          Number.isFinite(item.responseBodyAt) && !Number.isFinite(item.captionRenderAt));
        if (waiting) {
          waiting.captionRenderMs = Math.max(0, at - waiting.responseBodyAt);
          waiting.captionRenderAt = at;
          window.__captionRenderSamples.push(waiting.captionRenderMs);
        }
      })
        .observe(caption, { childList: true, subtree: true, characterData: true });
      const originalFetch = window.fetch.bind(window);
      window.fetch = async (input, options) => {
        const url = new URL(typeof input === "string" ? input : input.url, location.href);
        if (url.origin !== edisonOrigin || url.pathname !== "/v1/audio/transcriptions") {
          return originalFetch(input, options);
        }
        const started = performance.now();
        const requestStartedAt = Date.now();
        const response = await originalFetch(input, options);
        const responseHeadersAt = performance.now();
        const clone = response.clone();
        const payload = await clone.json().catch(() => null);
        const responseBodyAt = performance.now();
        const timingsHeader = response.headers.get("X-Edison-Timings");
        window.__edisonTranscriptions.push({
          status: response.status,
          requestStartedAt,
          requestStartedAtPerf: started,
          requestMs: responseBodyAt - started,
          responseHeadersMs: responseHeadersAt - started,
          responseBodyAt,
          taskId: response.headers.get("X-Edison-Task-Id"),
          handlerWaitMs: Number(response.headers.get("X-Edison-Handler-Wait-Ms")),
          pipelineTimings: timingsHeader ? JSON.parse(timingsHeader) : null,
          modelCacheHit: timingsHeader ? JSON.parse(timingsHeader).worker_model_cache_hit : null,
          model: payload?.model,
          engine: payload?.engine,
          duration: Number(payload?.duration),
          segments: Array.isArray(payload?.segments) ? payload.segments.map(segment => ({
            start: segment.start, end: segment.end, textLength: String(segment.text || "").length,
          })) : [],
        });
        return response;
      };
    }, EDISON_ORIGIN);

    await primaryPage.locator("#start").evaluate(button => {
      button.addEventListener("click", () => { window.__acceptanceStartClickAt = performance.now(); },
        { capture: true, once: true });
    });
    await primaryPage.locator("#start").click();
    await primaryPage.waitForFunction(() => window.__fixturePlaybackStarted === true ||
      document.querySelector("#status")?.dataset.state === "error", null, { timeout: 600_000 });
    const startupState = await primaryPage.evaluate(() => ({
      fixturePlaybackStarted: window.__fixturePlaybackStarted === true,
      mediaRequests: window.__fixtureGetUserMediaCalls,
      status: document.querySelector("#status")?.innerText || "",
      statusState: document.querySelector("#status")?.dataset.state || "",
      diagnostic: document.querySelector("#diag-stt")?.textContent || "",
      provider: document.querySelector("#stt-provider")?.value || "",
      logTail: (document.querySelector("#stt-log")?.textContent || "").split("\n").slice(-12),
    }));
    assert.ok(startupState.fixturePlaybackStarted,
      "fixture playback did not start: " + JSON.stringify(startupState));
    // Chromium does not reliably dispatch AudioBufferSourceNode's `ended`
    // event for a virtual microphone stream. Keep the exact requested duration,
    // but end early if the provider fails so a broken soak does not waste time.
    const providerFailedDuringPlayback = await primaryPage.waitForFunction(() =>
      document.querySelector("#status")?.dataset.state === "error", null,
      { timeout: PLAY_SECONDS * 1000 }).then(() => true).catch(() => false);
    if (!providerFailedDuringPlayback) {
      const elapsedMs = await primaryPage.evaluate(() =>
        Math.max(0, performance.now() - window.__fixturePlaybackStartedAt));
      await primaryPage.waitForTimeout(Math.max(0, PLAY_SECONDS * 1000 - elapsedMs));
    }
    const fixtureEndObservation = await primaryPage.evaluate(() => window.__fixturePlaybackPosition?.() ?? null);
    if (await primaryPage.locator("#stop").isEnabled()) await primaryPage.locator("#stop").click();
    await primaryPage.waitForFunction(() => ["idle", "error"].includes(
      document.querySelector("#status")?.dataset.state),
      null, { timeout: Math.max(180_000, PLAY_SECONDS * 3000 + 180_000) });
    await waitForEdisonIdle(Math.max(180_000, PLAY_SECONDS * 3000 + 180_000));
    stopTelemetry();

    const uiResults = await primaryPage.evaluate(() => ({
      provider: document.querySelector("#stt-provider").value,
      mediaRequests: window.__fixtureGetUserMediaCalls,
      caption: document.querySelector("#caption").innerText,
      captionChanges: window.__captionChanges,
      fixtureDurationSeconds: window.__fixtureDurationSeconds,
      sourceEndedEvent: window.__fixtureSourceEnded,
      playbackStartedAt: window.__fixturePlaybackStartedAt,
      qwenCaptureWorklet: window.__qwenCaptureWorklet === true,
      qwenCaptureStats: window.__qwenCaptureStats,
      startClickAt: window.__acceptanceStartClickAt,
      fixtureActivity: window.__fixtureActivity,
      statusChanges: window.__statusChanges,
      captionRenderSamples: window.__captionRenderSamples,
      requests: window.__edisonTranscriptions,
      streamEvents: window.__qwenStreamEvents,
      socketMessages: window.__qwenSocketMessages,
      inputLevels: (document.querySelector("#stt-log")?.textContent || "").split("\n")
        .filter(line => line.includes(" audio-level "))
        .map(line => ({
          rawRmsDbfs: Number(/raw-rms=(-?[\d.]+)dBFS/.exec(line)?.[1]),
          rawBeforeDcDbfs: Number(/raw-before-dc=(-?[\d.]+)dBFS/.exec(line)?.[1]),
          normalizedRmsDbfs: Number(/normalized-rms=(-?[\d.]+)dBFS/.exec(line)?.[1]),
          noiseFloorDbfs: Number(/noise=(-?[\d.]+)dBFS/.exec(line)?.[1]),
          vadThresholdDbfs: Number(/vad-threshold=(-?[\d.]+)dBFS/.exec(line)?.[1]),
          speech: /\bspeech=1\b/.test(line),
        })),
      status: document.querySelector("#status").innerText,
      statusState: document.querySelector("#status").dataset.state,
      diagnostic: document.querySelector("#diag-stt")?.textContent || "",
      pendingDepthSamples: window.__pendingDepthSamples,
      queuedSegmentAudioSeconds: window.__queuedSegmentAudioSeconds,
      pendingDepthAfterStop: window.__pendingDepthSamples.at(-1)?.depth ?? null,
    }));
    assert.equal(uiResults.provider, PROVIDER);
    assert.equal(uiResults.mediaRequests, 2, "one diagnostic capture and one provider capture are expected");
    assert.ok(uiResults.captionChanges > 0, "the live subtitle DOM must update");
    assert.ok(uiResults.caption.trim() && !uiResults.caption.includes("字幕會顯示在這裡"),
      "the real provider response must update the caption text; " + JSON.stringify({
        status: uiResults.status, statusState: uiResults.statusState,
        diagnostic: uiResults.diagnostic,
        providerErrors: uiResults.streamEvents.filter(item => item.type === "error"),
      }));
    if (STREAMING) {
      assert.equal(uiResults.requests.length, 0, "native streaming must not submit repeated HTTP audio chunks");
      assert.ok(uiResults.streamEvents.some(item => item.type === "started"), "Edison must acknowledge the stream");
      assert.ok(uiResults.streamEvents.some(item => item.type === "audio-frame"), "continuous PCM frames must reach Edison");
      assert.ok(uiResults.socketMessages.some(item => item.message?.op === "stop"), "stop must drain a final transcript");
      assert.ok(uiResults.streamEvents.some(item => item.type === "partial"), "streaming must emit a partial transcript");
      assert.ok(uiResults.streamEvents.some(item => item.type === "final"),
        "streaming must emit a final transcript; " + JSON.stringify({
          status: uiResults.status, statusState: uiResults.statusState,
          diagnostic: uiResults.diagnostic,
          providerErrors: uiResults.streamEvents.filter(item => item.type === "error"),
          streamEventTypes: uiResults.streamEvents.map(item => item.type),
        }));
    } else {
      assert.ok(uiResults.requests.length > 0, "VAD must submit at least one fixture segment");
    }
    assert.ok(uiResults.fixtureActivity?.detected,
      "the played fixture must contain a sustained RMS activity run under the predeclared detector");
    const captionRenderedRequests = STREAMING
      ? uiResults.streamEvents.filter(item => ["partial", "final"].includes(item.type) &&
        item.text && Number.isFinite(item.captionRenderAt))
      : uiResults.requests.filter(item => item.status === 200 && Number.isFinite(item.captionRenderAt));
    assert.ok(captionRenderedRequests.length > 0,
      "at least one successful Edison response must be linked to a caption DOM update");

    const firstError = uiResults.statusChanges.find(item => item.state === "error");
    const backlogGuardAfterSeconds = firstError && uiResults.playbackStartedAt !== null
      ? Number(((firstError.at - uiResults.playbackStartedAt) / 1000).toFixed(2)) : null;

    for (const request of uiResults.requests) {
      assert.equal(request.status, 200);
      assert.match(request.taskId || "", /^[0-9a-f]{32}$/i, "Edison task ID must be exposed for cleanup");
      assert.equal(request.engine, MODEL_ENGINES.get(MODEL), "the response must prove the selected local Edison engine ran");
      assert.equal(request.model, MODEL);
      taskIds.add(request.taskId);
      assert.ok(Number.isFinite(request.duration) && request.duration > 0);
      for (const segment of request.segments) {
        assert.ok(Number.isFinite(segment.start) && Number.isFinite(segment.end));
        assert.ok(segment.start >= 0 && segment.end >= segment.start);
        assert.ok(segment.end <= request.duration + 0.25,
          `Edison timestamp ${segment.end} must fit its ${request.duration}s submitted segment`);
      }
    }

    await primaryPage.locator("#recall").click();
    await primaryPage.locator("#recall-complete").click();
    const subtitleRows = await primaryPage.locator("#recall-list .recall-item").count();
    const timestampLabels = await primaryPage.locator("#recall-list .recall-item-time").allTextContents();
    const reviewMeta = await primaryPage.locator("#recall-meta").innerText();
    const reviewCounts = reviewMeta.match(/顯示\s+(\d+)\s*\/\s*(\d+)\s*段已確認字幕/);
    const confirmedTotal = reviewCounts ? Number(reviewCounts[2]) : subtitleRows;
    const confirmedTranscriptRows = await primaryPage.locator("#recall-list .recall-item-text").allTextContents();
    assert.equal(confirmedTranscriptRows.length, subtitleRows,
      "each confirmed subtitle row must provide one in-memory scoring segment");
    assert.ok(subtitleRows > 0, "confirmed subtitles must appear in the transcript review UI");
    assert.ok(timestampLabels.length > 0 && timestampLabels.every(label => label.trim()),
      "each reviewed subtitle must retain a displayed time label");
    const completeFixturePlayback = fixtureSha256 === benchmark.audioSha256 &&
      PLAY_SECONDS >= uiResults.fixtureDurationSeconds - 0.25 &&
      PLAY_SECONDS <= uiResults.fixtureDurationSeconds + 0.25;
    const transcriptScore = completeFixturePlayback
      ? scrubBenchmarkScore(scoreBenchmarkReport(
        { finalTranscript: confirmedTranscriptRows.join("") }, benchmark))
      : null;

    const mobilePage = await context.newPage();
    await mobilePage.setViewportSize({ width: 390, height: 844 });
    await mobilePage.goto(`${ORIGIN}/?stt=${PROVIDER}&edison=${encodeURIComponent(EDISON)}&edisonModel=${MODEL}&edisonLanguage=zh`);
    await mobilePage.locator("#caption").evaluate((element, text) => { element.textContent = text; }, uiResults.caption);
    const mobileLayout = await mobilePage.evaluate(() => {
      const caption = document.querySelector("#caption");
      const rect = caption.getBoundingClientRect();
      const style = getComputedStyle(caption);
      return {
        viewportWidth: window.innerWidth,
        documentWidth: document.documentElement.scrollWidth,
        horizontalOverflow: document.documentElement.scrollWidth > window.innerWidth,
        captionVisible: style.display !== "none" && rect.height > 0,
        captionFits: rect.left >= 0 && rect.right <= window.innerWidth,
        captionWidth: Math.round(rect.width),
        captionFontSize: style.fontSize,
      };
    });
    assert.equal(mobileLayout.viewportWidth, 390);
    assert.equal(mobileLayout.horizontalOverflow, false, "mobile page must not scroll horizontally");
    assert.equal(mobileLayout.captionVisible, true, "mobile caption must remain visible");
    assert.equal(mobileLayout.captionFits, true, "mobile caption must fit the viewport");
    await mobilePage.close();

    const outagePage = await context.newPage();
    const outageRemoteRequests = [];
    outagePage.on("request", request => {
      const url = new URL(request.url());
      if (!new Set(["localhost", "127.0.0.1", "::1"]).has(url.hostname) &&
          url.origin !== "https://cdn.jsdelivr.net") outageRemoteRequests.push(url.origin);
    });
    await outagePage.goto(`${ORIGIN}/?stt=${PROVIDER}&edison=${encodeURIComponent(DISCONNECTED_EDISON)}&edisonModel=${MODEL}&edisonLanguage=zh`);
    await outagePage.locator("#start").click();
    await outagePage.waitForFunction(() => document.querySelector("#status")?.dataset.state === "error",
      null, { timeout: 30_000 });
    const outageResult = await outagePage.evaluate(() => ({
      error: document.querySelector("#diag-stt").textContent,
      provider: document.querySelector("#stt-provider").value,
      mediaRequests: window.__fixtureGetUserMediaCalls,
    }));
    assert.equal(outageResult.provider, PROVIDER);
    assert.match(outageResult.error, /未轉送雲端/);
    assert.equal(outageResult.mediaRequests, 1, "the disconnected Edison preflight must fail before ASR capture");
    assert.deepEqual(outageRemoteRequests, [], "an Edison outage must not send any request to a cloud provider");

    const requestLatencies = uiResults.requests.map(item => item.requestMs);
    const streamFrameEvents = uiResults.streamEvents.filter(item => item.type === "audio-frame");
    const streamCaptionEvents = captionRenderedRequests;
    const sentFrames = uiResults.socketMessages.filter(item => item.direction === "sent" && item.binary);
    const timingMessages = uiResults.socketMessages.filter(item => item.direction === "received" && item.message?.timings);
    const decodedMessages = timingMessages.filter(item => item.message.type !== "final" &&
      sentFrames[item.message.timings.frame - 1]);
    const roundTrips = decodedMessages.map(item => item.at - sentFrames[item.message.timings.frame - 1].at);
    const loopbackResidual = decodedMessages.map(item => Math.max(0,
      item.at - sentFrames[item.message.timings.frame - 1].at - item.message.timings.server_processing_ms));
    const finalTiming = timingMessages.findLast(item => item.message.type === "final")?.message.timings;
    const stages = {};
    for (const request of uiResults.requests) {
      for (const [name, value] of Object.entries(request.pipelineTimings || {})) {
        if (typeof value === "number" && Number.isFinite(value)) (stages[name] ||= []).push(value);
      }
    }
    const summarize = values => ({ count: values.length, median: percentile(values, 0.5),
      p95: percentile(values, 0.95), max: percentile(values, 1) });
    const fixtureActivityStartAt = uiResults.playbackStartedAt +
      uiResults.fixtureActivity.firstActiveStartSeconds * 1000;
    const lastActivityEndSeconds = STREAMING && PLAY_SECONDS > uiResults.fixtureDurationSeconds + 0.25
      ? uiResults.fixtureActivity.lastActiveEndSeconds +
        Math.max(0, Math.floor((PLAY_SECONDS - uiResults.fixtureActivity.lastActiveEndSeconds) /
          uiResults.fixtureDurationSeconds)) * uiResults.fixtureDurationSeconds
      : uiResults.fixtureActivity.lastActiveEndSeconds;
    const fixtureActivityEndAt = STREAMING && Number.isFinite(fixtureEndObservation?.lastActivityEnd)
      ? fixtureEndObservation.observedAt -
        (fixtureEndObservation.position - fixtureEndObservation.lastActivityEnd) * 1000
      : uiResults.playbackStartedAt + lastActivityEndSeconds * 1000;
    const firstCaptionAt = Math.min(...captionRenderedRequests.map(item => item.captionRenderAt));
    const finalCaptionAt = Math.max(...captionRenderedRequests.map(item => item.captionRenderAt));
    const firstCaptionRequest = captionRenderedRequests.reduce((first, item) =>
      !first || item.captionRenderAt < first.captionRenderAt ? item : first, null);
    const finalStreamEvent = STREAMING
      ? uiResults.streamEvents.filter(item => item.type === "final").at(-1) || null : null;
    const streamDrainedAfterStop = STREAMING ? Boolean(finalStreamEvent) : uiResults.pendingDepthAfterStop === 0;
    const firstPartialEvent = STREAMING
      ? uiResults.streamEvents.find(item => item.type === "partial" && item.text) || null : null;
    const finalCaptionAtObserved = STREAMING
      ? finalStreamEvent?.captionRenderAt ?? finalStreamEvent?.at ?? finalCaptionAt
      : finalCaptionAt;
    const firstRequestAt = Math.min(...uiResults.requests.map(item => item.requestStartedAtPerf)
      .filter(Number.isFinite));
    const firstSegmentQueuedAt = uiResults.pendingDepthSamples.find(item => item.event === "segment-queued")?.at ?? null;
    const firstSegmentSubmitAt = uiResults.pendingDepthSamples.find(item => item.event === "segment-submit")?.at ?? null;
    const e2eLatency = {
      measurementValid: uiResults.statusState === "idle" && streamDrainedAfterStop &&
        Number.isFinite(fixtureActivityStartAt) && Number.isFinite(fixtureActivityEndAt),
      method: STREAMING
        ? "Same Chromium performance.now clock; fixture activity is a 20 ms multichannel RMS proxy at or above -45 dBFS for at least 80 ms; Qwen partial/final times are linked to caption DOM mutations"
        : "Same Chromium performance.now clock; fixture activity is a 20 ms multichannel RMS proxy at or above -45 dBFS for at least 80 ms; caption time is a MutationObserver update after a successful Edison response",
      startClickToFirstCaptionMs: Number.isFinite(uiResults.startClickAt)
        ? Number((firstCaptionAt - uiResults.startClickAt).toFixed(1)) : null,
      startClickToPlaybackMs: Number.isFinite(uiResults.startClickAt)
        ? Number((uiResults.playbackStartedAt - uiResults.startClickAt).toFixed(1)) : null,
      fixtureActivityToFirstCaptionMs: Number((firstCaptionAt - fixtureActivityStartAt).toFixed(1)),
      lastFixtureActivityToFinalCaptionMs: Number((finalCaptionAtObserved - fixtureActivityEndAt).toFixed(1)),
      lastFixtureActivityToFinalMessageMs: STREAMING && finalStreamEvent
        ? Number((finalStreamEvent.at - fixtureActivityEndAt).toFixed(1)) : null,
      finalCaptionMutationMeasured: STREAMING ? Number.isFinite(finalStreamEvent?.captionRenderAt) : true,
      fixtureActivityToFirstRequestMs: STREAMING
        ? streamFrameEvents.length ? Number((streamFrameEvents[0].at - fixtureActivityStartAt).toFixed(1)) : null
        : Number.isFinite(firstRequestAt) ? Number((firstRequestAt - fixtureActivityStartAt).toFixed(1)) : null,
      fixtureActivityToFirstPartialMs: STREAMING && firstPartialEvent
        ? Number((firstPartialEvent.at - fixtureActivityStartAt).toFixed(1)) : null,
      fixtureActivityToFirstSegmentQueuedMs: Number.isFinite(firstSegmentQueuedAt)
        ? Number((firstSegmentQueuedAt - fixtureActivityStartAt).toFixed(1)) : null,
      fixtureActivityToFirstSegmentSubmitMs: Number.isFinite(firstSegmentSubmitAt)
        ? Number((firstSegmentSubmitAt - fixtureActivityStartAt).toFixed(1)) : null,
      firstRequestToFirstCaptionMs: STREAMING ? null
        : Number.isFinite(firstCaptionRequest?.requestStartedAtPerf)
          ? Number((firstCaptionRequest.captionRenderAt - firstCaptionRequest.requestStartedAtPerf).toFixed(1)) : null,
      firstCaptionAfterResponseMs: STREAMING
        ? Number.isFinite(firstCaptionRequest?.at) ? Number((firstCaptionRequest.captionRenderAt - firstCaptionRequest.at).toFixed(1)) : null
        : Number.isFinite(firstCaptionRequest?.captionRenderMs) ? Number(firstCaptionRequest.captionRenderMs.toFixed(1)) : null,
      firstCaptionFromSuccessfulResponseCount: captionRenderedRequests.length,
      activityStartSeconds: uiResults.fixtureActivity.firstActiveStartSeconds,
      activityEndSeconds: fixtureEndObservation?.lastActivityEnd ?? lastActivityEndSeconds,
      statusAfterStop: uiResults.statusState,
      pendingSegmentsAfterStop: STREAMING ? 0 : uiResults.pendingDepthAfterStop,
    };
    const gpuUtilizationSamples = telemetrySamples.map(item => item.gpuUtilizationPct)
      .filter(Number.isFinite);
    const modelColdLoads = uiResults.requests.filter(item => item.modelCacheHit === false).length;
    const modelWarmRequests = uiResults.requests.filter(item => item.modelCacheHit === true).length;
    const pendingDepths = uiResults.pendingDepthSamples.map(item => item.depth);
    const allSegments = uiResults.requests.flatMap(item => item.segments);
    const timestampStarts = allSegments.map(item => item.start);
    const timestampEnds = allSegments.map(item => item.end);
    report = {
      evidence: "real Chromium UI + real loopback Edison API + selected local ASR model; synthetic virtual microphone fixture",
      build: readBuildMetadata(),
      browser: { engine: "chromium", version: browser.version(), executableSource: BROWSER_EXECUTABLE ? "configured" : "playwright-managed" },
      harnessOverrides: { maxSegmentSeconds: MAX_SEGMENT_SECONDS, servedSourcePatchedInMemory: MAX_SEGMENT_SECONDS !== DEFAULT_MAX_SEGMENT_SECONDS },
      origin: ORIGIN,
      externalStaticDependency: { name: "OpenCC ESM", requestsFulfilledLocally: locallyStubbedStaticAssets.length },
      edison: { host: health.host, port: health.port, engine: MODEL_ENGINES.get(MODEL), model: MODEL,
        mode: STREAMING ? "continuous websocket" : "segmented HTTP" },
      defaultProvider,
      explicitProvider: uiResults.provider,
      fixture: { id: FIXTURE_PATH.split(/[\\/]/).at(-1), sha256: fixtureSha256,
        sourceDurationSeconds: uiResults.fixtureDurationSeconds, playedSeconds: PLAY_SECONDS,
        playbackAudioClockSeconds: fixtureEndObservation?.position ?? null,
        playbackSampleRate: fixtureEndObservation?.sampleRate ?? null,
        inputAmplitudeScale: INPUT_SCALE, activity: uiResults.fixtureActivity },
      e2eLatency,
      vadSegments: uiResults.requests.length,
      transcriptScore: transcriptScore
        ? { status: "SCORED", metrics: transcriptScore }
        : { status: "NOT_SCORED", reason: "full locked-fixture playback is required for a full-reference comparison" },
      transcriptCharacters: uiResults.caption.length,
      vadInput: {
        samples: uiResults.inputLevels.length,
        rawRmsDbfs: summarize(uiResults.inputLevels.map(item => item.rawRmsDbfs).filter(Number.isFinite)),
        rawBeforeDcDbfs: summarize(uiResults.inputLevels.map(item => item.rawBeforeDcDbfs).filter(Number.isFinite)),
        normalizedRmsDbfs: summarize(uiResults.inputLevels.map(item => item.normalizedRmsDbfs).filter(Number.isFinite)),
        noiseFloorDbfs: summarize(uiResults.inputLevels.map(item => item.noiseFloorDbfs).filter(Number.isFinite)),
        vadThresholdDbfs: summarize(uiResults.inputLevels.map(item => item.vadThresholdDbfs).filter(Number.isFinite)),
        speechActiveSamples: uiResults.inputLevels.filter(item => item.speech).length,
      },
      edisonApi: {
        statusCodes: uiResults.requests.map(item => item.status),
        requestLatencyMs: summarize(requestLatencies),
        responseHeadersMs: summarize(uiResults.requests.map(item => item.responseHeadersMs)),
        responseBodyReadMs: summarize(uiResults.requests.map(item => item.requestMs - item.responseHeadersMs)),
        handlerWaitMs: summarize(uiResults.requests.map(item => item.handlerWaitMs).filter(Number.isFinite)),
        pipelineStageMs: Object.fromEntries(Object.entries(stages).map(([name, values]) => [name, summarize(values)])),
        modelCache: { coldLoads: modelColdLoads, warmRequests: modelWarmRequests },
        warmWorkerRtf: summarizeWarmWorkerRtf(uiResults.requests),
        clientPendingSegments: {
          samples: pendingDepths.length,
          max: pendingDepths.length ? Math.max(...pendingDepths) : null,
          pendingAfterStop: uiResults.pendingDepthAfterStop,
          queuedSegmentAudioSeconds: Number(uiResults.queuedSegmentAudioSeconds.toFixed(3)),
        },
        edisonQueue: {
          samples: telemetrySamples.length,
          maxQueued: telemetrySamples.length ? Math.max(...telemetrySamples.map(item => item.queued)) : null,
          maxActive: telemetrySamples.length ? Math.max(...telemetrySamples.map(item => item.active)) : null,
        },
        captionRenderAfterResponseMs: summarize(uiResults.captionRenderSamples),
        responseSegments: allSegments.length,
        boundedTimestamps: true,
        responseTimestampRangeSeconds: allSegments.length ? {
          startMin: Math.min(...timestampStarts), endMax: Math.max(...timestampEnds),
        } : null,
        averageHandlerWaitMs: uiResults.requests.length
          ? Number((uiResults.requests.reduce((sum, item) => sum + item.handlerWaitMs, 0) /
            uiResults.requests.length).toFixed(1)) : null,
        streaming: STREAMING ? {
          profile: STREAM_PROFILE || "service_default",
          inferenceMs: finalTiming?.inference_ms ?? null,
          inferenceRtf: finalTiming?.audio_seconds > 0 ? Number((finalTiming.inference_ms / (finalTiming.audio_seconds * 1000)).toFixed(4)) : null,
          decodedChunks: finalTiming?.decoded_chunks ?? null,
          bridgeQueueMs: finalTiming?.bridge_queue_ms ?? null,
          maxBacklogMs: finalTiming?.max_backlog_ms ?? null,
          frameResponseRoundTripMs: summarize(roundTrips),
          loopbackAndSchedulingResidualMs: summarize(loopbackResidual),
          frameBufferMs: 500,
          captureWorklet: uiResults.qwenCaptureWorklet,
          captureStats: uiResults.qwenCaptureStats,
          audioFrames: streamFrameEvents.length,
          audioBytes: streamFrameEvents.reduce((sum, item) => sum + (item.bytes || 0), 0),
          audioSeconds: Number((streamFrameEvents.reduce((sum, item) => sum + (item.bytes || 0), 0) /
            4 / 16_000).toFixed(3)),
          realtimeFactor: finalStreamEvent && streamFrameEvents.length
            ? Number(((finalStreamEvent.at - streamFrameEvents[0].at) /
              (streamFrameEvents.reduce((sum, item) => sum + (item.bytes || 0), 0) / 4 / 16_000 * 1000)).toFixed(4))
            : null,
          partials: uiResults.streamEvents.filter(item => item.type === "partial").length,
          finals: uiResults.streamEvents.filter(item => item.type === "final").length,
          captionRenderAfterMessageMs: summarize(streamCaptionEvents.map(item => item.captionRenderAt - item.at)),
        } : null,
      },
      mobileLayout,
      captionUi: { statusAfterStop: uiResults.status, domUpdates: uiResults.captionChanges,
        state: uiResults.statusState, sourceEndedEvent: uiResults.sourceEndedEvent,
        diagnostic: uiResults.diagnostic,
        backlogGuardAfterSeconds,
        reviewMeta, confirmedRows: subtitleRows, confirmedTotal,
        timestampLabels: timestampLabels.length,
        textLength: uiResults.caption.length },
      audioCoverage: {
        fixtureSecondsPlayed: PLAY_SECONDS,
        asrRequests: uiResults.requests.length,
        streamFrames: streamFrameEvents.length,
        successfulResponses: uiResults.requests.filter(item => item.status === 200).length,
        pendingSegmentsAfterStop: uiResults.pendingDepthAfterStop,
        providerDiagnostic: uiResults.diagnostic,
      },
      gpu: {
        beforeMiB: { used: gpuBefore.used_mb, free: gpuBefore.free_mb },
        sampleCount: telemetrySamples.length,
        sampledPeakUsedMiB: telemetrySamples.length
          ? Math.max(...telemetrySamples.map(item => item.gpuUsedMiB)) : null,
        sampledMinFreeMiB: telemetrySamples.length
          ? Math.min(...telemetrySamples.map(item => item.gpuFreeMiB)) : null,
        sampledUtilizationPct: gpuUtilizationSamples.length ? summarize(gpuUtilizationSamples) : null,
      },
      serviceInterruption: { refusedLoopbackPort: 18765, failClosed: true, cloudRequests: outageRemoteRequests.length },
    };
  } finally {
    stopTelemetry();
    if (primaryPage && !primaryPage.isClosed()) {
      const ids = await primaryPage.evaluate(() => (window.__edisonTranscriptions || [])
        .map(item => item.taskId).filter(id => /^[0-9a-f]{32}$/i.test(id || ""))).catch(() => []);
      for (const id of ids) taskIds.add(id);
    }
    const deletedTaskIds = [];
    const cleanupFailureIds = [];
    const verifiedNotFoundIds = [];
    for (const id of taskIds) {
      const cleanup = await fetch(`${EDISON}/api/v1/tasks/${id}`, { method: "DELETE" }).catch(() => null);
      if (cleanup?.ok) {
        const verify = await fetch(`${EDISON}/api/v1/tasks/${id}`).catch(() => null);
        if (verify?.status === 404) {
          deletedTaskIds.push(id);
          verifiedNotFoundIds.push(id);
        } else {
          cleanupFailureIds.push(id);
          process.stderr.write(`WARNING: task deletion was not verified as 404\n`);
        }
      } else {
        cleanupFailureIds.push(id);
        process.stderr.write(`WARNING: failed to delete an Edison task\n`);
      }
    }
    await browser?.close();
    if (serverStarted) await new Promise(resolveClose => server.close(resolveClose));
    if (report) {
      const gpuAfter = await fetch(`${EDISON}/v1/system/gpu`).then(response => response.json()).catch(() => null);
      if (gpuAfter) report.gpu.afterMiB = { used: gpuAfter.used_mb, free: gpuAfter.free_mb };
      report.cleanup = {
        deletedTaskIds: deletedTaskIds.length,
        verifiedNotFound: verifiedNotFoundIds.length,
        allDeleted: cleanupFailureIds.length === 0 && verifiedNotFoundIds.length === taskIds.size,
      };
      const serialized = JSON.stringify(report, null, 2) + "\n";
      if (REPORT_PATH) {
        await writeFile(REPORT_PATH, serialized, { flag: "wx" });
        process.stdout.write(JSON.stringify({
          reportSaved: true,
          model: report.edison.model,
          engine: report.edison.engine,
          browser: report.browser,
          vadSegments: report.vadSegments,
          successfulResponses: report.audioCoverage.successfulResponses,
          captionCharacters: report.transcriptCharacters,
          mobileLayout: report.mobileLayout,
          cleanup: report.cleanup,
          serviceInterruption: report.serviceInterruption,
        }) + "\n");
      } else {
        process.stdout.write(serialized);
      }
    }
    if (cleanupFailureIds.length) process.exitCode = 1;
    if (report && !report.cleanup?.allDeleted) process.exitCode = 1;
    if (report && report.captionUi?.state !== "idle") process.exitCode = 1;
    if (report && STREAMING) {
      const audioSeconds = report.edisonApi.streaming.audioSeconds;
      const audioClock = report.fixture.playbackAudioClockSeconds;
      if (!report.edisonApi.streaming.captureWorklet || audioSeconds < PLAY_SECONDS - Math.max(1, PLAY_SECONDS * 0.01) ||
          (Number.isFinite(audioClock) && audioClock < PLAY_SECONDS - Math.max(1, PLAY_SECONDS * 0.01))) {
        process.stderr.write("Qwen capture worklet or audio coverage verification failed.\n");
        process.exitCode = 1;
      }
    }
  }
}

main().catch(error => {
  process.stderr.write(`${error?.stack || error}\n`);
  process.exitCode = 1;
});
