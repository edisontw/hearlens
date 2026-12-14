"""Measure a local HearLens WAV through the Edison transcription API.

This is an offline-file API benchmark, not a streaming or microphone test.
The request is sent only to a loopback Edison service and each created task
is deleted after its result metadata and scores have been collected.
"""
from __future__ import annotations

import argparse
import csv
import hashlib
import importlib.metadata
import io
import json
import math
import platform
from pathlib import Path
import shutil
import statistics
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.parse
import urllib.request
import uuid

sys.path.insert(0, str(Path(__file__).resolve().parent))
from benchmark import BENCHMARK, load_fixture, score as score_transcript

ROOT = Path(__file__).resolve().parents[2]


class ApiFailure(RuntimeError):
    def __init__(self, code: str):
        super().__init__(code)
        self.code = code


def is_loopback_url(value: str) -> bool:
    parsed = urllib.parse.urlsplit(value)
    if parsed.scheme != "http" or parsed.username or parsed.password:
        return False
    try:
        address = parsed.hostname
        if address == "localhost":
            return True
        import ipaddress
        return bool(address and ipaddress.ip_address(address).is_loopback)
    except ValueError:
        return False


def percentile(values: list[float], quantile: float) -> float | None:
    if not values:
        return None
    ordered = sorted(values)
    position = (len(ordered) - 1) * quantile
    lower = math.floor(position)
    upper = math.ceil(position)
    if lower == upper:
        return ordered[lower]
    return ordered[lower] + (ordered[upper] - ordered[lower]) * (position - lower)


def parse_gpu_sample(line: str) -> dict | None:
    try:
        row = next(csv.reader([line], skipinitialspace=True))
        if len(row) < 4:
            return None
        return {
            "timestamp": row[0].strip(),
            "memory_total_mib": int(row[1].strip()),
            "memory_used_mib": int(row[2].strip()),
            "utilization_gpu_pct": int(row[3].strip()),
        }
    except (StopIteration, ValueError, csv.Error):
        return None


class GpuSampler:
    def __init__(self) -> None:
        self.samples: list[dict] = []
        self.process: subprocess.Popen | None = None
        self.reader: threading.Thread | None = None
        self.error: str | None = None

    def start(self) -> None:
        executable = shutil.which("nvidia-smi")
        if not executable:
            self.error = "nvidia_smi_unavailable"
            return
        try:
            self.process = subprocess.Popen(
                [executable, "--query-gpu=timestamp,memory.total,memory.used,utilization.gpu",
                 "--format=csv,noheader,nounits", "--loop-ms=200"],
                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                text=True, encoding="utf-8", errors="replace", bufsize=1,
            )
        except OSError:
            self.error = "nvidia_smi_start_failed"
            self.process = None
            return

        def read_samples() -> None:
            assert self.process and self.process.stdout
            for line in self.process.stdout:
                sample = parse_gpu_sample(line)
                if sample:
                    self.samples.append(sample)

        self.reader = threading.Thread(target=read_samples, daemon=True)
        self.reader.start()

    def stop(self) -> None:
        if self.process and self.process.poll() is None:
            self.process.terminate()
            try:
                self.process.wait(timeout=3)
            except subprocess.TimeoutExpired:
                self.process.kill()
                self.process.wait(timeout=3)
        if self.reader:
            self.reader.join(timeout=3)

    def summary(self) -> dict:
        util = [x["utilization_gpu_pct"] for x in self.samples]
        used = [x["memory_used_mib"] for x in self.samples]
        total = [x["memory_total_mib"] for x in self.samples]
        return {
            "sample_count": len(self.samples),
            "sampling_error": self.error,
            "gpu_utilization_avg_pct": round(statistics.mean(util), 1) if util else None,
            "gpu_utilization_max_pct": max(util) if util else None,
            "host_vram_start_used_mib": used[0] if used else None,
            "host_vram_peak_used_mib": max(used) if used else None,
            "host_vram_end_used_mib": used[-1] if used else None,
            "vram_total_mib": max(total) if total else None,
        }


def http_request(url: str, *, method: str = "GET", body: bytes | None = None,
                 headers: dict[str, str] | None = None, timeout: float = 30) -> tuple[int, bytes, object]:
    req = urllib.request.Request(url, data=body, method=method, headers=headers or {})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as response:
            return response.status, response.read(), response.headers
    except urllib.error.HTTPError as error:
        return error.code, error.read(), error.headers
    except (urllib.error.URLError, TimeoutError) as exc:
        raise ApiFailure(type(exc).__name__.lower()) from exc


def json_request(base: str, path: str, *, method: str = "GET",
                 body: bytes | None = None, headers: dict[str, str] | None = None,
                 timeout: float = 30) -> tuple[dict, object]:
    status, raw, response_headers = http_request(
        base + path, method=method, body=body, headers=headers, timeout=timeout
    )
    if status >= 400:
        raise ApiFailure(f"http_{status}")
    try:
        value = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise ApiFailure("invalid_json_response") from exc
    if not isinstance(value, dict):
        raise ApiFailure("non_object_json_response")
    return value, response_headers


def multipart_body(wav_bytes: bytes, fields: dict[str, str]) -> tuple[bytes, str]:
    boundary = "----HearLensEdison" + uuid.uuid4().hex
    chunks = []
    for key, value in fields.items():
        chunks.append(
            f"--{boundary}\r\nContent-Disposition: form-data; name=\"{key}\"\r\n\r\n{value}\r\n".encode()
        )
    chunks.append(
        f"--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; "
        "filename=\"zh-tw-regression-v2.wav\"\r\nContent-Type: audio/wav\r\n\r\n".encode()
    )
    chunks.extend([wav_bytes, f"\r\n--{boundary}--\r\n".encode()])
    return b"".join(chunks), boundary


def lookup_task_id(base: str, key: str) -> str | None:
    try:
        payload, _ = json_request(
            base, "/api/v1/tasks/by-idempotency-key",
            headers={"Idempotency-Key": key}, timeout=10,
        )
        return str(payload.get("task", {}).get("id") or "") or None
    except Exception:
        return None


def scrub_score(score: dict) -> dict:
    """Keep metric values and labels, but never persist recognized/reference text."""
    clean = dict(score)
    clean.pop("finalTranscript", None)
    cer = score.get("cer") or {}
    clean["cer"] = {k: cer[k] for k in ("edits", "referenceCharacters", "value") if k in cer}
    for key in ("keyFields", "utteranceCoverage"):
        section = score.get(key)
        if not isinstance(section, dict):
            continue
        safe = {k: v for k, v in section.items()
                if k not in {"normalizedHypothesis", "normalizedReference", "matchedVariant"}}
        fields = section.get("fields")
        if isinstance(fields, list):
            safe["fields"] = [{k: item[k] for k in ("id", "label", "matched") if k in item}
                              for item in fields if isinstance(item, dict)]
        clean[key] = safe
    return clean


def transcribe_once(base: str, wav_bytes: bytes, duration: float, args,
                    run_index: int) -> dict:
    key = str(uuid.uuid4())
    body, boundary = multipart_body(wav_bytes, {
        "model": args.model,
        "language": args.language,
        "response_format": "json",
        "task_class": "interactive",
    })
    sampler = GpuSampler()
    task_id = None
    started = time.perf_counter()
    sampler.start()
    try:
        status, raw, headers = http_request(
            base + "/v1/audio/transcriptions", method="POST", body=body,
            headers={"Content-Type": f"multipart/form-data; boundary={boundary}",
                     "Idempotency-Key": key},
            timeout=args.timeout,
        )
        api_wall_s = time.perf_counter() - started
        sampler.stop()
        if status >= 400:
            raise ApiFailure(f"http_{status}")
        try:
            response = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise ApiFailure("invalid_transcription_json") from exc
        if not isinstance(response, dict):
            raise ApiFailure("non_object_transcription_json")
        task_id = headers.get("X-Edison-Task-Id")
        if not task_id:
            task_id = lookup_task_id(base, key)
        if not task_id:
            raise ApiFailure("task_id_missing")
        detail, _ = json_request(base, f"/api/v1/tasks/{urllib.parse.quote(task_id)}")
        result = detail.get("result") or {}
        task = detail.get("task") or {}
        text = str(response.get("text") or "")
        if not text and isinstance(result.get("segments"), list):
            text = "\n".join(str(s.get("text") or "") for s in result["segments"])
        score = scrub_score(score_transcript({"finalTranscript": text}, BENCHMARK))
        try:
            pipeline_timings = json.loads(headers.get("X-Edison-Timings", "{}"))
            if not isinstance(pipeline_timings, dict):
                pipeline_timings = {}
        except json.JSONDecodeError:
            pipeline_timings = {}
        result_timings = result.get("pipeline_timings")
        if isinstance(result_timings, dict):
            pipeline_timings = {**result_timings, **pipeline_timings}
        duration_s = float(result.get("duration_seconds") or duration)
        elapsed_s = float(result.get("elapsed_seconds") or api_wall_s)
        cache_hit = result.get("asr_model_cache_hit")
        if cache_hit is None:
            cache_hit = task.get("asr_model_cache_hit")
        model_load_ms = (
            result_timings.get("worker_model_load_ms")
            if isinstance(result_timings, dict) else None
        )
        if model_load_ms is None:
            model_load_ms = pipeline_timings.get("worker_model_load_ms")
        cache_hit_source = "api" if cache_hit is not None else "not_reported"
        if cache_hit is None and run_index > 0 and model_load_ms == 0.0:
            cache_hit = True
            cache_hit_source = "inferred_zero_worker_load_on_repeat"
        model_load_or_health_ms = pipeline_timings.get("model_load_or_health_ms")
        run = {
            "phase": "first_request" if run_index == 0 else "repeat_request",
            "api_wall_s": round(api_wall_s, 3),
            "worker_elapsed_s": round(elapsed_s, 3),
            "audio_duration_s": round(duration_s, 3),
            "rtf": round(elapsed_s / duration_s, 4) if duration_s > 0 else None,
            "detected_language": result.get("detected_language") or response.get("language"),
            "engine": result.get("engine"),
            "model": result.get("model_id") or response.get("model") or args.model,
            "actual_device": result.get("device"),
            "compute_type": result.get("compute_type"),
            "model_cache_hit": cache_hit,
            "model_cache_hit_source": cache_hit_source,
            "model_load_ms": model_load_ms,
            "model_load_or_health_ms": model_load_or_health_ms,
            "gpu_start_used_mib": (result.get("gpu_start") or {}).get("used_mb"),
            "edison_gpu_peak_used_mib": result.get("gpu_peak_used_mb"),
            "segment_count": len(result.get("segments") or response.get("segments") or []),
            "transcript_characters": len(text),
            "score": score,
            "pipeline_timings_ms": pipeline_timings,
            "gpu_samples": sampler.summary(),
            "task_cleanup": "PENDING",
        }
        if not device_matches(run["actual_device"], args.expected_device):
            run["execution_error"] = "device_mismatch"
        elif args.expected_compute_type and run["compute_type"] != args.expected_compute_type:
            run["execution_error"] = "compute_type_mismatch"
        else:
            run["execution_error"] = None
        return run
    finally:
        sampler.stop()
        if not task_id:
            task_id = lookup_task_id(base, key)
        if task_id:
            try:
                json_request(base, f"/api/v1/tasks/{urllib.parse.quote(task_id)}", method="DELETE")
                status_code, _, _ = http_request(
                    base + f"/api/v1/tasks/{urllib.parse.quote(task_id)}", timeout=10
                )
                if status_code == 404:
                    pass
                else:
                    raise ApiFailure("task_delete_not_confirmed")
                if "run" in locals():
                    run["task_cleanup"] = "PASS"
            except Exception:
                if "run" in locals():
                    run["task_cleanup"] = "FAIL"


def api_smoke(base: str, model: str) -> dict:
    health, _ = json_request(base, "/api/v1/health")
    if health.get("status") != "ok" or health.get("local_only") is not True or health.get("host") != "127.0.0.1":
        raise ApiFailure("service_not_local_ready")
    gpu, _ = json_request(base, "/api/v1/gpu")
    if gpu.get("available") is not True or "RTX 3060" not in str(gpu.get("name", "")):
        raise ApiFailure("rtx_3060_not_ready")
    models, _ = json_request(base, "/api/v1/models")
    selected = next((x for x in models.get("items", [])
                     if x.get("id") == model and x.get("kind") == "asr"), None)
    if not selected or selected.get("status") != "ready":
        raise ApiFailure("model_not_ready")
    queue, _ = json_request(base, "/api/v1/queue")
    if int(queue.get("active", 0)) != 0 or int(queue.get("queued", 0)) != 0:
        raise ApiFailure("edison_queue_not_idle")
    build = health.get("build") if isinstance(health.get("build"), dict) else {}
    return {
        "service_ready": True,
        "local_only": True,
        "gpu_name": gpu.get("name"),
        "gpu_total_mib": gpu.get("total_mb"),
        "gpu_used_mib_at_start": gpu.get("used_mb"),
        "model_ready": True,
        "edison_build_commit": build.get("source_commit_sha"),
        "edison_build_dirty_state": build.get("dirty_state"),
    }


def is_warm_run(run: dict) -> bool:
    return bool(
        run.get("model_cache_hit") is True
        or (run.get("phase") == "repeat_request" and run.get("model_load_ms") == 0.0)
    )


def device_matches(actual: object, expected: str) -> bool:
    value = str(actual or "").strip().lower()
    target = expected.strip().lower()
    if target == "cuda":
        return value == "cuda" or value.startswith("cuda:")
    if target == "vulkan":
        return value == "vulkan" or value.startswith("vulkan:")
    return value == target


def summarize(runs: list[dict], execution_status: str, smoke: dict | None,
              failure_code: str | None) -> dict:
    cer = [float(x["score"]["cer"]["value"]) for x in runs
           if x.get("score", {}).get("cer", {}).get("value") is not None]
    keys = [float(x["score"]["keyFields"]["accuracy"]) for x in runs
            if x.get("score", {}).get("keyFields", {}).get("accuracy") is not None]
    warm = [x for x in runs if is_warm_run(x)]
    warm_rtf = [float(x["rtf"]) for x in warm if x.get("rtf") is not None]
    repeat_worker_rtf = [
        float(x["rtf"]) for x in runs
        if x.get("phase") == "repeat_request" and x.get("rtf") is not None
    ]
    coverage = [float(x["score"]["utteranceCoverage"]["accuracy"]) for x in runs
                if x.get("score", {}).get("utteranceCoverage", {}).get("accuracy") is not None]
    api_walls = [float(x["api_wall_s"]) for x in runs if x.get("api_wall_s") is not None]
    gates = {
        "taiwan_mandarin_cer_le_0_15": "NOT TESTED" if not cer else ("PASS" if statistics.mean(cer) <= 0.15 else "FAIL"),
        "key_information_accuracy_ge_0_95": "NOT TESTED" if not keys else ("PASS" if statistics.mean(keys) >= 0.95 else "FAIL"),
        "warm_rtf_lt_0_5": "NOT TESTED" if not warm_rtf else ("PASS" if percentile(warm_rtf, 0.95) < 0.5 else "FAIL"),
        "first_caption_latency_p95_le_1_5s": "NOT TESTED",
        "final_caption_latency_p95_le_2_5s": "NOT TESTED",
    }
    return {
        "schema": "hearlens-edison-api-asr-benchmark-v1",
        "mode": "offline_file_via_edison_sync_api_not_streaming",
        "execution_status": execution_status,
        "quality_gates": gates,
        "failure_code": failure_code,
        "service": smoke,
        "source_id": None,
        "source_sha256": None,
        "runs": runs,
        "summary": {
            "runs": len(runs),
            "mean_cer": round(statistics.mean(cer), 4) if cer else None,
            "mean_key_information_accuracy": round(statistics.mean(keys), 4) if keys else None,
            "mean_utterance_coverage_accuracy": round(statistics.mean(coverage), 4) if coverage else None,
            "warm_rtf_p95_n": len(warm_rtf),
            "warm_rtf_p95": round(percentile(warm_rtf, 0.95), 4) if warm_rtf else None,
            "repeat_worker_rtf_p95_n": len(repeat_worker_rtf),
            "repeat_worker_rtf_p95": round(percentile(repeat_worker_rtf, 0.95), 4) if repeat_worker_rtf else None,
            "api_wall_p95_n": len(api_walls),
            "api_wall_p95_s": round(percentile(api_walls, 0.95), 3) if api_walls else None,
            "model_load_ms_first_request": runs[0].get("model_load_ms") if runs else None,
            "model_load_or_health_ms_first_request": runs[0].get("model_load_or_health_ms") if runs else None,
        },
        "streaming_first_caption_latency": "NOT TESTED",
        "streaming_final_caption_latency": "NOT TESTED",
        "audio_retained_after_task_deletion": (
            None if not runs else any(x.get("task_cleanup") != "PASS" for x in runs)
        ),
        "python": platform.python_version(),
        "os": f"{platform.system()} {platform.release()}",
    }


def write_report(path: Path, report: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("x", encoding="utf-8") as output:
        json.dump(report, output, ensure_ascii=False, indent=2)
        output.write("\n")


def run(args) -> int:
    if not is_loopback_url(args.base_url):
        raise ApiFailure("non_loopback_url_refused")
    spec, wav, duration = load_fixture(BENCHMARK)
    wav_bytes = wav.read_bytes()
    smoke = api_smoke(args.base_url.rstrip("/"), args.model)
    runs = []
    failure_code = None
    try:
        for index in range(args.repeats + 1):
            try:
                result = transcribe_once(args.base_url.rstrip("/"), wav_bytes, duration, args, index)
                runs.append(result)
                if result["task_cleanup"] != "PASS":
                    failure_code = "task_cleanup_failed"
                    break
                if result.get("execution_error"):
                    failure_code = result["execution_error"]
                    break
            except ApiFailure as exc:
                failure_code = exc.code
                break
    except Exception as exc:
        failure_code = type(exc).__name__.lower()
    report = summarize(runs, "PASS" if failure_code is None else "FAIL", smoke, failure_code)
    report["source_id"] = spec["sourceId"]
    report["source_sha256"] = spec["audioSha256"]
    report["audio_duration_s"] = round(duration, 3)
    report["model_requested"] = args.model
    report["language_hint"] = args.language
    report["expected_device"] = args.expected_device
    report["expected_compute_type"] = args.expected_compute_type
    report["requested_repeats"] = args.repeats
    report["runs_completed"] = len(runs)
    report["build_commit"] = subprocess.run(
        ["git", "-C", str(ROOT), "rev-parse", "HEAD"],
        capture_output=True, text=True, check=False,
    ).stdout.strip() or None
    report["build_dirty"] = bool(subprocess.run(
        ["git", "-C", str(ROOT), "status", "--porcelain"],
        capture_output=True, text=True, check=False,
    ).stdout.strip())
    if args.out.exists():
        raise ApiFailure("output_already_exists")
    write_report(args.out, report)
    print(json.dumps({
        "report": str(args.out),
        "execution_status": report["execution_status"],
        "failure_code": failure_code,
        "runs_completed": report["runs_completed"],
        "quality_gates": report["quality_gates"],
        "summary": report["summary"],
    }, ensure_ascii=False))
    return 0 if failure_code is None else 1


class SelfTest(unittest.TestCase):
    def test_loopback_only(self):
        self.assertTrue(is_loopback_url("http://127.0.0.1:8767"))
        self.assertTrue(is_loopback_url("http://localhost:8767"))
        self.assertFalse(is_loopback_url("https://127.0.0.1:8767"))
        self.assertFalse(is_loopback_url("http://example.com:8767"))

    def test_percentile(self):
        self.assertAlmostEqual(percentile([1.0, 2.0, 3.0, 4.0], 0.95), 3.85)
        self.assertIsNone(percentile([], 0.95))

    def test_zero_worker_load_on_repeat_counts_as_warm(self):
        run = {
            "phase": "repeat_request", "model_cache_hit": None,
            "model_load_ms": 0.0, "rtf": 0.03,
            "score": {"cer": {"value": 0.1},
                      "keyFields": {"accuracy": 1.0}},
        }
        report = summarize([run], "PASS", None, None)
        self.assertEqual(report["summary"]["warm_rtf_p95_n"], 1)
        self.assertAlmostEqual(report["summary"]["warm_rtf_p95"], 0.03)

    def test_gpu_sample_parser(self):
        sample = parse_gpu_sample("2026/12/14 00:00:00.000, 12288, 2048, 35")
        self.assertEqual(sample["memory_used_mib"], 2048)
        self.assertIsNone(parse_gpu_sample("N/A, N/A, N/A, N/A"))

    def test_expected_device_matches_cuda_and_vulkan_explicitly(self):
        self.assertTrue(device_matches("CUDA:0", "cuda"))
        self.assertTrue(device_matches("vulkan", "vulkan"))
        self.assertFalse(device_matches("cpu", "cuda"))
        self.assertFalse(device_matches("cuda", "vulkan"))

    def test_repeat_worker_rtf_and_coverage_do_not_claim_model_warm(self):
        score = {
            "cer": {"value": 0.0426},
            "keyFields": {"accuracy": 1.0},
            "utteranceCoverage": {"accuracy": 7 / 9},
        }
        runs = [
            {"phase": "first_request", "rtf": 0.1465,
             "model_load_or_health_ms": 3895.1, "score": score},
            {"phase": "repeat_request", "rtf": 0.0502,
             "model_cache_hit": None, "model_load_ms": None,
             "model_load_or_health_ms": 32.8, "score": score},
        ]
        report = summarize(runs, "PASS", None, None)
        summary = report["summary"]
        self.assertEqual(summary["warm_rtf_p95_n"], 0)
        self.assertEqual(summary["repeat_worker_rtf_p95_n"], 1)
        self.assertAlmostEqual(summary["repeat_worker_rtf_p95"], 0.0502)
        self.assertEqual(summary["model_load_or_health_ms_first_request"], 3895.1)
        self.assertAlmostEqual(summary["mean_utterance_coverage_accuracy"], 7 / 9, places=4)

    def test_scrub_score_drops_text(self):
        value = scrub_score({
            "finalTranscript": "private text",
            "cer": {"edits": 1, "referenceCharacters": 10, "value": 0.1,
                    "normalizedReference": "ref", "normalizedHypothesis": "hyp"},
            "keyFields": {"accuracy": 1.0, "fields": [
                {"id": "date", "label": "Date", "matched": True, "matchedVariant": "2026-01-01"}]},
            "utteranceCoverage": {"fields": []},
        })
        self.assertNotIn("finalTranscript", value)
        self.assertNotIn("normalizedHypothesis", value["cer"])
        self.assertNotIn("matchedVariant", value["keyFields"]["fields"][0])

    def test_fixture_sha(self):
        spec, wav, duration = load_fixture(BENCHMARK)
        self.assertEqual(spec["sourceId"], "zh-tw-regression-v2")
        self.assertEqual(hashlib.sha256(wav.read_bytes()).hexdigest(), spec["audioSha256"])
        self.assertGreater(duration, 0)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base-url", default="http://127.0.0.1:8767")
    parser.add_argument("--model", default="whisper-large-v3-turbo")
    parser.add_argument("--language", default="zh")
    parser.add_argument("--expected-device", choices=("cuda", "vulkan", "cpu"), default="cuda",
                        help="backend that the service must report; default requires CUDA")
    parser.add_argument("--expected-compute-type", default="float16")
    parser.add_argument("--no-compute-type-check", action="store_true",
                        help="skip the CTranslate2 compute-type check for other engines")
    parser.add_argument("--repeats", type=int, default=3,
                        help="number of warm repeats after the first request")
    parser.add_argument("--timeout", type=float, default=900)
    parser.add_argument("--out", type=Path)
    parser.add_argument("--self-test", action="store_true")
    args = parser.parse_args()
    if args.no_compute_type_check:
        args.expected_compute_type = None
    if args.self_test:
        unittest.main(argv=[sys.argv[0]], verbosity=2)
        return 0
    if args.repeats < 0 or args.timeout <= 0 or args.out is None:
        parser.error("provide --out, nonnegative repeats, and positive timeout")
    try:
        return run(args)
    except ApiFailure as exc:
        report = summarize([], "BLOCKED", None, exc.code)
        if args.out and not args.out.exists():
            write_report(args.out, report)
        print(json.dumps({"execution_status": report["execution_status"],
                          "failure_code": exc.code, "report": str(args.out)}, ensure_ascii=False),
              file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
