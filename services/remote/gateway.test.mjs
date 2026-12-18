import test from "node:test";
import assert from "node:assert/strict";
import { authorizeBrowser, remoteSettings } from "./gateway.mjs";

const origin = "https://hearlens.example.test:9443";
const remote = remoteSettings({ accessOrigin: origin });
function request(headers, method = "GET", address = "127.0.0.1") {
  return { headers, method, socket: { remoteAddress: address } };
}
function authorized(headers, method = "GET", extra = {}) {
  return authorizeBrowser(request(headers, method), { mode: "remote", remote, localPort: 18445, ...extra });
}

test("only a canonical HTTPS origin enables the remote gateway", () => {
  assert.deepEqual(remote, { origin, host: "hearlens.example.test:9443" });
  for (const value of [undefined, "http://hearlens.example.test", "https://host.example/path",
    "https://host.example?x=1", "https://user@host.example", "https://host.example/#fragment"]) {
    assert.equal(remoteSettings({ accessOrigin: value }), null);
  }
  assert.equal(remoteSettings({ remote: { origin, login: "owner@example.test" } }), null);
});

test("remote requests require the configured host and matching browser origin", () => {
  const headers = { host: remote.host, origin };
  assert.equal(authorized(headers, "POST"), true);
  assert.equal(authorized({ ...headers, origin: "https://evil.example" }, "POST"), false);
  assert.equal(authorized({ ...headers, origin: undefined }, "POST"), false);
  assert.equal(authorized({ ...headers, "sec-fetch-site": "cross-site" }, "POST"), false);
  assert.equal(authorized(headers, "GET", { upgrade: true }), true);
  assert.equal(authorized({ ...headers, origin: undefined }, "GET", { upgrade: true }), false);
  assert.equal(authorized({ ...headers, host: "attacker.example" }), false);
  assert.equal(authorizeBrowser(request(headers, "POST", "192.0.2.1"), { mode: "remote", remote }), false);
});

test("navigation and local browser requests fail closed on cross-origin access", () => {
  assert.equal(authorized({ host: remote.host, "sec-fetch-site": "none" }, "GET", { navigation: true }), true);
  assert.equal(authorized({ host: remote.host }), false);
  const local = { mode: "local", localPort: 18445 };
  const headers = { host: "127.0.0.1:18445", origin: "http://127.0.0.1:18445" };
  assert.equal(authorizeBrowser(request(headers, "POST"), local), true);
  assert.equal(authorizeBrowser(request({ ...headers, origin: "https://evil.example" }, "POST"), local), false);
  assert.equal(authorizeBrowser(request({ ...headers, "x-forwarded-host": "evil.example" }, "POST"), local), false);
});
