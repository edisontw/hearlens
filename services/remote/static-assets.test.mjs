import test from "node:test";
import assert from "node:assert/strict";
import { serveRemoteAsset } from "./static-assets.mjs";

function response() {
  return { headers: null, body: null, status: null,
    writeHead(status, headers) { this.status = status; this.headers = headers; },
    end(body) { this.body = body; } };
}
test("only named control-page assets are served with a restrictive policy", async () => {
  const res = response();
  assert.equal(await serveRemoteAsset({ method: "GET" }, res, "/", "https://host.example.ts.net"), true);
  assert.equal(res.status, 200);
  assert.match(res.headers["content-security-policy"], /connect-src 'self' wss:\/\/host\.example\.ts\.net/);
  assert.match(res.body.toString(), /HearLens/);
  for (const path of ["/../config.json", "/remote/../index.html", "/stt/providers/private.mjs", "/api/control/status"]) {
    assert.equal(await serveRemoteAsset({ method: "GET" }, response(), path, "https://host.example.ts.net"), false);
  }
  const head = response();
  assert.equal(await serveRemoteAsset({ method: "HEAD" }, head, "/remote/icon-180.png", "http://127.0.0.1:18445"), true);
  assert.equal(head.headers["content-type"], "image/png");
  assert.equal(head.body, undefined);
});
