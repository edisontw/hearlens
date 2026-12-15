"""Offline Common Voice 28.0 zh-TW dev/test benchmark. Audio and transcripts stay in memory."""
from __future__ import annotations
import argparse, csv, hashlib, importlib.metadata, json, math, platform, shutil, subprocess, sys, tempfile, time, unicodedata, unittest
from pathlib import Path
HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
sys.path.insert(0, str(HERE))
from benchmark import activate_runtime_dll_dirs, model_artifact_info, prompt_metadata
from gpu_telemetry import GpuSampler
DATASET_ID = "cmxnw5rzt00cr07o0rizo84x3"
RELEASE = "cv-corpus-28.0-2026-12-04"
DATASET = "Common Voice Scripted Speech 28.0 - Chinese (Taiwan)"
URL = "https://mozilladatacollective.com/datasets/" + DATASET_ID
SPLITS = ("train", "dev", "test")
RATE = 16000

def resolve_root(value):
    root = Path(value).resolve()
    for candidate in (root, root / "zh-TW", root / RELEASE / "zh-TW", root / RELEASE):
        if all((candidate / (s + ".tsv")).is_file() for s in SPLITS):
            return candidate
    raise FileNotFoundError("Expected train.tsv, dev.tsv, test.tsv under dataset root")

def read_split(root, split, require_audio=True):
    if split not in SPLITS: raise ValueError("invalid split")
    tsv, clips = root / (split + ".tsv"), (root / "clips").resolve()
    if not tsv.is_file() or not clips.is_dir(): raise FileNotFoundError("split TSV or clips directory missing")
    rows, seen = [], set()
    with tsv.open(encoding="utf-8", newline="") as f:
        reader = csv.DictReader(f, delimiter=chr(9))
        if not reader.fieldnames or not {"client_id", "path", "sentence"}.issubset(reader.fieldnames):
            raise ValueError("required Common Voice columns missing")
        for raw in reader:
            speaker, rel, text = [(raw.get(k) or "").strip() for k in ("client_id", "path", "sentence") ]
            if not speaker or not rel or not text: raise ValueError("empty required Common Voice field")
            if rel in seen: raise ValueError("duplicate clip path")
            seen.add(rel)
            audio = (clips / rel).resolve()
            if not audio.is_relative_to(clips): raise ValueError("clip path escapes clips directory")
            if require_audio and not audio.is_file(): raise FileNotFoundError("split references missing clip")
            rows.append({"client_id": speaker, "path": rel, "sentence": text, "audio_path": audio})
    if not rows: raise ValueError("empty Common Voice split")
    return rows

def audit_splits(root):
    ids = {s: {r["client_id"] for r in read_split(root, s, False)} for s in SPLITS}
    if ids["train"] & ids["dev"] or ids["train"] & ids["test"] or ids["dev"] & ids["test"]:
        raise ValueError("Common Voice train/dev/test speaker splits overlap")
    return {"train_dev_overlap": 0, "train_test_overlap": 0, "dev_test_overlap": 0}

def h(seed, value): return hashlib.sha256((str(seed) + chr(0) + value).encode()).digest()

def select_rows(rows, limit, seed):
    if limit is None or limit >= len(rows): return list(rows)
    if limit < 1: raise ValueError("limit must be positive")
    groups = {}
    for row in rows: groups.setdefault(row["client_id"], []).append(row)
    speakers = sorted(groups, key=lambda s: h(seed, s))
    for speaker in speakers: groups[speaker].sort(key=lambda r: h(seed, r["path"]))
    result, depth = [], 0
    while len(result) < limit:
        added = False
        for speaker in speakers:
            if depth < len(groups[speaker]):
                result.append(groups[speaker][depth]); added = True
                if len(result) == limit: break
        if not added: break
        depth += 1
    return result

def norm(value):
    value = unicodedata.normalize("NFKC", value or "").lower()
    return "".join(c for c in value if not unicodedata.category(c).startswith(("P", "Z")) and not c.isspace())

def distance(a, b):
    if len(a) < len(b): a, b = b, a
    prev = list(range(len(b) + 1))
    for i, x in enumerate(a, 1):
        cur = [i]
        for j, y in enumerate(b, 1): cur.append(min(prev[j] + 1, cur[-1] + 1, prev[j-1] + (x != y)))
        prev = cur
    return prev[-1]

def score(ref, hyp):
    a, b = norm(ref), norm(hyp)
    return distance(a, b), len(a)

def acceptance_status(split, scored, available, cer):
    if split != "test": return "NOT_EVALUATED_DEV_ONLY"
    if scored != available: return "NOT_EVALUATED_SAMPLED_TEST"
    return "PASS" if cer <= 0.15 else "FAIL"
def decode(ffmpeg, path):
    import numpy as np
    started = time.perf_counter()
    res = subprocess.run([ffmpeg, "-nostdin", "-hide_banner", "-loglevel", "error", "-i", str(path),
        "-map", "0:a:0", "-f", "s16le", "-acodec", "pcm_s16le", "-ac", "1", "-ar", str(RATE), "pipe:1"],
        capture_output=True, timeout=60, check=False)
    elapsed = time.perf_counter() - started
    if res.returncode or not res.stdout: raise RuntimeError("audio_decode_failed")
    audio = np.frombuffer(res.stdout, dtype="<i2").astype(np.float32) / 32768.0
    return audio, audio.size / RATE, elapsed

def pct(values, q):
    """Nearest-rank percentile; the report records the sample count."""
    if not values: return None
    return sorted(values)[max(0, math.ceil(q * len(values)) - 1)]

def transcribe(model, audio, args):
    start = time.perf_counter()
    segments, info = model.transcribe(audio, language=None if args.language == "auto" else args.language,
        task="transcribe", beam_size=args.beam_size, vad_filter=args.vad, temperature=0,
        initial_prompt=args.initial_prompt or None,
        condition_on_previous_text=args.condition_on_previous_text)
    texts, first = [], None
    for segment in segments:
        if first is None: first = time.perf_counter() - start
        texts.append(segment.text)
    return "".join(texts).strip(), time.perf_counter()-start, first

def run(args):
    root = resolve_root(args.dataset_root)
    split_audit = audit_splits(root)
    split_rows = read_split(root, args.split)
    rows = select_rows(split_rows, args.limit, args.seed)
    if not args.ffmpeg: raise RuntimeError("FFmpeg unavailable; pass existing local executable")
    model_path = Path(args.model)
    if not model_path.exists(): raise FileNotFoundError("model must exist locally; downloads are disabled")
    dll_handles, runtime_libraries = activate_runtime_dll_dirs(args.runtime_dll_dir)
    gpu = GpuSampler(); gpu.start()
    try:
        import ctranslate2
        from faster_whisper import WhisperModel
        if args.device == "cuda" and ctranslate2.get_cuda_device_count() <= args.device_index:
            raise RuntimeError("CUDA device unavailable; CPU fallback is forbidden")
        if args.compute_type not in ctranslate2.get_supported_compute_types(args.device, args.device_index):
            raise RuntimeError("requested compute type unsupported")
        start = time.perf_counter()
        model = WhisperModel(str(model_path), device=args.device, device_index=args.device_index,
            compute_type=args.compute_type, cpu_threads=args.cpu_threads if args.device == "cpu" else 0,
            local_files_only=True)
        load_s = time.perf_counter()-start
        device, compute = str(model.model.device), str(model.model.compute_type)
        if device != args.device or compute != args.compute_type: raise RuntimeError("loaded device/precision mismatch")
        edits = chars = empty = 0
        audio_s = decode_s = 0.0
        infer, warm_rtf, first = [], [], []
        for i, row in enumerate(rows):
            samples, duration, decoded = decode(args.ffmpeg, row["audio_path"])
            text, elapsed, yield_s = transcribe(model, samples, args)
            e, n = score(row["sentence"], text)
            edits += e; chars += n; empty += text == ""
            audio_s += duration; decode_s += decoded; infer.append(elapsed)
            if yield_s is not None: first.append(yield_s)
            if i and duration: warm_rtf.append(elapsed/duration)
        if not rows or not chars: raise RuntimeError("selected split has no scoreable audio")
    finally:
        gpu.stop()
    commit = subprocess.run(["git", "-C", str(ROOT), "rev-parse", "HEAD"], capture_output=True, text=True).stdout.strip() or None
    dirty = bool(subprocess.run(["git", "-C", str(ROOT), "status", "--porcelain"], capture_output=True, text=True).stdout.strip())
    infer_total = sum(infer)
    cer_value = edits / chars
    cer_gate = acceptance_status(args.split, len(rows), len(split_rows), cer_value)
    return {
        "schema": "hearlens-asr-corpus-benchmark-v1", "run_status": "PASS",
        "mode": "offline_utterance_corpus_not_streaming",
        "acceptance": {"read_speech_cer_<=_0.15": cer_gate,
            "key_information_accuracy": "NOT_APPLICABLE",
            "streaming_latency": "NOT_MEASURED",
            "overall_product_acceptance": "NOT_ESTABLISHED"},
        "metric_definition": {"cer": "NFKC lowercase; remove Unicode punctuation, separators, and whitespace",
            "percentile": "nearest-rank"},
        "dataset": {"id": DATASET_ID, "name": DATASET, "release": RELEASE, "locale": "zh-TW",
            "license": "CC0-1.0", "source_url": URL, "split": args.split,
            "split_rows": len(split_rows), "scored_utterances": len(rows),
            "selection": "full_split" if len(rows) == len(split_rows) else "deterministic_speaker_balanced_sample",
            "seed": args.seed, "speaker_split_audit": split_audit},
        "quality": {"cer": {"edits": edits, "reference_characters": chars, "value": cer_value},
            "empty_hypotheses": empty},
        "timing": {"model_load_s": load_s, "first_inference_s": infer[0],
            "audio_decode_s_total": decode_s, "audio_duration_s_total": audio_s,
            "inference_s_total": infer_total, "aggregate_rtf": infer_total/audio_s if audio_s else None,
            "inference_p50_s": pct(infer, .50), "inference_p95_s": pct(infer, .95),
            "first_segment_yield_p50_s": pct(first, .50), "first_segment_yield_p95_s": pct(first, .95),
            "warm_rtf_p50": pct(warm_rtf, .50), "warm_rtf_p95": pct(warm_rtf, .95),
            "warm_utterance_count": len(warm_rtf)},
        "model": {"name": model_path.name, "artifact": model_artifact_info(model_path),
            "requested_device": args.device, "actual_device": device, "device_index": args.device_index,
            "requested_compute_type": args.compute_type, "actual_compute_type": compute,
            "beam_size": args.beam_size, "vad": args.vad, "language": args.language,
            "condition_on_previous_text": args.condition_on_previous_text,
            **prompt_metadata(args.initial_prompt),
            "cpu_threads": args.cpu_threads if args.device == "cpu" else None},
        "runtime": {"platform": platform.platform(), "python": platform.python_version(),
            "faster_whisper": importlib.metadata.version("faster-whisper"),
            "ctranslate2": importlib.metadata.version("ctranslate2"), "runner_commit": commit,
            "runner_dirty": dirty, "gpu_telemetry": gpu.summary()},
        "privacy": {"audio_copied": False, "transcripts_persisted": False,
            "speaker_identifiers_persisted": False},
    }

def parse_args():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--dataset-root", required=True, type=Path)
    p.add_argument("--split", choices=("dev", "test"), required=True, help="tune on dev; keep test held out")
    p.add_argument("--model", required=True, help="existing local Faster-Whisper model")
    p.add_argument("--device", choices=("cpu", "cuda"), required=True)
    p.add_argument("--compute-type", required=True)
    p.add_argument("--device-index", type=int, default=0)
    p.add_argument("--cpu-threads", type=int, default=0)
    p.add_argument("--beam-size", type=int, default=5)
    p.add_argument("--language", choices=("zh", "en", "auto"), default="zh")
    p.add_argument("--initial-prompt", default="")
    p.add_argument("--no-condition-on-previous-text", dest="condition_on_previous_text", action="store_false", default=True)
    p.add_argument("--vad", action="store_true")
    p.add_argument("--ffmpeg", default=shutil.which("ffmpeg"))
    p.add_argument("--runtime-dll-dir", action="append", default=[])
    p.add_argument("--limit", type=int, help="deterministic speaker-balanced sample")
    p.add_argument("--seed", type=int, default=20261215)
    p.add_argument("--out", required=True, type=Path)
    a = p.parse_args()
    if a.out.exists(): p.error("output exists; choose a new path")
    if a.device_index < 0 or a.cpu_threads < 0 or a.beam_size < 1: p.error("invalid device, thread, or beam value")
    if a.limit is not None and a.limit < 1: p.error("limit must be positive")
    return a

class SelfTest(unittest.TestCase):
    def make_data(self, overlap=False):
        tmp = tempfile.TemporaryDirectory(); self.addCleanup(tmp.cleanup); root = Path(tmp.name)
        (root/"clips").mkdir()
        sets = {"train":[("a","train.mp3","華語")], "dev":[("b","dev.mp3","早安")],
                "test":[("b" if overlap else "c","test.mp3","午安")]}
        for name, records in sets.items():
            with (root/(name+".tsv")).open("w",encoding="utf-8",newline="") as f:
                w=csv.writer(f,delimiter=chr(9)); w.writerow(["client_id","path","sentence"])
                for who, clip, text in records: w.writerow([who,clip,text]); (root/"clips"/clip).write_bytes(b"x")
        return root
    def test_read_and_split_audit(self):
        root=self.make_data(); self.assertEqual(resolve_root(root),root.resolve())
        self.assertEqual(read_split(root,"dev")[0]["sentence"],"早安")
        self.assertEqual(audit_splits(root)["dev_test_overlap"],0)
    def test_overlap_rejected(self):
        with self.assertRaisesRegex(ValueError,"speaker splits overlap"): audit_splits(self.make_data(True))
    def test_sample_is_deterministic_and_balanced(self):
        rows=[{"client_id":s,"path":s+str(i)} for s,n in (("a",3),("b",2),("c",1)) for i in range(n)]
        a,b=select_rows(rows,3,7),select_rows(rows,3,7)
        self.assertEqual([r["path"] for r in a],[r["path"] for r in b])
        self.assertEqual(len({r["client_id"] for r in a}),3)
    def test_cer_normalization(self): self.assertEqual(score("A Ｂ，測試。","ab測試"),(0,4))
    def test_path_traversal_rejected(self):
        root=self.make_data()
        with (root/"dev.tsv").open("w",encoding="utf-8",newline="") as f:
            w=csv.writer(f,delimiter=chr(9)); w.writerow(["client_id","path","sentence"]); w.writerow(["x","../outside.mp3","測試"])
        with self.assertRaisesRegex(ValueError,"escapes"): read_split(root,"dev",False)

    def test_prompt_metadata_does_not_persist_prompt_content(self):
        prompt = "private hotword"
        metadata = prompt_metadata(prompt)
        self.assertNotIn(prompt, json.dumps(metadata))
        self.assertEqual(metadata["initial_prompt_characters"], len(prompt))

    def test_nearest_rank_percentile(self):
        self.assertEqual(pct(list(range(1, 101)), .95), 95)
    def test_cer_gate_requires_full_heldout_split(self):
        self.assertEqual(acceptance_status("dev", 100, 100, .10), "NOT_EVALUATED_DEV_ONLY")
        self.assertEqual(acceptance_status("test", 20, 100, .10), "NOT_EVALUATED_SAMPLED_TEST")
        self.assertEqual(acceptance_status("test", 100, 100, .10), "PASS")
        self.assertEqual(acceptance_status("test", 100, 100, .20), "FAIL")
if __name__ == "__main__":
    if "--self-test" in sys.argv: sys.argv=[sys.argv[0]]; unittest.main(verbosity=2)
    else:
        args=parse_args(); report=run(args); args.out.parent.mkdir(parents=True,exist_ok=True)
        with args.out.open("x",encoding="utf-8") as f: json.dump(report,f,ensure_ascii=False,indent=2); f.write(chr(10))
        print("Saved sanitized aggregate report:",args.out)
