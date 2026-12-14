# HearLens × Edison ASR autonomous development log

Updated 2026-12-15 (Asia/Taipei). Work remains in progress on HearLens PR #172 and an isolated local Edison worktree. No production service or assistive audio path was changed.

Status labels mean:

- **PASS** — the named check ran and met its stated condition.
- **FAIL** — the measurement ran and missed its fixed threshold.
- **BLOCKED** — the measurement could not run because a required local dependency or configuration was missing.
- **NOT TESTED** — no evidence has been collected for that item.

## Round 1 — RTX 3060 execution

**PASS:** Faster-Whisper `large-v3-turbo` produced real transcription through the isolated Edison API on the RTX 3060. Four FP16 requests and four INT8-FP16 requests each reported `device=cuda` and the requested compute type; there were zero silent CPU fallbacks. All eight Edison tasks were deleted and then returned `404`. The service bound only to loopback, used an isolated data root, and read the existing model/resource configuration and weights.

The source WAV is 45.554 seconds with SHA-256 `cdd7b9d8d1c94d1f254d7c9fe20b598e1e99982fb1bd96e3555c823ca32b77da`. Its recording origin is not documented, so this is one fixed regression fixture, not a human-user or held-out corpus result. The model file was 1,617,884,929 bytes with SHA-256 `e76620f83d5f5b69efd3d87e3dc180c1bd21df9fbebacfd4335e5e1efcc018da`; the local catalog labels it MIT. Faster-Whisper was 1.2.1 and CTranslate2 was 4.6.2. The model revision was not recorded, so the file hash is the reproducibility anchor.

| RTX 3060 mode | Load | First worker pass | Warm RTF P95 | API wall P95 | Raw CER | Key info | VRAM peak / resident after request |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| FP16 | 1.762 s | 3.634 s / 0.0798 RTF | 0.0310 | 4.843 s | 22.34% **FAIL** | 100% **PASS** | 3,468 / 3,276 MiB |
| INT8-FP16 | 2.868 s | 4.715 s / 0.1035 RTF | 0.0292 | 5.791 s | 22.87% **FAIL** | 100% **PASS** | 2,414 / 2,190 MiB |

GPU admission began around 1,054–1,056 MiB used of 12,288 MiB. The API wall metric includes upload, service queue/resource checks and inference; it is not a streaming caption latency. FP16 loaded sooner and scored better on raw CER. INT8-FP16 used about 1 GiB less VRAM and was marginally faster after warmup, but its first load and API P95 were slower.

**FAIL:** Raw CER exceeds the 15% target in both modes. Key information accuracy is 6/6, and utterance coverage is 5/9. HearLens currently converts `cn` to `tw` for browser display; CER after that exact client transformation is **NOT TESTED** and must remain a separate measure. The raw API score is not a visible-caption score.

**NOT TESTED:** first partial caption, final caption after speech endpoint, streaming continuity, browser rendering, multi-user load, reconnect, 60-minute soak, and independent held-out audio.

## Round 2 — CPU and GPU comparison

**PASS:** The existing Faster-Whisper 1.2.1 / CTranslate2 4.6.2 environment ran the same fixture on CPU with INT8 and six threads. Edison-compatible FFmpeg decoding, the same beam size, VAD, Taiwan-Mandarin prompt and previous-text setting were used. Model load was 2.205 s, FFmpeg decode 0.040 s, first full-file inference 12.229 s (RTF 0.2684), and warm RTF P95 0.2616. CER was 22.87%, key information 6/6, and utterance coverage 5/9.

This is a **direct CPU model baseline**, not a test of the existing Edison CPU service endpoint. That service route remains **NOT TESTED**. On this single fixture, FP16 GPU warm inference was about 8.4× faster than the six-thread CPU run. This does not establish streaming performance.

**BLOCKED, resolved:** the first isolated API startup lacked the model index and local-resource configuration, so the benchmark stopped at readiness before sending audio. The service was restarted with the existing catalog/resource files mounted read-only and all tasks/database/output kept in the ASR Lab. A first CPU harness attempt also exposed an old PyAV incompatibility (`metadata_errors` argument); the runner now uses the installed FFmpeg to feed normalized 16 kHz PCM, matching the Edison worker path. No package upgrade or model download was made.

**PASS:** Edison local commit `65eed86b7acb8a77247e3dc165cb3d8edee55772` makes FFmpeg stderr decoding safe for CJK paths. The real loopback test used the Chinese-named isolated lab data root. Edison local commit `2451680a0fab46e0f55a61dea07ae124d6e7e69c` adds the allowlisted `EDISON_ASR_COMPUTE_TYPE` option (`float16` or `int8_float16`), with FP16 remaining the default. Both commits are in an isolated local branch; the Edison repository has no configured remote, so they are not published as a PR.

Edison tests after the compute-type change: Stage 3 **53/53 PASS**, full `unittest` discovery **151/151 PASS**, and `git diff --check` **PASS**. HearLens runner self-tests pass **4/4** for the offline benchmark and **6/6** for the Edison API adapter; the full HearLens `npm test` suite passes **344/344**. PR CI is pending after this update.

The sanitized metrics are in [`asr-development-results/2026-12-15-round-01.json`](asr-development-results/2026-12-15-round-01.json). Local raw reports remain outside Git; the API runner does not save recognized text, and each test task is deleted.

## Model inventory and next work

- **PASS inventory:** the Turbo model is present and executable. Separate local Qwen3-ASR and Breeze ASR weight files are present, but their licenses, language behavior and runnable service paths still need independent verification before A/B testing.
- **BLOCKED:** separate Whisper `large-v3` weights are not present locally. No large model download was started.
- **NOT TESTED:** Nemotron 3.5 0.6B, Cache-aware FastConformer, other streaming candidates, and Gemini Transcribe Live. Research rankings are hypotheses, not local results.
- **NOT TESTED:** the fixed WAV's origin is undocumented. No public speech corpus has yet been selected and license-checked; no synthetic-speech result will be presented as human performance.
- MeetFlow's HearLens import path has API/database assertions from a separate loopback run, but no browser UI, real ASR, canonical transcript or minutes assertion. It is not an end-to-end ASR acceptance.

Next, run the HearLens CI and full regression suite, publish the lab-only update to PR #172, and confirm checks before deciding whether to merge the tooling. Then verify the local Qwen/Breeze runtime and licenses, measure the exact HearLens OpenCC display-normalized score, and implement paced PCM streaming through the actual service before browser E2E. Keep translation and audio enhancement out of the acceptance path until streaming ASR is stable.

**Edison intervention needed now:** none. A human acoustic acceptance will still be needed before making claims about microphone capture, real speakers, room noise or assistive hearing outcomes.
