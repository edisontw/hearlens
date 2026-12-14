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

The locked WAV is hash-verified. The current repository scorer computes strict CER, predeclared key-field accuracy and utterance coverage; runs include model load time, first inference and three warm timings. RTF = elapsed / audio duration. First yield is a full-file backend metric, NOT streaming first-caption latency; never report it as such. No performance claim is made by `--self-test`.

The origin of the single fixed Taiwan-Mandarin regression WAV is not documented in the repository. Treat it as one controlled fixture only; it is not a held-out corpus or evidence of human-user performance. Keep synthetic, licensed public, and human-recorded corpora in separate result groups when the dataset inventory is expanded.

## Edison API measurement

`benchmark_edison_api.py` sends only the fixed fixture to a loopback Edison AI Service. It verifies the service binds to `127.0.0.1`, the RTX 3060 is visible, the requested model is ready, the Edison queue is idle, and the returned device and compute type match the requested values. It records worker load/inference timings, API wall time, RTF, VRAM and GPU utilization. Each task is deleted and re-read as `404` before the run can pass. The report stores scores and metadata, not transcript text. Keep the service data root and output reports outside the checkout; use existing model and runtime installations.

Example, after starting an isolated Edison service with its local data root:

    python tools/asr-lab/benchmark_edison_api.py --base-url http://127.0.0.1:8767 --model whisper-large-v3-turbo --language zh --expected-compute-type float16 --repeats 3 --out /path/to/local-results/edison-turbo-fp16.json

Run a separate service instance with the allowlisted `EDISON_ASR_COMPUTE_TYPE=int8_float16` setting for an INT8-FP16 A/B. Stop and restart the isolated service between compute types so the resident worker cannot reuse the previous model. Never send private recordings or a non-loopback URL through this runner. A service/API full-file response is still NOT a streaming caption-latency measurement.

For an offline CPU/GPU comparison with the same Edison decode controls, `benchmark.py` accepts `--ffmpeg`, `--initial-prompt`, `--no-condition-on-previous-text`, `--vad`, and `--cpu-threads`. Use the existing local model path and no `--allow-download` flag. The report stores only score summaries, model-file hash and run metadata; it drops transcript text before writing.

## Next rounds (no manual input required until physical verification)

1. Digital baseline: CPU/GPU/compute modes; capture logs, model versions, source hash and failure reason.
2. Add actual Edison AI Service protocol adapter after inspecting the local repository; paced PCM replay at real-time speed, timestamp sent chunks and partial/final events, record P50/P95 first partial and final delay, duplicates, revisions, dropped chunks and reconnect. Keep digital vs physical results separate.
3. Compare Whisper large-v3 and verify Nemotron multilingual streaming weights/compatibility; add only runnable candidates. Benchmark held-out licensed Taiwan Mandarin, noise, numbers and code-switching separately; avoid tuning on the locked fixture alone.
4. Test VAD, chunk/overlap, silence hallucinations, timestamp alignment, queue backpressure and normalization. Avoid reference-text leakage into prompts.
5. GPU resource checks: VRAM, utilization, concurrent requests, service timeout, controlled CPU fallback clearly labeled; no changes to other jobs. Keep test bind loopback unless explicit deployment approval.
6. Browser automation: digital fixture, actual provider adapter, captions rendered, disconnect/reconnect, final drain, no microphone required. Synthetic protocol events test UI only.
7. Add translation only after ASR stable, then offline speech enhancement A/B. No AI output is connected to the independent acoustic DSP path.
8. Final manual gate: phone mic, network/device routing, physical acoustics and actual listening quality remain unverified by digital tests.

Proposed engineering gates (not measured): warm RTF < 0.5; median CER <= 15% and key-field accuracy >= 95% across an expanded held-out set; first partial P95 <= 1.5 s and final P95 <= 2.5 s after endpoint, in a separately defined paced streaming test. No gate changes after viewing results. No clinical claims. A failed gate triggers investigation, not automatic production promotion.

## CI and security

Run both Python self-tests with standard Python and Node; they require no model download, cloud API, GPU, microphone or speakers. GitHub-hosted CI is appropriate for deterministic tests. Do not register the personal Edison PC as a public-repository self-hosted Actions runner; use a controlled local process/isolated private runner with trusted revisions. Keep recordings, keys, private host addresses and raw logs out of Git; only sanitized benchmark summaries may be committed. No automatic merge or production deployment in this branch.

Measured results and explicit PASS / FAIL / BLOCKED / NOT TESTED states are maintained in [the ASR development log](../../docs/ASR_DEVELOPMENT_LOG.md).
