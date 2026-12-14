"""Digital-file ASR baseline; no microphone, playback, or network service."""
import argparse
import hashlib
import importlib.metadata
import json
from pathlib import Path
import platform
import subprocess
import tempfile
import time
import unittest
import wave

ROOT = Path(__file__).resolve().parents[2]
BENCHMARK = ROOT / "testdata/benchmark/zh-tw-regression-v2.json"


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


def run_inference(model, wav, duration, beam_size, vad):
    start = time.perf_counter()
    segments, info = model.transcribe(str(wav), language="zh",
                                      task="transcribe", beam_size=beam_size,
                                      vad_filter=vad, temperature=0)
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


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", required=True, help="Local directory or model ID")
    parser.add_argument("--device", choices=["cpu", "cuda"], required=True)
    parser.add_argument("--compute-type", required=True)
    parser.add_argument("--device-index", type=int, default=0)
    parser.add_argument("--beam-size", type=int, default=5)
    parser.add_argument("--repeats", type=int, default=3)
    parser.add_argument("--vad", action="store_true")
    parser.add_argument("--allow-download", action="store_true")
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    if args.repeats < 1 or args.beam_size < 1 or args.device_index < 0:
        parser.error("positive repeats/beam size and nonnegative device index required")
    if args.out.exists():
        parser.error("output already exists; use a new path")
    spec, wav, duration = load_fixture(BENCHMARK)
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
                         local_files_only=not args.allow_download)
    load_s = time.perf_counter() - start
    actual_device = str(model.model.device)
    if actual_device != args.device:
        raise RuntimeError("Unexpected device: " + actual_device)
    runs = []
    for i in range(args.repeats + 1):
        run = run_inference(model, wav, duration, args.beam_size, args.vad)
        run["phase"] = "first_inference" if i == 0 else "warm"
        run["score"] = score(run, BENCHMARK)
        runs.append(run)
    result = {
        "schema": "hearlens-digital-asr-baseline-v1",
        "mode": "offline_full_file_not_streaming",
        "source_id": spec["sourceId"], "source_sha256": spec["audioSha256"],
        "audio_duration_s": duration, "model": args.model,
        "requested_device": args.device, "actual_device": actual_device,
        "device_index": args.device_index, "compute_type": args.compute_type,
        "beam_size": args.beam_size, "vad": args.vad, "model_load_s": load_s,
        "platform": platform.platform(), "python": platform.python_version(),
        "faster_whisper": importlib.metadata.version("faster-whisper"),
        "ctranslate2": importlib.metadata.version("ctranslate2"),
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

    def test_empty_speech_is_not_successful_recognition(self):
        from types import SimpleNamespace
        class FakeModel:
            def transcribe(self, *args, **kwargs):
                return iter([]), SimpleNamespace(language="zh")
        run = run_inference(FakeModel(), "unused.wav", 1, 5, False)
        self.assertEqual(run["finalTranscript"], "")
        self.assertIsNone(run["first_yield_s"])
        self.assertEqual(score(run, BENCHMARK)["cer"]["value"], 1)


if __name__ == "__main__":
    import sys
    if sys.argv[1:] == ["--self-test"]:
        unittest.main(argv=[sys.argv[0]], verbosity=2)
    else:
        main()
