/**
 * Synthetic Chromium regression for cancelling an unresolved mic permission.
 * No physical microphone, cloud request, raw audio or output playback.
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
import { chromium } from "playwright";

const root = resolve("apps/web");
const mime = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
};
const server = createServer(async (req, res) => {
  try {
    const pathname = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
    const file = resolve(root, "." + pathname);
    if (!file.startsWith(root + sep) || !(await stat(file)).isFile()) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, {
      "content-type": mime[extname(file)] ?? "application/octet-stream",
      "cache-control": "no-store",
    });
    res.end(await readFile(file));
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise((done, fail) => {
  server.once("error", fail);
  server.listen(0, "127.0.0.1", done);
});
const origin = "http://127.0.0.1:" + server.address().port;
let browser;
try {
  browser = await chromium.launch({ headless: true });

  // Capture presets are rendered before any microphone request. Android
  // Auto and Far share Voice, so do not expose redundant consumer choices.
  // Test in real Chromium with mobile User-Agent, but no capture or output.
  const androidContext = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    userAgent: "Mozilla/5.0 (Linux; Android 13; moto g62) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36",
  });
  try {
    const androidPage = await androidContext.newPage();
    const androidErrors = [];
    androidPage.on("pageerror", e => androidErrors.push(e.message));
    await androidPage.route("**/*", route =>
      route.request().url().startsWith(origin + "/") ? route.continue() : route.abort());
    await androidPage.goto(origin + "/index.html", { waitUntil: "networkidle" });
    assert.equal(await androidPage.locator("#quick-preset").isVisible(), false);
    assert.equal(await androidPage.locator("#android-preset-status").isVisible(), true);
    assert.match(await androidPage.locator("#android-preset-status").innerText(), /自動/);
    assert.equal(await androidPage.locator("#reset-preset").isVisible(), false);
    assert.match(await androidPage.locator("#diag-runtime").textContent(), /preset=auto \/ capture=voice/);

    await androidPage.goto(origin + "/index.html?preset=far-noisy", { waitUntil: "networkidle" });
    assert.match(await androidPage.locator("#diag-runtime").textContent(), /preset=auto \/ capture=voice/);
    assert.equal(await androidPage.locator("#quick-preset").isVisible(), false);
    assert.match(await androidPage.locator("#android-preset-status").innerText(), /自動/);

    for (const query of ["?capture=", "?preset=far-noisy&capture=legacy"]) {
      await androidPage.goto(origin + "/index.html" + query, { waitUntil: "networkidle" });
      assert.match(await androidPage.locator("#diag-runtime").textContent(),
        /preset=auto \/ capture=voice/, query);
      assert.match(await androidPage.locator("#android-preset-status").innerText(), /自動/);
      assert.equal(await androidPage.locator("#tuning-capture").inputValue(), "");
      assert.equal(await androidPage.locator("#reset-preset").isVisible(), false);
    }

    await androidPage.goto(origin + "/index.html?capture=raw", { waitUntil: "networkidle" });
    assert.match(await androidPage.locator("#diag-runtime").textContent(), /preset=custom \/ capture=raw/);
    assert.match(await androidPage.locator("#android-preset-status").innerText(), /工程覆寫/);
    assert.equal(await androidPage.locator("#reset-preset").isVisible(), true);
    await androidPage.locator("#reset-preset").click();
    await androidPage.waitForURL(url => !url.searchParams.has("capture"));
    assert.match(await androidPage.locator("#diag-runtime").textContent(), /preset=auto \/ capture=voice/);
    assert.equal(await androidPage.locator("#reset-preset").isVisible(), false);
    assert.deepEqual(androidErrors, []);
    console.log("PASS: Android Auto is the only consumer preset, legacy Far and raw override remain compatible");
  } finally {
    await androidContext.close();
  }

  const iphoneContext = await browser.newContext({
    viewport: { width: 390, height: 844 },
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1",
  });
  try {
    const iphonePage = await iphoneContext.newPage();
    await iphonePage.route("**/*", route =>
      route.request().url().startsWith(origin + "/") ? route.continue() : route.abort());
    await iphonePage.goto(origin + "/index.html", { waitUntil: "networkidle" });
    assert.equal(await iphonePage.locator("#quick-preset").isVisible(), true);
    assert.equal(await iphonePage.locator("#android-preset-status").isVisible(), false);
    assert.match(await iphonePage.locator("#diag-runtime").textContent(), /preset=auto \/ capture=raw/);
    await iphonePage.locator("#quick-preset").selectOption("far-noisy");
    await iphonePage.waitForURL(url => url.searchParams.get("preset") === "far-noisy");
    assert.match(await iphonePage.locator("#diag-runtime").textContent(), /capture=voice/);
    console.log("PASS: iPhone Auto/raw and Far/voice remain independently selectable");
  } finally {
    await iphoneContext.close();
  }

  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await context.addInitScript(() => {
    window.__pendingMicGrants = [];
    window.__micStops = 0;
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
      configurable: true,
      value: () => new Promise(resolve => {
        const track = { kind: "audio", stop() { window.__micStops += 1; } };
        window.__pendingMicGrants.push(() => resolve({
          getTracks: () => [track],
          getAudioTracks: () => [track],
        }));
      }),
    });
  });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.route("**/*", route =>
    route.request().url().startsWith(origin + "/")
      ? route.continue()
      : route.abort());

  await page.goto(origin + "/index.html", { waitUntil: "networkidle" });
  await page.locator("#start").click();
  await page.waitForFunction(() => window.__pendingMicGrants.length === 1);
  assert.equal(await page.locator("#stop").isEnabled(), true,
    "cancel must be available while permission is pending");
  assert.equal(await page.locator("#stop").innerText(), "取消啟動");
  await page.locator("#stop").click();
  await page.waitForFunction(() =>
    document.querySelector("#status")?.textContent === "已取消啟動");
  assert.equal(await page.locator("#start").isEnabled(), true);
  assert.equal(await page.locator("#stop").isDisabled(), true);
  assert.equal(await page.locator("#stop").innerText(), "停止聆聽");

  // Retry before the old browser permission promise resolves. Its late
  // result must never attach to or overwrite the new caption session.
  await page.locator("#start").click();
  await page.waitForFunction(() => window.__pendingMicGrants.length === 2);
  await page.evaluate(() => window.__pendingMicGrants[0]());
  await page.waitForFunction(() => window.__micStops === 1);
  assert.equal(await page.locator("#status").innerText(), "啟動中…");
  assert.equal(await page.locator("#stop").innerText(), "取消啟動");

  await page.locator("#stop").click();
  await page.waitForFunction(() =>
    document.querySelector("#status")?.textContent === "已取消啟動");
  await page.evaluate(() => window.__pendingMicGrants[1]());
  await page.waitForFunction(() => window.__micStops === 2);
  assert.equal(await page.locator("#start").isEnabled(), true);
  assert.equal(await page.locator("#stop").isDisabled(), true);
  assert.equal(await page.locator("#status").innerText(), "已取消啟動");
  assert.deepEqual(errors, [], "cancellation must not cause page exceptions");
  console.log("PASS: permission cancellation, late track stop and retry isolation");
  
  // An explicitly selected but unavailable optional STT backend must fail
  // before requesting microphone permission, not show a fake listening state.
  const unsupportedContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  try {
    await unsupportedContext.addInitScript(() => {
      window.__unexpectedMicRequests = 0;
      Object.defineProperty(window, "SpeechRecognition", { configurable: true, value: undefined });
      Object.defineProperty(window, "webkitSpeechRecognition", { configurable: true, value: undefined });
      Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
        configurable: true,
        value: () => {
          window.__unexpectedMicRequests += 1;
          return Promise.reject(new Error("unsupported backend must not open mic"));
        },
      });
    });
    const unsupportedPage = await unsupportedContext.newPage();
    const unsupportedErrors = [];
    unsupportedPage.on("pageerror", error => unsupportedErrors.push(error.message));
    await unsupportedPage.route("**/*", route =>
      route.request().url().startsWith(origin + "/")
        ? route.continue()
        : route.abort());
    await unsupportedPage.goto(origin + "/index.html?stt=browser", { waitUntil: "networkidle" });
    await unsupportedPage.locator("#start").click();
    await unsupportedPage.waitForFunction(() =>
      document.querySelector("#status")?.textContent === "無法啟動");
    assert.match(await unsupportedPage.locator("#caption").innerText(),
      /不支援 Browser 語音辨識/);
    assert.equal(await unsupportedPage.evaluate(() => window.__unexpectedMicRequests), 0,
      "unsupported browser STT must not request microphone permission");
    assert.equal(await unsupportedPage.locator("#start").isEnabled(), true);
    assert.equal(await unsupportedPage.locator("#stop").isDisabled(), true);
    assert.deepEqual(unsupportedErrors, []);
    console.log("PASS: unsupported browser STT fails before mic permission without false listening");

    // AUTO must disclose the effective backend, and unsupported AUTO/unknown
    // choices must never ask for microphone permission.
    await unsupportedPage.goto(origin + "/index.html?stt=auto", { waitUntil: "networkidle" });
    assert.match(await unsupportedPage.locator("#stt-privacy-notice").innerText(), /Google Gemini/);
    await unsupportedPage.goto(origin + "/index.html?stt=auto&token=%20", { waitUntil: "networkidle" });
    assert.match(await unsupportedPage.locator("#stt-privacy-notice").innerText(), /瀏覽器/);
    await unsupportedPage.locator("#start").click();
    await unsupportedPage.waitForFunction(() => document.querySelector("#status")?.textContent === "無法啟動");
    assert.equal(await unsupportedPage.evaluate(() => window.__unexpectedMicRequests), 0);
    await unsupportedPage.goto(origin + "/index.html?stt=not-a-provider", { waitUntil: "networkidle" });
    await unsupportedPage.locator("#start").click();
    await unsupportedPage.waitForFunction(() => document.querySelector("#status")?.textContent === "無法啟動");
    assert.match(await unsupportedPage.locator("#caption").innerText(), /不支援的語音辨識選項/);
    assert.equal(await unsupportedPage.evaluate(() => window.__unexpectedMicRequests), 0);
    assert.deepEqual(unsupportedErrors, []);
    console.log("PASS: AUTO disclosure and unknown provider fail before mic permission");
  } finally {
    await unsupportedContext.close();
  }

  // Edison error recovery is verified with a mocked loopback service, fake
  // microphone tracks and a fake AudioContext. No physical mic, remote request,
  // model inference or audio output is involved.
  const edisonContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  try {
    await edisonContext.addInitScript(() => {
      window.__edisonGetUserMediaCalls = 0;
      window.__edisonStoppedTrackIds = [];
      window.__edisonProcessors = [];
      Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
        configurable: true,
        value: async () => {
          const id = ++window.__edisonGetUserMediaCalls;
          const track = {
            kind: "audio",
            label: "Synthetic audio source",
            getSettings: () => ({ sampleRate: 16000, channelCount: 1 }),
            stop: () => window.__edisonStoppedTrackIds.push(id),
          };
          return { getTracks: () => [track], getAudioTracks: () => [track] };
        },
      });
      class FakeAudioNode {
        connect() {}
        disconnect() {}
      }
      class FakeAudioContext {
        constructor() { this.sampleRate = 16000; this.state = "running"; this.destination = {}; }
        createMediaStreamSource() { return new FakeAudioNode(); }
        createAnalyser() { return new FakeAudioNode(); }
        createScriptProcessor() {
          const processor = new FakeAudioNode();
          window.__edisonProcessors.push(processor);
          return processor;
        }
        createGain() { return Object.assign(new FakeAudioNode(), { gain: { value: 1 } }); }
        async resume() {}
        async close() { this.state = "closed"; }
      }
      Object.defineProperty(window, "AudioContext", { configurable: true, value: FakeAudioContext });
      Object.defineProperty(window, "webkitAudioContext", { configurable: true, value: undefined });
    });
    const edisonPage = await edisonContext.newPage();
    const edisonErrors = [];
    const externalRequests = [];
    const staticModuleRequests = [];
    let transcriptionRequests = 0;
    edisonPage.on("pageerror", error => edisonErrors.push(error.message));
    const serviceOrigin = "http://127.0.0.1:8765";
    const serviceHeaders = {
      "access-control-allow-origin": origin,
      "access-control-allow-methods": "GET, POST, OPTIONS",
      "access-control-allow-headers": "content-type",
      "access-control-expose-headers": "x-edison-transient, x-edison-task-id",
      vary: "Origin",
    };
    await edisonPage.route("**/*", async route => {
      const request = route.request();
      const url = request.url();
      if (url.startsWith(origin + "/")) return route.continue();
      if (url === "https://cdn.jsdelivr.net/npm/opencc-js@1.4.1/dist/esm/full.js") {
        staticModuleRequests.push(url);
        return route.fulfill({ status: 200, contentType: "text/javascript",
          body: "export const Converter = () => value => value; export default { Converter };" });
      }
      if (!url.startsWith(serviceOrigin + "/")) {
        externalRequests.push(url);
        return route.abort();
      }
      const pathname = new URL(url).pathname;
      if (request.method() === "OPTIONS") {
        return route.fulfill({ status: 204, headers: serviceHeaders });
      }
      if (pathname === "/health") {
        return route.fulfill({ status: 200, contentType: "application/json", headers: serviceHeaders,
          body: JSON.stringify({ capabilities: { transient_transcription: {
            available: true, purged_before_response: true, crash_recovery: true,
          } } }) });
      }
      if (pathname === "/api/v1/asr/status") {
        return route.fulfill({ status: 200, contentType: "application/json", headers: serviceHeaders,
          body: JSON.stringify({ status: "available", active_model_id: "breeze-asr-26-q5" }) });
      }
      if (pathname === "/v1/audio/transcriptions" && request.method() === "POST") {
        assert.match(request.postData() ?? "", /name="transient"\r\n\r\ntrue/);
        transcriptionRequests += 1;
        if (transcriptionRequests === 1) {
          return route.fulfill({ status: 503, contentType: "application/json", headers: serviceHeaders,
            body: JSON.stringify({ detail: "Edison 本機服務正在重新啟動" }) });
        }
        return route.fulfill({ status: 200, contentType: "application/json",
          headers: { ...serviceHeaders, "x-edison-transient": "true" },
          body: JSON.stringify({ text: "Edison 恢復後的新字幕", duration: 1,
            segments: [{ start: 0, end: 1, text: "Edison 恢復後的新字幕" }] }) });
      }
      return route.fulfill({ status: 404, contentType: "application/json", headers: serviceHeaders,
        body: JSON.stringify({ detail: "unexpected Edison endpoint" }) });
    });
    await edisonPage.goto(origin + "/index.html?stt=edison-local-asr&edison=http://127.0.0.1:8765&edisonModel=breeze-asr-26-q5&edisonLanguage=zh",
      { waitUntil: "networkidle" });
    await edisonPage.locator("#start").click();
    await edisonPage.waitForFunction(() => window.__edisonProcessors.length === 1);
    await edisonPage.waitForFunction(() => document.querySelector("#status")?.textContent === "正在聆聽");
    await edisonPage.evaluate(() => {
      const processor = window.__edisonProcessors.at(-1);
      const voice = new Float32Array(4096);
      for (let i = 0; i < voice.length; i += 1) voice[i] = Math.sin(i * 0.12) * 0.2;
      const silence = new Float32Array(4096);
      const emit = samples => processor.onaudioprocess({ inputBuffer: { getChannelData: () => samples } });
      // Let the real adaptive VAD learn the synthetic input's ambient floor
      // before feeding a steady-amplitude voice signal.
      emit(silence);
      emit(silence);
      for (let i = 0; i < 4; i += 1) emit(voice);
      emit(silence);
      emit(silence);
    });
    await edisonPage.waitForFunction(() => document.querySelector("#status")?.textContent === "字幕連線中斷，請重新開始");
    await edisonPage.waitForFunction(() => document.querySelector("#start")?.disabled === false);
    assert.equal(transcriptionRequests, 1, "the failed service request is not automatically retried");
    assert.equal(await edisonPage.locator("#stop").isDisabled(), true);
    assert.deepEqual(await edisonPage.evaluate(() => window.__edisonStoppedTrackIds), [1, 2],
      "diagnostic and provider synthetic tracks are released after fail-stop");
    await edisonPage.waitForTimeout(200);
    assert.equal(transcriptionRequests, 1);

    await edisonPage.locator("#start").click();
    await edisonPage.waitForFunction(() => window.__edisonProcessors.length === 2);
    await edisonPage.waitForFunction(() => document.querySelector("#status")?.textContent === "正在聆聽");
    await edisonPage.evaluate(() => {
      const processor = window.__edisonProcessors.at(-1);
      const voice = new Float32Array(4096);
      for (let i = 0; i < voice.length; i += 1) voice[i] = Math.sin(i * 0.12) * 0.2;
      const silence = new Float32Array(4096);
      const emit = samples => processor.onaudioprocess({ inputBuffer: { getChannelData: () => samples } });
      emit(silence);
      emit(silence);
      for (let i = 0; i < 4; i += 1) emit(voice);
      emit(silence);
      emit(silence);
    });
    await edisonPage.waitForFunction(() => document.querySelector("#caption")?.textContent?.includes("Edison 恢復後的新字幕"));
    assert.equal(transcriptionRequests, 2, "the recovery request occurs only after the user's explicit restart");
    assert.deepEqual(externalRequests, [], "the local provider makes no remote inference or cloud requests");
    assert.deepEqual(staticModuleRequests, ["https://cdn.jsdelivr.net/npm/opencc-js@1.4.1/dist/esm/full.js"],
      "the existing display-conversion dependency is stubbed locally without network access");
    assert.deepEqual(edisonErrors, []);
    await edisonPage.locator("#stop").click();
    await edisonPage.waitForFunction(() => document.querySelector("#status")?.textContent === "已停止");
    assert.deepEqual(await edisonPage.evaluate(() => window.__edisonStoppedTrackIds), [1, 2, 3, 4],
      "all synthetic tracks are released after explicit stop");
    console.log("PASS: Edison failure stops local capture; explicit user restart recovers without cloud fallback");
  } finally {
    await edisonContext.close();
  }
  // A failed or cancelled restart must not destroy the last confirmed
  // conversation. A successful restart still creates a fresh transcript.
  const historyContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  try {
    await historyContext.addInitScript(() => {
      window.__historyMicMode = "grant";
      window.__pendingHistoryMic = [];
      window.__recognizers = [];
      Object.defineProperty(window, "AudioContext", { configurable: true, value: undefined });
      Object.defineProperty(window, "webkitAudioContext", { configurable: true, value: undefined });
      class FakeSpeechRecognition {
        start() {
          window.__recognizers.push(this);
          this.onstart?.();
        }
        stop() { this.onend?.(); }
        abort() { this.onend?.(); }
      }
      Object.defineProperty(window, "SpeechRecognition", {
        configurable: true, value: FakeSpeechRecognition,
      });
      Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
        configurable: true,
        value: () => {
          const mockStream = {
            getTracks: () => [{ kind: "audio", label: "Synthetic microphone", stop() {} }],
            getAudioTracks: () => [{ kind: "audio", label: "Synthetic microphone", stop() {} }],
          };
          if (window.__historyMicMode === "reject") {
            return Promise.reject(new Error("synthetic permission failure"));
          }
          if (window.__historyMicMode === "pending") {
            return new Promise(resolve => window.__pendingHistoryMic.push(() => resolve(mockStream)));
          }
          return Promise.resolve(mockStream);
        },
      });
    });
    const historyPage = await historyContext.newPage();
    const historyErrors = [];
    historyPage.on("pageerror", error => historyErrors.push(error.message));
    await historyPage.route("**/*", route =>
      route.request().url().startsWith(origin + "/")
        ? route.continue()
        : route.abort());
    await historyPage.goto(origin + "/index.html?stt=browser", { waitUntil: "networkidle" });
    await historyPage.locator("#start").click();
    await historyPage.waitForFunction(() =>
      document.querySelector("#status")?.textContent === "正在聆聽");
    await historyPage.evaluate(() => {
      const final = [{ transcript: "上一段完整字幕" }];
      final.isFinal = true;
      window.__recognizers.at(-1).onresult({ resultIndex: 0, results: [final] });
    });
    await historyPage.locator("#stop").click();
    await historyPage.waitForFunction(() =>
      document.querySelector("#status")?.textContent === "已停止");
    await historyPage.locator("#recall").click();
    await historyPage.locator("#recall-complete").click();
    assert.match(await historyPage.locator("#recall-list").innerText(), /上一段完整字幕/);
    assert.equal(await historyPage.locator("#copy-complete-transcript").isEnabled(), true);
    assert.equal(await historyPage.locator("#download-complete-transcript").isEnabled(), true);
    const downloadEvent = historyPage.waitForEvent("download");
    await historyPage.locator("#download-complete-transcript").click();
    const transcriptDownload = await downloadEvent;
    assert.match(transcriptDownload.suggestedFilename(), /^hearlens-transcript-\d{4}-\d{2}-\d{2}\.txt$/);
    const savedText = await readFile(await transcriptDownload.path(), "utf8");
    assert.equal(savedText.replace(/^\uFEFF/, ""), "上一段完整字幕",
      "explicit download must contain finalized text only");
    assert.match(await historyPage.locator("#recall-copy-status").innerText(), /已要求下載完整字幕/);

    // Changing capture presets or applying tuning reloads the page. Dismissing
    // the loss warning must retain the memory-only transcript and restore the
    // selected preset; no synthetic microphone is opened by this check.
    const settingsDialogs = [];
    historyPage.on("dialog", async dialog => {
      settingsDialogs.push(dialog.message());
      await dialog.dismiss();
    });
    const historyUrl = historyPage.url();
    await historyPage.locator("#quick-preset").selectOption("far-noisy");
    assert.equal(historyPage.url(), historyUrl);
    assert.equal(await historyPage.locator("#quick-preset").inputValue(), "auto");
    await historyPage.evaluate(() => document.querySelector("#apply-tuning").click());
    assert.equal(historyPage.url(), historyUrl);
    assert.equal(settingsDialogs.length, 2);
    assert(settingsDialogs.every(message => message.includes("複製完整字幕")));
    assert.match(await historyPage.locator("#recall-list").innerText(), /上一段完整字幕/);
    assert.equal(await historyPage.locator("#copy-complete-transcript").isEnabled(), true);

    await historyPage.evaluate(() => { window.__historyMicMode = "reject"; });
    await historyPage.locator("#start").click();
    await historyPage.waitForFunction(() =>
      document.querySelector("#status")?.textContent === "無法啟動");
    assert.match(await historyPage.locator("#caption").innerText(), /上一段完整字幕/);
    assert.match(await historyPage.locator("#recall-list").innerText(), /上一段完整字幕/);
    assert.equal(await historyPage.locator("#copy-complete-transcript").isEnabled(), true);

    await historyPage.evaluate(() => { window.__historyMicMode = "pending"; });
    await historyPage.locator("#start").click();
    await historyPage.waitForFunction(() => window.__pendingHistoryMic.length === 1);
    assert.match(await historyPage.locator("#recall-list").innerText(), /上一段完整字幕/);
    assert.equal(await historyPage.locator("#copy-complete-transcript").isEnabled(), true,
      "previous complete transcript must remain copyable during pending restart");
    await historyPage.locator("#stop").click();
    await historyPage.waitForFunction(() =>
      document.querySelector("#status")?.textContent === "已取消啟動");
    await historyPage.evaluate(() => window.__pendingHistoryMic.shift()());
    assert.match(await historyPage.locator("#caption").innerText(), /上一段完整字幕/);
    assert.match(await historyPage.locator("#recall-list").innerText(), /上一段完整字幕/);

    await historyPage.evaluate(() => { window.__historyMicMode = "grant"; });
    await historyPage.locator("#start").click();
    await historyPage.waitForFunction(() =>
      document.querySelector("#status")?.textContent === "正在聆聽");
    assert.doesNotMatch(await historyPage.locator("#caption").innerText(), /上一段完整字幕/);
    assert.doesNotMatch(await historyPage.locator("#recall-list").innerText(), /上一段完整字幕/);
    assert.equal(await historyPage.locator("#copy-complete-transcript").isDisabled(), true);
    assert.equal(await historyPage.locator("#download-complete-transcript").isDisabled(), true);
    // A user paging back through a long conversation must not lose the
    // earliest loaded sentence as more finalized captions arrive live.
    // All speech here is synthetic Browser STT; no microphone/audio output.
    await historyPage.evaluate(() => {
      for (let i = 1; i <= 125; i += 1) {
        const final = [{ transcript: "第" + String(i).padStart(3, "0") + "段" }];
        final.isFinal = true;
        window.__recognizers.at(-1).onresult({ resultIndex: 0, results: [final] });
      }
    });
    await historyPage.locator("#recall-complete").click();
    await historyPage.locator("#recall-load-earlier").click();
    assert.equal(await historyPage.locator("#recall-list .recall-item-text").first().innerText(),
      "第006段", "older page should begin with the sixth finalized segment");
    await historyPage.evaluate(() => {
      for (let i = 126; i <= 130; i += 1) {
        const final = [{ transcript: "第" + String(i).padStart(3, "0") + "段" }];
        final.isFinal = true;
        window.__recognizers.at(-1).onresult({ resultIndex: 0, results: [final] });
      }
    });
    assert.equal(await historyPage.locator("#recall-list .recall-item-text").first().innerText(),
      "第006段", "new finals must not evict an earlier page being read");
    assert.equal(await historyPage.locator("#recall-list .recall-item-text").last().innerText(),
      "第130段", "new finalized captions remain visible at the end");

    await historyPage.locator("#stop").click();
    await historyPage.waitForFunction(() =>
      document.querySelector("#status")?.textContent === "已停止");
    assert.deepEqual(historyErrors, []);
    console.log("PASS: failed/cancelled restart retains previous finals; successful restart resets");
  } finally {
    await historyContext.close();
  }

  // A browser recognizer whose start() throws must fail closed once.
  // Without this guard the previous implementation retried forever at
  // 800-ms intervals while the screen could falsely claim to be listening.
  const failedStartContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  try {
    await failedStartContext.addInitScript(() => {
      window.__failedStartAttempts = 0;
      Object.defineProperty(window, "AudioContext", { configurable: true, value: undefined });
      Object.defineProperty(window, "webkitAudioContext", { configurable: true, value: undefined });
      class BrokenRecognition {
        start() {
          window.__failedStartAttempts += 1;
          throw new Error("synthetic recognition startup rejection");
        }
        abort() { this.onend?.(); }
      }
      Object.defineProperty(window, "SpeechRecognition", {
        configurable: true, value: BrokenRecognition,
      });
      Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
        configurable: true,
        value: async () => {
          const track = { kind: "audio", label: "Synthetic microphone", stop() {} };
          return { getTracks: () => [track], getAudioTracks: () => [track] };
        },
      });
    });
    const failedPage = await failedStartContext.newPage();
    const failedErrors = [];
    failedPage.on("pageerror", error => failedErrors.push(error.message));
    await failedPage.route("**/*", route =>
      route.request().url().startsWith(origin + "/")
        ? route.continue()
        : route.abort());
    await failedPage.goto(origin + "/index.html?stt=browser", { waitUntil: "networkidle" });
    await failedPage.locator("#start").click();
    await failedPage.waitForFunction(() =>
      document.querySelector("#status")?.textContent?.includes("瀏覽器語音辨識啟動失敗"));
    assert.equal(await failedPage.locator("#start").isEnabled(), true);
    assert.equal(await failedPage.locator("#stop").isDisabled(), true);
    assert.equal(await failedPage.evaluate(() => window.__failedStartAttempts), 1);
    await failedPage.waitForTimeout(950);
    assert.equal(await failedPage.evaluate(() => window.__failedStartAttempts), 1,
      "terminal start failure must not schedule an 800-ms retry");
    assert.deepEqual(failedErrors, []);
    console.log("PASS: throwing Browser STT start fails closed without phantom listening/retry");
  } finally {
    await failedStartContext.close();
  }

  // A delayed build.json response must not reload after caption startup
  // begins: reload would discard in-memory text and the permission prompt.
  const buildContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  try {
    await buildContext.addInitScript(() => {
      window.__pendingBuildMic = [];
      window.__buildMicStops = 0;
      Object.defineProperty(window, "SpeechRecognition", {
        configurable: true, value: class FakeSpeechRecognition {},
      });
      Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
        configurable: true,
        value: () => new Promise(resolve => {
          const track = { kind: "audio", stop() { window.__buildMicStops += 1; } };
          window.__pendingBuildMic.push(() => resolve({
            getTracks: () => [track], getAudioTracks: () => [track],
          }));
        }),
      });
    });
    const buildPage = await buildContext.newPage();
    const buildErrors = [];
    buildPage.on("pageerror", error => buildErrors.push(error.message));
    let releaseBuild;
    const heldBuild = new Promise(resolve => { releaseBuild = resolve; });
    let markIntercepted;
    const intercepted = new Promise(resolve => { markIntercepted = resolve; });
    let markFulfilled;
    const fulfilled = new Promise(resolve => { markFulfilled = resolve; });
    await buildPage.route("**/*", async route => {
      const url = route.request().url();
      if (url.startsWith(origin + "/build.json")) {
        markIntercepted();
        await heldBuild;
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ buildId: "synthetic-newer-build" }),
        });
        markFulfilled();
        return;
      }
      return url.startsWith(origin + "/") ? route.continue() : route.abort();
    });
    await buildPage.goto(origin + "/index.html?stt=browser", { waitUntil: "domcontentloaded" });
    await intercepted;
    let unexpectedNavigations = 0;
    buildPage.on("framenavigated", frame => {
      if (frame === buildPage.mainFrame()) unexpectedNavigations += 1;
    });
    await buildPage.locator("#start").click();
    await buildPage.waitForFunction(() => window.__pendingBuildMic.length === 1);
    releaseBuild();
    await fulfilled;
    await buildPage.waitForFunction(() =>
      document.querySelector("#diag-build")?.textContent?.includes("有新版"));
    assert.equal(unexpectedNavigations, 0, "stale build must not reload during caption startup");
    assert.equal(await buildPage.locator("#status").innerText(), "啟動中…");
    assert.equal(await buildPage.locator("#stop").innerText(), "取消啟動");
    await buildPage.locator("#stop").click();
    await buildPage.waitForFunction(() =>
      document.querySelector("#status")?.textContent === "已取消啟動");
    await buildPage.evaluate(() => window.__pendingBuildMic.shift()());
    await buildPage.waitForFunction(() => window.__buildMicStops === 1);
    assert.deepEqual(buildErrors, []);
    console.log("PASS: late build update defers reload and preserves pending caption cancellation");
  } finally {
    await buildContext.close();
  }
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
}
