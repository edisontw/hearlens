// Run with --live on Windows. Uses an isolated Chromium profile and a fake microphone.
import { spawn } from "node:child_process";
import { access, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { loginForChecks } from "./check-auth.mjs";

if (!process.argv.includes("--live")) throw new Error("Pass --live to test the running local controller and GPU.");
const origin = "http://127.0.0.1:18445";
const cookie = await loginForChecks(origin);
const sleep = ms => new Promise(resolveSleep => setTimeout(resolveSleep, ms));
async function until(check, timeout, description) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    try { const result = await check(); if (result) return result; } catch {}
    await sleep(250);
  }
  throw new Error("Timed out: " + description);
}
async function localStatus() {
  const response = await fetch(origin + "/api/control/status", { headers: { origin, cookie },
    signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error("Local status unavailable");
  return response.json();
}
async function stopOwnedService() {
  const response = await fetch(origin + "/api/control/stop", { method: "POST", headers: { origin, cookie,
    "content-type": "application/json" }, body: "{}", signal: AbortSignal.timeout(20000) });
  if (!response.ok) throw new Error("Could not stop the test service");
}
class DevTools {
  constructor(url) {
    this.socket = new WebSocket(url);
    this.next = 0;
    this.pending = new Map();
    this.binaryFrames = 0;
    this.openedSockets = 0;
    this.socket.addEventListener("message", event => {
      const message = JSON.parse(event.data);
      if (message.method === "Network.webSocketCreated") this.openedSockets++;
      if (message.method === "Network.webSocketFrameSent" && message.params?.response?.opcode === 2) this.binaryFrames++;
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      clearTimeout(pending.timer);
      if (message.error) pending.reject(new Error("DevTools: " + message.error.message));
      else pending.resolve(message.result);
    });
    this.socket.addEventListener("close", () => {
      for (const pending of this.pending.values()) {
        clearTimeout(pending.timer); pending.reject(new Error("DevTools closed"));
      }
      this.pending.clear();
    });
  }
  async ready() {
    if (this.socket.readyState === WebSocket.OPEN) return;
    await new Promise((resolveOpen, reject) => {
      this.socket.addEventListener("open", resolveOpen, { once: true });
      this.socket.addEventListener("error", reject, { once: true });
    });
  }
  async call(method, params = {}) {
    await this.ready();
    const id = ++this.next;
    return new Promise((resolveCall, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error("DevTools timeout: " + method)); }, 15000);
      this.pending.set(id, { resolve: resolveCall, reject, timer });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }
  async evaluate(expression) {
    const result = await this.call("Runtime.evaluate", { expression, returnByValue: true,
      awaitPromise: true, userGesture: true });
    if (result.exceptionDetails) throw new Error("Page evaluation failed");
    return result.result?.value;
  }
  close() { this.socket.close(); }
}

const initial = await localStatus();
if (initial.state !== "stopped" || initial.activeStreams !== 0) {
  throw new Error("HearLens must be stopped before the isolated browser test.");
}
const candidates = [
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
];
let browserPath;
for (const candidate of candidates) { try { await access(candidate); browserPath = candidate; break; } catch {} }
if (!browserPath) throw new Error("Chrome or Edge is required.");
const tempRoot = await realpath(tmpdir());
const profile = await mkdtemp(join(tempRoot, "hearlens-browser-"));
let browser, devtools, started = false;
try {
  browser = spawn(browserPath, ["--headless=new", "--no-first-run", "--no-default-browser-check",
    "--disable-background-networking", "--disable-component-update", "--disable-sync", "--disable-extensions",
    "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream",
    "--remote-debugging-port=0", "--user-data-dir=" + profile, "about:blank"],
    { windowsHide: true, stdio: "ignore" });
  const port = await until(async () => {
    const value = await readFile(join(profile, "DevToolsActivePort"), "utf8");
    return Number(value.split(/\r?\n/)[0]) || false;
  }, 30000, "browser startup");
  const pages = await (await fetch("http://127.0.0.1:" + port + "/json/list")).json();
  const page = pages.find(item => item.type === "page");
  if (!page) throw new Error("No browser page.");
  devtools = new DevTools(page.webSocketDebuggerUrl);
  await devtools.call("Runtime.enable");
  await devtools.call("Page.enable");
  await devtools.call("Network.enable");
  const [cookieName, cookieValue] = cookie.split("=");
  await devtools.call("Network.setCookie", { url: origin, name: cookieName, value: cookieValue, httpOnly: true, sameSite: "Strict" });
  await devtools.call("Emulation.setDeviceMetricsOverride", { width: 390, height: 844,
    deviceScaleFactor: 3, mobile: true });
  await devtools.call("Page.navigate", { url: origin + "/" });
  const text = id => devtools.evaluate("document.getElementById(" + JSON.stringify(id) + ")?.textContent");
  const click = id => devtools.evaluate("document.getElementById(" + JSON.stringify(id) + ").click()");
  const enabled = id => devtools.evaluate("!document.getElementById(" + JSON.stringify(id) + ")?.disabled");
  await until(async () => (await text("connection")) === "已連線", 30000, "control page");
  const layout = await devtools.evaluate("({width:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth,button:document.getElementById('enable').getBoundingClientRect().height})");
  if (layout.scroll > layout.width || layout.button < 44) throw new Error("Mobile layout failed.");
  if (!(await devtools.evaluate("Boolean(document.getElementById('start'))"))) {
    throw new Error("The running controller does not use the shared caption page yet.");
  }
  started = true;
  await click("enable");
  await until(async () => (await text("service")) === "已啟用", 200000, "enable service");
  console.log("Mobile layout and service enable passed.");
  await click("start");
  await until(async () => (await text("activity")) === "正在接收麥克風音訊。", 620000, "fake microphone stream");
  await until(() => devtools.binaryFrames > 0, 20000, "audio frames");
  await click("stop");
  await until(async () => (await text("activity")) === "字幕已停止。", 150000, "stop captions");
  console.log("Fake microphone, WebSocket audio and caption stop passed.");
  await devtools.call("Network.emulateNetworkConditions", { offline: true, latency: 0,
    downloadThroughput: 0, uploadThroughput: 0 });
  await until(async () => (await text("connection")) === "未連線", 30000, "offline state");
  await devtools.call("Network.emulateNetworkConditions", { offline: false, latency: 0,
    downloadThroughput: -1, uploadThroughput: -1 });
  await until(async () => (await text("connection")) === "已連線", 30000, "reconnection");
  await click("shutdown");
  await until(async () => (await text("service")) === "已關閉", 30000, "shutdown");
  started = false;
  started = true;
  await click("enable");
  await until(async () => (await text("service")) === "已啟用", 200000, "reenable");
  await click("shutdown");
  await until(async () => (await text("service")) === "已關閉", 30000, "final shutdown");
  started = false;
  console.log("Simulated offline/reconnect, shutdown and reenable passed.");
  console.log("WebSockets: " + devtools.openedSockets + "; binary frames: " + devtools.binaryFrames);
} finally {
  if (started) {
    try { await stopOwnedService(); } catch { console.error("Test service cleanup failed."); process.exitCode = 1; }
  }
  if (devtools) {
    try { await devtools.call("Browser.close"); } catch {}
    devtools.close();
  }
  if (browser) {
    await Promise.race([new Promise(resolveExit => {
      if (browser.exitCode !== null) resolveExit();
      else browser.once("exit", resolveExit);
    }), sleep(5000)]);
    if (browser.exitCode === null) browser.kill();
  }
  const actual = await realpath(profile).catch(() => null);
  if (actual && dirname(actual) === resolve(tempRoot) && basename(actual).startsWith("hearlens-browser-")) {
    await rm(actual, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }).catch(() => {
      console.error("Isolated browser profile cleanup failed: " + actual); process.exitCode = 1;
    });
  } else if (actual) {
    console.error("Browser profile path failed safety validation."); process.exitCode = 1;
  }
}
