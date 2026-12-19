import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { CAPTURE_MODES, isAndroidPlatform } from "./private-ui/providers/capture-profile.mjs";
import { resolveQuickPreset } from "../../apps/web/stt/providers/quick-presets.mjs";
import { CaptionDiagnostics } from "../../apps/web/remote/diagnostics.mjs";

test("Legacy private captions use Voice on Android and Raw elsewhere", async () => {
  const source = (await readFile(new URL("./private-ui/legacy-app.mjs", import.meta.url), "utf8"))
    .replace(/^import .+;\r?$/gm, "");
  const devices = [
    [{ userAgent: "Mozilla/5.0 (Linux; Android 13; moto g62)" }, "quality", CAPTURE_MODES.VOICE],
    [{ userAgentData: { platform: "Android" }, platform: "Linux" }, "quality", CAPTURE_MODES.VOICE],
    [{ userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)", platform: "Win32" }, "quality", CAPTURE_MODES.RAW],
    [{ userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2)", platform: "iPhone" }, "quality", CAPTURE_MODES.RAW],
    [{ userAgent: "Android 13" }, "live", CAPTURE_MODES.VOICE],
    [{ userAgentData: { platform: "Android" }, platform: "Linux" }, "live", CAPTURE_MODES.VOICE],
    [{ platform: "Win32" }, "live", CAPTURE_MODES.RAW],
  ];
  for (const [navigator, mode, expected] of devices) {
    const nodes = new Map(), calls = [];
    const node = id => {
      if (!nodes.has(id)) {
        const listeners = new Map();
        nodes.set(id, { disabled: true, checked: false, value: "", textContent: "", listeners,
          addEventListener: (type, handler) => listeners.set(type, handler) });
      }
      return nodes.get(id);
    };
    class QualityProvider {
      constructor(options) { calls.push({ kind: "quality", options }); }
      start() { return Promise.resolve(); }
    }
    class LiveProvider {
      constructor(options) { calls.push({ kind: "live", options }); }
      start() { return Promise.resolve(); }
    }
    const fetch = async path => ({ ok: true, json: async () => {
      if (path === "/api/auth/session") return { configured: true, authenticated: true };
      if (path === "/api/control/settings") return { languageMode: "zh", captionMode: mode };
      if (path === "/api/control/status") return { state: "running", dependencies: {} };
      if (path === "/api/v1/asr/status") return { status: "not_started", qwen3_vllm: { state: "model_not_loaded" } };
      throw Error("Unexpected request");
    } });
    runInNewContext(source, {
      document: { getElementById: node, querySelector: () => ({ content: "http://127.0.0.1:18445" }),
        hidden: false, addEventListener() {} },
      window: { addEventListener() {} }, navigator, location: { origin: "http://127.0.0.1:18445" },
      fetch, AbortController, setTimeout, clearTimeout, setInterval() {},
      CaptionDiagnostics, CAPTURE_MODES, isAndroidPlatform,
      EdisonLocalAsrProvider: QualityProvider, EdisonQwen3StreamProvider: LiveProvider,
    });
    for (let i = 0; i < 30 && node("listen").disabled; i++) await new Promise(setImmediate);
    assert.equal(node("listen").disabled, false, "Legacy start must be ready");
    node("listen").listeners.get("click")();
    assert.equal(calls.length, 1);
    assert.equal(calls[0].kind, mode);
    assert.equal(calls[0].options.captureMode, expected);
    {
      assert.equal(calls[0].options.captureMode, resolveQuickPreset({
        userAgent: navigator.userAgent || "",
        platform: navigator.userAgentData?.platform || navigator.platform || "",
      }).captureMode);
    }
  }
});
