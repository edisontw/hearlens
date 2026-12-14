# HearLens × Edison ASR autonomous development log
Updated 2026-12-15 (Asia/Taipei). HearLens PRs #172, #156, #173, #174 and #175 are merged; main is 34ccc7124d20f3d07a0772fdf0d2e24f4732b512. The sanitized Round 5 virtual-audio E2E report is included in main. Edison is clean at e7a16a1365c91ba1e902097b32f0023e2bc9ce65 on local branch codex/edison-local-asr-tts; Edison has no remote. MeetFlow PR #51 is merged at 1707994d6b25d5bac8d7741df087cf5769b34cbb, and its reviewed receipt-lifecycle runner result is already present in main. PR #150 remains a draft pending real Taigi checkpoint validation. No production service or assistive audio path was changed.

Status labels mean:

- **PASS** — the named check ran and met its stated condition.
- **FAIL** — the measurement ran and missed its fixed threshold.
- **BLOCKED** — the measurement could not run because a required local dependency or configuration was missing.
- **NOT TESTED** — no evidence has been collected for that item.

## Round 1 — RTX 3060 execution

**PASS:** Faster-Whisper `large-v3-turbo` produced real transcription through the isolated Edison API on the RTX 3060. Four FP16 requests and four INT8-FP16 requests each reported `device=cuda` and the requested compute type; there were zero silent CPU fallbacks. All eight Edison tasks were deleted and then returned `404`. The service bound only to loopback, used an isolated data root, and read the existing model/resource configuration and weights.

The source WAV is 45.554 seconds with SHA-256 `cdd7b9d8d1c94d1f254d7c9fe20b598e1e99982fb1bd96e3555c823ca32b77da`. Its recording origin is not documented, so this is one fixed regression fixture, not a human-user or held-out corpus result. The model file was 1,617,884,929 bytes with SHA-256 `e76620f83d5f5b69efd3d87e3dc180c1bd21df9fbebacfd4335e5e1efcc018da`. The converted model and upstream model cards both identify the model as MIT ([converted Faster-Whisper card](https://huggingface.co/mobiuslabsgmbh/faster-whisper-large-v3-turbo), [OpenAI model card](https://huggingface.co/openai/whisper-large-v3-turbo)). Faster-Whisper was 1.2.1 and CTranslate2 was 4.6.2. The model revision was not recorded, so the file hash is the reproducibility anchor.

| Mode | Load | First inference | Warm RTF P95 | API wall P95 | Raw CER | Key info | VRAM peak / resident after request |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| CPU INT8, 6 threads | 2.316 s | 11.925 s / 0.2618 RTF | 0.2601 | N/A | 22.87% **FAIL** | 100% **PASS** | N/A |
| RTX 3060 FP16 | 1.606 s | 3.523 s / 0.0773 RTF | 0.0332 | 4.782 s | 22.34% **FAIL** | 100% **PASS** | 3,468 / 3,276 MiB |
| RTX 3060 INT8-FP16 | 2.766 s | 4.583 s / 0.1006 RTF | 0.0297 | 5.625 s | 22.87% **FAIL** | 100% **PASS** | 2,476 / 2,220 MiB |

These are clean reruns on HearLens runner commit `51b22a28e9ef98b258c79d09309bf3c0bc43629c`; both Edison GPU runs used clean source commit `2451680a0fab46e0f55a61dea07ae124d6e7e69c`. GPU admission began at 1,054 MiB used of 12,288 MiB. Each mode had one load/first pass and three warm passes; GPU API wall P95 is across four requests. The API wall metric includes upload, service queue/resource checks and inference; it is not a streaming caption latency. FP16 loaded sooner and scored better on raw CER. INT8-FP16 used about 1 GiB less VRAM and had a slightly lower warm RTF, but its first load and API P95 were slower. The direct CPU row is not the existing Edison CPU API route.

**FAIL:** Raw CER exceeds the 15% target in both modes. Key information accuracy is 6/6, and utterance coverage is 5/9. HearLens currently converts `cn` to `tw` for browser display; CER after that exact client transformation is **NOT TESTED** and must remain a separate measure. The raw API score is not a visible-caption score.

**NOT TESTED:** first partial caption, final caption after speech endpoint, streaming continuity, browser rendering, multi-user load, reconnect, 60-minute soak, and independent held-out audio.

## Round 2 — CPU and GPU comparison

**PASS:** The existing Faster-Whisper 1.2.1 / CTranslate2 4.6.2 environment ran the same fixture on CPU with INT8 and six threads. Edison-compatible FFmpeg decoding, beam size 5, VAD, the Taiwan-Mandarin initial prompt and disabled previous-text conditioning were used. On the clean rerun, model load was 2.316 s, FFmpeg decode 0.038 s, first full-file inference 11.925 s (RTF 0.2618), and warm RTF P95 0.2601. CER was 22.87%, key information 6/6, and utterance coverage 5/9.

This is a **direct CPU model baseline**, not a test of the existing Edison CPU service endpoint. That service route remains **NOT TESTED**. On this single fixture, FP16 GPU warm inference was about 8.4× faster than the six-thread CPU run. This does not establish streaming performance.

**BLOCKED, resolved:** the first isolated API startup lacked the model index and local-resource configuration, so the benchmark stopped at readiness before sending audio. The service was restarted with the existing catalog/resource files mounted read-only and all tasks/database/output kept in the ASR Lab. A first CPU harness attempt also exposed an old PyAV incompatibility (`metadata_errors` argument); the runner now uses the installed FFmpeg to feed normalized 16 kHz PCM, matching the Edison worker path. No package upgrade or model download was made.

**PASS:** Edison local commit `65eed86b7acb8a77247e3dc165cb3d8edee55772` makes FFmpeg stderr decoding safe for CJK paths. The real loopback test used the Chinese-named isolated lab data root. Edison local commit `2451680a0fab46e0f55a61dea07ae124d6e7e69c` adds the allowlisted `EDISON_ASR_COMPUTE_TYPE` option (`float16` or `int8_float16`), with FP16 remaining the default. Both commits are in an isolated local branch; the Edison repository has no configured remote, so they are not published as a PR.

Edison tests after the compute-type change: `python scripts/test_stage3.py` **53/53 PASS**, `python -m unittest discover -s tests -v` **151/151 PASS**, and `git diff --check` **PASS**. HearLens checks: `python tools/asr-lab/benchmark.py --self-test` **4/4 PASS**, `python tools/asr-lab/benchmark_edison_api.py --self-test` **6/6 PASS**, `npm test` **344/344 PASS**, and `git diff --check` **PASS**. The runner help commands were also inspected to confirm the documented interface.

Reproduction command forms (replace bracketed local paths; never commit raw reports or audio):

```powershell
python tools/asr-lab/benchmark.py --model "<existing-local-large-v3-turbo-model>" --device cpu --compute-type int8 --cpu-threads 6 --beam-size 5 --vad --initial-prompt "<same local Taiwan-Mandarin prompt>" --no-condition-on-previous-text --repeats 3 --out "<local-results>"
python tools/asr-lab/benchmark_edison_api.py --base-url http://127.0.0.1:8767 --model whisper-large-v3-turbo --language zh --expected-compute-type float16 --repeats 3 --out "<local-results>"
python tools/asr-lab/benchmark_edison_api.py --base-url http://127.0.0.1:8767 --model whisper-large-v3-turbo --language zh --expected-compute-type int8_float16 --repeats 3 --out "<local-results>"
```

The CPU command uses the same prompt and decoding controls but runs direct offline model inference, not the Edison CPU endpoint. The Edison API commands run against the isolated loopback service; `--repeats 3` means one first request plus three warm requests. The prompt text, local model path and result paths are intentionally represented as local placeholders.

The sanitized metrics are in [`asr-development-results/2026-12-15-round-01.json`](asr-development-results/2026-12-15-round-01.json). Local raw reports remain outside Git; the API runner does not save recognized text, and each test task is deleted.

## Round 3 — Nemotron cache-aware streaming on RTX 3060

**PASS, execution only:** NVIDIA NeMo-Speech.cpp v0.3.1 ran the pinned Nemotron 3.5 ASR streaming model through its native C streaming API on the RTX 3060. The runtime log explicitly reported `head=rnnt backend=CUDA0`; VRAM rose from 1,077 to 2,341 MiB (1,264 MiB delta), and sampled GPU utilization peaked at 88%. The 741,548,352-byte Q8 model matched runtime-index SHA-256 `a5c435f294eea8f88ce68dd27b8c3bfea7f777cb2fbba04fcd30eaa555f429ae`, revision `1c8deaecc64b91f034d73e08dd8b64625eb3395d`, license OpenMDW 1.1. The runtime example required a positive model streaming window; after the first configuration attempt failed before model load, the runner was corrected to 160 ms. Input PCM was delivered every 100 ms in real time; these are separate settings.

Four complete 45.554-second runs (one first stream, three warm) had identical scores. C API creation/load wall time was 0.172 s after the local model file had been hash-read, so it is not a cold disk-start measurement. First-stream compute RTF was 0.210; warm compute RTF P95 was 0.237. P95 first partial was 0.537 s, and final after the last active chunk was 0.163 s. Each run emitted 273 partial updates, 8 final results and 170 changed partial revisions. Realtime paced wall RTF was 1.002 by construction, including the 1× feed clock. The result records explicit GPU allocation telemetry; the C API exposes no fallback counter, so silent CPU fallback count is **NOT TESTED**, not claimed as zero.

**FAIL:** the model scored raw CER 40.43% (76 edits / 188 reference characters), key information 3/6 (50%), and the scorer's utterance coverage 0/9 on this single fixture. CER and key information fail the fixed targets. Latency and warm compute RTF meet the provisional digital-fixture targets, but the accuracy is much worse than the Faster-Whisper Turbo GPU API result on the same bytes (CER 22.34%, key information 6/6). Nemotron is therefore not selected as HearLens/Edison default based on this evidence. NVIDIA's model card lists Mandarin `zh-CN`, not a distinct `zh-TW` model locale; that is a candidate limitation, not proof of the cause of this result ([official model card](https://huggingface.co/nvidia/nemotron-3.5-asr-streaming-0.6b)).

**FAIL, corrected:** the first native C API creation used `chunk_size=0.0` and returned status 1, `invalid streaming geometry`. No model inference occurred and no transcript was produced. The installed v0.3.1 `asr.example.yaml` specifies `asr.streaming.chunk_size: 0.16`; the runner now follows that default and writes sanitized failure reports. The failed-attempt receipt and successful local report are retained under the host's ASR lab; the committed round JSON contains metrics only and was scanned for transcript keys and local paths.

**NOT TESTED:** comparison to independent held-out Taiwan Mandarin speakers, true microphone/network latency, long-duration service behavior, concurrent sessions, browser captions, reconnect and HearLens UI. This is native library streaming, not Edison HTTP/WebSocket integration.

After merging PR #156 into this worktree's baseline, `npm test` passed **383/383**. The three ASR Lab offline suites passed **4/4**, **6/6**, and **4/4**, and `git diff --check` passed. These checks do not change the model accuracy failures above.

The sanitized machine-readable metrics are in [`asr-development-results/2026-12-15-round-03.json`](asr-development-results/2026-12-15-round-03.json). Reproduce with `benchmark_nemotron_capi.py` and the exact arguments recorded in the JSON. Runtime and model files remain outside Git.

## Round 4 — Qwen3-ASR through the isolated Edison Vulkan API

**PASS, real RTX 3060 execution and one-fixture score:** The isolated, loopback-only Edison service ran `qwen3-asr-1.7b-q8` for four full-file requests (one first request and three repeats) on the fixed 45.554-second regression WAV. All four tasks reported `device=VULKAN` and `compute_type=quantized`; the expected device was Vulkan, so this run does not claim CUDA inference. The local Q8 weight file was 2,506,723,200 bytes with SHA-256 `9851ab996591a2d0cb0efb216002764b509c86bd40c95e613d7b65b8e69c8a6e`; the local catalog pins `cstr/qwen3-asr-1.7b-GGUF@674df5d44b50a63e7102a18895ed20e3f91de301`. The model card identifies Apache-2.0 licensing and Chinese/dialect support ([official Qwen3-ASR model card](https://huggingface.co/Qwen/Qwen3-ASR-1.7B)). Edison source commit `2451680a0fab46e0f55a61dea07ae124d6e7e69c` was clean.

Across the four repeated requests, raw CER was 4.26% (8 edits / 188 reference characters), key information accuracy was 6/6 (100%), and utterance coverage was 7/9 (77.78%). CER and key-information gates pass on this fixture; there is no utterance-coverage gate in the current acceptance table. The fixture's recording origin is undocumented, requests reuse the same audio, and these results are not an independent speaker or held-out test.

The API-wall P95 was 7.826 s across four responses; the first request was 8.556 s. Repeat worker RTF P95 was 0.0501 from the three captured repeats, but this is a worker elapsed-time/audio-duration ratio, not engine-only compute RTF. Verified warm-model RTF is **NOT TESTED**: the report has zero verified warm samples and the CrispASR response does not expose internal decode timing. The first `model_load_or_health_ms` composite was 3,895.1 ms, with 32.5–47.8 ms on repeats; cold weight load is **NOT TESTED** separately. First-partial and final-caption latencies are **NOT TESTED** because this was the synchronous full-file endpoint.

The service reported 1,023 MiB used at startup and a 5,329 MiB peak out of 12,288 MiB; sampled GPU utilization peaked at 93%. These are host-level samples, not attribution to Qwen alone. Each of the four Edison tasks was deleted and verified as `404`; `audio_retained_after_task_deletion=false`. The sanitized report contains no transcript text or local paths at [`asr-development-results/2026-12-15-round-04-qwen-vulkan.json`](asr-development-results/2026-12-15-round-04-qwen-vulkan.json). Its offline reanalysis records source-report SHA-256 and `inference_repeated=false`; the original run metadata truthfully retains runner `build_dirty=true` at `65c558e`, while the later reporting-only fix is commit `c0756b4`.

**BLOCKED, clean post-commit replay:** No process was stopped. The next GPU replay was deferred because `nvidia-smi` exposed process IDs without names and `wsl.exe --list --running` returned `E_ACCESSDENIED`; the host showed 0% utilization and 1,017 MiB used at the check. This does not invalidate the four captured Vulkan runs, but a fresh run against a clean runner commit awaits host process visibility.

Reproduction command (replace the output placeholder with an isolated local path):

```powershell
python tools/asr-lab/benchmark_edison_api.py --base-url http://127.0.0.1:18765 --model qwen3-asr-1.7b-q8 --language zh --expected-device vulkan --no-compute-type-check --repeats 3 --out "<local-report-path>"
```

The first service startup attempt stopped before inference because the isolated data root lacked its `logs` directory. The expected empty service directories were created and the subsequent isolated startup passed readiness; no production data root was changed. After the metric-reporting fix, the API benchmark self-tests passed **8/8**, offline benchmark self-tests **4/4**, Nemotron self-tests **4/4**, and `git diff --check` passed.

## Round 5 — HearLens virtual-audio browser E2E through Edison Vulkan

**PASS, real browser and GPU inference:** On clean HearLens runner commit c7cb2b14b37ed364b85cd03d8c992b0718a2fab6, Chrome 158.0.8127.108 used the 12-second virtual WebAudio microphone fixture hearlens-zh-tw-regression-v2.wav (SHA-256 cdd7b9d8d1c94d1f254d7c9fe20b598e1e99982fb1bd96e3555c823ca32b77da). The isolated Edison service ran Qwen3-ASR 1.7B Q8 through CrispASR with the local Vulkan backend on the RTX 3060; the configured executable and device index were the existing Vulkan installation, and service source commit 2451680 was clean. This is virtual audio and actual model inference, not a physical microphone test.

The browser generated five VAD segments and received five HTTP 200 responses. The UI displayed five reviewed rows, reported stopped/idle after stop, and had no pending segments. Request wall P95 was 2,510.1 ms; caption DOM render after each response had P95 4.6 ms. These are browser/API observations, not the target-defined time from speech onset to first partial or utterance end to final caption; both target latency gates remain **NOT TESTED**. The report did not establish a CER for this 12-second excerpt. Model-cache cold/warm counts were not available, so cold load and warm-model RTF remain **NOT TESTED**.

GPU host sampling started at 1,023 MiB used, peaked at 4,660 MiB, and sampled utilization reached 97% (P95 74%). After authenticated shutdown, both exact test-service processes exited, no listener remained on the test ports, and the GPU returned to 1,017 MiB used / 0% utilization. The benchmark did not stop any unrelated process.

**PASS:** 390 px mobile viewport had no horizontal overflow and the caption fit. The disconnected loopback preflight failed closed before ASR capture; cloud requests were zero. All five submitted task IDs were deleted and then verified as 404. The sanitized report records only counts and timing/telemetry, not transcript text or task IDs; SHA-256 is D62F01227EF59AAF13198A9004F2EE1580B84363C5ECA4F2C21E342D0075363C ([report](asr-development-results/2026-12-15-round-05-qwen-browser-e2e.json)).

The fixed fixture is the same undocumented-origin regression WAV as the Round 1–4 comparison. This run does not establish independent-speaker accuracy or held-out performance. **NOT TESTED:** multi-user load, reconnect, 60-minute operation, true speech-onset/final latency, OpenCC display-normalized CER, MeetFlow browser/canonical transcript/minutes behavior, and physical acoustics. HearLens npm suite was 383/383 PASS before this run; Node syntax check and diff check passed. The browser E2E itself passed end to end.


## Round 6 — ASR admission probe optimization (2026-12-15)

Edison commit e7a16a1365c91ba1e902097b32f0023e2bc9ce65 parallelizes independent Strata and ComfyUI read-only probes in the ASR GPU admission path. Existing blocker rules, idle-loaded allowlist, llama listener check, GPU thresholds and lease behavior remain in place. The commit and test evidence were fast-forwarded into the clean local Edison development branch; Edison has no remote, so this commit is local-only.

**PASS:** focused resource-gate tests 2/2, full Edison suite 153/153, and git diff --check.

**PASS, helper microbenchmark only:** with the same isolated Edison data root and unavailable optional loopback services, five serial baseline probes measured 527.0, 529.3, 505.5, 515.3 and 505.2 ms (median 515.3 ms). Five patched probes measured 258.7, 262.9, 251.2, 251.0 and 251.1 ms (median 251.2 ms, 51.3% lower). Both runs returned zero blockers. This is a function-level measurement, not an end-to-end ASR speedup.

**BLOCKED:** a same-commit GPU replay was deferred because NVIDIA listed compute PIDs but this session could not identify their process names. The read-only sample showed 0% utilization and 1,017 MiB used. No process was stopped.

**NOT TESTED:** patched-commit ASR inference, browser/API E2E, speech-onset-to-first-caption and utterance-end-to-final-caption latency, multi-user/reconnect, and a 60-minute run. Round 5 remains the valid real GPU/browser E2E for the Edison base commit 2451680; it does not validate e7a16a1.

## Model inventory and next work

- **PASS inventory:** the Turbo model is present and executable. The installed Qwen3-ASR Q8 weight hash and Apache-2.0 model card are verified, and its Edison Vulkan route has one fixed-fixture run set. The Breeze-ASR-26 weight and model card are verified, but its runnable Edison path and Taigi accuracy remain **NOT TESTED**.
- **BLOCKED:** separate Whisper `large-v3` weights are not present locally. No large model download was started.
- PR #156 is merged; its local provider remains opt-in, with Gemini default. PR #150 remains a draft and unmergeable because its real checkpoint has not been exercised; leave it isolated.
- **NOT TESTED:** Nemotron 3.5 0.6B, Cache-aware FastConformer, other streaming candidates, and Gemini Transcribe Live. Research rankings are hypotheses, not local results.
- **NOT TESTED:** the fixed WAV's origin is undocumented. No public speech corpus has yet been selected and license-checked; no synthetic-speech result will be presented as human performance.
- MeetFlow PR #51 is merged. Separate synthetic loopback API/database acceptance passed: initial import 201, revision readback 200, wrong-meeting import 409, and identical-source retry 200 reusing the original revision. SQLite retained one durable import and zero canonical segments; callback order and offsets 0/2750 ms were preserved, while unavailable end times, speakers and source revision stayed absent/null. The browser UI, real audio/ASR, canonical transcript and minutes remain NOT TESTED. The initial cleanup receipt remains FAIL; a later separate observation confirmed the port was bindable, no TCP entry or test process remained, and no temporary directory remained.

Next, perform a read-only GPU ownership check and, when the compute process can be identified, rerun the fixed virtual-audio browser E2E against Edison commit e7a16a1. Capture GPU device and per-stage timings, then measure speech-onset partial and utterance-end final caption latency, disconnect/reconnect, multiple clients and a 60-minute soak. Build a licensed held-out Taiwan-Mandarin set, and measure HearLens OpenCC display-normalized CER separately. Keep translation and audio enhancement outside the acceptance path until streaming ASR is stable.

**Edison intervention needed now:** none. A human acoustic acceptance will still be needed before making claims about microphone capture, real speakers, room noise or assistive hearing outcomes.
