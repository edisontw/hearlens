# HearLens local Edison acceptance — 2026-11-28

## Result

HearLens completed a browser-level, fixture-backed run against the real Edison loopback API and the local faster-whisper `whisper-large-v3-turbo` model. The test exercised provider selection, the existing VAD segmentation path, actual ASR responses, subtitle rendering, transcript time labels, fail-stop behavior, and Edison task cleanup.

The run used a 12-second playback window from `testdata/audio/hearlens-zh-tw-regression-v2.wav` (source duration 45.554 s; SHA-256 `cdd7b9d8d1c94d1f254d7c9fe20b598e1e99982fb1bd96e3555c823ca32b77da`) through a Web Audio `MediaStream` virtual microphone. No physical microphone was opened. The existing Gemini selection was checked first; Edison was then explicitly selected in the UI.

## Measurements

- Browser origin: `http://localhost:8080`; Edison remained at `http://127.0.0.1:8765`.
- Model response confirmed `engine=faster-whisper`, `model=whisper-large-v3-turbo`.
- VAD submitted **5** segments; all **5** Edison requests returned HTTP 200 and produced bounded, ordered timestamps.
- Browser request-to-JSON-complete latency across those 5 segments: median **3,366.8 ms**, p95 **3,487.5 ms**, max **3,487.5 ms**.
- The subtitle DOM changed 6 times; after Stop, transcript review showed **5** confirmed rows with **5** non-empty time labels.
- Before and after the run, Edison reported **943 MiB used / 11,171 MiB free** of 12,288 MiB. In-flight VRAM peak was **not sampled**.
- Edison task storage returned to zero; all 5 ASR tasks were deleted successfully and the queue was idle.
- A second browser session used a verified closed loopback port to exercise Edison startup failure. HearLens showed its local-service error, did not start Edison ASR capture, and made **0** cloud-provider requests.

The page normally fetches the OpenCC ESM bundle from jsDelivr. The runner fulfilled those static-module requests locally with an identity converter, so the browser made no external network requests during this acceptance run. This did not stub or replace audio capture, Edison HTTP, VAD, ASR inference, caption callbacks, or UI rendering.

## Reproduction

With Edison running and idle on `127.0.0.1:8765`, its configured HearLens CORS origin set to `http://localhost:8080`, and local Playwright/Chromium available:

```powershell
node tools/edison-live-acceptance.mjs
```

The optional runner needs Playwright 1.56.0 (the version pinned by .github/workflows/audiogram-browser.yml) and either its managed Chromium or a configured local Chromium-based browser; neither is a runtime dependency of HearLens. If Playwright is absent in a checkout, install only the test package with `npm install --no-save --no-package-lock playwright@1.56.0`. With an existing Chrome or Chromium, set `HEARLENS_BROWSER_EXECUTABLE` or pass `--browser-executable`; no Playwright-managed browser download is needed. It serves only the web app and fixed test WAV on IPv6 loopback `::1:8080`, then deletes every Edison task and verifies each ID returns `404`. Use `--browser-executable <path>` (or `HEARLENS_BROWSER_EXECUTABLE`) to select an already-installed browser. `--report <path>` writes a report outside the repository; the report stores transcript character count, never the recognized text. It also checks the 390×844 caption layout.

## Evidence limits

This is real local API and model inference from a controlled fixture, not human microphone acceptance, Taiwanese Hokkien accuracy evaluation, CER/WER, or a model-quality claim. The service interruption check covers a refused connection during startup, not a mid-transcription network cut or automatic recovery. GPU peak memory and a cold-start versus warm-start comparison remain unmeasured.
