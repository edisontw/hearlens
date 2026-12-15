# Autonomous ASR lab — stage 1 (2026-12-14)

Goal: improve HearLens/Edison AI Service captions without waiting for manual playback or live microphone tests. This lab is isolated from production, does not enable any acoustic output, does not deploy services, and does not use credentials or private audio.

Research basis: docs/research/01 (Whisper baseline and Nemotron candidate), 02 (caption-first translation), 03 (independent acoustic path). Recommendations are hypotheses until measured; verify exact model ID, language coverage, license and device support before installing a candidate.

## Run on Edison host or a controlled GPU worker

Use the existing known-good CUDA/CTranslate2 environment or a separate Python venv. Do not modify production dependencies or stop a mining/service process. Python 3.11 and Node 22 recommended. Check nvidia-smi and installed CUDA/cuDNN first; verify faster-whisper and CTranslate2 versions match the runtime, then pin them in the host environment. No new service port required. Run from repository root:

    python tools/asr-lab/benchmark.py --self-test
    python tools/asr-lab/benchmark.py --model large-v3-turbo --device cpu --compute-type int8 --out /path/to/local-results/cpu.json
    python tools/asr-lab/benchmark.py --model large-v3-turbo --device cuda --compute-type float16 --out /path/to/local-results/gpu-fp16.json
    python tools/asr-lab/benchmark.py --model large-v3-turbo --device cuda --compute-type int8_float16 --out /path/to/local-results/gpu-int8.json

On Windows substitute a local absolute output path outside the checkout. The model must already be cached or use an explicit local model directory; only add --allow-download if authorized and needed. GPU absence or unsupported compute type fails explicitly, never silently falls back. For VAD A/B, add --vad and a different output path. Use identical audio, model revision and beam size when comparing compute modes. The current CPU implementation is not assumed to equal faster-whisper CPU; measure its existing API separately. Record model snapshot hashes and GPU/driver/VRAM telemetry in the subsequent host integration round.

On Windows, the benchmark registers CUDA DLL folders already present under the selected Python environment's `site-packages/nvidia` tree and preloads its cuDNN 9 runtime, matching the Edison worker setup. Pass `--runtime-dll-dir <path>` for any additional existing runtime folder. The option never downloads or installs runtime files; a missing explicit directory fails before inference.

The locked WAV is hash-verified. The current repository scorer computes strict CER, predeclared key-field accuracy and utterance coverage; runs include model load time, first inference and three warm timings. RTF = elapsed / audio duration. First yield is a full-file backend metric, NOT streaming first-caption latency; never report it as such. No performance claim is made by `--self-test`.

The origin of the single fixed Taiwan-Mandarin regression WAV is not documented in the repository. Treat it as one controlled fixture only; it is not a held-out corpus or evidence of human-user performance. Keep synthetic, licensed public, and human-recorded corpora in separate result groups when the dataset inventory is expanded.

## Edison API measurement

`benchmark_edison_api.py` sends only the fixed fixture to a loopback Edison AI Service. It verifies the service binds to `127.0.0.1`, the RTX 3060 is visible, the requested model is ready, the Edison queue is idle, and the returned device matches `--expected-device` (CUDA by default; Vulkan and CPU are explicit alternatives). The default CTranslate2 compute type remains FP16; use `--no-compute-type-check` for other engines such as CrispASR. It records worker and API wall timings, service-worker RTF, VRAM and GPU utilization. The first model load-or-health timing remains a named composite when the engine does not expose load time separately. Repeat-worker RTF is reported separately from verified warm-model RTF; API full-file latency is not streaming caption latency. Each task is deleted and re-read as `404` before the run can pass. The report stores scores and metadata, not transcript text. Keep the service data root and output reports outside the checkout; use existing model and runtime installations.

Example, after starting an isolated Edison service with its local data root:

    python tools/asr-lab/benchmark_edison_api.py --base-url http://127.0.0.1:8767 --model whisper-large-v3-turbo --language zh --expected-compute-type float16 --repeats 3 --out /path/to/local-results/edison-turbo-fp16.json

For an already-installed Edison CrispASR model using Vulkan, set `--expected-device vulkan --no-compute-type-check`; record it as a Vulkan result, not a CUDA result.

Run a separate service instance with the allowlisted `EDISON_ASR_COMPUTE_TYPE=int8_float16` setting for an INT8-FP16 A/B. Stop and restart the isolated service between compute types so the resident worker cannot reuse the previous model. Never send private recordings or a non-loopback URL through this runner. A service/API full-file response is still NOT a streaming caption-latency measurement.

For an offline CPU/GPU comparison with the same Edison decode controls, `benchmark.py` accepts `--ffmpeg`, `--initial-prompt`, `--no-condition-on-previous-text`, `--vad`, and `--cpu-threads`. Use the existing local model path and no `--allow-download` flag. The report stores only score summaries, model-file hash and run metadata; it drops transcript text before writing.

## Native cache-aware streaming candidate

`benchmark_nemotron_capi.py` uses NVIDIA NeMo-Speech.cpp's C streaming API with the pinned Nemotron 3.5 ASR model. It verifies the model filename, size and SHA-256 against the selected runtime's model index, requests an explicit CUDA device, and feeds the locked fixture as paced mono float32 PCM chunks. The input PCM chunk cadence (`--chunk-ms 100`) is separate from the model's streaming window (`--model-chunk-seconds 0.16`, matching the installed runtime example). `--pace realtime` is the default; `--pace fast` is only for functional smoke tests. The runner requires Windows, the matching local NeMo-Speech.cpp CUDA runtime, its already-present model artifact, FFmpeg and the existing NumPy/Node dependencies. It does not download anything, open a microphone, write raw audio or persist transcript text. Reports must go outside the checkout.

Example for the isolated Edison host installation (use a new output filename each run):

    python tools/asr-lab/benchmark_nemotron_capi.py --runtime-bin "D:\\AIData\\benchmarks\\asr-development-lab-20261215-nemotron\\runtime\\nemo-speech-0.3.1-windows-x86_64-cuda\\bin" --model "D:\\AIData\\benchmarks\\asr-development-lab-20261215-nemotron\\models\\nemotron-3.5-asr-streaming-0.6b.q8_0.gguf" --ffmpeg "D:\\AI\\Apps\\ffmpeg\\ffmpeg-9.1-essentials_build\\bin\\ffmpeg.exe" --language zh-CN --chunk-ms 100 --model-chunk-seconds 0.16 --rnnt-right-context 1 --pace realtime --repeats 3 --out "D:\\AIData\\benchmarks\\asr-development-lab-20261215-nemotron\\results\\nemotron-100ms-context1.json"

The first stream is reported separately from three warm streams. `compute_rtf` counts calls that push PCM and drain results; `paced_wall_rtf` includes realtime pacing and overhead. First-partial latency is measured from the detected start of the first active chunk, and final latency from delivery of the last active chunk (energy threshold is explicit in each report). Those timestamps are digital fixture measurements, not microphone or network latency. A single undocumented-origin fixture is not an independent Taiwan Mandarin evaluation set. The report records a VRAM increase as evidence that the CUDA-targeted recognizer allocated GPU memory; absent that evidence, it fails. The C API has no fallback counter, so the report labels silent CPU fallback count as not instrumented instead of claiming a verified zero.

## Next rounds (no manual input required until physical verification)

1. Digital baseline: CPU/GPU/compute modes; capture logs, model versions, source hash and failure reason.
2. Add actual Edison AI Service protocol adapter after inspecting the local repository; paced PCM replay at real-time speed, timestamp sent chunks and partial/final events, record P50/P95 first partial and final delay, duplicates, revisions, dropped chunks and reconnect. Keep digital vs physical results separate.
3. Compare Whisper large-v3 and verify Nemotron multilingual streaming weights/compatibility; add only runnable candidates. Benchmark held-out licensed Taiwan Mandarin, noise, numbers and code-switching separately; avoid tuning on the locked fixture alone.
4. Test VAD, chunk/overlap, silence hallucinations, timestamp alignment, queue backpressure and normalization. Avoid reference-text leakage into prompts.
5. GPU resource checks: VRAM, utilization, concurrent requests, service timeout, controlled CPU fallback clearly labeled; no changes to other jobs. Keep test bind loopback unless explicit deployment approval.
6. Browser automation: digital fixture, actual provider adapter, captions rendered, disconnect/reconnect, final drain, no microphone required. Synthetic protocol events test UI only.
7. Add translation only after ASR stable, then offline speech enhancement A/B. No AI output is connected to the independent acoustic DSP path.
8. Final manual gate: phone mic, network/device routing, physical acoustics and actual listening quality remain unverified by digital tests.

## Repeated browser caption-latency proxy

`../edison-live-acceptance.mjs` measures the first successful-response caption DOM update, the first non-empty provisional preview, and the last final-segment callback against sustained activity in the exact fixture frames played through the virtual microphone. The activity anchor uses 20 ms multichannel RMS windows, a fixed -45 dBFS threshold, and an 80 ms minimum run; the browser uses one `performance.now()` clock. Sanitized receipts distinguish all API inference requests, provisional previews and final VAD segments without retaining transcript text or task IDs. `vadSegments` counts finals only; `apiTranscriptionRequests` includes previews and finals. These are activity proxies for a digital fixture, not physical speech-onset, human utterance-end, or microphone/network latency results.

Use an already-running isolated Edison loopback service, verify it is idle, and write receipts outside the checkout. The repeat runner defaults to 20 sessions and excludes the first session from its P50/P95 summaries as warmup. It stops after three consecutive failed sessions, retains per-session sanitized reports and SHA-256 hashes, and does not save transcript text or task IDs:

    node tools/asr-lab/repeat-live-acceptance.mjs --runs 20 --warmup-runs 1 --play-seconds 12 --model qwen3-asr-1.7b-q8 --out-dir "$env:TEMP/hearlens-asr-repeat"

Percentiles use the nearest-rank method, sorted at index ceil(p*n)-1. The 1.5 s first-caption and 2.5 s final-caption thresholds are shown only as provisional fixture-proxy comparisons; they cannot pass the true speech-onset/final-caption acceptance gates. First caption may be provisional for eligible local models; final timing uses the provider's `segment-complete` event after its `onFinal` UI callback. Run the pure helper and aggregate checks without a browser or model using:

    node --test tools/asr-lab/fixture-activity.test.mjs tools/asr-lab/repeat-live-acceptance.test.mjs

The live browser runner requires an existing Playwright Node package and browser binary; it does not install or download either. If the package is installed outside this checkout, set Node's NODE_PATH to its containing node_modules directory before running. The repeat runner passes that environment to each browser session.

Proposed engineering gates (not measured): warm RTF < 0.5; median CER <= 15% and key-field accuracy >= 95% across an expanded held-out set; first partial P95 <= 1.5 s and final P95 <= 2.5 s after endpoint, in a separately defined paced streaming test. No gate changes after viewing results. No clinical claims. A failed gate triggers investigation, not automatic production promotion.

## Controlled browser chunk-size A/B

Run tools/edison-live-acceptance.mjs --play-seconds 45.5539583333 --model whisper-large-v3-turbo --max-segment-seconds 1.0 --report "$env:TEMP/hearlens-asr-1s.json" to serve a test-only provider copy with the maximum VAD speech chunk changed in memory. The checked-in browser module and production default stay at 2.5 seconds. The runner fails closed if the source marker is missing, duplicated, or has changed from the known 2.5-second default. The report records the override. Compare identical full-fixture runs and preserve each receipt; one run is exploratory and cannot establish P95.
## Browser worker RTF

The live acceptance receipt reports `edisonApi.warmWorkerRtf` from successful API response metadata. The aggregate is total `worker_inference_ms` divided by total decoded request audio seconds for model-cache-hit requests only; overlapping or repeated request audio counts once per request. Cold model load remains separate. Per-request warm RTF includes nearest-rank P50/P95/max. Missing warm timing makes the status `INCOMPLETE` and withholds the aggregate; no warm requests is `NOT_MEASURED`. This worker metric does not measure end-to-end caption latency.

## CI and security

Run all four Python ASR Lab self-tests and the focused Node checks with standard Python and Node; they require no model download, cloud API, GPU, microphone or speakers. GitHub-hosted CI is appropriate for deterministic tests. Do not register the personal Edison PC as a public-repository self-hosted Actions runner; use a controlled local process/isolated private runner with trusted revisions. Keep recordings, keys, private host addresses and raw logs out of Git; only sanitized benchmark summaries may be committed. No automatic merge or production deployment in this branch.

Measured results and explicit PASS / FAIL / BLOCKED / NOT TESTED states are maintained in [the ASR development log](../../docs/ASR_DEVELOPMENT_LOG.md).


## Independent Common Voice corpus evaluation

benchmark_corpus.py reads an existing extracted Mozilla Common Voice Scripted Speech 28.0 Chinese (Taiwan) corpus in place. It validates the official train/dev/test TSV layout and confirms speaker IDs do not cross the three partitions in memory. Score dev during tuning and keep test held out. Deterministic limited runs are speaker-balanced. The runner disables model downloads, requires the requested CUDA device and precision to match the loaded model, and writes aggregate CER/latency/RTF/GPU metadata only. It does not copy audio or persist per-utterance text or speaker identifiers. This is read-speech evidence, not spontaneous conversation or older-adult acceptance.

Example, after the dataset is already available locally:

    python tools/asr-lab/benchmark_corpus.py --dataset-root "D:\AIData\datasets\common-voice\cv-corpus-28.0-2026-12-04\zh-TW" --split dev --model "D:\AI\Models\faster-whisper-large-v3-turbo" --device cuda --compute-type float16 --beam-size 5 --no-condition-on-previous-text --limit 256 --out "D:\AIData\benchmarks\hearlens-asr\cv28-dev-turbo-fp16.json"

Run the independent held-out split only after development choices are frozen:

    python tools/asr-lab/benchmark_corpus.py --dataset-root "D:\AIData\datasets\common-voice\cv-corpus-28.0-2026-12-04\zh-TW" --split test --model "D:\AI\Models\faster-whisper-large-v3-turbo" --device cuda --compute-type float16 --beam-size 5 --no-condition-on-previous-text --out "D:\AIData\benchmarks\hearlens-asr\cv28-test-turbo-fp16.json"

Keep the archive and extracted clips outside Git and follow the dataset's published use restrictions. Only publish sanitized aggregate receipts.
