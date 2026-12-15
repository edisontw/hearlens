# HearLens × Edison ASR autonomous development progress

Updated: 2026-12-15 (Asia/Taipei)
Active HearLens branch: codex/asr-live-partials-20261215
Current branch head before this evidence update: 09fb1e2e58e496f01c5beaa213ca0eeae06f51b4
Edison test source: local-only branch codex/edison-asr-transient-20261215 at 6a6f7b62d697455dd87a608ca540519e83eaffb5

## Branch and merge status

- PASS — GitHub main is 0dea44221af33da667b71802849b17168426b585 and matches the local origin/main ref.
- PASS — HearLens PR #156 is merged at a53ebe0e00db47455b4bbf6f30a7ca7d194c5326.
- PASS — ASR Lab PR #172 is merged at 4899e7f8e9aba54e6de23f497bad9a7de2871ce4.
- FAIL — PR #178 remains Draft because CER, key-information accuracy, and first-caption latency gates fail. Do not merge it until acceptance gates and regression requirements pass.
- BLOCKED — PR #150 remains a separate Draft for Taigi CPU ASR; the pinned model has not been installed or validated. It is not part of the Edison GPU path.
- BLOCKED — Edison test source remains local-only under project policy; do not push or merge that Edison branch.
- PASS — The Edison main worktree and formal service were left unchanged. No other worktree was overwritten.

Current exact-head checks at HearLens commit 09fb1e2: 8/8 GitHub check runs completed successfully. The Round 14 evidence commit will trigger a new exact-head run.

## Round status

| Round | Status | Evidence |
| --- | --- | --- |
| 1. GPU and environment | PASS | Real RTX 3060 inference through Edison; CTranslate2 4.6.2 reports one CUDA device; worker requires device=cuda and validates the loaded model device and compute type. |
| 2. Accuracy and model comparison | FAIL | This fixture remains above the 15% CER and 95% key-information targets. Round 13 compares two chunk sizes; other models and the Edison CPU API route are not compared in this browser run. |
| 3. Native streaming model evaluation | NOT TESTED | Nemotron, Cache-aware FastConformer, and other streaming models have not been validated here. |
| 4. Expanded independent corpus | NOT TESTED | No independent licensed human-speech development/test split was run. Fixture recording provenance is undocumented. |
| 5. Real-time optimization | FAIL | 1.0s creates a large client backlog; 1.5s/2.0s remove that backlog but still fail accuracy and first-caption targets. No text-bearing partial preview was emitted. Keep product default at 2.5s. |
| 6. Edison service integration | PASS | Four full-fixture browser runs used the isolated real service; all ASR calls succeeded and transient cleanup was confirmed. Multi-user and 60-minute behavior remain untested. |
| 7. HearLens browser E2E | PASS | Headless Chromium virtual-microphone E2E, stop-to-idle, 390px caption layout, and disconnected-endpoint fail-closed checks passed. Reconnect and long-run tests remain untested. |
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
## Acceptance gates

| Gate | Status | Current evidence |
| --- | --- | --- |
| Taiwan Mandarin CER <=15% | FAIL | Means by chunk size: 2.5s 25.80%; 2.0s 39.36%; 1.5s 60.64%; 1.0s 60.11%. One fixed fixture. |
| Key-information accuracy >=95% | FAIL | Best mean is 83.33% at 2.5s; one fixed fixture only. |
| First-caption latency P95 <=1.5 s | FAIL | All eight Round 13/14 full-run fixture proxies were 2.595–4.215 s; two runs per setting cannot establish P95 or speech-onset latency. |
| Final-caption latency P95 <=2.5 s | FAIL | 1.0s runs were 12.3–12.9s; 2.0s ranged 1.48–3.12s; 2.5s ranged 2.36–2.92s. Samples are too few for P95. |
| Warm GPU RTF <0.5 | NOT TESTED | Exact audio-duration-normalized RTF is absent from these browser receipts. |
| 60-minute continuous run | NOT TESTED | No soak test. |
| CUDA silently falling back to CPU | PASS | Worker checks CTranslate2 CUDA availability, constructs with device=cuda, and raises if loaded device/precision differs; GPU telemetry confirms real use. |
| Private audio not retained after test | PASS | Isolated DataRoot postflight found zero task rows and input/job/output files. Temporary writes during inference occurred. |
| Automated browser E2E | PASS | Four full-fixture runs passed; no cloud requests; mobile layout and fail-closed checks passed. |
| Original regression checks | PASS at prior head | 393/393 npm tests passed at 186809c; 8/8 exact-head GitHub checks passed at 09fb1e2. Round 14 evidence commit is pending. |

## Failures and next actions

- 1.0s chunks overload the client cadence: 42–43 API requests and up to 9 pending client segments; 1.5s/2.0s stayed at one pending segment but their CER remained 39–61%.
- Next: add exact audio-duration-normalized worker RTF to the sanitized runner report, then run one full-fixture validation at 2.0s. Preserve the production default until accuracy and latency gates pass.
- Add exact RTF and per-segment audio-duration accounting to sanitized receipts without recording transcript text or task IDs.
- Then validate with an independent licensed human-speech corpus, a held-out split, reconnect/concurrency, and a 60-minute soak.
- Recheck the newest research reports before starting native streaming model downloads. No model weights were downloaded in this round.
- Edison intervention required: none for these rounds.
