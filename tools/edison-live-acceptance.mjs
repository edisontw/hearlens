// Optional Windows acceptance runner. It needs a locally installed Playwright
// package and Chromium, but neither is a runtime dependency of HearLens.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const REPO_ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const WEB_ROOT = resolve(REPO_ROOT, "apps/web");
const FIXTURE_PATH = resolve(REPO_ROOT, "testdata/audio/hearlens-zh-tw-regression-v2.wav");
const FIXTURE_URL = "/__acceptance/hearlens-zh-tw-regression-v2.wav";
const ORIGIN = "http://localhost:8080";
const EDISON = "http://127.0.0.1:8765";
const DISCONNECTED_EDISON = "http://127.0.0.1:18765";
const MODEL = "whisper-large-v3-turbo";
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

async function readWebFile(pathname) {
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
      const body = await readFile(file.path);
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
    assert.equal(health.queue?.active, 0, "Edison must be idle before this acceptance run");
    const gpuBefore = await (await fetch(`${EDISON}/v1/system/gpu`)).json();
    assert.equal(gpuBefore.available, true, "Edison GPU diagnostics must be available before ASR");
    let outagePortRefused = false;
    try {
      await fetch(`${DISCONNECTED_EDISON}/health`);
    } catch {
      outagePortRefused = true;
    }
    assert.equal(outagePortRefused, true, "the interruption endpoint must be closed before the fail-stop check");

    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({ viewport: { width: 1280, height: 960 } });
    const locallyStubbedStaticAssets = [];
    await context.route("https://cdn.jsdelivr.net/**", async route => {
      locallyStubbedStaticAssets.push(route.request().url());
      await route.fulfill({ status: 200, contentType: "text/javascript; charset=utf-8",
        body: "export default { Converter: () => text => text };" });
    });
    await context.addInitScript(({ fixtureUrl }) => {
      window.__fixtureGetUserMediaCalls = 0;
      window.__fixtureContexts = [];
      window.__fixtureSourceEnded = false;
      const device = navigator.mediaDevices;
      Object.defineProperty(device, "getUserMedia", {
        configurable: true,
        value: async constraints => {
          if (!constraints?.audio || constraints.video) throw new Error("Unexpected media constraints");
          window.__fixtureGetUserMediaCalls += 1;
          const audioContext = new AudioContext({ sampleRate: 24_000 });
          window.__fixtureContexts.push(audioContext);
          const response = await fetch(fixtureUrl, { cache: "no-store" });
          if (!response.ok) throw new Error("Cannot load the HearLens acceptance WAV fixture");
          const audioBuffer = await audioContext.decodeAudioData(await response.arrayBuffer());
          const source = audioContext.createBufferSource();
          const destination = audioContext.createMediaStreamDestination();
          source.buffer = audioBuffer;
          source.connect(destination);
          await audioContext.resume();
          if (window.__fixtureGetUserMediaCalls === 2) {
            source.addEventListener("ended", () => { window.__fixtureSourceEnded = true; }, { once: true });
            window.setTimeout(() => source.start(0, 0, 12), 750);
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
    }, { fixtureUrl: FIXTURE_URL });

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
      primaryPage.waitForURL(url => url.searchParams.get("stt") === "edison-local-asr"),
      primaryPage.locator("#stt-provider").selectOption("edison-local-asr"),
    ]);
    assert.equal(await primaryPage.locator("#edison-model").inputValue(), MODEL);
    assert.equal(await primaryPage.locator("#stt-privacy-notice").innerText().then(text => text.includes("本機 Edison")), true);

    await primaryPage.evaluate(() => {
      window.__captionChanges = 0;
      window.__edisonTranscriptions = [];
      const caption = document.querySelector("#caption");
      new MutationObserver(() => { window.__captionChanges += 1; })
        .observe(caption, { childList: true, subtree: true, characterData: true });
      const originalFetch = window.fetch.bind(window);
      window.fetch = async (input, options) => {
        const url = new URL(typeof input === "string" ? input : input.url, location.href);
        if (url.origin !== "http://127.0.0.1:8765" || url.pathname !== "/v1/audio/transcriptions") {
          return originalFetch(input, options);
        }
        const started = performance.now();
        const response = await originalFetch(input, options);
        const clone = response.clone();
        const payload = await clone.json().catch(() => null);
        const timingsHeader = response.headers.get("X-Edison-Timings");
        window.__edisonTranscriptions.push({
          status: response.status,
          requestMs: performance.now() - started,
          taskId: response.headers.get("X-Edison-Task-Id"),
          handlerWaitMs: Number(response.headers.get("X-Edison-Handler-Wait-Ms")),
          pipelineTimings: timingsHeader ? JSON.parse(timingsHeader) : null,
          model: payload?.model,
          engine: payload?.engine,
          duration: Number(payload?.duration),
          segments: Array.isArray(payload?.segments) ? payload.segments.map(segment => ({
            start: segment.start, end: segment.end, textLength: String(segment.text || "").length,
          })) : [],
        });
        return response;
      };
    });

    await primaryPage.locator("#start").click();
    await primaryPage.waitForFunction(() => window.__fixtureSourceEnded === true, null, { timeout: 45_000 });
    await primaryPage.locator("#stop").click();
    await primaryPage.waitForFunction(() => document.querySelector("#status")?.dataset.state === "idle",
      null, { timeout: 180_000 });

    const uiResults = await primaryPage.evaluate(() => ({
      provider: document.querySelector("#stt-provider").value,
      mediaRequests: window.__fixtureGetUserMediaCalls,
      caption: document.querySelector("#caption").innerText,
      captionChanges: window.__captionChanges,
      requests: window.__edisonTranscriptions,
      status: document.querySelector("#status").innerText,
    }));
    assert.equal(uiResults.provider, "edison-local-asr");
    assert.equal(uiResults.mediaRequests, 2, "one diagnostic capture and one provider capture are expected");
    assert.ok(uiResults.captionChanges > 0, "the live subtitle DOM must update");
    assert.ok(uiResults.caption.trim() && !uiResults.caption.includes("字幕會顯示在這裡"),
      "the real provider response must update the caption text");
    assert.ok(uiResults.requests.length > 0, "VAD must submit at least one fixture segment");

    for (const request of uiResults.requests) {
      assert.equal(request.status, 200);
      assert.match(request.taskId || "", /^[0-9a-f]{32}$/i, "Edison task ID must be exposed for cleanup");
      assert.equal(request.engine, "faster-whisper", "the response must prove the local Whisper engine ran");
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
    assert.ok(subtitleRows > 0, "confirmed subtitles must appear in the transcript review UI");
    assert.ok(timestampLabels.length > 0 && timestampLabels.every(label => label.trim()),
      "each reviewed subtitle must retain a displayed time label");

    const outagePage = await context.newPage();
    const outageRemoteRequests = [];
    outagePage.on("request", request => {
      const url = new URL(request.url());
      if (!new Set(["localhost", "127.0.0.1", "::1"]).has(url.hostname) &&
          url.origin !== "https://cdn.jsdelivr.net") outageRemoteRequests.push(url.origin);
    });
    await outagePage.goto(`${ORIGIN}/?stt=edison-local-asr&edison=${encodeURIComponent(DISCONNECTED_EDISON)}&edisonModel=${MODEL}&edisonLanguage=zh`);
    await outagePage.locator("#start").click();
    await outagePage.waitForFunction(() => document.querySelector("#status")?.dataset.state === "error",
      null, { timeout: 30_000 });
    const outageResult = await outagePage.evaluate(() => ({
      error: document.querySelector("#diag-stt").textContent,
      provider: document.querySelector("#stt-provider").value,
      mediaRequests: window.__fixtureGetUserMediaCalls,
    }));
    assert.equal(outageResult.provider, "edison-local-asr");
    assert.match(outageResult.error, /未轉送雲端/);
    assert.equal(outageResult.mediaRequests, 1, "the disconnected Edison preflight must fail before ASR capture");
    assert.deepEqual(outageRemoteRequests, [], "an Edison outage must not send any request to a cloud provider");

    const requestLatencies = uiResults.requests.map(item => item.requestMs);
    const allSegments = uiResults.requests.flatMap(item => item.segments);
    const timestampStarts = allSegments.map(item => item.start);
    const timestampEnds = allSegments.map(item => item.end);
    report = {
      evidence: "real Chromium UI + real loopback Edison API + local Whisper model; synthetic virtual microphone fixture",
      origin: ORIGIN,
      externalStaticDependency: { name: "OpenCC ESM", requestsFulfilledLocally: locallyStubbedStaticAssets.length },
      edison: { host: health.host, port: health.port, engine: uiResults.requests[0].engine, model: MODEL },
      defaultProvider,
      explicitProvider: uiResults.provider,
      fixture: { id: "zh-tw-regression-v2", sha256: fixtureSha256, sourceDurationSeconds: 45.554, playedSeconds: 12 },
      vadSegments: uiResults.requests.length,
      edisonApi: {
        statusCodes: uiResults.requests.map(item => item.status),
        requestLatencyMs: {
          median: percentile(requestLatencies, 0.5),
          p95: percentile(requestLatencies, 0.95),
          max: percentile(requestLatencies, 1),
        },
        responseSegments: allSegments.length,
        boundedTimestamps: true,
        responseTimestampRangeSeconds: allSegments.length ? {
          startMin: Math.min(...timestampStarts), endMax: Math.max(...timestampEnds),
        } : null,
        averageHandlerWaitMs: Number((uiResults.requests.reduce((sum, item) => sum + item.handlerWaitMs, 0) /
          uiResults.requests.length).toFixed(1)),
      },
      captionUi: { statusAfterStop: uiResults.status, domUpdates: uiResults.captionChanges,
        confirmedRows: subtitleRows, timestampLabels: timestampLabels.length,
        textLength: uiResults.caption.length },
      gpu: { beforeMiB: { used: gpuBefore.used_mb, free: gpuBefore.free_mb }, peakDuringInference: "NOT_SAMPLED" },
      serviceInterruption: { refusedLoopbackPort: 18765, failClosed: true, cloudRequests: outageRemoteRequests.length },
    };
  } finally {
    if (primaryPage && !primaryPage.isClosed()) {
      const ids = await primaryPage.evaluate(() => (window.__edisonTranscriptions || [])
        .map(item => item.taskId).filter(id => /^[0-9a-f]{32}$/i.test(id || ""))).catch(() => []);
      for (const id of ids) taskIds.add(id);
    }
    const deletedTaskIds = [];
    const cleanupFailureIds = [];
    for (const id of taskIds) {
      const cleanup = await fetch(`${EDISON}/api/v1/tasks/${id}`, { method: "DELETE" }).catch(() => null);
      if (cleanup?.ok) deletedTaskIds.push(id);
      else {
        cleanupFailureIds.push(id);
        process.stderr.write(`WARNING: failed to delete Edison task ${id}\n`);
      }
    }
    await browser?.close();
    if (serverStarted) await new Promise(resolveClose => server.close(resolveClose));
    if (report) {
      const gpuAfter = await fetch(`${EDISON}/v1/system/gpu`).then(response => response.json()).catch(() => null);
      if (gpuAfter) report.gpu.afterMiB = { used: gpuAfter.used_mb, free: gpuAfter.free_mb };
      report.cleanup = { deletedTaskIds: deletedTaskIds.length, allDeleted: cleanupFailureIds.length === 0 };
      process.stdout.write(JSON.stringify(report, null, 2) + "\n");
    }
    if (cleanupFailureIds.length) process.exitCode = 1;
  }
}

main().catch(error => {
  process.stderr.write(`${error?.stack || error}\n`);
  process.exitCode = 1;
});
