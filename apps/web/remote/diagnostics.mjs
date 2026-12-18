export class CaptionDiagnostics {
  constructor({ now = () => Date.now(), limit = 100 } = {}) {
    this.now = now;
    this.limit = limit;
    this.reset();
  }
  reset() {
    this.started = this.now();
    this.events = [];
    this.latencies = [];
    this.lastPartial = -Infinity;
  }
  record(type, { code = "", latencyMs = null, partial = false } = {}) {
    const at = this.now();
    if (partial && at - this.lastPartial < 1000) return;
    if (partial) this.lastPartial = at;
    const safeCode = typeof code === "string" && /^[a-z0-9-]{1,64}$/.test(code) ? code : "";
    const latency = Number.isFinite(latencyMs) && latencyMs >= 0 ? Math.round(latencyMs) : null;
    if (latency !== null) {
      this.latencies.push(latency);
      if (this.latencies.length > 1000) this.latencies.shift();
    }
    this.events.push({ elapsedMs: Math.max(0, at - this.started), type, code: safeCode, latencyMs: latency });
    if (this.events.length > this.limit) this.events.shift();
  }
  summary() {
    const sorted = [...this.latencies].sort((a, b) => a - b);
    return { count: sorted.length, p95: sorted.length ? sorted[Math.ceil(sorted.length * 0.95) - 1] : null };
  }
}
