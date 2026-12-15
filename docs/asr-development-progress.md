# HearLens × Edison ASR autonomous development progress

Updated: 2026-12-15 18:03 (Asia/Taipei; handoff, development paused)
Active HearLens branch: codex/asr-live-partials-20261215
PR #178 product branch head at handoff: 8e35b52b0a55dd8fa03a6c4fd39dd78c30f3c46b
Edison test source: local-only branch codex/edison-asr-transient-20261215 at 6a6f7b62d697455dd87a608ca540519e83eaffb5

## Branch and merge status

- PASS — GitHub main and local origin/main are synchronized at 1557567898ced1fae267cb15923d2bb4ab223b14 (PR #179 squash merge).
- PASS — HearLens PR #156 is merged at a53ebe0e00db47455b4bbf6f30a7ca7d194c5326.
- PASS — ASR Lab PR #172 is merged at 4899e7f8e9aba54e6de23f497bad9a7de2871ce4.
- FAIL / DIRTY — PR #178 remains Draft at 8e35b52b0a55dd8fa03a6c4fd39dd78c30f3c46b. CER, key-information accuracy, first-caption latency, and text-bearing partial-preview gates fail; GitHub reports mergeability dirty after main advanced. Do not merge or rewrite its branch during this handoff.
- BLOCKED — PR #150 remains a separate Draft for Taigi CPU ASR; the pinned model has not been installed or validated. It is not part of the Edison GPU path.
- BLOCKED — Edison test source remains local-only under project policy; do not push or merge that Edison branch.
- PASS — The Edison main worktree and formal service were left unchanged. No other worktree was overwritten.
- PASS (limited scope) — MeetFlow synthetic loopback import API/database assertions passed; the initial cleanup receipt remains FAIL and a later observation is supplemental PASS. UI, real audio/ASR, canonical transcript, and minutes are NOT TESTED. The runner fix remains a candidate tree/patch only; no MeetFlow commit was created because Git author identity was unavailable. The existing MeetFlow worktree with unrelated local changes was left untouched.

PR #178 product head 8e35b52 exact-head workflows: PASS 4/4 (CI, ASR Lab offline contract, Web UI Chromium E2E, Android AAudio callback research); product acceptance still FAIL. PR #179 tools-only head ad228486 exact-head workflows: PASS 3/3 after one Android workflow rerun.

## Round status

| Round | Status | Evidence |
| --- | --- | --- |
| 1. GPU and environment | PASS | Round 16 Faster-Whisper CUDA was verified on RTX 3060; matched Turbo FP16 peak 3,087 MiB. Round 15 also exercised the real Edison GPU worker. |
| 2. Accuracy and model comparison | FAIL | Matched Round 16 Turbo FP16 CER 22.34%, key fields 6/6, utterance coverage 5/9. CER target remains unmet; current Edison CPU API route is NOT TESTED. |
| 3. Native streaming model evaluation | FAIL | Existing Nemotron CUDA C API run: compute RTF P95 0.237 and first partial P95 537 ms, but CER 40.43%, key fields 3/6, coverage 0/9; fallback counter is NOT INSTRUMENTED. |
| 4. Expanded independent corpus | BLOCKED / NOT TESTED | Offline runner and CI self-tests are added. Edison authorized Common Voice 28.0 use subject to no speaker identification; acquisition remains BLOCKED at authenticated Data Collective access/terms because Chrome computer-use approval was denied. No credential or archive was accessed; no corpus inference occurred. The fixed fixture still has undocumented provenance. |
| 5. Real-time optimization | FAIL | 2.0s completed without backlog and warm RTF measured 0.1741, but first caption was 5.52s and CER was 40.43%; no text-bearing partial preview was emitted. Keep product default at 2.5s. |
| 6. Edison service integration | PASS | Round 15 used the isolated real service; 23/23 transient calls were deleted and returned 404 on lookup. Multi-user and 60-minute behavior remain untested. |
| 7. HearLens browser E2E | PASS | Round 15 full-fixture Chromium virtual-microphone flow, stop-to-idle, 390px caption layout, and disconnected-endpoint fail-closed checks passed. Reconnect and long-run tests remain untested. |
| 8. Translation, enhancement, and audio analysis | NOT TESTED | Deferred until core accuracy and latency stabilize. |

## Round 13 — full WAV chunk-size ABBA on RTX 3060

**Overall acceptance: FAIL.** Browser/API execution, CUDA path, transient cleanup, and postflight cleanup passed. Quality and latency thresholds remain unmet.

- Fixed fixture: zh-tw-regression-v2, 45.553958 s, SHA-256 cdd7b9d8d1c94d1f254d7c9fe20b598e1e99982fb1bd96e3555c823ca32b77da; recording provenance is undocumented.
- Environment: RTX 3060 12,288 MiB, driver 610.88, CTranslate2 4.6.2, Faster-Whisper 1.2.1, explicit CUDA / FP16. Chromium 158.0.8127.108.
- Sequence: 12 s unscored 2.5 s warmup; then full-fixture ABBA (2.5, 1.0, 1.0, 2.5). Two observations per setting are exploratory, not a P95 population.
- 2.5 s: mean CER 25.80%, key fields 83.33%, utterance coverage 61.11%; mean first-caption proxy 4,154.0 ms and final-caption proxy 2,638.5 ms.
- 1.0 s: mean CER 60.11%, key fields 41.67%, utterance coverage 11.11%; mean first-caption proxy 2,665.1 ms and final-caption proxy 12,616.9 ms. Mean per-run worker-inference P95 was 565.4 ms; client pending-segment maximum was 9.
- The 1.0 s setting shortened the first-caption proxy by 1,488.9 ms but still missed the 1,500 ms target in both runs. It increased CER by 34.31 percentage points and final-caption proxy by 9,978.4 ms versus 2.5 s. Do not adopt it.
- All four full runs used warmed model state, completed 20/43/42/20 requests, and confirmed transient cleanup / 404 task lookup for every request. Zero persisted tasks, emergency deletes, or cloud requests.
- Sampled absolute GPU peak across full runs: 3,172/12,288 MiB; utilization reached 100%. After official shutdown GPU returned to 672 MiB / 0%.
- Postflight: zero listeners on test ports, service processes, task rows, input/job/output files, and log bytes. The dedicated test DataRoot and original sanitized receipts remain as evidence outside Git.
- Reports record per-run request and worker-inference timing, but this harness does not produce an exact audio-duration-normalized RTF. RTF <0.5 is NOT TESTED.
- No raw transcript, reference text, task ID, private audio, credential, or local DataRoot path is stored in the compact repository receipt. Audio is temporarily written during inference and cleaned before response; this is not zero-disk-write processing.

Receipt: [Round 13 compact sanitized metrics](asr-development-results/2026-12-15-round-13-whisper-chunk-abba.json). Original sanitized per-run reports remain on the host outside Git; their hashes are included in the compact receipt.

## Round 14 — full WAV chunk-size ABBA on RTX 3060

**Overall acceptance: FAIL.** All browser/API and transient-cleanup checks passed; accuracy and first-caption targets still fail.

- Same 45.553958 s fixed WAV and warmed large-v3-turbo FP16 CUDA worker. ABBA order: 1.5 s, 2.0 s, 2.0 s, 1.5 s; two scored runs per setting.
- 1.5 s: mean CER 60.64%, key fields 66.67%, utterance coverage 22.22%; mean first-caption proxy 3,150.9 ms and final-caption proxy 1,479.2 ms.
- 2.0 s: mean CER 39.36%, key fields 75.00%, utterance coverage 55.56%; mean first-caption proxy 3,652.1 ms and final-caption proxy 2,296.9 ms.
- 2.0 s improved mean CER by 21.28 percentage points, key fields by 8.33 points, and utterance coverage by 33.34 points versus 1.5 s. Its mean first-caption proxy was 501.2 ms slower.
- All four first-caption proxies remained above 1,500 ms. The 1.5 s final-caption samples were 1,369.8 / 1,588.7 ms; 2.0 s samples were 1,477.1 / 3,116.6 ms. Two samples per setting do not establish P95. No text-bearing partial preview was emitted.
- Requests 29/23/23/30 all returned successfully; every transient request was verified deleted, with zero persisted tasks, emergency deletes, or cloud requests. Client pending-segment maximum was 1 in each run.
- Absolute sampled GPU peak was 3,172/12,288 MiB, with 100% utilization observed. Official shutdown found no listeners, task rows, input/job/output files, or runtime control. GPU returned to 672 MiB / 0%. The 1,852-byte service log had zero matches for the credential/transcript/task-ID scan.
- This runner revision did not aggregate per-request decoded audio duration with worker inference time; exact warm RTF remains NOT TESTED.

Receipt: [Round 14 compact sanitized metrics](asr-development-results/2026-12-15-round-14-whisper-chunk-mid-abba.json). Original per-run sanitized reports remain outside Git and their hashes are recorded in the compact receipt.
## Round 15 — live worker RTF instrumentation and full-fixture RTX 3060 E2E

**Overall acceptance: FAIL.** Real CUDA execution, benchmark instrumentation, browser/API flow, and transient cleanup passed. Quality and first-caption latency gates still fail.

- Implemented summarizeWarmWorkerRtf and wired it into the live acceptance receipt. Aggregate RTF is total worker inference time divided by total decoded request audio duration for successful model-cache-hit requests only. Cold load is excluded; repeated/overlapping request audio counts once per API request. Missing warm timing withholds the aggregate. Added three unit tests.
- Full fixed WAV (45.553958 s, SHA-256 cdd7b9d8d1c94d1f254d7c9fe20b598e1e99982fb1bd96e3555c823ca32b77da), headless Chromium virtual microphone, isolated Edison loopback, Faster-Whisper large-v3-turbo FP16 CUDA, 2.0 s max segment; 23/23 requests succeeded.
- Warm worker RTF 0.1741 PASS over 22 warm requests (46.524 summed request-audio seconds, 8,100.4 ms worker inference); per-request nearest-rank P50 0.1492, P95 0.2475, max 0.2600. One fixture run only; overlapping request audio is counted per request. Cold model load was 1,620.7 ms.
- CER 40.43% (76/188 edits), key information 83.33% (5/6), utterance coverage 44.44% (4/9): all accuracy acceptance goals FAIL. First-caption fixture proxy 5,518.8 ms FAIL; last-activity-to-final proxy 1,434.2 ms in one run, not a P95 population. No text-bearing partial previews were emitted.
- CUDA did not fall back: the worker explicitly constructs Faster-Whisper with device=cuda, verifies CTranslate2 device availability and the loaded device/precision, and raises on mismatch. 78 GPU samples showed 3,170 MiB peak / 12,288 MiB and utilization P95/max 100%. GPU returned to 672 MiB / 0% after official shutdown.
- 23 transient requests were confirmed deleted; all 23 task lookups returned 404. Postflight: zero persisted tasks, input/job/output files, listeners, runtime control, or log bytes; no cloud requests. Temporary fixture writes occurred during inference and were removed before response.
- Local npm test: 396/396 PASS; focused RTF tests 3/3 PASS. The 18854dd GitHub workflow runs were 4/4 successful; the later 5230681 exact-head workflows were also 4/4 successful.
- Sanitized compact metrics: [Round 15](asr-development-results/2026-12-15-round-15-live-worker-rtf.json). The report contains numeric scores and timing only, no captions, reference text, task IDs, or local paths; the full sanitized browser receipt remains outside Git.

Keep PR #178 Draft. Do not promote the 2.0 s test override or merge while quality and first-caption latency gates fail.

## Round 3 — Nemotron native streaming result

**Runtime execution: PASS; ASR acceptance: FAIL.** This records the existing pinned CUDA C API run; the same configuration was not repeated.

- Candidate: NVIDIA Nemotron 3.5 ASR Streaming 0.6B, revision 1c8deaecc64b91f034d73e08dd8b64625eb3395d, Q8 GGUF, 741,548,352 bytes, SHA-256 A5C435F294EEA8F88CE68DD27B8C3BFEA7F777CB2FBBA04FCD30EAA555F429AE. The model card lists OpenMDW-1.1 terms.
- Runtime: NeMo-Speech.cpp 0.3.1, RTX 3060 12,288 MiB, explicitly requested cuda:0; model GPU allocation PASS. The C API does not expose a CPU-fallback counter, so silent fallback count is NOT INSTRUMENTED.
- Same fixed 45.554 s fixture, 100 ms PCM input chunks, 0.16 s model chunks, RNNT right context 1, real-time paced. Model load 0.1718 s; audio decode 0.0361 s.
- Warm compute RTF P95 0.23699 PASS; first-partial P95 0.537 s PASS; final-after-last-active P95 0.1634 s PASS. Paced wall RTF P95 was 1.0024, just over real-time.
- CER 40.43% (76/188 edits), key information 50% (3/6), utterance coverage 0/9: quality FAIL. Independent held-out corpus NOT TESTED. The run’s durable report says transcript text was not persisted.
- GPU sampling: 900 samples, average utilization 26.7%, maximum 88%, absolute VRAM peak 2,341 / 12,288 MiB.

Receipt: [Round 3 compact sanitized result](asr-development-results/2026-12-15-round-03-nemotron-streaming.json). NVIDIA lists the model under OpenMDW-1.1; these results are local measurements, not vendor claims.

## Round 16 — matched full-file model matrix on RTX 3060

**CUDA execution: PASS; quality acceptance: FAIL.** These are offline full-file runs on one fixed fixture, not live-caption or held-out speech results.

- Fixture: zh-tw-regression-v2, 45.553958 s, SHA-256 cdd7b9d8d1c94d1f254d7c9fe20b598e1e99982fb1bd96e3555c823ca32b77da; origin undocumented. Each mode ran once cold/first and three warm repetitions with the same benchmark runner, beam size 5, language zh, VAD enabled, previous-text conditioning disabled, and Edison’s fixed Taiwan-Traditional-Chinese prompt.
- Environment: Faster-Whisper 1.2.1, CTranslate2 4.6.2, FFmpeg 9.1, RTX 3060 12,288 MiB, driver 610.88. The runner checked CTranslate2 CUDA availability and actual_device=cuda; GPU telemetry observed real allocation. All matched reports used clean runner commit 5230681.
- Models: local Turbo artifact SHA-256 e76620f83d5f5b69efd3d87e3dc180c1bd21df9fbebacfd4335e5e1efcc018da; Systran large-v3 pinned to revision edaa852ec7e145841d8ffdb056a99866b5f0a478, MIT, 3,087,284,237 bytes, verified SHA-256 69f74147e3334731bc3a76048724833325d2ec74642fb52620eda87352e3d4f1.
- Warm RTF column is the maximum of only three warm samples (nearest-rank P95 at this tiny sample count); do not treat it as a stable population P95. “First segment yield” is from a full-file offline decode and is not first-caption streaming latency.

| Model / device | Load s | First inference s | First full-file segment yield s | Warm RTF max (n=3) | CER | Key info | Utterance coverage | Sampled absolute VRAM peak |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Turbo CPU INT8, 6 threads | 2.168 | 10.177 | 5.456 | 0.2238 | 22.87% | 6/6 | 5/9 | 672 MiB |
| Turbo CUDA FP16 | 1.344 | 1.628 | 1.098 | 0.0276 | 22.34% | 6/6 | 5/9 | 3,087 MiB |
| Turbo CUDA INT8-FP16 | 2.212 | 1.609 | 1.113 | 0.0261 | 22.87% | 6/6 | 5/9 | 2,095 MiB |
| large-v3 CUDA FP16 | 2.485 | 4.038 | 2.503 | 0.0832 | 23.40% | 6/6 | 5/9 | 4,911 MiB |
| large-v3 CUDA INT8-FP16 | 4.024 | 4.047 | 2.537 | 0.0806 | 23.40% | 6/6 | 5/9 | 2,959 MiB |

- On this fixture, Turbo FP16 is the best measured balance: CER 22.34%, key fields 6/6, and about 8.1× lower warm RTF than the matched six-thread Turbo CPU INT8 run. Turbo INT8-FP16 saves about 1 GiB of sampled VRAM and is slightly faster, with CER 0.53 percentage points higher. Large-v3 did not improve accuracy and was about 3× slower than Turbo under the matched decode settings.
- The exact Edison decoder settings matter. An earlier direct Turbo run with previous-text conditioning enabled and no prompt measured CER 38.30%; VAD alone did not change it. Matching the worker’s VAD, condition_on_previous_text=false, and prompt returned CER 22.34% and 5/9 coverage, matching the earlier Edison API fixture score. The nonmatching run is excluded from model selection.
- The first benchmark invocation stopped before inference because FFmpeg was not on PATH. Passing the already-installed FFmpeg 9.1 executable fixed the harness; no runtime or model package was installed.
- All model modes meet full-file compute RTF <0.5. CER still fails the <=15% target. Current Edison CPU API route, first-caption/final-caption P95, 60-minute soak, and independent licensed held-out corpus remain NOT TESTED. Do not merge PR #178 or change the product default based on this single fixture.
- Compact receipt contains only numeric summaries, model hashes, and decode settings. Transcript text and host-local paths are excluded; raw benchmark JSON remains outside Git.

Receipt: [Round 16 compact model matrix](asr-development-results/2026-12-15-round-16-model-matrix.json). The pinned [Systran model card](https://huggingface.co/Systran/faster-whisper-large-v3/tree/edaa852ec7e145841d8ffdb056a99866b5f0a478) identifies the CTranslate2 format, multilingual support, and MIT license.

## Round 17 — beam-size A/B on RTX 3060

**CUDA execution: PASS; quality acceptance: FAIL.** All settings scored identically on one offline full-file fixture; this is not a streaming acceptance.

- Same 45.553958 s fixture, Faster-Whisper large-v3-turbo FP16, verified device=cuda, VAD enabled, fixed Taiwan-Chinese prompt, and condition_on_previous_text=false. Only beam_size changed. Each mode used one first inference and three warm repetitions; the beam 5 row is the Round 16 baseline.
- CER was 22.34% (42/188), key information 6/6, and utterance coverage 5/9 for beam 1, 5, and 10. The CER target remains **FAIL**.
- Maximum warm RTF over three samples: beam 1 **0.022467**, beam 5 **0.027575**, beam 10 **0.050557**. Beam 1 was 18.5% lower than beam 5; beam 10 was 83.3% higher without a score improvement.
- Load / first inference / first full-file segment yield: beam 1 **1.370 / 1.427 / 0.988 s**, beam 5 **1.344 / 1.628 / 1.098 s**, beam 10 **1.383 / 2.623 / 1.669 s**. The segment-yield value is from offline full-file inference, not live-caption latency.
- RTX 3060: 672 MiB used at admission, 3,087 MiB sampled absolute peak, 12,288 MiB total. The runner commit was 55b6820; it was clean and verified CUDA.
- Raw reports remain outside Git and are anchored by hashes in the compact [Round 17 receipt](asr-development-results/2026-12-15-round-17-beam-ab.json). The receipt contains only model/fixture hashes and aggregate metrics.

The one-fixture result did not establish general accuracy or live caption latency. Round 18 exercised beam 1 through the real loopback/browser path; see the next section. Keep the product default unchanged and PR #178 Draft because quality and first-caption latency still fail.

## Round 18 — live beam-1 browser / Edison E2E

**Browser/API/GPU plumbing: PASS; ASR acceptance: FAIL.** This run used a real Chromium browser, a virtual microphone, the isolated loopback Edison API, and the CUDA worker. The fixed fixture's origin is undocumented; this is not human-speech validation.

- A first launch was **BLOCKED** before service startup because the fresh DataRoot lacked the logs directory. No process or request was created. I initialized the empty directories listed by Edison setup without running its dependency installer, then retried once.
- HearLens commit c956ba2; Edison source commit 6a6f7b6. For this test only, a one-line patch changed the isolated worker beam size from 5 to 1; patch SHA-256 is in the receipt. The official service stop ran, the patch was reversed, and the Edison worktree returned clean.
- Playwright 1.56.0 with Edge Chromium 159.0.4402.55 played 46 seconds through a virtual microphone with a 2.0-second test segment setting. The worker required CUDA/FP16 and checks the actual loaded device and compute type; CTranslate2 saw one CUDA device.
- **23/23** requests returned, all 23 final captions had timestamps, and 23 transient task IDs returned 404 after cleanup. No task rows or input/job/output files remained. No cloud requests. The disconnected endpoint failed closed. The 390 px mobile caption fit without horizontal overflow.
- Quality: CER **39.89%** (75/188), key information **5/6**, utterance coverage **4/9** — quality targets **FAIL**. The live partial-preview path emitted **zero** text-bearing previews; 19 previews were skipped.
- Latency: first request began **2,121 ms** after fixture activity; first caption appeared at **5,552 ms** (single-run fixture proxy, **FAIL** vs 1,500 ms). Final caption followed the last fixture activity by **1,888 ms** in one run; this is below 2,500 ms but does **not** establish P95.
- Runtime: one cold model load, 22 warm requests; cold model load max **1,588 ms**; warm aggregate RTF **0.20** (PASS on this fixture), per-request warm RTF P95 **0.584**. Edison API request latency P95 **2,720 ms**. Sampled VRAM peak **3,171 / 12,288 MiB**; after official shutdown it returned to **665 MiB / 0%**.
- The compact [Round 18 receipt](asr-development-results/2026-12-15-round-18-live-beam1.json) contains numeric evidence only. The full report remains outside Git and is anchored by its SHA-256 there.

PR #178 remains Draft. Do not merge or change the product default: CER, key-information accuracy, first-caption latency, and text-bearing partial previews still fail. Next, investigate why first audio is submitted 2.1 seconds after fixture activity and why partial previews are skipped, then validate quality on a licensed held-out set before tuning further.

## Acceptance gates

| Gate | Status | Current evidence |
| --- | --- | --- |
| Taiwan Mandarin CER <=15% | FAIL | Round 18 live beam-1 fixture score is 39.89% (75/188); Round 16 full-file Turbo FP16 was 22.34%. Both are one undocumented-origin fixture. |
| Key-information accuracy >=95% | FAIL (live) | Round 18 live beam-1 was 83.33% (5/6); matched Round 16 full-file models were 100% (6/6). Keep the protocol distinction; one fixture only. |
| First-caption latency P95 <=1.5 s | FAIL | Round 18 single-run fixture proxy 5.552 s; first request began at 2.121 s. No P95 population or physical speech-onset measure. |
| Final-caption latency P95 <=2.5 s | FAIL (P95 not established) | Round 18 one-run proxy was 1.888 s; prior 2.0s runs ranged 1.477–3.117 s. Samples are too few to establish P95. |
| Warm GPU RTF <0.5 | PASS (single fixture) | Round 18 live warm aggregate 0.20 over 22 requests; per-request warm RTF P95 was 0.584. Round 16 offline Turbo FP16 warm max was 0.0276. No 60-minute evidence. |
| 60-minute continuous run | NOT TESTED | No soak test. |
| CUDA silently falling back to CPU | PASS (Faster-Whisper) | Round 15 worker and Round 16 benchmark explicitly verify the loaded CUDA device; Nemotron C API fallback counter is NOT INSTRUMENTED. |
| Private audio not retained after test | PASS | Isolated DataRoot postflight found zero task rows and input/job/output files. Temporary writes during inference occurred. |
| Automated browser E2E | PASS (flow) | Round 18 had 23/23 live requests, 23/23 transient deletions, mobile layout and fail-closed PASS; zero text-bearing partial previews remains a feature failure. |
| Original regression checks | PASS at 5230681 | npm test 396/396 and 4/4 exact-head workflows passed at 5230681. The upcoming evidence-only commit still needs its own GitHub checks. |

## Failures and next actions

- 1.0s chunks overload the client cadence: 42–43 API requests and up to 9 pending client segments; 1.5s/2.0s stayed at one pending segment but their CER remained 39–61%.
- Exact warm worker RTF is now measured and covered by unit tests; the single full-fixture run passes RTF <0.5. Accuracy and first-caption latency remain FAIL.
- Next: test the current Edison CPU API route separately; Round 16 CPU numbers are direct offline inference, not the service API. Keep the selected GPU model opt-in while the fixed-fixture CER and live first-caption gates fail.
- Build licensed development and held-out speech sets, report synthetic and human sources separately, then retest the model/decoder matrix before tuning against the holdout.
- Nemotron’s native streaming runtime is real and fast enough on compute RTF, but its fixed-fixture quality fails; investigate Mandarin locale/prompt handling and its uninstrumented fallback state before another model run.
- Continue reconnect, concurrency/backpressure, 60-minute soak, and full browser integration checks. Keep the independent HearLens MeetingFlow import UI/audio/ASR checks NOT TESTED.
- No paid API, service deployment, public port, formal service change, or assistive audio-path change occurred. Edison intervention required: none.


## Round 19 — independent corpus evaluation tooling

**Tooling: PASS; corpus acquisition: BLOCKED by browser access; corpus inference: NOT TESTED.**

- Confirmed the official Mozilla Common Voice Scripted Speech 28.0 Chinese (Taiwan) release is CC0-1.0, 2.96 GB compressed, and intended for ASR. It is read speech, not natural conversation; official metadata reports sparse 60+ age representation.
- Edison authorized download for ASR evaluation subject to no speaker identification. We will also obey the published no-re-host/re-share and no-voice-cloning restrictions. The official API requires an authenticated Data Collective account and prior website terms acceptance. Computer-use review denied launching Google Chrome, so acquisition is BLOCKED at the account/terms step. No API credential was accessed or created; no archive, extraction, or corpus inference occurred.
- Added tools/asr-lab/benchmark_corpus.py. It reads the dataset in place, verifies train/dev/test speaker separation in memory, supports deterministic speaker-balanced dev/test samples, disables model downloads, checks actual CUDA device and precision, and writes aggregate-only CER/latency/RTF/GPU receipts without sample text, clip paths, or speaker IDs. A full test split is the only mode that can mark the 15% read-speech CER gate; dev and sampled test runs remain NOT EVALUATED.
- Added 7 offline corpus self-tests and wired them into ASR Lab CI. Original combined PR branch validation: Python self-tests 26/26, focused Node 8/8, full HearLens 396/396 PASS. Isolated tools-only candidate validation: Python self-tests 24/24, full HearLens 391/391, py_compile PASS. Prompt/hotword content is now represented only by SHA-256 and character count; self-tests verify raw prompt content is absent. PR #179 exact-head GitHub workflows: PASS 3/3 (CI, ASR Lab offline contract, Android AAudio callback research; Android passed after one retry).
- The isolated codex/asr-lab-tools-20261215 branch contains 14 benchmark/test/evidence commits cherry-picked from the active ASR work, excluding the two product behavior commits and their transient-contract fixture update, plus a privacy hardening commit. Implementation includes the ASR Lab workflow, CPU/CUDA benchmarkers, GPU telemetry, browser scorer, and independent corpus runner; sanitized receipts remain under docs/asr-development-results/. No other checkout or worktree was changed.
- New CPU/GPU CER, latency, RTF, and VRAM: NOT TESTED because no corpus inference was run.

On resume, resolve the approved Data Collective access/terms path, then run a speaker-balanced dev sample on the existing Turbo FP16 CUDA environment and matched CPU/API baselines. Freeze settings before scoring the complete test split. Keep Common Voice read-speech metrics separate from spontaneous/older-adult and synthetic speech. No Edison service deployment or formal-service change is needed.


## Branch reconciliation and handoff — 2026-12-15

- PASS — HearLens main is clean at 1557567 and matches origin/main. PR #179 (codex/asr-lab-tools-20261215, head ad228486) was squash-merged as 1557567898ced1fae267cb15923d2bb4ab223b14. Its CI, ASR Lab offline contract, and Android AAudio callback workflows all passed; Android passed after one retry following Maven Central HTTP 429 responses.
- PASS — Local verification on the PR #179 candidate: HearLens tests 391/391, Python self-tests 24/24, py_compile, and diff checks passed. Common Voice inference remains NOT TESTED.
- FAIL / DIRTY — PR #178 remains Draft at 8e35b52b0a55dd8fa03a6c4fd39dd78c30f3c46b; product acceptance fails and GitHub reports mergeability dirty after main advanced. Its worktree was left untouched. PR #150 remains Draft; Breeze weights and inference are NOT TESTED.
- PASS — The tools-only ASR Lab changes are now on main. Product changes remain in the existing PR #178 worktree. No branch or worktree was deleted, rewritten, or overwritten.
- PASS — Edison AI Service is clean on codex/edison-local-asr-tts at HEAD 6af5d5aeb21abd96e5fb49a089389dee082b748c; no service files were changed.
- HOST snapshot at 18:02:50 +08:00: RTX 3060 had 647/12,288 MiB in use and 8% utilization; nvidia-smi listed Windows desktop/browser processes. No listeners were present on known local AI ports 8765, 8766, 8095, or 8188. No service/model lifecycle operation was performed.
- PASS — An existing Edison synthetic Mandarin WAV was checked by metadata only: 20.598458 seconds, 908,438 bytes, SHA-256 747f0e39930c04774d770a05b0d466d9b5a55491c1a6e6a32e72639962b3f3b0. No inference was run on it during this handoff.
- BLOCKED / NOT TESTED — Dataset use is authorized subject to no speaker identification, re-hosting/sharing, or voice cloning. Mozilla Common Voice 28.0 acquisition needs authenticated Data Collective access and website terms; Chrome computer-use approval was denied. No credential or archive was accessed, and no data were downloaded or extracted.
- PAUSED — No new test, GPU run, service start, deployment, or merge was performed for this handoff. Existing branches and worktrees were preserved. The hourly heartbeat pause was requested, but ID 2576746f-1f97-4b67-aafb-f9731cfcd74d is inaccessible in the current automation context; the automation reviewer rejected updating an unverified ID. Do not retry through another route.

Next planning focus: identify an approved Common Voice access path, then complete an independent dev-set evaluation before product acceptance or default changes.
