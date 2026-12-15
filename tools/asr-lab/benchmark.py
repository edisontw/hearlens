"""Digital-file ASR baseline; no microphone, playback, or network service."""
import argparse
import ctypes
import hashlib
import importlib.metadata
import json
import os
from pathlib import Path
import platform
import subprocess
import shutil
import sysconfig
import tempfile
import time
import unittest
import wave

from gpu_telemetry import GpuSampler, parse_gpu_sample

ROOT = Path(__file__).resolve().parents[2]
BENCHMARK = ROOT / "testdata/benchmark/zh-tw-regression-v2.json"


def prompt_metadata(prompt):
    """Describe a decode prompt without persisting hotwords or user text."""
    value = prompt or ""
    return {
        "initial_prompt_sha256": hashlib.sha256(value.encode("utf-8")).hexdigest() if value else None,
        "initial_prompt_characters": len(value),
    }


def load_fixture(definition):
    spec = json.loads(definition.read_text(encoding="utf-8"))
    wav = ROOT / spec["audioFile"]
    digest = hashlib.sha256(wav.read_bytes()).hexdigest()
    if digest != spec["audioSha256"]:
        raise ValueError("fixture SHA256 mismatch")
    with wave.open(str(wav), "rb") as f:
        duration = f.getnframes() / f.getframerate()
    if duration <= 0:
        raise ValueError("empty fixture")
    return spec, wav, duration


def decode_audio_ffmpeg(ffmpeg, wav):
    import numpy as np
    started = time.perf_counter()
    result = subprocess.run(
        [str(ffmpeg), "-nostdin", "-hide_banner", "-loglevel", "error",
         "-i", str(wav), "-f", "s16le", "-acodec", "pcm_s16le",
         "-ac", "1", "-ar", "16000", "pipe:1"],
        capture_output=True, timeout=120, check=False)
    if result.returncode != 0 or not result.stdout:
        raise RuntimeError("ffmpeg_decode_failed")
    audio = np.frombuffer(result.stdout, dtype="<i2").astype(np.float32) / 32768.0
    if audio.size == 0:
        raise RuntimeError("ffmpeg_empty_audio")
    return audio, time.perf_counter() - started


def run_inference(model, audio, duration, beam_size, vad, initial_prompt="",
                  condition_on_previous_text=True):
    start = time.perf_counter()
    segments, info = model.transcribe(audio, language="zh",
                                      task="transcribe", beam_size=beam_size,
                                      vad_filter=vad, temperature=0,
                                      initial_prompt=initial_prompt or None,
                                      condition_on_previous_text=condition_on_previous_text)
    texts = []
    first = None
    for segment in segments:
        if first is None:
            first = time.perf_counter() - start
        texts.append(segment.text)
    elapsed = time.perf_counter() - start
    return {"finalTranscript": "".join(texts).strip(),
            "elapsed_s": elapsed, "rtf": elapsed / duration,
            "first_yield_s": first, "detected_language": info.language}


def score(run, definition):
    with tempfile.TemporaryDirectory() as tmp:
        p = Path(tmp) / "report.json"
        p.write_text(json.dumps(run, ensure_ascii=False), encoding="utf-8")
        result = subprocess.run(
            ["node", str(ROOT / "tools/score-benchmark-report.mjs"),
             str(p), str(definition)], check=True, capture_output=True,
            text=True, encoding="utf-8")
    return json.loads(result.stdout)


def scrub_score(score_result):
    """Keep metrics and match flags, but never persist recognized/reference text."""
    clean = dict(score_result)
    clean.pop("finalTranscript", None)
    cer = score_result.get("cer") or {}
    clean["cer"] = {key: cer[key] for key in ("edits", "referenceCharacters", "value")
                    if key in cer}
    for key in ("keyFields", "utteranceCoverage"):
        section = score_result.get(key)
        if not isinstance(section, dict):
            continue
        safe = {name: value for name, value in section.items()
                if name not in {"normalizedHypothesis", "normalizedReference", "matchedVariant"}}
        fields = section.get("fields")
        if isinstance(fields, list):
            safe["fields"] = [{name: item[name] for name in ("id", "label", "matched") if name in item}
                              for item in fields if isinstance(item, dict)]
        clean[key] = safe
    return clean


def model_artifact_info(model):
    path = Path(model)
    candidate = path if path.is_file() else path / "model.bin"
    if not candidate.is_file():
        return None
    digest = hashlib.sha256()
    with candidate.open("rb") as source:
        for block in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(block)
    return {"file": candidate.name, "size_bytes": candidate.stat().st_size,
            "sha256": digest.hexdigest()}


def activate_runtime_dll_dirs(directories):
    """Register existing CUDA runtime DLL directories before importing CTranslate2."""
    site_packages = Path(sysconfig.get_paths().get("purelib", ""))
    discovered = sorted((site_packages / "nvidia").glob("*/bin"))
    explicit = []
    for directory in directories:
        path = Path(directory).resolve()
        if not path.is_dir():
            raise FileNotFoundError("runtime DLL directory unavailable")
        explicit.append(path)
    dll_dirs = []
    seen = set()
    for path in discovered + explicit:
        key = os.path.normcase(str(path))
        if path.is_dir() and key not in seen:
            seen.add(key)
            dll_dirs.append(path)
    os.environ["PATH"] = os.pathsep.join(
        [*(str(folder) for folder in dll_dirs), os.environ.get("PATH", "")])
    handles = []
    add_directory = getattr(os, "add_dll_directory", None)
    if add_directory:
        for folder in dll_dirs:
            handles.append(add_directory(str(folder)))
    libraries = []
    if hasattr(ctypes, "WinDLL"):
        for folder in discovered:
            cudnn = folder / "cudnn64_9.dll"
            if cudnn.is_file():
                libraries.append(ctypes.WinDLL(str(cudnn)))
                break
    return handles, libraries


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", required=True, help="Local directory or model ID")
    parser.add_argument("--device", choices=["cpu", "cuda"], required=True)
    parser.add_argument("--compute-type", required=True)
    parser.add_argument("--device-index", type=int, default=0)
    parser.add_argument("--beam-size", type=int, default=5)
    parser.add_argument("--cpu-threads", type=int, default=0,
                        help="CTranslate2 CPU threads; 0 uses the runtime default")
    parser.add_argument("--ffmpeg", default=shutil.which("ffmpeg"),
                        help="existing FFmpeg executable used to produce Edison-compatible 16 kHz PCM")
    parser.add_argument("--runtime-dll-dir", action="append", default=[],
                        help="existing CUDA runtime DLL directory; may be repeated on Windows")
    parser.add_argument("--repeats", type=int, default=3)
    parser.add_argument("--vad", action="store_true")
    parser.add_argument("--initial-prompt", default="")
    parser.add_argument("--no-condition-on-previous-text", dest="condition_on_previous_text",
                        action="store_false", default=True)
    parser.add_argument("--allow-download", action="store_true")
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    if args.repeats < 1 or args.beam_size < 1 or args.device_index < 0 or args.cpu_threads < 0:
        parser.error("positive repeats/beam size and nonnegative device index required")
    if args.out.exists():
        parser.error("output already exists; use a new path")
    try:
        dll_handles, runtime_libraries = activate_runtime_dll_dirs(args.runtime_dll_dir)
    except (FileNotFoundError, OSError) as exc:
        parser.error(str(exc))
    spec, wav, duration = load_fixture(BENCHMARK)
    if not args.ffmpeg:
        raise RuntimeError("FFmpeg unavailable; pass the existing local executable with --ffmpeg")
    audio, decode_s = decode_audio_ffmpeg(args.ffmpeg, wav)
    gpu_sampler = GpuSampler()
    gpu_sampler.start()
    try:
        import ctranslate2
        from faster_whisper import WhisperModel
        if args.device == "cuda" and ctranslate2.get_cuda_device_count() <= args.device_index:
            raise RuntimeError("Requested CUDA device unavailable; no CPU fallback")
        available = ctranslate2.get_supported_compute_types(args.device, args.device_index)
        if args.compute_type not in available:
            raise RuntimeError("Requested compute type unsupported: " + str(available))
        start = time.perf_counter()
        model = WhisperModel(args.model, device=args.device,
                             device_index=args.device_index,
                             compute_type=args.compute_type,
                             cpu_threads=args.cpu_threads if args.device == "cpu" else 0,
                             local_files_only=not args.allow_download)
        load_s = time.perf_counter() - start
        actual_device = str(model.model.device)
        if actual_device != args.device:
            raise RuntimeError("Unexpected device: " + actual_device)
        runs = []
        for i in range(args.repeats + 1):
            run = run_inference(model, audio, duration, args.beam_size, args.vad,
                                args.initial_prompt, args.condition_on_previous_text)
            run["phase"] = "first_inference" if i == 0 else "warm"
            run["score"] = scrub_score(score(run, BENCHMARK))
            run.pop("finalTranscript", None)
            runs.append(run)
    finally:
        gpu_sampler.stop()
    gpu_telemetry = gpu_sampler.summary()
    runner_commit = subprocess.run(
        ["git", "-C", str(ROOT), "rev-parse", "HEAD"], capture_output=True,
        text=True, check=False).stdout.strip() or None
    runner_dirty = bool(subprocess.run(
        ["git", "-C", str(ROOT), "status", "--porcelain"], capture_output=True,
        text=True, check=False).stdout.strip())
    model_path = Path(args.model)
    result = {
        "schema": "hearlens-digital-asr-baseline-v1",
        "mode": "offline_full_file_not_streaming",
        "source_id": spec["sourceId"], "source_sha256": spec["audioSha256"],
        "audio_duration_s": duration,
        "model": model_path.name if model_path.exists() else args.model,
        "model_artifact": model_artifact_info(args.model),
        "requested_device": args.device, "actual_device": actual_device,
        "device_index": args.device_index, "compute_type": args.compute_type,
        "beam_size": args.beam_size, "vad": args.vad,
        "cpu_threads": args.cpu_threads if args.device == "cpu" else None,
        **prompt_metadata(args.initial_prompt),
        "condition_on_previous_text": args.condition_on_previous_text,
        "ffmpeg_decode_s": decode_s, "model_load_s": load_s,
        "platform": f"{platform.system()} {platform.release()}",
        "python": platform.python_version(), "runner_commit": runner_commit,
        "runner_dirty": runner_dirty,
        "faster_whisper": importlib.metadata.version("faster-whisper"),
        "ctranslate2": importlib.metadata.version("ctranslate2"),
        "gpu_telemetry": gpu_telemetry,
        "runs": runs}
    args.out.parent.mkdir(parents=True, exist_ok=True)
    with args.out.open("x", encoding="utf-8") as f:
        json.dump(result, f, ensure_ascii=False, indent=2)
    print("Saved", args.out)


class SelfTest(unittest.TestCase):
    def test_fixture(self):
        spec, wav, duration = load_fixture(BENCHMARK)
        self.assertEqual(spec["sourceId"], "zh-tw-regression-v2")
        self.assertTrue(wav.is_file())
        self.assertGreater(duration, 0)

    def test_existing_scorer(self):
        spec, _, _ = load_fixture(BENCHMARK)
        result = score({"finalTranscript": spec["referenceText"]}, BENCHMARK)
        self.assertEqual(result["cer"]["value"], 0)
        self.assertEqual(result["keyFields"]["accuracy"], 1)

    def test_score_scrubber_drops_recognized_and_reference_text(self):
        clean = scrub_score({
            "finalTranscript": "recognized words",
            "cer": {"edits": 1, "referenceCharacters": 10, "value": 0.1,
                    "normalizedHypothesis": "recognizedwords", "normalizedReference": "reference"},
            "keyFields": {"matched": 1, "total": 1, "accuracy": 1.0,
                          "fields": [{"id": "date", "label": "Date", "matched": True,
                                     "matchedVariant": "2026-01-01"}]},
        })
        self.assertNotIn("finalTranscript", clean)
        self.assertNotIn("normalizedHypothesis", clean["cer"])
        self.assertNotIn("normalizedReference", clean["cer"])
        self.assertNotIn("matchedVariant", clean["keyFields"]["fields"][0])
        self.assertEqual(clean["cer"]["value"], 0.1)

    def test_prompt_metadata_does_not_persist_prompt_content(self):
        prompt = "private hotword"
        metadata = prompt_metadata(prompt)
        self.assertNotIn(prompt, json.dumps(metadata))
        self.assertEqual(metadata["initial_prompt_characters"], len(prompt))
        self.assertEqual(metadata["initial_prompt_sha256"], hashlib.sha256(prompt.encode("utf-8")).hexdigest())

    def test_runtime_dll_directory_is_registered_before_cuda_import(self):
        from unittest.mock import patch
        with tempfile.TemporaryDirectory() as directory:
            handle = object()
            with patch.object(sysconfig, "get_paths", return_value={"purelib": directory}), \
                    patch.dict(os.environ, {"PATH": "existing-path"}), \
                    patch.object(os, "add_dll_directory", return_value=handle, create=True) as add_directory:
                handles, libraries = activate_runtime_dll_dirs([directory])
                registered_path = os.environ["PATH"]
        self.assertEqual(handles, [handle])
        self.assertEqual(libraries, [])
        add_directory.assert_called_once_with(str(Path(directory).resolve()))
        self.assertTrue(registered_path.startswith(str(Path(directory).resolve()) + os.pathsep))

    def test_gpu_sampler_rejects_malformed_sample(self):
        self.assertIsNone(parse_gpu_sample("N/A, N/A, N/A, N/A"))

    def test_empty_speech_is_not_successful_recognition(self):
        from types import SimpleNamespace
        class FakeModel:
            def transcribe(self, *args, **kwargs):
                return iter([]), SimpleNamespace(language="zh")
        run = run_inference(FakeModel(), "unused.wav", 1, 5, False)
        self.assertEqual(run["finalTranscript"], "")
        self.assertIsNone(run["first_yield_s"])
        self.assertEqual(score(run, BENCHMARK)["cer"]["value"], 1)

    def test_decode_controls_match_edison_worker_options(self):
        from types import SimpleNamespace
        class FakeModel:
            def transcribe(self, *args, **kwargs):
                self.kwargs = kwargs
                segment = SimpleNamespace(text=" test ")
                return iter([segment]), SimpleNamespace(language="zh")
        model = FakeModel()
        run_inference(model, "unused.wav", 1, 5, True,
                      "以下是臺灣繁體中文的語音逐字稿。", False)
        self.assertEqual(model.kwargs["beam_size"], 5)
        self.assertTrue(model.kwargs["vad_filter"])
        self.assertEqual(model.kwargs["initial_prompt"], "以下是臺灣繁體中文的語音逐字稿。")
        self.assertFalse(model.kwargs["condition_on_previous_text"])


if __name__ == "__main__":
    import sys
    if sys.argv[1:] == ["--self-test"]:
        unittest.main(argv=[sys.argv[0]], verbosity=2)
    else:
        main()
