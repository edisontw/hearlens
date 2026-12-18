// Uses a synthetic Kokoro voice and an isolated HTTPS gateway. Pass --live and --edison-root.
import { spawnSync } from "node:child_process";
import { createServer } from "node:https";
import { access } from "node:fs/promises";
import { join } from "node:path";
import { createRequire } from "node:module";
import { createGateway } from "./gateway.mjs";
import { createPasswordRecord } from "./password-sessions.mjs";
import { serveRemoteAsset } from "./static-assets.mjs";
import { inspectDependencies } from "./runtime.mjs";

if (!process.argv.includes("--live")) throw new Error("Pass --live to use the shared Edison GPU.");
const rootIndex = process.argv.indexOf("--edison-root");
const edisonRoot = rootIndex >= 0 && process.argv[rootIndex + 1];
if (!edisonRoot) throw new Error("Pass --edison-root with the installed Edison checkout.");
const { chromium } = createRequire(import.meta.url)("playwright");
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check, timeout, name) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await sleep(250);
  }
  throw new Error("Timed out: " + name);
}
async function idle() {
  const response = await fetch("http://127.0.0.1:8765/api/v1/health", { signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error("Edison unavailable.");
  const queue = (await response.json()).queue;
  return !queue?.active && !queue?.queued && !queue?.gpu_resources?.lease;
}
if (!(await idle())) throw new Error("Edison must be idle before the isolated test.");
const sentence = "今天上午我們先確認字幕服務。接著檢查模型與圖形處理器的狀態。測試結束之後請停止字幕，並確認連線已經關閉。";
const python = join(edisonRoot, ".venv", "Scripts", "python.exe");
const tts = [
  "import asyncio, base64, contextlib, sys, uuid",
  "with contextlib.redirect_stdout(sys.stderr):",
  " from backend.kokoro import generate",
  " audio, metrics = asyncio.run(generate(" + JSON.stringify(sentence) + ", 'zf_001', 'kokoro-' + uuid.uuid4().hex))",
  "sys.stdout.write(base64.b64encode(audio).decode('ascii'))",
].join("\n");
const generated = spawnSync(python, ["-B", "-c", tts], { cwd: edisonRoot, windowsHide: true,
  env: { ...process.env, PYTHONUTF8: "1", PYTHONDONTWRITEBYTECODE: "1" }, maxBuffer: 32 * 1024 * 1024, timeout: 180000 });
if (generated.status !== 0 || !generated.stdout?.length) throw new Error("Synthetic Kokoro speech generation failed.");
const audio = generated.stdout.toString("ascii").trim();
const certificateScript = [
  "$ErrorActionPreference='Stop'",
  "$rsa=[Security.Cryptography.RSA]::Create(2048)",
  "$req=[Security.Cryptography.X509Certificates.CertificateRequest]::new('CN=localhost',$rsa,[Security.Cryptography.HashAlgorithmName]::SHA256,[Security.Cryptography.RSASignaturePadding]::Pkcs1)",
  "$cert=$req.CreateSelfSigned([DateTimeOffset]::UtcNow.AddMinutes(-5),[DateTimeOffset]::UtcNow.AddDays(1))",
  "try { [Convert]::ToBase64String($cert.Export([Security.Cryptography.X509Certificates.X509ContentType]::Pfx)) } finally { $cert.Dispose(); $rsa.Dispose() }",
].join("\n");
const certificate = spawnSync("pwsh", ["-NoProfile", "-NonInteractive", "-Command", certificateScript],
  { encoding: "utf8", windowsHide: true, timeout: 30000 });
if (certificate.status !== 0) throw new Error("Could not create an in-memory test certificate.");
const password = "isolated synthetic quality test password";
const config = { controlPort: 18443, password: await createPasswordRecord(password) };
let state = "stopped", settings = { languageMode: "zh", captionMode: "live" }, gateway;
const server = createServer({ pfx: Buffer.from(certificate.stdout.trim(), "base64") },
  (req, res) => void gateway.handleHttp(req, res, "remote"));
server.on("upgrade", (req, socket, head) => void gateway.handleUpgrade(req, socket, head, "remote"));
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const origin = "https://localhost:" + server.address().port;
config.accessOrigin = origin;
gateway = createGateway({ config, isEnabled: () => state === "running",
  getStatus: async () => ({ state, dependencies: await inspectDependencies({}, false) }),
  getSettings: async () => settings, saveSettings: async (languageMode, captionMode) => (settings = { languageMode, captionMode }),
  start: async () => ({ state: state = "running" }),
  stop: async () => { state = "stopped"; gateway.closeConnections(); return { state }; },
  servePage: (req, res, _mode, path, expected) => serveRemoteAsset(req, res, path, expected) });
let browser;
try {
  let executablePath;
  for (const path of ["C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe"]) {
    try { await access(path); executablePath = path; break; } catch {}
  }
  browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}),
    args: ["--autoplay-policy=no-user-gesture-required"] });
  const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 390, height: 844 } });
  await context.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await context.addInitScript(({ audio }) => {
    window.__events = [];
    const observe = () => {
      const container = document.getElementById("captions");
      const partial = document.getElementById("partial");
      if (!container || !partial) return;
      let last = "";
      new MutationObserver(() => {
        const value = (container.textContent || "") + "|" + (partial.textContent || "");
        if (value !== last && value.replace("|", "").trim()) {
          last = value;
          window.__events.push({ at: performance.now(), length: value.replace("|", "").length, partial: Boolean(partial.textContent.trim()) });
        }
      }).observe(container.parentElement, { subtree: true, childList: true, characterData: true });
    };
    window.addEventListener("DOMContentLoaded", observe, { once: true });
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", { configurable: true, value: async () => {
      const ctx = new AudioContext({ latencyHint: "interactive" });
      const bytes = Uint8Array.from(atob(audio), c => c.charCodeAt(0));
      const buffer = await ctx.decodeAudioData(bytes.buffer);
      const source = ctx.createBufferSource(), dest = ctx.createMediaStreamDestination();
      source.buffer = buffer; source.connect(dest);
      await ctx.resume();
      window.__fixtureStart = () => {
        window.__started = performance.now(); window.__ended = false; window.__events = [];
        source.onended = () => { window.__ended = true; };
        source.start();
      };
      for (const track of dest.stream.getTracks()) {
        const stop = track.stop.bind(track);
        track.stop = () => { stop(); void ctx.close(); };
      }
      return dest.stream;
    } });
  }, { audio });
  const page = await context.newPage();
  await page.goto(origin);
  await page.locator("#password").fill(password);
  await page.locator("#login").click();
  await page.locator("#protected").waitFor({ state: "visible", timeout: 30000 });
  await page.locator("#enable").click();
  await until(() => page.locator("#service").textContent().then(x => x === "已啟用"), 30000, "service");
  const results = [];
  for (const mode of ["quality", "live"]) {
    if (!(await idle())) throw new Error("Edison became busy before the next mode.");
    await page.locator("#caption-mode").selectOption(mode);
    await page.locator("#settings-password").fill(password);
    await page.locator("#save-settings").click();
    await until(() => page.locator("#mode-description").textContent().then(x => x.includes(mode === "quality" ? "1.7B" : "0.6B")), 30000, "settings");
    await page.locator("#listen").click();
    await until(async () => {
      const message = await page.locator("#activity").textContent();
      const error = await page.locator("#error").textContent();
      if (error) throw new Error(mode + " startup: " + error);
      return message === "正在接收麥克風音訊。";
    }, 620000, mode + " listening");
    await page.evaluate(() => window.__fixtureStart());
    await until(() => page.evaluate(() => window.__ended), 90000, "synthetic playback");
    if (mode === "quality") {
      await until(() => page.evaluate(() => window.__events.length >= 2), 120000, "quality captions");
      await page.locator("#stop-listen").click();
      await until(() => page.locator("#activity").textContent().then(x => x === "字幕已停止。"), 150000, "quality stop");
    } else {
      await until(() => page.evaluate(() => window.__events.filter(event => event.partial).length >= 2), 120000, "live partial captions");
      if (!gateway.activeStreams) throw new Error("No live WebSocket to close.");
      gateway.closeConnections();
      await until(() => page.locator("#error").textContent().then(Boolean), 30000, "unexpected WebSocket close");
      const activity = await page.locator("#activity").textContent();
      if (activity.includes("接收麥克風")) throw new Error("Closed socket still shown as listening.");
    }
    const data = await page.evaluate(() => ({
      updates: window.__events.length, firstCaptionMs: window.__events.length ? Math.round(window.__events[0].at - window.__started) : null,
      diagnostic: document.getElementById("diagnostics").textContent,
      latency: document.getElementById("latency-summary").textContent,
      captionPresent: Boolean(document.getElementById("captions").textContent.trim() || document.getElementById("partial").textContent.trim()),
    }));
    if (data.updates < 2) throw new Error(mode + " did not produce continuous captions.");
    results.push({ mode, ...data });
    await page.locator("#shutdown").click();
    await until(() => page.locator("#service").textContent().then(x => x === "已關閉"), 30000, "shutdown");
    if (mode === "quality") {
      await page.locator("#enable").click();
      await until(() => page.locator("#service").textContent().then(x => x === "已啟用"), 30000, "reenable");
    }
  }
  console.log(JSON.stringify({ synthetic: true, audioSavedByRunner: false, results }));
} finally {
  gateway.closeConnections();
  if (browser) await browser.close();
  await new Promise(resolve => { server.close(resolve); server.closeAllConnections?.(); });
}
