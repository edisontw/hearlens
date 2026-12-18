// Isolated mobile-layout authentication check. No GPU or real credentials are used.
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { access, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { createGateway } from "./gateway.mjs";
import { createPasswordRecord } from "./password-sessions.mjs";
import { serveRemoteAsset } from "./static-assets.mjs";

const sleep = ms => new Promise(resolveSleep => setTimeout(resolveSleep, ms));
async function until(check, timeout, description) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    try { const value = await check(); if (value) return value; } catch {}
    await sleep(150);
  }
  throw new Error("Timed out: " + description);
}
class DevTools {
  constructor(url) {
    this.socket = new WebSocket(url);
    this.next = 0;
    this.pending = new Map();
    this.socket.addEventListener("message", event => {
      const message = JSON.parse(event.data), pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id); clearTimeout(pending.timer);
      if (message.error) pending.reject(new Error(message.error.message)); else pending.resolve(message.result);
    });
  }
  async call(method, params = {}) {
    if (this.socket.readyState !== WebSocket.OPEN) await new Promise((resolveOpen, reject) => {
      this.socket.addEventListener("open", resolveOpen, { once: true });
      this.socket.addEventListener("error", reject, { once: true });
    });
    const id = ++this.next;
    return new Promise((resolveCall, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error("DevTools timeout: " + method)); }, 10000);
      this.pending.set(id, { resolve: resolveCall, reject, timer });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }
  async evaluate(expression) {
    const result = await this.call("Runtime.evaluate", { expression, returnByValue: true, userGesture: true });
    if (result.exceptionDetails) throw new Error("Page evaluation failed.");
    return result.result?.value;
  }
  close() { this.socket.close(); }
}

const password = "synthetic fixture password 123";
let config = { password: await createPasswordRecord(password) }, state = "stopped", languageMode = "zh", captionMode = "live", saving = false, gateway;
const server = createServer((req, res) => void gateway.handleHttp(req, res, "local"));
await new Promise(resolveListen => server.listen(0, "127.0.0.1", resolveListen));
const port = server.address().port, origin = "http://127.0.0.1:" + port;
config.controlPort = port - 2;
gateway = createGateway({ config, getAuthConfig: async () => config,
  isEnabled: () => state === "running",
  getSettings: async () => ({ languageMode, captionMode }),
  saveSettings: async (value, mode) => {
    saving = true;
    await sleep(400);
    languageMode = value; captionMode = mode; saving = false;
    return { languageMode, captionMode };
  },
  getStatus: async () => ({ state, dependencies: { modelAvailable: true, gpu: { available: true, name: "Fixture GPU" } } }),
  start: async () => { state = "running"; return { state }; },
  stop: async () => { state = "stopped"; gateway.closeConnections(); return { state }; },
  servePage: (req, res, _mode, path, expected) => serveRemoteAsset(req, res, path, expected),
});

let browserPath;
for (const candidate of [
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
]) { try { await access(candidate); browserPath = candidate; break; } catch {} }
let profile, browser, devtools;
try {
  if (!browserPath) throw new Error("Chrome or Edge is required.");
  const temp = await realpath(tmpdir());
  profile = await mkdtemp(join(temp, "hearlens-auth-browser-"));
  browser = spawn(browserPath, ["--headless=new", "--no-first-run", "--no-default-browser-check",
    "--disable-background-networking", "--disable-component-update", "--disable-sync", "--disable-extensions",
    "--remote-debugging-port=0", "--user-data-dir=" + profile, "about:blank"], { windowsHide: true, stdio: "ignore" });
  const debugPort = await until(async () => Number((await readFile(join(profile, "DevToolsActivePort"), "utf8")).split(/\r?\n/)[0]), 30000, "browser startup");
  const pages = await (await fetch("http://127.0.0.1:" + debugPort + "/json/list")).json();
  devtools = new DevTools(pages.find(page => page.type === "page").webSocketDebuggerUrl);
  await devtools.call("Runtime.enable"); await devtools.call("Page.enable"); await devtools.call("Network.enable");
  await devtools.call("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
  await devtools.call("Page.navigate", { url: origin + "/" });
  const evaluate = expression => devtools.evaluate(expression);
  const visible = id => evaluate("!document.getElementById(" + JSON.stringify(id) + ")?.hidden");
  const text = id => evaluate("document.getElementById(" + JSON.stringify(id) + ")?.textContent");
  const click = id => evaluate("document.getElementById(" + JSON.stringify(id) + ").click()");
  async function login(value) {
    await evaluate("document.getElementById('password').value=" + JSON.stringify(value) +
      ";document.getElementById('login-form').requestSubmit()");
  }
  await until(async () => (await text("login-message"))?.includes("輸入密碼"), 15000, "login page");
  if (await visible("protected")) throw new Error("Controls visible before login.");
  await login("incorrect");
  await until(async () => (await text("login-message"))?.includes("密碼錯誤"), 15000, "invalid password");
  await login(password);
  await until(async () => await visible("protected"), 15000, "login");
  await evaluate("document.getElementById('language').value='en';document.getElementById('caption-mode').value='quality';document.getElementById('settings-password').value='wrong';document.getElementById('settings-form').requestSubmit()");
  await until(async () => (await text("settings-message"))?.includes("密碼錯誤"), 15000, "settings rejection");
  if (languageMode !== "zh") throw new Error("Settings changed without password.");
  await evaluate("document.getElementById('settings-password').value=" + JSON.stringify(password) + ";document.getElementById('settings-form').requestSubmit()");
  await until(() => languageMode === "en" && captionMode === "quality", 15000, "settings confirmation");
  await click("enable");
  await until(async () => state === "running" && (await text("service")) === "已啟用" &&
    await evaluate("!document.getElementById('shutdown').disabled"), 15000, "start");
  await evaluate("document.getElementById('caption-mode').value='live';document.getElementById('settings-password').value=" +
    JSON.stringify(password) + ";document.getElementById('settings-form').requestSubmit()");
  await until(() => saving, 15000, "settings in flight");
  if (await evaluate("!document.getElementById('listen').disabled")) throw new Error("Caption start allowed during settings save.");
  await until(() => !saving && captionMode === "live", 15000, "settings completion");
  await click("shutdown");
  await until(async () => state === "stopped" && (await text("service")) === "已關閉", 15000, "stop");
  await devtools.call("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
  await until(async () => (await text("connection")) === "未連線", 15000, "offline");
  await devtools.call("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  await until(async () => (await text("connection")) === "已連線", 15000, "reconnection");
  await click("logout");
  await until(async () => await visible("login-panel"), 15000, "logout");
  await login(password);
  await until(async () => await visible("protected"), 15000, "second login");
  config = { ...config, password: await createPasswordRecord("another synthetic fixture password 456") };
  await evaluate("window.dispatchEvent(new Event('pageshow'))");
  await until(async () => await visible("login-panel"), 15000, "password rotation");
  console.log("Mobile login, password-confirmed settings, start, stop, reconnect, logout and rotation passed.");
} finally {
  if (devtools) { try { await devtools.call("Browser.close"); } catch {} devtools.close(); }
  if (browser && browser.exitCode === null) {
    await Promise.race([new Promise(resolveExit => browser.once("exit", resolveExit)), sleep(5000)]);
    if (browser.exitCode === null) browser.kill();
  }
  gateway.closeConnections();
  await new Promise(resolveClose => server.close(resolveClose));
  if (profile) {
    const actual = await realpath(profile).catch(() => null), root = await realpath(tmpdir());
    if (actual && dirname(actual) === resolve(root) && basename(actual).startsWith("hearlens-auth-browser-"))
      await rm(actual, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  }
}
