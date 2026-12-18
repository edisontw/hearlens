import test from "node:test";
import assert from "node:assert/strict";
import { quickOrigin, tunnelPaths } from "./tunnel-manager.mjs";

test("only Cloudflare Quick Tunnel hostnames are extracted", () => {
  assert.equal(quickOrigin("URL https://sample-name.trycloudflare.com ready"), "https://sample-name.trycloudflare.com");
  assert.equal(quickOrigin("https://example.com"), null);
});
test("tunnel control paths are stable and scoped to the config", () => {
  assert.deepEqual(tunnelPaths("./a/config.json"), tunnelPaths("./a/config.json"));
  assert.notEqual(tunnelPaths("./a/config.json").pipe, tunnelPaths("./b/config.json").pipe);
});
