// Exercise the actual private entry and gateway with synthetic provider events.
// No microphone, model, external network or personal content is used.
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
let settings = { languageMode: "zh", captionMode: "live" }, state = "stopped", gateway;
const server = createServer((req, res) => void gateway.handleHttp(req, res, "local"));
server.on("upgrade", (req, socket, head) => void gateway.handleUpgrade(req, socket, head, "local"));
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const port = server.address().port, origin = "http://127.0.0.1:" + port;
config.controlPort = port - 2;
gateway = createGateway({ config, isEnabled: () => state === "running",
  getSettings: async () => settings,
  saveSettings: async (languageMode, captionMode) => (settings = { languageMode, captionMode }),
  getStatus: async () => ({ state, dependencies: { modelAvailable: true, qualityModelAvailable: true,
    gpu: { available: true, name: "Fixture GPU", freeMiB: 1000 } } }),
  start: async () => { state = "running"; return { state }; },
  stop: async () => { state = "stopped"; gateway.closeConnections(); return { state }; },
  servePage: (req, res, _mode, path, expected) => serveRemoteAsset(req, res, path, expected) });

let executablePath;
for (const path of ["C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe"]) {
  try { await access(path); executablePath = path; break; } catch {}
}
const providerStub =
  "class Provider {" +
  "constructor(options) { this.options = options; this.active = false; }" +
  "async start() { this.active = true; window.__provider = this; this.options.onStatus({ state: 'listening' }); }" +
  "async stop() { this.active = false; }" +
  "async dispose() { this.active = false; }" +
  "emit(kind, text) { this.options[kind === 'partial' ? 'onPartial' : 'onFinal']({ text, latencyMs: 12 }); }" +
  "fail() { this.options.onError({ code: 'fixture-socket-closed', message: 'Synthetic interruption' }); }" +
  "} export { Provider as EdisonQwen3StreamProvider, Provider as EdisonLocalAsrProvider };"
  ;
let browser;
try {
  browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await context.route(/\/stt\/providers\/edison-(qwen3-stream|local-asr)\.mjs$/, route =>
    route.fulfill({ contentType: "text/javascript", body: providerStub }));
  const page = await context.newPage(), errors = [], external = [];
  page.on("pageerror", error => errors.push(error.message));
  context.on("request", request => { if (!request.url().startsWith(origin + "/")) external.push(request.url()); });
  const response = await page.goto(origin + "/");
  assert.equal(response.status(), 200);
  assert.match(response.headers()["content-security-policy"], /default-src 'none'/);
  await page.waitForFunction(() => !document.getElementById("login").disabled);
  assert.equal(await page.locator("#protected").isVisible(), false);
  const unauth = await context.request.get(origin + "/api/control/status", { headers: { origin } });
  assert.equal(unauth.status(), 401);
  const wrongOrigin = await context.request.post(origin + "/api/auth/login", {
    headers: { origin: "https://untrusted.example" }, data: { password } });
  assert.equal(wrongOrigin.status(), 403);
  await page.locator("#password").fill("wrong");
  await page.locator("#login").click();
  await page.waitForFunction(() => document.getElementById("login-message").textContent.includes("密碼錯誤"));
  await page.locator("#password").fill(password);
  await page.locator("#login").click();
  await page.locator("#protected").waitFor({ state: "visible" });
  assert.equal(await page.locator(".primary-panel #caption[role=log]").count(), 1);
  assert.equal(await page.locator("#stt-provider").count(), 0);
  assert.equal(await page.locator("#caption").evaluate(node => getComputedStyle(node).backgroundColor), "rgb(16, 20, 24)");
  await page.locator("#enable").click();
  await page.waitForFunction(() => document.getElementById("service").textContent === "已啟用");
  const visibility = hidden => page.evaluate(value => {
    Object.defineProperty(document, "hidden", { configurable: true, value });
    Object.defineProperty(document, "visibilityState", { configurable: true, value: value ? "hidden" : "visible" });
    document.dispatchEvent(new Event("visibilitychange"));
  }, hidden);
  const emit = (kind, text) => page.evaluate(({ kind, text }) => window.__provider.emit(kind, text), { kind, text });
  for (const mode of ["live", "quality"]) {
    const previousMode = settings.captionMode;
    await page.locator("#caption-mode").selectOption(mode);
    await page.locator("#settings-password").fill("wrong");
    await page.locator("#save-settings").click();
    await page.waitForFunction(() => document.getElementById("settings-message").textContent.includes("密碼錯誤"));
    assert.equal(settings.captionMode, previousMode);
    await page.locator("#settings-password").fill(password);
    await page.locator("#save-settings").click();
    await page.waitForFunction(() => document.getElementById("settings-message").textContent.includes("已儲存"));
    await page.locator("#background-listening").check();
    await page.locator("#start").click();
    await page.waitForFunction(() => window.__provider?.active && !document.getElementById("stop").disabled);
    await emit("partial", "第一");
    assert.match(await page.locator("#caption").textContent(), /第一/);
    await emit("final", "第一句");
    await visibility(true);
    assert.equal(await page.evaluate(() => window.__provider.active), true);
    await emit("final", "第二句");
    await emit("final", "第三句");
    await visibility(false);
    assert.equal(await page.locator("#caption").textContent(), "第一句 第二句 第三句");
    await page.locator("#clear-caption").click();
    assert.equal(await page.locator("#caption").textContent(), "");
    await page.locator("#recall").click();
    assert.match(await page.locator("#recall-list").textContent(), /第三句/);
    await page.locator("#close-recall").click();
    await emit("final", "第四句");
    await page.locator("#stop").click();
    await page.waitForFunction(() => document.getElementById("start").disabled === false);
    assert.equal(await page.evaluate(() => window.__provider.active), false);
    assert.match(await page.locator("#caption").textContent(), /第四句/);
    await page.locator("#background-listening").uncheck();
    await page.locator("#start").click();
    await page.waitForFunction(() => window.__provider?.active === true);
    await visibility(true);
    await page.waitForFunction(() => window.__provider?.active === false);
    assert.match(await page.locator("#diagnostics").textContent(), /page-hidden/);
    await visibility(false);
    await page.locator("#start").click();
    await page.waitForFunction(() => window.__provider?.active === true);
    await page.evaluate(() => window.__provider.fail());
    await page.waitForFunction(() => window.__provider?.active === false);
    assert.match(await page.locator("#diagnostics").textContent(), /fixture-socket-closed/);
    await page.locator("#start").click();
    await page.waitForFunction(() => window.__provider?.active === true);
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide")));
    await page.waitForFunction(() => window.__provider?.active === false);
    assert.doesNotMatch(await page.locator("#caption").textContent(), /第一句|第四句/);
  }
  await page.locator("#shutdown").click();
  await page.waitForFunction(() => document.getElementById("service").textContent === "已關閉");
  await page.locator("#logout").click();
  await page.locator("#login-panel").waitFor({ state: "visible" });
  const loggedOut = await context.request.get(origin + "/api/control/status", { headers: { origin } });
  assert.equal(loggedOut.status(), 401);
  assert.deepEqual(errors, []);
  assert.deepEqual(external, []);
  console.log("Private / entry passed mobile layout, auth, both model selections, continuous captions, recall, tabs, stop/restart, interruption and logout.");
} finally {
  await browser?.close();
  gateway.closeConnections();
  await new Promise(resolve => { server.close(resolve); server.closeAllConnections?.(); });
}
