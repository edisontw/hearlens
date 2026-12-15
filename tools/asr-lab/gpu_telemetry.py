"""Host-level NVIDIA GPU utilization and VRAM sampling for ASR benchmarks."""
from __future__ import annotations

import csv
import shutil
import statistics
import subprocess
import threading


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
        util = [sample["utilization_gpu_pct"] for sample in self.samples]
        used = [sample["memory_used_mib"] for sample in self.samples]
        total = [sample["memory_total_mib"] for sample in self.samples]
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
