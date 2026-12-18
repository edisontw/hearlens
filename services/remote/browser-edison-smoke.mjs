// Opt-in local smoke test. Uses only an already-loaded Qwen 1.7B model.
// Speech is synthesized in memory. No microphone, audio file or transcript is saved.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createServer } from "node:https";
import { createRequire } from "node:module";
import { access } from "node:fs/promises";
import { createGateway } from "./gateway.mjs";
import { createPasswordRecord } from "./password-sessions.mjs";
import { serveRemoteAsset } from "./static-assets.mjs";

if (!process.argv.includes("--run-loaded-quality-model")) {
  throw new Error("Pass --run-loaded-quality-model to run the synthetic Edison smoke test.");
}
const upstream = "http://127.0.0.1:8765";
const health = await (await fetch(upstream + "/api/v1/health", { signal: AbortSignal.timeout(5000) })).json();
const model = await (await fetch(upstream + "/api/v1/asr/status", { signal: AbortSignal.timeout(5000) })).json();
assert.equal(health.status, "ok");
assert.equal(health.queue?.active, 0, "Edison has an active job; smoke test skipped.");
assert.ok(!health.queue?.queued && !health.queue?.gpu_resources?.lease, "Edison GPU is reserved; smoke test skipped.");
assert.equal(health.capabilities?.transient_transcription?.available, true);
assert.equal(health.capabilities?.transient_transcription?.purged_before_response, true);
assert.equal(model.active_model_id, "qwen3-asr-1.7b-q8", "Quality model is not already loaded.");
assert.equal(model.status, "available");
assert.ok(!model.loading_model_id, "Another model is loading.");

const speechScript = [
  "$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'",
  "Add-Type -AssemblyName System.Speech",
  "$s=[System.Speech.Synthesis.SpeechSynthesizer]::new()",
  "$m=[System.IO.MemoryStream]::new()",
  "try {",
  "$s.SelectVoiceByHints([System.Speech.Synthesis.VoiceGender]::NotSet, [System.Speech.Synthesis.VoiceAge]::NotSet, 0, [System.Globalization.CultureInfo]::GetCultureInfo('zh-TW'))",
  "$s.SetOutputToWaveStream($m)",
  "$ssml='<speak version=\"1.0\" xml:lang=\"zh-TW\">這是第一句測試字幕。<break time=\"1000ms\"/>現在檢查連續辨識。<break time=\"1000ms\"/>最後一句確認完成。<break time=\"1200ms\"/></speak>'",
  "$s.SpeakSsml($ssml)",
  "$s.SetOutputToNull()",
  "[Convert]::ToBase64String($m.ToArray())",
  "} finally { $s.Dispose(); $m.Dispose() }"
].join("\n");
const encoded = Buffer.from(speechScript, "utf16le").toString("base64");
const wav = execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded],
  { encoding: "utf8", maxBuffer: 16 * 1024 * 1024, timeout: 30000, windowsHide: true }).trim();
assert.match(wav, /^UklGR/);

// Local TLS terminator for the same remote-origin policy used by the private entry.
const certScript = [
  "$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'",
  "$rsa=[Security.Cryptography.RSA]::Create(2048)",
  "$req=[Security.Cryptography.X509Certificates.CertificateRequest]::new('CN=localhost',$rsa,[Security.Cryptography.HashAlgorithmName]::SHA256,[Security.Cryptography.RSASignaturePadding]::Pkcs1)",
  "$cert=$req.CreateSelfSigned([DateTimeOffset]::Now.AddMinutes(-5),[DateTimeOffset]::Now.AddHours(1))",
  "try { [Convert]::ToBase64String($cert.Export([Security.Cryptography.X509Certificates.X509ContentType]::Pfx)) } finally { $cert.Dispose(); $rsa.Dispose() }"
].join("\n");
const pfx = Buffer.from(execFileSync("pwsh.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand",
  Buffer.from(certScript, "utf16le").toString("base64")], { encoding: "utf8", windowsHide: true }).trim(), "base64");
const { chromium } = createRequire(import.meta.url)("playwright");
const password = "synthetic smoke test password";
const config = { password: await createPasswordRecord(password) };
let gateway, settings = { languageMode: "zh", captionMode: "quality" }, loadAttempts = 0, uploads = 0;
const server = createServer({ pfx }, (req, res) => {
  if (req.method === "POST" && /\/models\/[^/]+\/load$/.test(req.url || "")) {
    loadAttempts++; res.writeHead(409).end(); return;
  }
  if (req.method === "POST" && req.url === "/v1/audio/transcriptions") uploads++;
  void gateway.handleHttp(req, res, "remote");
});
server.on("upgrade", (req, socket, head) => void gateway.handleUpgrade(req, socket, head, "remote"));
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const port = server.address().port, origin = "https://127.0.0.1:" + port;
config.controlPort = 18443;
config.accessOrigin = origin;
gateway = createGateway({ config, isEnabled: () => true, getSettings: async () => settings,
  saveSettings: async (languageMode, captionMode) => (settings = { languageMode, captionMode }),
  getStatus: async () => ({ state: "running", dependencies: { qualityModelLoaded: true } }),
  start: async () => { throw new Error("Service actions are disabled in this test."); },
  stop: async () => { throw new Error("Service actions are disabled in this test."); },
  servePage: (req, res, _mode, path, expected) => serveRemoteAsset(req, res, path, expected) });
let executablePath;
for (const path of ["C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe"]) {
  try { await access(path); executablePath = path; break; } catch {}
}
let browser;
try {
  browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, ignoreHTTPSErrors: true });
  await context.addInitScript(({ wav }) => {
    // The stream goes only to a MediaStreamDestination, with no speaker output.
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", { configurable: true, value: async () => {
      const audio = new AudioContext();
      await audio.resume();
      const bytes = Uint8Array.from(atob(wav), char => char.charCodeAt(0));
      const decoded = await audio.decodeAudioData(bytes.buffer);
      const source = audio.createBufferSource(), destination = audio.createMediaStreamDestination();
      source.buffer = decoded; source.connect(destination); source.start();
      const track = destination.stream.getAudioTracks()[0], stop = track.stop.bind(track);
      track.stop = () => { stop(); try { source.stop(); } catch {} void audio.close(); };
      return destination.stream;
    } });
  }, { wav });
  const page = await context.newPage(), errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(origin + "/");
  await page.locator("#password").fill(password);
  await page.locator("#login").click();
  await page.locator("#protected").waitFor({ state: "visible" });
  await page.locator("#start").click();
  try {
    await page.waitForFunction(() => document.querySelector("#status").dataset.state === "listening", null, { timeout: 30000 });
  } catch {
    throw new Error("Caption startup failed: " + await page.locator("#error").textContent());
  }
  await page.locator("#recall").click();
  await page.locator("#recall-complete").click();
  await page.waitForFunction(() => document.querySelectorAll("#recall-list .recall-item").length >= 2,
    null, { timeout: 120000 });
  await page.locator("#stop").click();
  await page.waitForFunction(() => !document.getElementById("start").disabled, null, { timeout: 120000 });
  const segments = await page.locator("#recall-list .recall-item").count();
  assert.ok(segments >= 2);
  assert.ok(uploads >= 2);
  assert.equal(loadAttempts, 0);
  assert.deepEqual(errors, []);
  console.log("Real local private entry: synthetic Qwen 1.7B captions passed; " + segments +
    " confirmed segments, " + uploads + " transient requests, no model loads.");
} finally {
  await browser?.close();
  gateway.closeConnections();
  await new Promise(resolve => { server.close(resolve); server.closeAllConnections?.(); });
}
