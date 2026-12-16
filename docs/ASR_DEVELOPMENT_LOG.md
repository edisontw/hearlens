# HearLens × Edison ASR autonomous development log
Updated 2026-12-15 (Asia/Taipei). HearLens PRs #172–#177 are merged; main is 0dea44221af33da667b71802849b17168426b585. Edison is clean at 6af5d5aeb21abd96e5fb49a089389dee082b748c on local branch codex/edison-local-asr-tts; Edison has no remote. MeetFlow PR #51 is merged at 1707994d6b25d5bac8d7741df087cf5769b34cbb, and its reviewed receipt-lifecycle runner result is already present in main. PR #150 remains a draft pending real Taigi checkpoint validation. No production service or assistive audio path was changed.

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


## Round 6 — ASR admission and shutdown lifecycle (2026-12-15)

Edison commit `e7a16a1365c91ba1e902097b32f0023e2bc9ce65` parallelizes independent read-only Strata and ComfyUI probes in the ASR GPU admission path while preserving blockers, allowlists, llama listener checks, thresholds and lease behavior. Follow-up commit `a42654d6037bf8e83fddee75510d965e16260189` makes the official stop script wait up to 60 seconds for the authenticated Edison owner process to finish FastAPI lifespan cleanup before its identity-checked force-stop fallback. Edison has no remote; both commits remain local.

**PASS:** focused admission tests 2/2; PowerShell launcher/lifecycle tests 7/7; complete Edison suite after both commits 153/153; PowerShell parser; `git diff --check`.

**PASS, admission helper microbenchmark only:** with optional loopback services unavailable, five serial baseline probes measured 527.0, 529.3, 505.5, 515.3 and 505.2 ms (median 515.3 ms). Five patched probes measured 258.7, 262.9, 251.2, 251.0 and 251.1 ms (median 251.2 ms, 51.3% lower); both returned zero blockers. This is a function-level result, not an end-to-end ASR speedup.

**PASS, real Chromium + isolated Edison + RTX 3060 Vulkan inference:** the clean HearLens main build was `34ccc7124d20f3d07a0772fdf0d2e24f4732b512`; clean Edison source was `a42654d6037bf8e83fddee75510d965e16260189`. Chrome 158 played 12 seconds of the fixed virtual-microphone regression fixture through HearLens VAD to Qwen3-ASR 1.7B Q8 / CrispASR / Vulkan. Five segments received five HTTP 200 responses. The UI reached stopped/idle with five confirmed rows; mobile viewport 390 px had no overflow; the disconnected-loopback test failed closed with zero cloud requests; all five tasks were deleted and verified as 404. This is a synthetic virtual-microphone integration test; the fixture's original recording provenance remains undocumented.

Across five API requests, request wall median was 1,344.6 ms and P95 1,969.7 ms; handler wait P95 was 1,963.2 ms, GPU admission P95 596.3 ms, resource wait P95 692.8 ms, CrispASR API roundtrip P95 882 ms, and caption render after response P95 3.4 ms. Compared with Round 5's five-request P95 of 2,510.1 ms, this sample was 21.5% lower; this small comparison does not establish causality or the target-defined speech-onset/final-caption latency. GPU sampling began at 1,055 MiB used, peaked at 4,693 MiB, and showed 7,421 MiB minimum free, utilization P95 84% / max 92%.

**PASS, shutdown regression:** the official `scripts/stop.ps1` returned success; the Edison process exited, no CrispASR process or tested listener remained, port 8765 rebound successfully, and the runtime-control record was removed. SQLite had zero tasks, input/jobs/output folders had zero files, and GPU usage returned from 4,623 MiB to the 1,045 MiB idle baseline (0% utilization). The first Round 6 postflight had found one owned CrispASR child after the earlier stop; its original failure receipt is not rewritten. The child was identified as belonging to that isolated test, stopped, and the new separate postflight verifies the corrected official stop path.

Sanitized receipts: [browser/GPU E2E](asr-development-results/2026-12-15-round-06-qwen-browser-shutdown-e2e.json), SHA-256 `9783787A31136522BF936DCACED48DB59965808F6C15A00F0FED448AC04CD45B`; [shutdown postflight](asr-development-results/2026-12-15-round-06-qwen-browser-shutdown-postflight.json), SHA-256 `E82459CC674EB4D972CB83766534B1C801F04DDC5B543859168A4B282D901106`. The receipts contain metric/count data only, no recognized text, task IDs, credentials, private paths or audio. The repository fixture's original recording provenance is undocumented.

**NOT TESTED:** CER and key-information accuracy (no reference transcript for this short fixture); engine-only warm RTF or cold model-load timing; speech-onset-to-first-partial and speech-end-to-final-caption latency; multi-user load, reconnect, 60-minute operation, held-out speakers/public corpus, physical microphone acoustics, and MeetingFlow browser/canonical transcript/minutes. Do not treat API request wall time or virtual audio as those acceptance results.

## Round 7 — Repeated browser caption-latency proxy (2026-12-15)

**PASS, digital E2E execution:** HearLens commit 48b22cb96d97cf3ef176adada60af2b1c3180799 (clean) ran 20 Chromium sessions against clean Edison commit 6af5d5aeb21abd96e5fb49a089389dee082b748c, using Qwen3-ASR 1.7B Q8 / CrispASR on the RTX 3060. Each 12-second fixture replay produced five VAD segments and five HTTP 200 responses; all 100 task records were deleted and verified as 404. All sessions reached idle with no pending segments, passed the 390 px mobile overflow check and failed-closed disconnected-loopback check, and made zero cloud requests. The receipt SHA-256 is recorded in [the repeat aggregate](asr-development-results/2026-12-15-round-07-latency-repeat-aggregate.json).

**FAIL, first-caption fixture proxy:** With one browser/session warmup excluded, 19 scored repeats gave fixture-activity-to-first-caption P50 **4,061.1 ms** and nearest-rank P95 **4,224.5 ms**, above the provisional 1,500 ms comparison. Since n=19, nearest-rank P95 is the maximum scored observation. The last-activity-to-last-caption proxy was P50 **1,648.1 ms** and P95 **1,812.0 ms**, under the provisional 2,500 ms comparison; label this **PASS (fixture proxy only)**. Neither metric establishes true speech onset or human utterance-end latency.

One separate clean-commit stage diagnostic (f01054f8df6febac7afa826c7774268e440b4e7e) decomposed the first caption: fixture activity to first VAD segment queued/submitted **2,574.1 ms**; to first HTTP request **2,622.2 ms**; first request to caption DOM update **1,491.6 ms**; caption render after response **2.3 ms**; total activity-to-caption **4,113.8 ms**. This points to silence-delimited segment formation as the main first-caption delay, followed by model/API inference; the UI render is negligible. The current client uses a **450 ms** silence hangover and sends the segment after a pause. A separately sanitized stage receipt is [the stage diagnostic](asr-development-results/2026-12-15-round-07-latency-stage-diagnostic.json).

GPU host telemetry sampled up to **4,625 MiB / 12,288 MiB** and up to **100%** utilization across the repeated sessions. The model cache/cold-load fields were not exposed by CrispASR (reported cold loads 0, warm requests 0), so cache-hit state, cold load time, and engine-only RTF remain **NOT TESTED**. After the official identity-checked stop of the isolated Edison service, port 8765 and its runtime record were absent, the task database contained 0 rows, inputs/jobs/outputs contained 0 files, and GPU use returned to the **1,047 MiB** host baseline. No unrelated process was stopped.

**NOT TESTED:** reference transcript/CER/key-information accuracy; genuine speech-onset and human utterance-end latency; engine cache hit/cold-load state and warm RTF; CPU-versus-GPU comparison in this round; reconnect, multiple users, 60-minute soak, held-out licensed speech corpus, physical microphones, and MeetingFlow browser/canonical transcript/minutes. The fixture WAV's recording provenance remains undocumented. The focused latency tests passed **7/7**, the existing HearLens npm test suite passed **383/383**, and git diff check passed.

## Model inventory and next work

- **PASS inventory:** the Turbo model is present and executable. The installed Qwen3-ASR Q8 weight hash and Apache-2.0 model card are verified, and its Edison Vulkan route has one fixed-fixture run set. The Breeze-ASR-26 weight and model card are verified, but its runnable Edison path and Taigi accuracy remain **NOT TESTED**.
- **BLOCKED:** separate Whisper `large-v3` weights are not present locally. No large model download was started.
- PR #156 is merged; its local provider remains opt-in, with Gemini default. PR #150 remains a draft and unmergeable because its real checkpoint has not been exercised; leave it isolated.
- **PASS execution / FAIL quality:** Nemotron 3.5 0.6B ran through the native NeMo-Speech.cpp CUDA C streaming API; the repeated fixed-fixture run set measured warm compute RTF P95 0.237 and first partial P95 0.537 s, but raw CER was 40.43%, key information 3/6 (50%), and utterance coverage 0/9. It is not selected as the default. This does not establish Edison API or HearLens integration. **NOT TESTED:** Cache-aware FastConformer as a distinct model/runtime, other streaming candidates, and Gemini Transcribe Live. A cloud API trial remains pending explicit authorization for any paid usage. Research rankings are hypotheses, not local results.
- **NOT TESTED:** the fixed WAV's origin is undocumented. No public speech corpus has yet been selected and license-checked; no synthetic-speech result will be presented as human performance.
- MeetFlow PR #51 is merged. Separate synthetic loopback API/database acceptance passed: initial import 201, revision readback 200, wrong-meeting import 409, and identical-source retry 200 reusing the original revision. SQLite retained one durable import and zero canonical segments; callback order and offsets 0/2750 ms were preserved, while unavailable end times, speakers and source revision stayed absent/null. The browser UI, real audio/ASR, canonical transcript and minutes remain NOT TESTED. The initial cleanup receipt remains FAIL; a later separate observation confirmed the port was bindable, no TCP entry or test process remained, and no temporary directory remained.

Next, test incremental partial chunks and overlap to reduce the measured 2.57 s wait before the first Edison request, while keeping final segments and caption revisions stable. Preserve before/after results on the same fixture; this proxy cannot substitute for true speech-onset evaluation. Then cover disconnect/reconnect, concurrent users and a 60-minute soak, and build a license-checked held-out Taiwan-Mandarin set for raw and HearLens OpenCC display-normalized CER. MeetingFlow browser/canonical transcript acceptance remains open; defer translation and audio enhancement until streaming ASR is stable.

**Edison intervention needed now:** none. A human acoustic acceptance will still be needed before making claims about microphone capture, real speakers, room noise or assistive hearing outcomes.

## Round 8 — Qwen provisional partial-caption preview (2026-12-15)

**PASS, repeated digital E2E:** HearLens candidate branch `codex/asr-live-partials-20261215`, based on main `0dea44221af33da667b71802849b17168426b585`, ran 20 Chrome 158 sessions with the fixed 12-second virtual-microphone fixture. The isolated Edison service ran Qwen3-ASR 1.7B Q8 through CrispASR configured for Vulkan device 0 on the RTX 3060; its isolated runtime log retained a Vulkan marker. One session was excluded as warmup; all 19 scored measurements were valid. Across all sessions, 158 inference requests comprised 58 provisional preview requests and 100 final VAD segments. Every request returned HTTP 200, all tasks were deleted and verified as 404, the disconnected-loopback check failed closed with zero cloud requests, and the 390 px viewport had no horizontal overflow. Client and Edison queue depth peaked at one.

**FAIL, first provisional caption latency:** fixture-activity-to-first-preview P50/P95 was **2,824.8/2,949.5 ms**, above the 1,500 ms target. The first-caption metric was **2,824.8/2,949.6 ms**. Stage timings locate the delay on both sides of inference: activity-to-first-request P50/P95 **1,477.5/1,493.9 ms**, first-request-to-caption **1,338.3/1,468.3 ms**, and caption rendering after response **3.8/4.2 ms**. The preview is earlier than waiting for the prior VAD-final path, but the target remains unmet; this remains a fixture activity proxy, not physical speech onset.

**PASS, final-caption fixture proxy only:** last-fixture-activity-to-last-final callback P50/P95 was **1,866.5/2,156.6 ms**, within the 2,500 ms comparison. The 19-sample nearest-rank P95 is the largest observation. GPU host sampling peaked at **4,699/12,288 MiB** and **100% utilization**. After official service shutdown, GPU use returned to **1,047 MiB / 0%**, port 8765 and runtime control were absent, the task database had **0 rows**, and isolated inputs/jobs/outputs had **0 files**. The 158 task deletions were each verified as 404.

The first exploratory receipt counted every `segment-complete` event as a final segment. Before the repeated run, provider events gained an explicit `kind=partial-preview|final` marker and the acceptance runner now separates previews from final VAD segments; the earlier receipt stays only in the local benchmark folder and is not used as evidence. The committed repeat aggregate is sanitized: it contains session metrics and receipt hashes, not audio, transcript text, task IDs or machine-local paths. Its SHA-256 is `158463a35fafff1e565821c3c17dd539b43e655a6de52d7b78d0d40a25e21cf6` ([aggregate](asr-development-results/2026-12-15-round-08-qwen-partial-preview-repeat.json)).

**NOT TESTED:** CER/key-information accuracy on this segmented browser run, engine-only or verified warm RTF, CPU comparison, 60-minute soak, reconnect, concurrent users, held-out voices and physical microphone acoustics. The 58 provisional calls add inference work; queue depth stayed bounded at one in this fixture but this is not multi-user capacity evidence. The existing fixed-clip Qwen score is not a substitute for segmented UI accuracy. HearLens `npm test` passed **386/386**; ASR Lab activity/repeat/event suites passed **10/10**; `node --check` and `git diff --check` passed.

Next, test a true incremental or native-streaming route against this same fixture and expanded scored fixtures. The current adapter still waits about **1.49 s** from fixture activity to the first request and another **1.47 s** from that request to visible text at P95; reducing the preview threshold alone cannot remove both delays. Keep the 1.5/2.5 s gates unchanged, retain provisional/final separation, then test disconnect/reconnect, concurrent users and a 60-minute run once a candidate reaches the latency target. Do not treat the preview as verified transcription or change the default provider based on this result.

## Round 9 — transient Edison retention contract and RTX 3060 revalidation (2026-12-15)

The opt-in Edison provider now checks `/health` for `capabilities.transient_transcription.available` before uploading any audio, submits `transient=true`, and requires the `X-Edison-Transient: true` response marker. It fails closed without upload when capability negotiation fails, and rejects a nominally successful response that omits the marker. Edison implements cleanup before returning the transcription, plus startup/stop recovery for transient tasks; the default API mode remains durable for other clients. Audio is temporarily written during inference, so this contract reduces post-response persistence but does not mean zero disk writes or eliminate crash-before-recovery exposure.

- **PASS:** Edison Stage 3 59/59; HearLens ASR Lab scorer self-test 4/4; Edison API benchmark self-test 8/8; HearLens `npm test` 388/388; `node --check` on the provider and E2E runner; privacy scan of all 21 sanitized repeat receipts found no transcript/text values, task-ID fields or 32-hex opaque IDs.
- **PASS, RTX 3060 digital E2E cleanup:** Qwen3-ASR-1.7B-Q8 through CrispASR/Vulkan, 20 Chromium virtual-microphone sessions with one warmup excluded. All 157 repeat-set requests returned the transient marker and each task GET returned 404; zero unexpected persisted tasks, emergency deletes or cloud calls. After the official isolated Edison stop, no test listener, task or input/job/output file remained and GPU memory returned to the 1,047 MiB idle baseline. Peak sampled use was 4,620 MiB.
- **FAIL, first-caption/preview latency proxy:** first caption P50/P95 **2,837.9/2,993.6 ms** and first partial P50/P95 **2,837.9/2,993.5 ms**, above the unchanged **1,500 ms** P95 target. **PASS, final-caption fixture proxy only:** P50/P95 **1,921.0/2,155.7 ms**, below **2,500 ms**. Fixture activity is not physical speech onset or human utterance end.
- **NOT TESTED:** segmented-run CER/key-information accuracy, CPU baseline comparison, cold model-load timing and verified warm RTF, disconnect/reconnect, concurrent sessions, 60-minute soak, held-out licensed human speech, physical microphone acoustics, or MeetingFlow browser/canonical transcript/minutes. CrispASR does not expose the engine load/cache measurements needed to claim these values.

Repeat aggregate SHA-256: `6128c13cdd923de6b41b16fedfb30e4479b213f41fd9e7c773a204c03ff62bc3`. The sanitized local receipt set has 20 sessions plus one aggregate; none of the audio, transcript text or task IDs is committed. The HearLens candidate remains opt-in and PR #178 remains draft because the first-caption gate fails. Next work is to reduce end-to-end preview latency and then add reconnect, concurrency and soak coverage without relaxing the acceptance thresholds.

The first hosted Chromium run after the provider update failed because `tools/test-caption-start-cancel-browser.mjs` still returned an empty Edison health document and an unmarked success response. The provider correctly failed closed before creating an audio processor. The test fixture now advertises transient capability, asserts the submitted `transient=true` field, and marks its successful response. All three Chromium static UI scripts passed locally when run with the workflow's canonical audiogram-module staging step; the corrected test was subsequently confirmed against the existing Playwright 1.56 installation.

## Round 10 — direct large-v3-turbo CPU/CUDA comparison (2026-12-15)

The ASR Lab now auto-registers the existing Python environment's NVIDIA DLL folders and preloads cuDNN 9 using the same procedure as the Edison worker. The first direct CUDA attempt exposed that the DLL folders were not on the loader path; no model downloaded and that CUDA attempt did not begin inference. The corrected runner passed its runtime-DLL test. Direct benchmark receipts now contain host GPU VRAM/utilization samples and metric-only scoring; recognized/reference text is removed before JSON output.

- **PASS:** direct CTranslate2 benchmark self-tests **7/7**; Edison API benchmark self-tests **8/8**. Three final receipts were generated with a clean runner commit `54f786a58830601b6ad402836bf86518d2a499b1` (`runner_dirty=false`). The same existing large-v3-turbo model was used for every mode; model.bin SHA-256 is `e76620f83d5f5b69efd3d87e3dc180c1bd21df9fbebacfd4335e5e1efcc018da`. Existing Python 3.12.16, faster-whisper 1.2.1, CTranslate2 4.6.2 and FFmpeg 9.1 were reused; no download or install occurred.
- **Method:** identical 45.55-second fixed WAV (SHA-256 `cdd7b9d8d1c94d1f254d7c9fe20b598e1e99982fb1bd96e3555c823ca32b77da`), Traditional Taiwan-Mandarin prompt matching the Edison worker, beam 5, VAD enabled, and previous-text conditioning disabled. CPU used CTranslate2 INT8 with 6 threads. Each mode measured model load, first inference, three warm inferences, first yielded segment, CER, key fields and utterance coverage.
- **CPU INT8:** load **2.063 s**, first inference **9.875 s**, warm median **9.956 s**, warm RTF **0.2186**, first yielded segment **5.291 s**, CER **22.87%**, key fields **100%**, utterance coverage **5/9 (55.6%)**. The 205 host samples observed no GPU use above the 1,047 MiB baseline.
- **RTX 3060 FP16:** actual device verified as CUDA; load **1.347 s**, first inference **1.622 s**, warm median **1.257 s**, warm RTF **0.0276**, first yielded segment **1.093 s**, CER **22.34%**, key fields **100%**, coverage **5/9**. Host VRAM sampled peak **3,461/12,288 MiB**, GPU utilization peak **100%**.
- **RTX 3060 INT8-FP16:** actual device verified as CUDA; load **2.193 s**, first inference **1.549 s**, warm median **1.186 s**, warm RTF **0.0260**, first yielded segment **1.055 s**, CER **22.87%**, key fields **100%**, coverage **5/9**. Host VRAM sampled peak **2,469/12,288 MiB**, utilization peak **100%**. This mode used about 992 MiB less host VRAM at its sampled peak than FP16 and had a 5.6% lower warm median on this fixture, but loaded more slowly and scored 0.53 percentage points worse CER. Treat this one-fixture difference as a candidate tradeoff, not a general quality result.
- **Quality gate: FAIL.** All modes exceed the unchanged **15% CER** target and omit **4/9** utterance anchors. Key-field accuracy meets the provisional 95% target. Warm RTF meets `<0.5` for this offline full-file test; it is not streaming RTF or caption latency.
- **PASS, telemetry/privacy:** CPU and both CUDA receipts recorded host-level GPU telemetry; after each process exited the RTX 3060 returned to **1,047 MiB used / 0%**. A scan of the three final JSON receipts found no transcript, normalized text, matched-variant, or task-ID fields. Receipt SHA-256 values: CPU `0b5dd124299c004194226278e57485eff66432e07b476ee5f9d94e920c1d4014`; CUDA FP16 `236fb56cb1e44c0738ea38e0ed5122b3e8c27d06295d550cd9d3162453aa88d1`; CUDA INT8-FP16 `6956b06c0a5d0ca55bc04d70bd69f37a314b17d7b342c422b65cb5e2d6478f0a`.
- **NOT TESTED:** separate Whisper large-v3 weights are absent and were not downloaded; this CTranslate2 CPU benchmark is not the existing Edison CPU API service; held-out licensed speech and human acoustic acceptance remain open. Round 11 records the Faster-Whisper HearLens/Edison browser integration and its single-run latency result. First-yield time here is a full-file backend metric, not speech onset.

The planned isolated Edison API and HearLens browser integration was completed in Round 11. Its single-run first-caption fixture proxy was 6,285.1 ms and failed the unchanged 1.5-second target. Keep the model opt-in and PR #178 draft until first-caption latency and expanded-corpus quality gates pass.
## Round 11 — Faster-Whisper browser integration (2026-12-15)

**PASS, real loopback integration:** clean HearLens runner commit 1d814efe0a5cf150d3a5017057ddbfdbd3a476f9 drove headless Chromium 141 and a loopback-only Edison service at 127.0.0.1:8765, using the existing whisper-large-v3-turbo model with float16. The virtual microphone played 12 seconds from the fixed 45.554-second WAV (SHA-256 cdd7b9d8d1c94d1f254d7c9fe20b598e1e99982fb1bd96e3555c823ca32b77da). Edison returned five successful Faster-Whisper responses for five VAD segments; all five carried the transient confirmation and all five task lookups returned 404. The HearLens review UI held five confirmed timestamped rows and reached idle after stop. The 390 px view had no overflow and the disconnected endpoint failed closed with zero remote requests.

**CUDA evidence:** the isolated Edison code commit was 6a6f7b62d697455dd87a608ca540519e83eaffb5, and its Faster-Whisper worker constructs WhisperModel with device="cuda" and the configured float16 compute type; this path has no automatic CPU retry. Round 10 independently verified CUDA for this same model. During this browser run, host-level telemetry rose from 743 MiB to a sampled peak of 3,157 MiB and 100% utilization (25 samples); after the official stop it returned to 737 MiB / 0%. The transcription response does not expose a per-request device field, so the evidence is the worker's explicit CUDA path plus concurrent host GPU telemetry, with the direct CUDA benchmark as corroboration.

| Measure | Result | Evaluation |
| --- | ---: | --- |
| Fixture activity to first caption | 6,285.1 ms | **FAIL** vs 1,500 ms; one run, not a P95 population |
| Fixture activity to first Edison request | 2,626.0 ms | VAD/chunk admission delay |
| First request to first caption | 3,659.1 ms | Includes the cold request |
| Cold model load, sampled from pipeline timing | 1,812.2 ms | One of five requests |
| Worker inference, five-request P95 | 704.7 ms | Small sample |
| API wall latency, five-request median / P95 | 1,324.1 / 3,654 ms | Small sample; P95 is the maximum here |
| Last fixture activity to final caption | 1,906.3 ms | **PASS** vs 2,500 ms fixture proxy; one run |
| Text-bearing partial previews | 0 | Four previews were skipped |

The latency split points to both the roughly 2.6-second wait before the first request and the cold/model worker path; caption DOM rendering itself took 5.1 ms after the first response. Keep the acceptance thresholds unchanged and investigate incremental audio submission/model warmup before tuning UI rendering. The single run does not establish accuracy: the browser receipt intentionally keeps no caption text, so **CER and key-information accuracy are NOT TESTED**.

**PASS, transient cleanup and teardown:** the sanitized browser receipt contains no exact transcript/text or task-ID fields. After the official Edison stop, listener count was zero, the task database had zero rows, and input/job/output file counts were all zero. The temporary environment junctions were removed only after confirming their targets; the existing base environment and build output were left intact. A metrics-only, sanitized report is committed at [2026-12-15-round-11-whisper-browser-e2e.json](asr-development-results/2026-12-15-round-11-whisper-browser-e2e.json); local source receipt SHA-256 is recorded there.

**NOT TESTED:** held-out or licensed human-speech accuracy, CER/critical-information score, reconnect/recovery, multi-user load, 60-minute soak, physical microphone acoustics, or MeetingFlow browser/canonical transcript/minutes. Audio was temporarily written during inference despite cleanup-before-response.

Next: reduce first-segment admission and cold-start cost, then rerun the same integrated flow with multiple sessions; preserve the 1.5/2.5-second thresholds. Keep PR #178 draft because first-caption latency still fails and the expanded-corpus quality gate remains open.

## Cross-project checkpoint — MeetFlow loopback import API (2026-12-15)

**PASS, API/database assertions only:** the adjacent MeetFlow loopback run created a synthetic HearLens export import with HTTP 201; revision readback returned 200; an incorrect meeting was rejected with 409; replaying the same source returned 200 and reused the original revision. SQLite showed one durable import and zero canonical segments. Source paragraph order and timestamps were retained, with offsets 0 and 2,750 ms; end times, speakers, and source revision were not invented. HearLens has no durable revision field, so the receipt records the revision as null.

**Cleanup status:** the original postflight receipt remains **FAIL** because its immediate port-rebind check failed. A separate later observation found the port bindable with no TCP listener, all five test processes exited, and no test temporary directory left. This later observation supplements but does not overwrite the original receipt.

The runner-only candidate tree from the other window is now local commit 48dab56e446400ef7a9351e720ccb8ca65dfb900, whose tree matches the validated candidate tree a1dec06ba903370f2c324a1855627d97cc036b90. Its checkout has no Git remote, so it has not been pushed or merged; two pre-existing documentation modifications were left untouched. Receipt hashes and the API/DB-only scope are recorded in [2026-12-15-meetflow-import-api.json](asr-development-results/2026-12-15-meetflow-import-api.json).

**NOT TESTED:** browser UI, real audio or ASR, imported canonical transcript, and meeting minutes. This checkpoint is not a full MeetFlow integration acceptance.

## Round 12 — Scored full-fixture Whisper browser E2E (2026-12-15)

**PASS, full virtual-microphone flow and automatic scoring:** the clean HearLens runner commit e9ecc725174ce5ba891f9b3cd83c73bd15b39a92 played the full 45.554-second fixed WAV through headless Chromium 141 to an isolated loopback Edison instance and the existing whisper-large-v3-turbo / Faster-Whisper FP16 worker. Twenty VAD segments returned HTTP 200. The final-only review showed 20 confirmed timestamped caption rows; after stop the UI was idle. The 390 px layout fit without horizontal overflow and the disconnected loopback check failed closed with zero remote requests.

The runner now scores the in-memory confirmed caption rows against the locked benchmark only when the played fixture SHA-256 and full duration match. It retains CER, key-field and utterance-coverage metrics, but removes caption/reference text, normalized text and matched variants before serializing the receipt. The receipt scan found none of those private fields.

| Measure | Result | Evaluation |
| --- | ---: | --- |
| CER | 37 / 188 = **19.68%** | **FAIL** vs 15% |
| Key information | 6 / 6 = **100%** | **PASS** on this fixture |
| Utterance coverage | 5 / 9 = **55.6%** | 4 of 9 anchors missed |
| Fixture activity to first caption | 6,087.3 ms | **FAIL** vs 1,500 ms; one run, not P95 |
| Fixture activity to first request | 2,634.3 ms | Main pre-inference delay |
| First request to first caption | 3,453.0 ms | Includes cold load and inference |
| Cold model load | 1,567.7 ms | One cold request; 19 warm requests followed |
| Warm worker inference | median 313.6 ms / P95 700.9 ms | 20 segment requests in one run |
| Last fixture activity to final caption | 2,394.1 ms | Below 2,500 ms in this run; not P95 |
| API wall latency | median 1,332.5 ms / P95 2,131.4 ms | 20 segment requests |
| Text-bearing partial previews | 0 | 15 preview attempts were skipped |

GPU host telemetry rose from 677 MiB to a sampled peak of 3,092 MiB and 100% utilization (78 samples). After the official Edison stop it returned to 672 MiB / 0%. The worker explicitly constructs WhisperModel with device="cuda" and verifies CUDA plus the selected compute type. The transcription response itself still does not include a per-task device field.

**PASS, transient retention and teardown:** all 20 responses carried the transient confirmation and each task lookup returned 404; there were zero unexpected tasks or emergency deletes. After stop, listener count, database task rows, and input/job/output file counts were all zero. The browser receipt contains no recognized transcript text or task IDs. A metrics-only receipt is committed at [2026-12-15-round-12-whisper-browser-score.json](asr-development-results/2026-12-15-round-12-whisper-browser-score.json); its local source receipt SHA-256 is recorded there.

The integrated CER (19.68%) is lower than the direct full-file Round 10 score, while key-field accuracy remains perfect on this fixture; coverage is still only 5/9. This is a single undocumented-origin fixture, not held-out human-speech evidence. The first-caption failure is mainly before the first request (2.63 seconds) plus the cold first request; DOM rendering after response was only 4.6 ms. Whisper is not in the current partial-preview model set, so this path shows final chunks and produces no text-bearing partial preview.

**NOT TESTED:** held-out licensed corpus accuracy, physical microphone acoustics, reconnect/recovery, concurrent users, 60-minute operation, or MeetingFlow browser/canonical transcript/minutes. Audio is temporarily written during inference despite cleanup-before-response.

Next: use the now-scored runner for a controlled VAD/chunk and warm-up A/B; retain the 1.5/2.5-second thresholds and do not merge PR #178 while first-caption latency and CER remain above target.

## Round 13 — official Qwen3-ASR original-precision product split (2026-12-16)

**PASS, MeetingFlow 1.7B batch:** the existing MeetingFlow worker now has an opt-in Edison adapter using the official Qwen3-ASR-1.7B original-precision checkpoint, vLLM, and the existing transient transcription contract. On the fixed 45.554-second fixture, CER was 1.596% (3 edits / 188 reference characters), key fields 6/6, utterance anchors 8/9, and model inference RTF 0.3234. End-to-end wall time was 216.14 seconds including cold load/switch. The response carried the transient confirmation; no new task rows or input/output files remained.

**PASS WITH LIMIT, HearLens 0.6B stream:** reused the existing ASR Lab scorer, Chromium virtual-microphone runner, and Edison loopback service. The opt-in edison-qwen3-stream provider keeps the existing Gemini default unchanged. The official 0.6B original-precision vLLM model returns stateful partial/final captions in Traditional Chinese. On the same 45.554-second fixture, CER was 4.787% (9/188), key fields 5/6, utterance anchors 5/9, first partial 4,281.9 ms, final 190.1 ms after last fixture activity, and RTF 1.0001. The fixture is a digital browser input, not a physical microphone.

| Five-minute stream measure | Result |
| --- | ---: |
| Fixture playback / PCM processed | 300.000 s / 298.428 s |
| RTF | 1.0068 |
| Partial / final events | 144 / 1 |
| Max Edison queue / active | 0 / 1 |
| Sampled VRAM peak / after ready | 5,389 / 5,377 MiB |
| UI after stop | idle; pending 0 |

The five-minute run had no observed stream error or queued backlog, but RTF remained 0.68% above real time. Its final came 26,958 ms after the fixture activity ended because the fixture has an approximately 27-second quiet tail; this is not human endpoint latency. The repeated fixture was not scored for CER.

**Model choice:** the 1.7B live-stream trial reached about 1.003 RTF and accumulated backlog over a long run, so the live path moved to the allowed 0.6B fallback while retaining original checkpoint precision. MeetingFlow remains on 1.7B for batch accuracy. At 0.6B max_model_len 8,192, vLLM could not admit the needed KV cache; lowering that model’s context ceiling to 6,144 resolved admission without quantization. The existing Qwen runtime was reused.

The 0.6B browser run sampled 7,231 MiB peak during load and 5,377 MiB used / 6,737 MiB free after ready. A separate 1.7B live sample peaked at 9,648 MiB used during load and settled at 7,816 MiB / 4,298 MiB free; run that model only while the RTX is otherwise idle. After the final acceptance runner stopped, GPU returned to 594 MiB / 0% and its WSL Qwen worker was gone.

**PASS, privacy checks:** the disconnected Edison path failed closed with zero cloud requests. The stream created no Edison task row or audio file. MeetingFlow transient cleanup left no request-owned task row or data file. Transient mode writes managed temporary input during inference and removes it before response; it is not a zero-write guarantee.

**NOT TESTED:** physical microphone acoustics, a real meeting, held-out licensed Mandarin, human endpoint latency, concurrent GPU contention, and long-duration human speech quality. The fixture’s 4.787% CER is one fixed regression score and does not establish general accuracy. Detailed sanitized receipts and limitations are in the locally retained acceptance receipt.

The Qwen provider remains opt-in. Physical microphone and held-out speech acceptance remain open.