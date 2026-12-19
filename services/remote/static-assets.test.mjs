import test from "node:test";
import { access } from "node:fs/promises";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createGateway } from "./gateway.mjs";
import { createPasswordRecord } from "./password-sessions.mjs";
import { serveRemoteAsset, serveLegacyRemoteAsset, selectRemoteAssetRenderer } from "./static-assets.mjs";

function response() {
  return { headers: null, body: null, status: null,
    writeHead(status, headers) { this.status = status; this.headers = headers; },
    end(body) { this.body = body; } };
}
test("only named control-page assets are served with a restrictive policy", async () => {
  const res = response();
  assert.equal(await serveRemoteAsset({ method: "GET" }, res, "/", "https://hearlens.example.test"), true);
  assert.equal(res.status, 200);
  assert.ok(res.headers["content-security-policy"].includes("connect-src 'self' wss://hearlens.example.test"));
  assert.match(res.body.toString(), /HearLens/);
  for (const path of ["/../config.json", "/remote/../index.html", "/stt/providers/private.mjs", "/api/control/status"]) {
    assert.equal(await serveRemoteAsset({ method: "GET" }, response(), path, "https://hearlens.example.test"), false);
  }
  const head = response();
  assert.equal(await serveRemoteAsset({ method: "HEAD" }, head, "/remote/icon-180.png", "http://127.0.0.1:18445"), true);
  assert.equal(head.headers["content-type"], "image/png");
  assert.equal(head.body, undefined);
});

test("private entry uses the original caption panel and excludes other providers and export", async () => {
  const res = response();
  assert.equal(await serveRemoteAsset({ method: "GET" }, res, "/", "https://hearlens.example.test"), true);
  const html = res.body.toString();
  for (const id of ["caption", "status", "start", "stop", "background-listening", "recall-panel", "caption-focus-toggle"]) {
    assert.equal((html.match(new RegExp('id="' + id + '"', "g")) || []).length, 1, id);
  }
  assert.match(html, /class="panel primary-panel"/);
  assert.match(html, /role="log"/);
  assert.match(html, /音訊會傳送至私人 HearLens/);
  assert.doesNotMatch(html, /insert-shared-caption|stt-provider|Google Gemini|copy-complete-transcript|download-complete-transcript/);
  assert.match(res.headers["content-security-policy"], /script-src 'self'; style-src 'self'/);
  for (const path of ["/remote/caption-view.mjs", "/remote/transcript-window.mjs", "/remote/style.css"]) {
    const asset = response();
    assert.equal(await serveRemoteAsset({ method: "GET" }, asset, path, "https://hearlens.example.test"), true);
    assert.equal(asset.status, 200);
  }
  for (const path of ["/remote/../index.html", "/remote/main.js", "/stt/providers/gemini-live-transcribe.js"]) {
    assert.equal(await serveRemoteAsset({ method: "GET" }, response(), path, "https://hearlens.example.test"), false);
  }
});

test("new caption modules require a session without adding public routes", async () => {
  const password = "synthetic asset session password";
  const config = { password: await createPasswordRecord(password) };
  let gateway;
  const server = createServer((req, res) => void gateway.handleHttp(req, res, "local"));
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port, origin = "http://127.0.0.1:" + port;
  config.controlPort = port - 2;
  gateway = createGateway({ config, isEnabled: () => false,
    servePage: (req, res, _mode, path, expected) => serveRemoteAsset(req, res, path, expected) });
  try {
    const get = (path, headers = {}) => fetch(origin + path, { headers: { origin, ...headers } });
    for (const path of ["/remote/app.mjs", "/remote/style.css"]) assert.equal((await get(path)).status, 200);
    for (const path of ["/remote/shared-app.mjs", "/remote/caption-view.mjs", "/remote/transcript-window.mjs"]) {
      assert.equal((await get(path)).status, 401);
    }
    const login = await fetch(origin + "/api/auth/login", { method: "POST",
      headers: { origin, "content-type": "application/json" }, body: JSON.stringify({ password }) });
    assert.equal(login.status, 200);
    const cookie = login.headers.get("set-cookie").split(";")[0];
    assert.equal((await get("/remote/shared-app.mjs", { cookie })).status, 200);
    assert.equal((await get("/remote/caption-view.mjs", { cookie, origin: "https://untrusted.example" })).status, 403);
    const logout = await fetch(origin + "/api/auth/logout", { method: "POST", headers: { origin, cookie,
      "content-type": "application/json" }, body: "{}" });
    assert.equal(logout.status, 200);
    assert.equal((await get("/remote/shared-app.mjs", { cookie })).status, 401);
  } finally {
    gateway.closeConnections();
    await new Promise(resolve => { server.close(resolve); server.closeAllConnections?.(); });
  }
});

test("the shared caption page remains opt-in for the running controller", async () => {
  assert.equal(selectRemoteAssetRenderer({}), serveLegacyRemoteAsset);
  assert.equal(selectRemoteAssetRenderer({ sharedCaptionUi: true }), serveRemoteAsset);
  assert.equal(selectRemoteAssetRenderer({ sharedCaptionUi: false }), serveLegacyRemoteAsset);
  const res = response();
  assert.equal(await serveLegacyRemoteAsset({ method: "GET" }, res, "/", "https://hearlens.example.test"), true);
  assert.match(res.body.toString(), /\/remote\/app\.mjs/);
  assert.doesNotMatch(res.body.toString(), /shared-caption-panel|id="caption"/);
});

test("private gateway files stay outside the public Pages directory", async () => {
  for (const name of ["shared.html", "shared-app.mjs", "shared-login.mjs", "private.css"]) {
    await assert.rejects(access(new URL("../../apps/web/remote/" + name, import.meta.url)), { code: "ENOENT" });
  }
});
test("legacy caption assets use the private implementation through existing routes", async () => {
  const { readFile } = await import("node:fs/promises");
  for (const [route, file] of [
    ["/remote/app.mjs", "./private-ui/legacy-app.mjs"],
    ["/stt/providers/capture-profile.mjs", "./private-ui/providers/capture-profile.mjs"],
    ["/stt/providers/edison-audio-pipeline.mjs", "./private-ui/providers/edison-audio-pipeline.mjs"],
    ["/stt/providers/edison-local-asr.mjs", "./private-ui/providers/edison-local-asr.mjs"],
  ]) {
    const res = response();
    assert.equal(await serveLegacyRemoteAsset({ method: "GET" }, res, route, "http://127.0.0.1:18445"), true);
    assert.equal(res.body.toString(), await readFile(new URL(file, import.meta.url), "utf8"));
    assert.match(res.headers["content-security-policy"], /default-src 'none'/);
  }
  assert.equal(await serveLegacyRemoteAsset({ method: "GET" }, response(), "/private-ui/legacy-app.mjs", "http://127.0.0.1:18445"), false);
});
