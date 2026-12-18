import test from "node:test";
import assert from "node:assert/strict";
import { authorizeBrowser, remoteSettings } from "./gateway.mjs";

const remote = remoteSettings({ remote: { origin: "https://host.example.ts.net", login: "owner@example.com" } });
function request(headers, method = "GET", address = "127.0.0.1") {
  return { headers, method, socket: { remoteAddress: address } };
}
function authorized(headers, method = "GET", extra = {}) {
  return authorizeBrowser(request(headers, method), { mode: "remote", remote, controlPort: 18443, localPort: 18445, ...extra });
}
test("remote configuration accepts only a fixed private HTTPS origin and user", () => {
  assert.ok(remote);
  for (const origin of ["http://host.example.ts.net", "https://evil.example", "https://host.ts.net/path",
    "https://host.ts.net?x=1", "https://user@host.ts.net", "https://host.ts.net:1234"]) {
    assert.equal(remoteSettings({ remote: { origin, login: "owner@example.com" } }), null);
  }
  assert.equal(remoteSettings({ remote: { origin: remote.origin, login: "" } }), null);
});
test("remote requests require the owner and a matching browser origin", () => {
  const base = { host: remote.host, "tailscale-user-login": "owner@example.com", origin: remote.origin };
  assert.equal(authorized(base, "POST"), true);
  assert.equal(authorized({ ...base, "tailscale-user-login": "other@example.com" }, "POST"), false);
  assert.equal(authorized({ ...base, origin: "https://evil.example" }, "POST"), false);
  assert.equal(authorized({ ...base, origin: undefined }, "POST"), false);
  assert.equal(authorized({ ...base, "sec-fetch-site": "cross-site" }, "POST"), false);
  assert.equal(authorized({ ...base, origin: undefined }, "GET", { upgrade: true }), false);
  assert.equal(authorized(base, "GET", { upgrade: true }), true);
  assert.equal(authorized({ ...base, host: "attacker.example" }), false);
  assert.equal(authorizeBrowser(request(base, "POST", "192.0.2.1"), { mode: "remote", remote, controlPort: 18443 }), false);
});
test("navigation and local browser requests fail closed on cross-origin access", () => {
  assert.equal(authorized({ host: remote.host, "tailscale-user-login": remote.login, "sec-fetch-site": "none" }, "GET", { navigation: true }), true);
  assert.equal(authorized({ host: remote.host, "tailscale-user-login": remote.login }), false);
  const local = { mode: "local", localPort: 18445, controlPort: 18443 };
  const headers = { host: "127.0.0.1:18445", origin: "http://127.0.0.1:18445" };
  assert.equal(authorizeBrowser(request(headers, "POST"), local), true);
  assert.equal(authorizeBrowser(request({ ...headers, origin: "https://evil.example" }, "POST"), local), false);
  assert.equal(authorizeBrowser(request({ ...headers, "x-forwarded-host": "evil.example" }, "POST"), local), false);
  assert.equal(authorizeBrowser(request({ ...headers, "tailscale-user-login": "other@example.com" }, "POST"), local), false);
});
