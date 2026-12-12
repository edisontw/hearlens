import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stopCaptionProviderSafely, disposeCaptionResourcesSafely } from "./caption-stop.mjs";
import { GoogleCloudStreamingProvider } from "./stt/providers/google-cloud-streaming.js";

// Text assertions should be independent of the checkout's CRLF/LF policy.
const main = readFileSync("apps/web/main.js", "utf8").replace(/\r\n/g, "\n");
const provider = readFileSync("apps/web/stt/providers/gemini-live-transcribe.js", "utf8");
const router = readFileSync("apps/web/stt/provider.js", "utf8");
const html = readFileSync("apps/web/index.html", "utf8");
const build = JSON.parse(readFileSync("apps/web/build.json", "utf8"));

test("fatal transport callback permits retry only when all cleanup succeeds", () => {
  assert.match(main, /onError: \(\{ message, code, fatal \}\)/);
  assert.match(main, /fatal === true/);
  assert.match(main, /if \(fatal === true\) \{\s*void failClosedCaptionSession\(sessionId, message, code\);/);
  assert.match(main, /activeSessionId = 0; \/\/ immediately reject delayed partial/);
  assert.match(main, /const cleanupOk = \(await disposeCaptionResourcesSafely\(/);
  assert.match(main, /\(\) => releaseDiagnosticCapture\("未使用"\)/);
  assert.match(main, /"字幕已暫停，請重新開始"/);
  assert.match(main, /"麥克風已中斷，請重新開始"/);
  assert.match(main, /"字幕連線中斷，請重新開始"/);
  assert.match(main, /\(code === "edison-request-outcome-unknown" \|\| code === "edison-request-rejected"\)\s*\? message/);
  assert.match(main, /setStatus\(reasonLabel, "error"\)/);
  assert.match(main, /els\.start\.disabled = !cleanupOk/);
  assert.match(main, /setAdvancedTuningDisabled\(false\)/);
  assert.match(main, /sessionId !== activeSessionId/);
  const failureHandler = main.indexOf("async function failClosedCaptionSession");
  const sessionInvalidation = main.indexOf("activeSessionId = 0; // immediately reject delayed", failureHandler);
  const failureCleanup = main.indexOf("disposeCaptionResourcesSafely(", failureHandler);
  const stopHandler = main.indexOf("async function stopSession");
  const lateStopGuard = main.indexOf("if (sessionId !== activeSessionId) return;", stopHandler);
  const stoppedStatus = main.indexOf('setStatus(cleanStop ? "已停止"', stopHandler);
  assert(sessionInvalidation >= 0 && sessionInvalidation < failureCleanup);
  assert(lateStopGuard >= 0 && lateStopGuard < stoppedStatus);
});

test("abnormal socket close stops capture; explicit stop still supports final drain", () => {
  assert.match(provider, /handleUnexpectedTransportFailure\(socket, code, message\)/);
  assert.match(provider, /this\.active = false/);
  assert.match(provider, /void this\.shutdownCapture\(\)\.catch/);
  assert.match(provider, /this\.fatalTransportHandled/);
  assert.match(provider, /this\.scheduleStopDrain\("turn-complete"\)/);
  assert.doesNotMatch(provider + main, /\bnew\s+AudioTrack\s*\(|\bnew\s+MediaPlayer\s*\(/);
});

test("fatal fix refreshes the browser's main, provider, and provider-implementation URLs", () => {
  const version = build.buildId;
  assert.match(version, /^\d{8}-[a-z0-9-]+$/);
  assert.match(main, new RegExp('const BUILD_ID = "' + version + '"'));
  assert(main.includes("./stt/provider.js?v=" + version));
  assert(router.includes("./providers/gemini-live-transcribe.js?v=" + version));
  assert(router.includes("./providers/google-cloud-streaming.js?v=" + version));
  assert(html.includes("./main.js?v=" + version));
});

test("successful explicit stop leaves the provider stopped without redundant dispose", async () => {
  let stopped = 0;
  let disposed = 0;
  const provider = {
    async stop() { stopped += 1; },
    async dispose() { disposed += 1; },
  };
  assert.equal(await stopCaptionProviderSafely(provider), true);
  assert.equal(stopped, 1);
  assert.equal(disposed, 0);
  assert.equal(await stopCaptionProviderSafely(null), true);
});

test("failed provider stop attempts dispose and reports failure without throwing", async () => {
  const phases = [];
  let disposed = 0;
  const provider = {
    async stop() { throw new Error("WebSocket send failed"); },
    async dispose() { disposed += 1; },
  };
  assert.equal(await stopCaptionProviderSafely(provider,
    (phase, error) => phases.push([phase, error.message])), false);
  assert.equal(disposed, 1);
  assert.deepEqual(phases, [["stop", "WebSocket send failed"]]);
});

test("failed fallback dispose still reports both errors and never claims clean stop", async () => {
  const phases = [];
  const provider = {
    async stop() { throw new Error("close failed"); },
    async dispose() { throw new Error("dispose failed"); },
  };
  assert.equal(await stopCaptionProviderSafely(provider,
    (phase, error) => phases.push([phase, error.message])), false);
  assert.deepEqual(phases, [
    ["stop", "close failed"], ["dispose", "dispose failed"],
  ]);
});

test("UI stop failure is fail-closed and requires a reload, not another capture", () => {
  assert.match(main, /const stoppingProvider = sttProvider;/);
  assert.match(main, /await stopCaptionProviderSafely\(stoppingProvider/);
  assert.match(main, /catch \(error\) \{\s*cleanStop = false;\s*appendSttLog\("S" \+ sessionId \+ " diagnostic-cleanup-error "/);
  assert.match(main, /els\.start\.disabled = !cleanStop;/);
  assert.match(main, /setStatus\(cleanStop \? "已停止" : "停止異常，請重新載入頁面"/);
  assert.match(main, /if \(!cleanStop\) \{\s*els\.diagStt\.textContent = "停止清理未完成；請重新載入頁面再開始。";/);
});

test("failed-start cleanup independently attempts both releases and blocks retry on either error", async () => {
  const events = [];
  const provider = { async dispose() { events.push("provider"); throw new Error("dispose rejected"); } };
  const clean = await disposeCaptionResourcesSafely(
    provider,
    async () => { events.push("diagnostic"); },
    (phase, error) => events.push(phase + ":" + error.message),
  );
  assert.equal(clean, false);
  assert.deepEqual(events, ["provider", "provider:dispose rejected", "diagnostic"]);
  assert.equal(await disposeCaptionResourcesSafely(null, async () => {}), true);
});

test("diagnostic close rejection is not swallowed and startup UI requires reload", async () => {
  const events = [];
  const clean = await disposeCaptionResourcesSafely(
    { async dispose() { events.push("provider"); } },
    async () => { events.push("diagnostic"); throw new Error("AudioContext close rejected"); },
    (phase) => events.push(phase + "-error"),
  );
  assert.equal(clean, false);
  assert.deepEqual(events, ["provider", "diagnostic", "diagnostic-error"]);
  assert.match(main, /const cleanupOk = await cleanupFailedStart\(error\)/);
  assert.match(main, /setStatus\(cleanupOk \? "無法啟動" : "啟動清理未完成，請重新載入頁面"/);
  assert.match(main, /els\.start\.disabled = !cleanupOk/);
  assert.match(main, /"字幕清理未完成，請重新載入頁面"/);
});

test("earlier diagnostic close failure remains a sticky no-retry condition", () => {
  assert.match(main, /let diagnosticCleanupFailed = false/);
  assert.match(main, /diagnosticCleanupFailed = true;/);
  // Fatal interruption, failed Start, and explicit startup Cancel all keep the sticky guard.
  assert.equal((main.match(/\)\) && !diagnosticCleanupFailed;/g) ?? []).length, 3);
  assert.match(main, /cleanupError \?\?= error/);
});

test("unexpected Google proxy close stops PCM and signals fatal UI cleanup exactly once", () => {
  const errors = [];
  const provider = new GoogleCloudStreamingProvider({ onError: (event) => errors.push(event) });
  const socket = {};
  provider.socket = socket;
  provider.active = true;
  provider.proxyReady = true;

  provider.handleUnexpectedProxyClose(socket, { code: 1006 });
  assert.equal(provider.active, false);
  assert.equal(provider.proxyReady, false);
  assert.deepEqual(errors, [{
    providerId: "google-cloud-streaming",
    code: "proxy-closed",
    message: "Google STT proxy connection closed.",
    fatal: true,
  }]);

  provider.handleUnexpectedProxyClose(socket, { code: 1006 });
  assert.equal(errors.length, 1, "duplicate close cannot trigger a second cleanup");
});

test("Google proxy close during explicit stop or from stale socket is not fatal", () => {
  const errors = [];
  const provider = new GoogleCloudStreamingProvider({ onError: (event) => errors.push(event) });
  const socket = {};
  provider.socket = socket;
  provider.active = true;
  provider.stopping = true;
  provider.handleUnexpectedProxyClose(socket, { code: 1000 });
  assert.equal(errors.length, 0);

  provider.stopping = false;
  provider.handleUnexpectedProxyClose({}, { code: 1006 });
  assert.equal(errors.length, 0);
  assert.equal(provider.active, true);
});

test("pending microphone permission exposes cancel and fail-closed cleanup", () => {
  assert(main.includes("captionStartupPending = true;"));
  assert(main.includes('els.stop.textContent = "取消啟動";'));
  assert(main.includes("async function cancelStartupSession()"));
  assert(main.includes('if (captionStartupPending) {\n    void cancelStartupSession();'));
  assert(main.includes('若瀏覽器仍顯示麥克風權限提示'));
});
