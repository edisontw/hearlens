// Exercises the private UI with synthetic provider events. No microphone or GPU is used.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { access } from "node:fs/promises";
import { createGateway } from "./gateway.mjs";
import { createPasswordRecord } from "./password-sessions.mjs";
import { serveRemoteAsset } from "./static-assets.mjs";

const { chromium } = createRequire(import.meta.url)("playwright");
const password = "synthetic lifecycle fixture password";
const config = { password: await createPasswordRecord(password) };
let settings = { languageMode: "zh", captionMode: "live" }, gateway;
const server = createServer((req, res) => void gateway.handleHttp(req, res, "local"));
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const port = server.address().port;
config.controlPort = port - 2;
gateway = createGateway({ config, isEnabled: () => true,
  getSettings: async () => settings,
  saveSettings: async (languageMode, captionMode) => (settings = { languageMode, captionMode }),
  getStatus: async () => ({ state: "running", dependencies: {} }),
  servePage: (req, res, _mode, path, origin) => serveRemoteAsset(req, res, path, origin) });

let executablePath;
for (const path of ["C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe"]) {
  try { await access(path); executablePath = path; break; } catch {}
}
const providerStub = `
class Provider {
  constructor(options) { this.options = options; this.active = false; }
  async start() { this.active = true; window.__provider = this;
    this.options.onStatus({ state: 'listening' }); }
  async stop() { this.active = false; }
  async dispose() { this.active = false; window.__disposed = (window.__disposed || 0) + 1; }
  emit(text) { this.options.onFinal({ text, latencyMs: 12 }); }
}
export { Provider as EdisonQwen3StreamProvider, Provider as EdisonLocalAsrProvider };`;
let browser;
try {
  browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await context.route(/\/stt\/providers\/edison-(qwen3-stream|local-asr)\.mjs$/, route =>
    route.fulfill({ contentType: "text/javascript", body: providerStub }));
  const page = await context.newPage();
  await page.goto("http://127.0.0.1:" + port);
  await page.locator("#password").fill(password);
  await page.locator("#login").click();
  await page.locator("#protected").waitFor({ state: "visible" });
  const visibility = hidden => page.evaluate(value => {
    Object.defineProperty(document, "hidden", { configurable: true, value });
    Object.defineProperty(document, "visibilityState", { configurable: true, value: value ? "hidden" : "visible" });
    document.dispatchEvent(new Event("visibilitychange"));
  }, hidden);
  const emit = text => page.evaluate(value => window.__provider.emit(value), text);
  for (const mode of ["live", "quality"]) {
    await page.locator("#caption-mode").selectOption(mode);
    await page.locator("#settings-password").fill(password);
    await page.locator("#save-settings").click();
    await page.waitForFunction(() => document.querySelector("#settings-message").textContent.includes("已儲存"));
    await page.locator("#background-listening").check();
    await page.locator("#listen").click();
    await page.waitForFunction(() => window.__provider?.active === true);
    await emit("第一句");
    await visibility(true);
    assert.equal(await page.evaluate(() => window.__provider.active), true);
    await emit("第二句");
    await emit("第三句");
    await visibility(false);
    assert.equal(await page.locator("#captions").textContent(), "第一句\n第二句\n第三句");
    assert.match(await page.locator("#diagnostics").textContent(), /background/);
    await page.locator("#stop-listen").click();
    await page.waitForFunction(() => document.querySelector("#activity").textContent === "字幕已停止。");
    await page.locator("#listen").click();
    await page.waitForFunction(() => window.__provider?.active === true);
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide")));
    assert.equal(await page.locator("#captions").textContent(), "");
    assert.equal(await page.evaluate(() => window.__provider.active), false);
    await page.locator("#background-listening").uncheck();
    await page.locator("#listen").click();
    await page.waitForFunction(() => window.__provider?.active === true);
    await visibility(true);
    assert.equal(await page.evaluate(() => window.__provider.active), false);
    assert.match(await page.locator("#diagnostics").textContent(), /page-hidden/);
    await visibility(false);
  }
  console.log("Private UI lifecycle passed for live and quality modes with synthetic providers.");
} finally {
  await browser?.close();
  gateway.closeConnections();
  await new Promise(resolve => { server.close(resolve); server.closeAllConnections?.(); });
}
