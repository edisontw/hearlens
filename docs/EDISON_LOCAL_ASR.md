# HearLens Edison Local ASR (opt-in)

This adapter is a local integration experiment. It does not change the default Gemini provider or any deployment configuration.

The latest real loopback API/model and fixture-backed browser acceptance is recorded in [`EDISON_LIVE_ACCEPTANCE_2026-11-28.md`](./EDISON_LIVE_ACCEPTANCE_2026-11-28.md). Its optional runner is [`tools/edison-live-acceptance.mjs`](../tools/edison-live-acceptance.mjs).

## Run

Start Edison on `127.0.0.1:8765`, then serve HearLens from a loopback origin allowed in Edison’s local resource configuration. The development origin is `http://localhost:8080`:

```powershell
python -m http.server 8080 --directory apps/web
```

Open this explicit opt-in URL:

```text
http://localhost:8080/?stt=edison-local-asr&edison=http://127.0.0.1:8765&edisonModel=breeze-asr-26-q5&edisonLanguage=auto
```

Supported models are `whisper-large-v3-turbo`, `qwen3-asr-1.7b-q8`, and `breeze-asr-26-q5`. `edisonLanguage` accepts `auto`, `zh`, or `en`; `auto` is a general language-detection request, not a promise of accurate Taiwanese Hokkien transcription.

## Behavior and limits

- The adapter processes mono audio in the browser at 16 kHz and sends VAD-delimited WAV segments to Edison during capture. Speech segments contain up to about 2.5 seconds before a forced split, with 250 ms of overlap across a continuous utterance; requests are serialized and captions appear as each local response completes. Transcript overlap context resets after the VAD silence boundary so a repeated phrase in a new utterance is retained. This is segmented batch ASR, not a continuous streaming connection. Stop sends the current segment and drains the remaining queue.
- For the CrispASR-backed Qwen and Breeze choices, an idle queue may send one immutable speech prefix after roughly 1.28 seconds of detected speech and show its response as a provisional caption. The full VAD segment is still sent for the final transcript; the preview is never added to session history, review, copy, or export. A busy queue skips the preview, and the CPU Whisper route does not use it. This costs an extra inference for eligible utterances and remains segmented batch ASR, not native streaming or a word-accuracy guarantee.
- Health, model-status, and model-load acknowledgement requests have a 15-second per-request timeout; startup requests are cancelled if startup is stopped. Model-status polling retains its 4-minute deadline; each transcription request has a 120-second timeout.
- Capture is limited to 15 minutes. The server applies its configured file-size and task-retention rules under `D:\AIData`.
- Edison accepts browser requests only from explicitly configured loopback origins. Its API binds to IPv4 `127.0.0.1`, so the adapter requires that service host instead of accepting `localhost` or IPv6 `::1`, which may not reach the listener. It also rejects HTTPS/public pages, remote service hosts, custom paths, credentials, and model IDs outside the allowlist.
- The browser microphone prompt appears before capture. The page’s notice explains that speech is sent in short segments to the same computer’s Edison service during capture. Get consent from people being recorded.
- Stop during startup invalidates the provider generation and aborts health/model checks. If a pending browser permission request returns a stream later, its tracks are stopped before an audio context or listening state is created.
- Disposing a session invalidates its generation, aborts any in-flight transcription request, and waits for the request queue to settle before cleanup resolves; a late response from that generation cannot emit captions after restart.
- A transcription request failure or an unexpected microphone-track end stops the current capture and requires an explicit restart; the adapter does not auto-retry or switch to cloud ASR. After recovery, a new start checks service/model state again and begins a fresh caption generation.
- A temporary microphone-track mute reports that input is waiting and replaces observed input with synthetic silence before VAD to preserve the session timeline; muted audio content is never submitted, and the same local session resumes when the track unmutes. Already-captured Edison requests may still finish during the mute.
- Build `20261129-edison-input-vad1` adds an Edison-only input selector. Device enumeration does not open the microphone; the selected `deviceId` is passed as an exact constraint to both the startup diagnostic capture and Edison capture. Device IDs are not included in the displayed diagnostic report.
- Edison now uses the selected adaptive/fixed input mode, capture profile, and bounded gain settings. The 16 kHz mono pipeline selects the stronger DC-corrected channel instead of averaging anti-phase stereo channels, removes each block's DC offset, and linearly resamples before VAD. Adaptive VAD calibrates a short ambient-noise sample and requires an 8 dB margin (with a -86 dBFS low-signal floor); adaptive gain is applied only after VAD and remains capped by the existing limiter. This reduces constant-noise submissions; it is not a speech-recognition accuracy guarantee.
- The Edison panel shows raw, DC-corrected, and normalized levels, the noise floor, VAD threshold, and speech state. A persistent low-level/non-speech input produces an on-screen warning. The explicit “手動錄製 10 秒診斷音訊” action asks before opening the selected microphone; the processed WAV is held in tab memory for playback and is stopped if the tab becomes hidden. It is not uploaded or submitted to ASR automatically.
- After a recording, a separate explicit comparison action can send that same WAV sequentially to Breeze and Whisper through Edison at `127.0.0.1`; a confirmation appears first. The transcript results remain in the current tab, and no cloud fallback is used.
- Page-hidden capture still stops by default. The unchecked experimental background-listening option lets an owner explicitly continue while switching tabs; browsers may still suspend audio. Navigating away or closing the page always stops capture, and HearLens never auto-restarts a microphone session.
- Do not use this adapter from a phone. A phone’s `127.0.0.1` would be the phone itself, and this API has no remote authentication or HTTPS gateway.
- Local TTS, Taiwanese Hokkien accuracy, mobile access, and low-latency streaming are outside this adapter’s verified scope.

## Edison CORS setting

In `D:\AIData\config\local-resources.yaml`, allow only the exact loopback origin used by the development server:

```yaml
hearlens:
  local_origins:
    - 'http://localhost:8080'
    - 'http://127.0.0.1:8080'
```

The API still binds to `127.0.0.1`; this allowlist does not expose it to the LAN or Internet.
