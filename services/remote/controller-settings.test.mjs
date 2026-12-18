import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:net";
import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readFile, writeFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createPasswordRecord } from "./password-sessions.mjs";

const sleep = ms => new Promise(resolveSleep => setTimeout(resolveSleep, ms));
async function freePorts() {
  for (let attempt = 0; attempt < 30; attempt++) {
    const port = 25000 + Math.floor(Math.random() * 18000), servers = [];
    try {
      for (let offset = 0; offset < 4; offset++) {
        const server = createServer();
        await new Promise((resolveListen, reject) => {
          server.once("error", reject); server.listen(port + offset, "127.0.0.1", resolveListen);
        });
        servers.push(server);
      }
      return port;
    } catch {} finally {
      await Promise.all(servers.map(server => new Promise(resolveClose => server.close(resolveClose))));
    }
  }
  throw new Error("No test ports available.");
}
test("controller persists settings only after password confirmation", async () => {
  const port = await freePorts(), root = await realpath(tmpdir());
  const directory = await mkdtemp(join(root, "hearlens-controller-test-"));
  const configPath = join(directory, "config.json"), password = "synthetic controller password 123";
  const token = randomBytes(32).toString("hex"), instanceId = randomUUID();
  const config = { version: 1, instanceId, token, controlPort: port, webPort: port + 1,
    edisonRoot: join(directory, "edison"), password: await createPasswordRecord(password), sharedCaptionUi: true };
  const origin = "http://127.0.0.1:" + (port + 2);
  let child, identified = false;
  const control = action => fetch("http://127.0.0.1:" + port + "/control/" + action, {
    method: action === "ping" ? "GET" : "POST", headers: { authorization: "Bearer " + token },
    signal: AbortSignal.timeout(3000),
  });
  function api(path, cookie, body) {
    return fetch(origin + path, { method: body ? "POST" : "GET",
      headers: { origin, ...(cookie ? { cookie } : {}), ...(body ? { "content-type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(5000) });
  }
  try {
    await writeFile(configPath, JSON.stringify(config), { mode: 0o600 });
    child = spawn(process.execPath, [fileURLToPath(new URL("./controller.mjs", import.meta.url)), "--config", configPath],
      { windowsHide: true, stdio: "ignore" });
    for (let i = 0; i < 100; i++) {
      try {
        const ping = await control("ping");
        if (ping.ok && (await ping.json()).instanceId === instanceId) {
          identified = true;
          if ((await api("/api/auth/session")).ok) break;
        }
      } catch {}
      await sleep(100);
    }
    assert.ok(identified, "Controller did not start.");
    const page = await (await api("/")).text();
    assert.match(page, /聽清楚對話/);
    assert.match(page, /id="caption" class="caption"/);
    assert.equal((await api("/remote/shared-app.mjs")).status, 401);
    const login = await api("/api/auth/login", null, { password });
    assert.equal(login.status, 200);
    const cookie = login.headers.get("set-cookie").split(";")[0];
    assert.equal((await api("/remote/shared-app.mjs", cookie)).status, 200);
    assert.deepEqual(await (await api("/api/control/settings", cookie)).json(), { languageMode: "zh", captionMode: "live" });
    assert.equal((await api("/api/control/settings", cookie, { languageMode: "en", password: "wrong" })).status, 401);
    assert.equal((await api("/api/control/settings", cookie, { languageMode: "en", captionMode: "quality", password })).status, 200);
    const saved = JSON.parse(await readFile(join(directory, "settings.json"), "utf8"));
    assert.deepEqual(saved, { languageMode: "en", captionMode: "quality" });
  } finally {
    if (child && child.exitCode === null) {
      if (identified) await control("shutdown").catch(() => {});
      for (let i = 0; i < 80 && child.exitCode === null; i++) await sleep(100);
      if (child.exitCode === null) child.kill();
    }
    const actual = await realpath(directory).catch(() => null);
    if (actual && dirname(actual) === resolve(root) && basename(actual).startsWith("hearlens-controller-test-"))
      await rm(actual, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});
