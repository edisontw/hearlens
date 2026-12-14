"""Paced PCM benchmark for NVIDIA's cache-aware Nemotron streaming C API.

The runner uses the fixed HearLens regression WAV, sends mono 16 kHz PCM in
small chunks, scores only finalized text, and writes no transcript or raw audio.
It requires a separately installed, hash-verified NeMo-Speech.cpp runtime and
local GGUF model. It never downloads models or falls back to CPU.
"""
from __future__ import annotations

import argparse
import ctypes
import hashlib
import json
import math
import os
from pathlib import Path
import platform
import shutil
import statistics
import subprocess
import sys
import time
import unittest
import unittest.mock

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(Path(__file__).resolve().parent))
from benchmark import BENCHMARK, decode_audio_ffmpeg, load_fixture, score as score_transcript
from benchmark_edison_api import GpuSampler, percentile, scrub_score


class BackendConfig(ctypes.Structure):
    _fields_ = [("size", ctypes.c_size_t), ("gpu", ctypes.c_int32)]


class ModelConfig(ctypes.Structure):
    _fields_ = [
        ("size", ctypes.c_size_t),
        ("path", ctypes.c_char_p),
        ("name", ctypes.c_char_p),
    ]


class StreamingConfig(ctypes.Structure):
    _fields_ = [
        ("size", ctypes.c_size_t),
        ("chunk_size", ctypes.c_float),
        ("ctc_left_padding", ctypes.c_float),
        ("ctc_right_padding", ctypes.c_float),
        ("rnnt_right_context", ctypes.c_int32),
    ]


class EndpointingConfig(ctypes.Structure):
    _fields_ = [
        ("size", ctypes.c_size_t),
        ("enable", ctypes.c_bool),
        ("vad_based", ctypes.c_bool),
        ("stop_history_eou_ms", ctypes.c_int32),
    ]


class RecognizerConfig(ctypes.Structure):
    _fields_ = [
        ("size", ctypes.c_size_t),
        ("backend", ctypes.c_void_p),
        ("model", ctypes.c_void_p),
        ("streaming", ctypes.c_void_p),
        ("decoder", ctypes.c_void_p),
        ("vad", ctypes.c_void_p),
        ("endpointing", ctypes.c_void_p),
        ("postproc", ctypes.c_void_p),
        ("diar", ctypes.c_void_p),
        ("batching", ctypes.c_void_p),
        ("salm", ctypes.c_void_p),
    ]


class SpeechContext(ctypes.Structure):
    _fields_ = [
        ("size", ctypes.c_size_t),
        ("phrases", ctypes.c_void_p),
        ("phrase_count", ctypes.c_size_t),
        ("boost", ctypes.c_float),
    ]


class RecognitionOptions(ctypes.Structure):
    _fields_ = [
        ("size", ctypes.c_size_t),
        ("request_id", ctypes.c_char_p),
        ("language_code", ctypes.c_char_p),
        ("interim_results", ctypes.c_bool),
        ("enable_word_time_offsets", ctypes.c_bool),
        ("enable_automatic_punctuation", ctypes.c_bool),
        ("verbatim_transcripts", ctypes.c_bool),
        ("profanity_filter", ctypes.c_bool),
        ("stop_history_eou_ms", ctypes.c_int32),
        ("speech_contexts", ctypes.c_void_p),
        ("speech_context_count", ctypes.c_size_t),
        ("max_alternatives", ctypes.c_int32),
        ("enable_speaker_diarization", ctypes.c_bool),
        ("max_speaker_count", ctypes.c_int32),
    ]


class CApi:
    """Small, version-checked ctypes binding to the stable NVIDIA C ABI."""

    def __init__(self, library_path: Path):
        if os.name != "nt":
            raise RuntimeError("windows_runtime_required")
        if not library_path.is_file():
            raise RuntimeError("asr_library_not_found")
        self._dll_directory = os.add_dll_directory(str(library_path.parent))
        self.lib = ctypes.CDLL(str(library_path))
        self._bind()
        raw_version = self.lib.nemo_speech_asr_version()
        self.version = raw_version.decode("ascii", errors="replace") if raw_version else "unknown"
        default_options = self.lib.nemo_speech_asr_recognition_options_default()
        if default_options.size != ctypes.sizeof(RecognitionOptions):
            raise RuntimeError("recognition_options_abi_size_mismatch")

    def _bind(self) -> None:
        lib = self.lib
        lib.nemo_speech_asr_version.argtypes = []
        lib.nemo_speech_asr_version.restype = ctypes.c_char_p
        lib.nemo_speech_asr_last_error.argtypes = []
        lib.nemo_speech_asr_last_error.restype = ctypes.c_char_p
        lib.nemo_speech_asr_recognition_options_default.argtypes = []
        lib.nemo_speech_asr_recognition_options_default.restype = RecognitionOptions
        lib.nemo_speech_asr_create.argtypes = [
            ctypes.POINTER(RecognizerConfig), ctypes.POINTER(ctypes.c_void_p)
        ]
        lib.nemo_speech_asr_create.restype = ctypes.c_int32
        lib.nemo_speech_asr_destroy.argtypes = [ctypes.c_void_p]
        lib.nemo_speech_asr_destroy.restype = None
        lib.nemo_speech_asr_streaming_recognize.argtypes = [
            ctypes.c_void_p, ctypes.POINTER(RecognitionOptions), ctypes.POINTER(ctypes.c_void_p)
        ]
        lib.nemo_speech_asr_streaming_recognize.restype = ctypes.c_int32
        lib.nemo_speech_asr_stream_push_f32.argtypes = [
            ctypes.c_void_p, ctypes.POINTER(ctypes.c_float), ctypes.c_size_t, ctypes.c_int32
        ]
        lib.nemo_speech_asr_stream_push_f32.restype = ctypes.c_int32
        lib.nemo_speech_asr_stream_finish.argtypes = [ctypes.c_void_p]
        lib.nemo_speech_asr_stream_finish.restype = ctypes.c_int32
        lib.nemo_speech_asr_stream_next.argtypes = [
            ctypes.c_void_p, ctypes.POINTER(ctypes.c_void_p)
        ]
        lib.nemo_speech_asr_stream_next.restype = ctypes.c_int32
        lib.nemo_speech_asr_stream_close.argtypes = [ctypes.c_void_p]
        lib.nemo_speech_asr_stream_close.restype = None
        lib.nemo_speech_asr_result_is_final.argtypes = [ctypes.c_void_p]
        lib.nemo_speech_asr_result_is_final.restype = ctypes.c_bool
        lib.nemo_speech_asr_result_audio_processed.argtypes = [ctypes.c_void_p]
        lib.nemo_speech_asr_result_audio_processed.restype = ctypes.c_float
        lib.nemo_speech_asr_result_transcript.argtypes = [ctypes.c_void_p, ctypes.c_size_t]
        lib.nemo_speech_asr_result_transcript.restype = ctypes.c_char_p
        lib.nemo_speech_asr_result_destroy.argtypes = [ctypes.c_void_p]
        lib.nemo_speech_asr_result_destroy.restype = None

    def check(self, status: int, operation: str) -> None:
        if status != 0:
            # Deliberately omit native error text: it may include local paths.
            raise RuntimeError(f"{operation}_failed_status_{status}")

    def create_recognizer(self, model_path: Path, device_index: int,
                          model_chunk_seconds: float, rnnt_right_context: int,
                          endpoint_silence_ms: int) -> ctypes.c_void_p:
        path_bytes = str(model_path.resolve()).encode("utf-8")
        name_bytes = b"nemotron-3.5-asr-streaming-0.6b"
        backend = BackendConfig(ctypes.sizeof(BackendConfig), device_index)
        model = ModelConfig(ctypes.sizeof(ModelConfig), path_bytes, name_bytes)
        streaming = StreamingConfig(
            ctypes.sizeof(StreamingConfig), model_chunk_seconds, 0.0, 0.0,
            rnnt_right_context,
        )
        endpointing = EndpointingConfig(
            ctypes.sizeof(EndpointingConfig), True, False, endpoint_silence_ms
        )
        config = RecognizerConfig(
            ctypes.sizeof(RecognizerConfig),
            ctypes.cast(ctypes.pointer(backend), ctypes.c_void_p),
            ctypes.cast(ctypes.pointer(model), ctypes.c_void_p),
            ctypes.cast(ctypes.pointer(streaming), ctypes.c_void_p),
            None, None,
            ctypes.cast(ctypes.pointer(endpointing), ctypes.c_void_p),
            None, None, None, None,
        )
        recognizer = ctypes.c_void_p()
        self.check(self.lib.nemo_speech_asr_create(ctypes.byref(config), ctypes.byref(recognizer)),
                   "recognizer_create")
        if not recognizer.value:
            raise RuntimeError("recognizer_create_returned_null")
        return recognizer

    def options(self, language: str, endpoint_silence_ms: int) -> RecognitionOptions:
        options = self.lib.nemo_speech_asr_recognition_options_default()
        options.language_code = language.encode("ascii")
        options.interim_results = True
        options.enable_automatic_punctuation = True
        options.stop_history_eou_ms = endpoint_silence_ms
        options.max_alternatives = 1
        return options


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for block in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def indexed_model(runtime_bin: Path) -> dict:
    index = runtime_bin.resolve().parent / "share" / "nemo-speech" / "model-index.json"
    if not index.is_file():
        raise RuntimeError("runtime_model_index_not_found")
    data = json.loads(index.read_text(encoding="utf-8"))
    entry = next((item for item in data.get("models", [])
                  if item.get("repo") == "nvidia/nemotron-3.5-asr-streaming-0.6b"), None)
    if not entry or not entry.get("artifacts"):
        raise RuntimeError("pinned_nemotron_model_missing_from_runtime_index")
    return entry


def validate_artifact(model_path: Path, entry: dict) -> dict:
    artifact = entry["artifacts"][0]
    if model_path.name != artifact["filename"]:
        raise RuntimeError("model_filename_does_not_match_runtime_index")
    if not model_path.is_file() or model_path.stat().st_size != artifact["size"]:
        raise RuntimeError("model_size_does_not_match_runtime_index")
    digest = sha256_file(model_path)
    if digest != artifact["sha256"]:
        raise RuntimeError("model_sha256_does_not_match_runtime_index")
    return {"filename": model_path.name, "size_bytes": artifact["size"],
            "sha256": digest, "revision": entry["revision"],
            "license": entry["license"], "repository": entry["repo"]}


def activity_window(audio, sample_rate: int, chunk_samples: int,
                    threshold_dbfs: float) -> dict:
    first = None
    last = None
    active_chunks = 0
    for index, offset in enumerate(range(0, len(audio), chunk_samples)):
        frame = audio[offset:min(offset + chunk_samples, len(audio))]
        if len(frame) == 0:
            continue
        rms = math.sqrt(sum(float(sample) * float(sample) for sample in frame) / len(frame))
        dbfs = 20.0 * math.log10(max(rms, 1e-12))
        if dbfs >= threshold_dbfs:
            if first is None:
                first = index
            last = index
            active_chunks += 1
    if first is None or last is None:
        raise RuntimeError("fixture_has_no_audio_above_activity_threshold")
    return {"first_chunk": first, "last_chunk": last,
            "first_s": first * chunk_samples / sample_rate,
            "last_end_s": min((last + 1) * chunk_samples / sample_rate,
                              len(audio) / sample_rate),
            "active_chunks": active_chunks}


def drain_results(api: CApi, stream: ctypes.c_void_p) -> list[dict]:
    import time
    events = []
    while True:
        result = ctypes.c_void_p()
        api.check(api.lib.nemo_speech_asr_stream_next(stream, ctypes.byref(result)),
                  "stream_next")
        if not result.value:
            return events
        try:
            raw = api.lib.nemo_speech_asr_result_transcript(result, 0)
            text = raw.decode("utf-8", errors="replace") if raw else ""
            events.append({
                "text": text,
                "final": bool(api.lib.nemo_speech_asr_result_is_final(result)),
                "audio_processed_s": float(api.lib.nemo_speech_asr_result_audio_processed(result)),
                "received_at": time.perf_counter(),
            })
        finally:
            api.lib.nemo_speech_asr_result_destroy(result)


def run_stream(api: CApi, recognizer: ctypes.c_void_p, audio, duration_s: float,
               sample_rate: int, chunk_ms: int, language: str,
               endpoint_silence_ms: int, threshold_dbfs: float,
               pace: str) -> dict:
    import numpy as np

    chunk_samples = max(1, round(sample_rate * chunk_ms / 1000))
    window = activity_window(audio, sample_rate, chunk_samples, threshold_dbfs)
    options = api.options(language, endpoint_silence_ms)
    stream = ctypes.c_void_p()
    api.check(api.lib.nemo_speech_asr_streaming_recognize(
        recognizer, ctypes.byref(options), ctypes.byref(stream)), "stream_open")
    if not stream.value:
        raise RuntimeError("stream_open_returned_null")

    started = time.perf_counter()
    speech_start_wall = None
    speech_end_wall = None
    compute_s = 0.0
    event_count = 0
    partial_count = 0
    final_count = 0
    partial_revision_count = 0
    previous_partial = None
    first_partial_ms = None
    final_after_last_active_ms = None
    last_audio_processed_s = 0.0
    final_text_parts = []

    def consume(events):
        nonlocal event_count, partial_count, final_count, partial_revision_count
        nonlocal previous_partial, first_partial_ms, final_after_last_active_ms
        nonlocal last_audio_processed_s
        for event in events:
            event_count += 1
            last_audio_processed_s = max(last_audio_processed_s, event["audio_processed_s"])
            if event["final"]:
                final_count += 1
                if event["text"]:
                    final_text_parts.append(event["text"])
                if (speech_end_wall is not None and
                        event["audio_processed_s"] >= window["last_end_s"] - 0.2):
                    final_after_last_active_ms = max(
                        0.0, (event["received_at"] - speech_end_wall) * 1000.0
                    )
            elif event["text"]:
                partial_count += 1
                if event["text"] != previous_partial:
                    partial_revision_count += 1
                    previous_partial = event["text"]
                if first_partial_ms is None and speech_start_wall is not None:
                    first_partial_ms = max(
                        0.0, (event["received_at"] - speech_start_wall) * 1000.0
                    )

    try:
        for index, offset in enumerate(range(0, len(audio), chunk_samples)):
            end = min(offset + chunk_samples, len(audio))
            target_end = started + end / sample_rate
            if pace == "realtime":
                delay = target_end - time.perf_counter()
                if delay > 0:
                    time.sleep(delay)
            chunk = np.ascontiguousarray(audio[offset:end], dtype=np.float32)
            feed_started = time.perf_counter()
            if index == window["first_chunk"]:
                speech_start_wall = feed_started - len(chunk) / sample_rate
            if index == window["last_chunk"]:
                speech_end_wall = feed_started
            begin = time.perf_counter()
            pointer = chunk.ctypes.data_as(ctypes.POINTER(ctypes.c_float))
            api.check(api.lib.nemo_speech_asr_stream_push_f32(
                stream, pointer, chunk.size, sample_rate), "stream_push")
            consume(drain_results(api, stream))
            compute_s += time.perf_counter() - begin

        api.check(api.lib.nemo_speech_asr_stream_finish(stream), "stream_finish")
        consume(drain_results(api, stream))
    finally:
        api.lib.nemo_speech_asr_stream_close(stream)

    elapsed = time.perf_counter() - started
    final_transcript = "".join(final_text_parts).strip()
    scored = score_transcript({"finalTranscript": final_transcript}, BENCHMARK)
    return {
        "stream_wall_s": round(elapsed, 4),
        "compute_s": round(compute_s, 4),
        "compute_rtf": round(compute_s / duration_s, 5),
        "paced_wall_rtf": round(elapsed / duration_s, 5),
        "first_partial_latency_ms": round(first_partial_ms, 1) if first_partial_ms is not None else None,
        "final_after_last_active_ms": round(final_after_last_active_ms, 1)
        if final_after_last_active_ms is not None else None,
        "activity_window": {k: window[k] for k in ("first_s", "last_end_s", "active_chunks")},
        "activity_threshold_dbfs": threshold_dbfs,
        "audio_chunk_ms": chunk_ms,
        "events": {"count": event_count, "partial": partial_count,
                   "final": final_count, "partial_revisions": partial_revision_count},
        "audio_processed_s": round(last_audio_processed_s, 4),
        "score": scrub_score(scored),
    }


def gpu_identity() -> dict:
    executable = shutil.which("nvidia-smi")
    if not executable:
        raise RuntimeError("nvidia_smi_unavailable")
    result = subprocess.run(
        [executable, "--query-gpu=name,memory.total", "--format=csv,noheader,nounits"],
        capture_output=True, text=True, encoding="utf-8", errors="replace",
        timeout=10, check=False,
    )
    if result.returncode != 0 or not result.stdout.strip():
        raise RuntimeError("nvidia_smi_query_failed")
    fields = [field.strip() for field in result.stdout.splitlines()[0].split(",")]
    if len(fields) < 2:
        raise RuntimeError("nvidia_smi_gpu_identity_invalid")
    return {"name": fields[0], "total_mib": int(fields[1])}


def git_state() -> tuple[str | None, bool]:
    commit = subprocess.run(["git", "-C", str(ROOT), "rev-parse", "HEAD"],
                            capture_output=True, text=True, check=False).stdout.strip() or None
    dirty = bool(subprocess.run(["git", "-C", str(ROOT), "status", "--porcelain"],
                                capture_output=True, text=True, check=False).stdout.strip())
    return commit, dirty


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--runtime-bin", type=Path, required=True,
                        help="verified NeMo-Speech.cpp v0.3.1 bin directory")
    parser.add_argument("--model", type=Path, required=True,
                        help="pinned Nemotron 3.5 Q8 GGUF from the local model index")
    parser.add_argument("--ffmpeg", default=shutil.which("ffmpeg"))
    parser.add_argument("--device-index", type=int, default=0)
    parser.add_argument("--language", default="zh-CN")
    parser.add_argument("--chunk-ms", type=int, default=100)
    parser.add_argument("--model-chunk-seconds", type=float, default=0.16,
                        help="model streaming window; runtime default is 0.16 s")
    parser.add_argument("--rnnt-right-context", type=int, default=1)
    parser.add_argument("--endpoint-silence-ms", type=int, default=800)
    parser.add_argument("--activity-threshold-dbfs", type=float, default=-45.0)
    parser.add_argument("--pace", choices=("realtime", "fast"), default="realtime")
    parser.add_argument("--repeats", type=int, default=3,
                        help="warm streams after the first stream")
    parser.add_argument("--out", type=Path, required=True,
                        help="new local output path outside this checkout")
    args = parser.parse_args()
    if (args.device_index < 0 or args.chunk_ms < 20 or args.chunk_ms > 1000 or
            args.model_chunk_seconds <= 0):
        parser.error("device index must be nonnegative; PCM chunks must be 20..1000 ms and model chunk must be positive")
    if args.rnnt_right_context < -1 or args.endpoint_silence_ms < 100 or args.repeats < 1:
        parser.error("invalid RNNT context, endpoint, or repeats")
    if not args.ffmpeg:
        raise RuntimeError("ffmpeg_unavailable; pass the existing local executable")
    if args.out.exists() or args.out.resolve().is_relative_to(ROOT.resolve()):
        parser.error("output must be a new file outside the repository checkout")

    runtime_bin = args.runtime_bin.resolve()
    library_path = runtime_bin / "nemo_speech_asr_c.dll"
    model_path = args.model.resolve()
    entry = indexed_model(runtime_bin)
    model_info = validate_artifact(model_path, entry)
    gpu = gpu_identity()
    spec, wav, duration = load_fixture(BENCHMARK)
    audio, decode_s = decode_audio_ffmpeg(args.ffmpeg, wav)

    sampler = GpuSampler()
    sampler.start()
    time.sleep(0.25)
    started = time.perf_counter()
    api = None
    recognizer = None
    load_s = None
    runs = []
    failure_code = None
    try:
        api = CApi(library_path)
        recognizer = api.create_recognizer(
            model_path, args.device_index, args.model_chunk_seconds,
            args.rnnt_right_context,
            args.endpoint_silence_ms,
        )
        load_s = time.perf_counter() - started
        for index in range(args.repeats + 1):
            run = run_stream(
                api, recognizer, audio, duration, 16000, args.chunk_ms,
                args.language, args.endpoint_silence_ms,
                args.activity_threshold_dbfs, args.pace,
            )
            run["phase"] = "first_stream" if index == 0 else "warm"
            runs.append(run)
    except Exception as exc:
        failure_code = str(exc) if isinstance(exc, RuntimeError) and all(
            char.isascii() and (char.isalnum() or char in "_-") for char in str(exc)
        ) else type(exc).__name__.lower()
    finally:
        if api is not None and recognizer is not None and recognizer.value:
            api.lib.nemo_speech_asr_destroy(recognizer)
        sampler.stop()

    telemetry = sampler.summary()
    vram_delta = None
    if telemetry["host_vram_start_used_mib"] is not None and telemetry["host_vram_peak_used_mib"] is not None:
        vram_delta = telemetry["host_vram_peak_used_mib"] - telemetry["host_vram_start_used_mib"]
    cuda_confirmed = vram_delta is not None and vram_delta >= 512
    run_set_complete = len(runs) == args.repeats + 1 and failure_code is None
    warm_compute_rtfs = [run["compute_rtf"] for run in runs if run["phase"] == "warm"]
    first_partial = [run["first_partial_latency_ms"] / 1000 for run in runs
                     if run["first_partial_latency_ms"] is not None]
    final_latency = [run["final_after_last_active_ms"] / 1000 for run in runs
                     if run["final_after_last_active_ms"] is not None]
    commit, dirty = git_state()
    report = {
        "schema": "hearlens-nemotron-capi-stream-benchmark-v1",
        "mode": "paced_pcm_fixture_no_microphone",
        "execution_status": "PASS" if cuda_confirmed and run_set_complete else "FAIL",
        "source_id": spec["sourceId"], "source_sha256": spec["audioSha256"],
        "source_origin_status": "NOT DOCUMENTED; one fixed regression fixture only",
        "audio_duration_s": round(duration, 4),
        "sample_rate_hz": 16000, "channels": 1,
        "model": model_info,
        "runtime_version": api.version if api is not None else None,
        "runtime_package": "NeMo-Speech.cpp v0.3.1 windows-x86_64-cuda",
        "requested_device": f"cuda:{args.device_index}",
        "gpu_model_allocation_observed": "PASS" if cuda_confirmed else "FAIL",
        "cuda_silent_cpu_fallbacks": "NOT INSTRUMENTED BY THE C API",
        "gpu": gpu,
        "config": {"language": args.language, "rnnt_right_context": args.rnnt_right_context,
                   "chunk_ms": args.chunk_ms, "endpoint_silence_ms": args.endpoint_silence_ms,
                   "model_chunk_seconds": args.model_chunk_seconds,
                   "pace": args.pace, "repeats": args.repeats,
                   "activity_threshold_dbfs": args.activity_threshold_dbfs},
        "decode_s": round(decode_s, 4),
        "model_load_s": round(load_s, 4) if load_s is not None else None,
        "runs": runs,
        "summary": {
            "warm_compute_rtf_p95": round(percentile(warm_compute_rtfs, 0.95), 5)
            if warm_compute_rtfs else None,
            "paced_wall_rtf_p95": round(percentile(
                [run["paced_wall_rtf"] for run in runs if run["phase"] == "warm"], 0.95), 5)
            if warm_compute_rtfs else None,
            "first_partial_latency_p95_s": round(percentile(first_partial, 0.95), 4)
            if first_partial else None,
            "final_after_last_active_p95_s": round(percentile(final_latency, 0.95), 4)
            if final_latency else None,
            "warm_stream_count": len(warm_compute_rtfs),
        },
        "gpu_telemetry": telemetry,
        "gpu_peak_delta_mib": vram_delta,
        "quality_gates": {
            "raw_cer_le_0_15": "PASS" if runs and all(
                (run["score"].get("cer") or {}).get("value", 1) <= 0.15 for run in runs
            ) else "FAIL",
            "key_information_ge_0_95": "PASS" if runs and all(
                (run["score"].get("keyFields") or {}).get("accuracy", 0) >= 0.95 for run in runs
            ) else "FAIL",
            "warm_compute_rtf_lt_0_5": "PASS" if warm_compute_rtfs and max(warm_compute_rtfs) < 0.5 else "FAIL",
            "first_partial_p95_le_1_5s": "PASS" if first_partial and percentile(first_partial, 0.95) <= 1.5 else "FAIL",
            "final_after_last_active_p95_le_2_5s": "PASS" if final_latency and percentile(final_latency, 0.95) <= 2.5 else "FAIL",
            "independent_held_out_corpus": "NOT TESTED",
        },
        "platform": f"{platform.system()} {platform.release()}",
        "python": platform.python_version(),
        "runner_commit": commit, "runner_dirty": dirty,
        "failure_code": failure_code,
        "transcript_text_persisted": False,
    }
    args.out.parent.mkdir(parents=True, exist_ok=True)
    with args.out.open("x", encoding="utf-8") as destination:
        json.dump(report, destination, ensure_ascii=False, indent=2)
    print(f"Saved sanitized streaming metrics; execution={report['execution_status']}.")
    if report["execution_status"] != "PASS":
        sys.exit(2)


class SelfTest(unittest.TestCase):
    def test_c_api_struct_layout_is_stable(self):
        self.assertGreater(ctypes.sizeof(RecognizerConfig), ctypes.sizeof(BackendConfig))
        self.assertEqual(RecognizerConfig.size.offset, 0)
        self.assertEqual(RecognitionOptions.size.offset, 0)

    def test_activity_window_uses_declared_energy_threshold(self):
        samples = [0.0] * 20 + [0.5] * 20 + [0.0] * 20
        result = activity_window(samples, sample_rate=100, chunk_samples=10,
                                 threshold_dbfs=-20)
        self.assertEqual(result["first_chunk"], 2)
        self.assertEqual(result["last_chunk"], 3)
        self.assertEqual(result["active_chunks"], 2)

    def test_model_hash_mismatch_is_rejected(self):
        artifact = {"filename": "model.gguf", "size": 3, "sha256": "0" * 64}
        entry = {"artifacts": [artifact], "revision": "test", "license": "test", "repo": "test"}
        with unittest.mock.patch("pathlib.Path.is_file", return_value=True), \
             unittest.mock.patch("pathlib.Path.stat") as stat, \
             unittest.mock.patch("pathlib.Path.open") as open_file:
            stat.return_value.st_size = 3
            open_file.return_value.__enter__.return_value.read.side_effect = [b"abc", b""]
            with self.assertRaisesRegex(RuntimeError, "model_sha256"):
                validate_artifact(Path("model.gguf"), entry)

    def test_report_scrubber_drops_text(self):
        source = {"finalTranscript": "秘密", "cer": {"value": 0.2},
                  "keyFields": {"accuracy": 1, "normalizedHypothesis": "秘密"}}
        clean = scrub_score(source)
        self.assertNotIn("finalTranscript", clean)
        self.assertNotIn("normalizedHypothesis", clean["keyFields"])


if __name__ == "__main__":
    if sys.argv[1:] == ["--self-test"]:
        unittest.main(argv=[sys.argv[0]], verbosity=2)
    else:
        main()
