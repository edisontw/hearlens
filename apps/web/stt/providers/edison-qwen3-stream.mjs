import { captureAudioConstraints } from "./capture-profile.mjs?v=20261129-edison-input-vad1";
import { createEdisonAudioPipeline } from "./edison-audio-pipeline.mjs?v=20261129-edison-input-vad1";
import { resampleLinear, validateEdisonLocalEndpoint } from "./edison-local-asr.mjs?v=20261129-edison-input-vad1";

const MODEL_ID = "qwen3-asr-0.6b-vllm";
const SAMPLE_RATE = 16_000;
const FRAME_SAMPLES = SAMPLE_RATE / 2;
const MAX_CAPTURE_SECONDS = 15 * 60;

async function fetchJson(url, options = {}, timeoutMs = 15_000, fetchImpl = fetch) {
  const upstreamSignal = options.signal;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const abortFromCaller = () => controller.abort();
  if (upstreamSignal?.aborted) abortFromCaller();
  else upstreamSignal?.addEventListener("abort", abortFromCaller, { once: true });
  try {
    const response = await fetchImpl(url, { ...options, credentials: "omit", cache: "no-store",
      signal: controller.signal });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.detail || "Edison 本機 ASR 暫時無法使用。");
    return payload;
  } catch (error) {
    if (error?.name === "AbortError") throw new Error("Edison 本機服務回應逾時；音訊未轉送雲端。");
    if (error?.name === "TypeError") throw new Error("Edison 本機服務連線失敗；音訊未轉送雲端。");
    throw error;
  } finally {
    clearTimeout(timer);
    upstreamSignal?.removeEventListener("abort", abortFromCaller);
  }
}

export function validateEdisonQwenStreamEndpoint(endpoint, pageUrl) {
  return validateEdisonLocalEndpoint(endpoint, pageUrl);
}

export async function ensureQwenVllmLoaded({ endpoint, fetchImpl = fetch, signal,
  onStatus = () => {}, pollIntervalMs = 500, timeoutMs = 600_000 } = {}) {
  const health = await fetchJson(endpoint + "/health", { signal }, 15_000, fetchImpl);
  if (health.status !== "ok" && health.status !== "healthy") {
    throw new Error("Edison 本機服務健康檢查失敗；音訊未轉送雲端。");
  }
  const readStatus = () => fetchJson(endpoint + "/api/v1/asr/status", { signal }, 15_000, fetchImpl);
  let state = await readStatus();
  if (state.qwen3_vllm?.loaded === true && state.qwen3_vllm?.model_id === MODEL_ID) {
    return state.qwen3_vllm;
  }
  onStatus({ providerId: "edison-qwen3-stream", state: "loading",
    label: "Edison 正在檢查 GPU 並載入 Qwen3-ASR-0.6B…" });
  await fetchJson(endpoint + `/api/v1/asr/models/${MODEL_ID}/load`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: "{}", signal,
  }, timeoutMs, fetchImpl);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    state = await readStatus();
    if (state.qwen3_vllm?.loaded === true && state.qwen3_vllm?.model_id === MODEL_ID) {
      return state.qwen3_vllm;
    }
    await new Promise((resolve, reject) => {
      const timer = setTimeout(resolve, pollIntervalMs);
      signal?.addEventListener("abort", () => { clearTimeout(timer); reject(new DOMException("Aborted", "AbortError")); }, { once: true });
    });
  }
  throw new Error("Qwen3-ASR-0.6B 載入逾時；請查看 Edison GPU 狀態。");
}

export class EdisonQwen3StreamProvider {
  constructor({ endpoint = "http://127.0.0.1:8765", languageMode = "zh", context = "",
    inputDeviceId = "", inputGain = 1, inputMode = "adaptive", captureMode = "raw",
    normalizationConfig = {}, onPartial = () => {}, onFinal = () => {}, onStatus = () => {},
    onError = () => {}, onDebug = () => {}, WebSocketImpl = globalThis.WebSocket,
    fetchImpl = fetch } = {}) {
    this.id = "edison-qwen3-stream";
    this.label = "Edison Qwen3-ASR 官方 vLLM 串流";
    this.endpoint = endpoint;
    this.languageMode = languageMode;
    this.context = context;
    this.inputDeviceId = String(inputDeviceId || "");
    this.inputGain = inputGain;
    this.inputMode = inputMode === "fixed" ? "fixed" : "adaptive";
    this.captureMode = captureMode;
    this.normalizationConfig = normalizationConfig;
    this.onPartial = onPartial;
    this.onFinal = onFinal;
    this.onStatus = onStatus;
    this.onError = onError;
    this.onDebug = onDebug;
    this.WebSocketImpl = WebSocketImpl;
    this.fetchImpl = fetchImpl;
    this.active = false;
    this.stopping = false;
    this.stream = null;
    this.audioTracks = [];
    this.audioContext = null;
    this.sourceNode = null;
    this.processorNode = null;
    this.zeroGainNode = null;
    this.audioPipeline = null;
    this.socket = null;
    this.buffer = new Float32Array();
    this.totalSamples = 0;
    this.lastPartial = "";
    this.startAbort = null;
    this.startedResolve = null;
    this.startedReject = null;
    this.finalResolve = null;
    this.generation = 0;
  }

  debug(event, detail = "") {
    this.onDebug({ providerId: this.id, event, detail, timestamp: Date.now() });
  }

  async start() {
    if (this.active || this.socket) return;
    this.endpoint = validateEdisonQwenStreamEndpoint(this.endpoint, window.location.href);
    if (!navigator.mediaDevices?.getUserMedia || !(window.AudioContext || window.webkitAudioContext)) {
      throw new Error("此瀏覽器無法建立本機麥克風音訊串流。");
    }
    if (typeof this.WebSocketImpl !== "function") throw new Error("此瀏覽器不支援 WebSocket。");
    if (!["auto", "zh", "en"].includes(this.languageMode) || String(this.context).length > 2000) {
      throw new Error("Qwen 語言或上下文設定不支援。");
    }
    this.stopping = false;
    this.buffer = new Float32Array();
    this.totalSamples = 0;
    this.lastPartial = "";
    const generation = ++this.generation;
    this.startAbort = new AbortController();
    this.onStatus({ providerId: this.id, state: "connecting", label: this.label });
    try {
      await ensureQwenVllmLoaded({ endpoint: this.endpoint, signal: this.startAbort.signal,
        fetchImpl: this.fetchImpl, onStatus: this.onStatus });
      if (generation !== this.generation || this.stopping) return;
      const url = new URL(this.endpoint);
      url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
      url.pathname = "/api/v1/asr/stream/" + MODEL_ID;
      url.search = "";
      url.hash = "";
      const socket = new this.WebSocketImpl(url.toString());
      this.socket = socket;
      socket.binaryType = "arraybuffer";
      const started = new Promise((resolve, reject) => {
        this.startedResolve = resolve;
        this.startedReject = reject;
      });
      socket.onopen = () => {
        if (generation !== this.generation || this.stopping) return;
        socket.send(JSON.stringify({ op: "start", language: this.languageMode, context: this.context }));
      };
      socket.onmessage = event => this.handleMessage(event, generation);
      socket.onerror = () => {
        const error = new Error("Edison Qwen WebSocket 連線失敗；音訊未轉送雲端。");
        this.startedReject?.(error);
        if (this.active) this.fail(error, "qwen-stream-socket");
      };
      socket.onclose = event => {
        if (this.socket === socket) this.socket = null;
        if (!this.active && this.startedReject) {
          this.startedReject(new Error(event.code === 1008
            ? "Edison 拒絕此瀏覽器來源；請檢查本機 HearLens origin 設定。"
            : "Edison Qwen 串流未能啟動。"));
        } else if (this.active && !this.stopping && event.code !== 1000) {
          this.fail(new Error("Edison Qwen 串流連線中斷；音訊未轉送雲端。"), "qwen-stream-closed");
        }
      };
      await started;
      this.startedResolve = null;
      this.startedReject = null;
      if (generation !== this.generation || this.stopping) return;
      const requested = captureAudioConstraints(this.captureMode, this.inputDeviceId);
      const stream = await navigator.mediaDevices.getUserMedia({ audio: requested, video: false });
      if (generation !== this.generation || this.stopping) {
        for (const track of stream.getTracks()) track.stop();
        return;
      }
      this.stream = stream;
      this.audioTracks = stream.getAudioTracks?.() ?? stream.getTracks().filter(track => track.kind === "audio");
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      const context = new AudioContextClass({ latencyHint: "interactive" });
      this.audioContext = context;
      if (context.state === "suspended") await context.resume();
      this.sourceNode = context.createMediaStreamSource(stream);
      this.processorNode = context.createScriptProcessor(2048, 2, 1);
      this.zeroGainNode = context.createGain();
      this.zeroGainNode.gain.value = 0;
      this.audioPipeline = createEdisonAudioPipeline({ inputMode: this.inputMode,
        inputGain: this.inputGain, normalizationConfig: this.normalizationConfig });
      this.processorNode.onaudioprocess = event => this.processAudio(event, context.sampleRate, generation);
      this.sourceNode.connect(this.processorNode);
      this.processorNode.connect(this.zeroGainNode);
      this.zeroGainNode.connect(context.destination);
      this.active = true;
      for (const track of stream.getTracks()) track.addEventListener("ended", () => {
        if (this.active && !this.stopping) this.fail(new Error("本機麥克風已中斷，Qwen 串流已停止。"), "microphone-ended");
      }, { once: true });
      this.onStatus({ providerId: this.id, state: "listening", label: "Edison Qwen3-ASR 串流辨識中；音訊只送至本機服務" });
      this.debug("stream-started", `sample_rate=${SAMPLE_RATE}; frame_ms=500`);
    } catch (error) {
      await this.releaseCapture();
      this.closeSocket(true);
      this.active = false;
      this.startAbort = null;
      throw error;
    }
  }

  handleMessage(event, generation) {
    if (generation !== this.generation) return;
    let message;
    try { message = JSON.parse(typeof event.data === "string" ? event.data : ""); }
    catch { return; }
    if (message.type === "started") {
      this.startedResolve?.(message);
      return;
    }
    if (message.type === "partial") {
      const text = String(message.text || "");
      this.lastPartial = text;
      this.onPartial({ providerId: this.id, text, timestamp: Date.now() });
      return;
    }
    if (message.type === "final") {
      const text = String(message.text || "");
      if (text) this.onFinal({ providerId: this.id, text, timestamp: Date.now() });
      this.onPartial({ providerId: this.id, text: "", timestamp: Date.now() });
      this.finalResolve?.(message);
      return;
    }
    if (message.type === "error") {
      const error = new Error(message.detail || "Edison Qwen 串流失敗；音訊未轉送雲端。");
      this.startedReject?.(error);
      this.finalResolve?.({ error });
      if (this.active) this.fail(error, "qwen-stream-error");
    }
  }

  processAudio(event, sourceRate, generation) {
    if (!this.active || this.stopping || generation !== this.generation) return;
    const channels = [];
    for (let index = 0; index < Math.max(1, event.inputBuffer.numberOfChannels || 1); index += 1) {
      channels.push(event.inputBuffer.getChannelData(index));
    }
    const isMuted = this.audioTracks.some(track => track.muted === true);
    const input = isMuted ? channels.map(channel => new Float32Array(channel.length)) : channels;
    const samples = this.audioPipeline.process(input, sourceRate, resampleLinear).samples;
    if (!samples.length) return;
    this.totalSamples += samples.length;
    if (this.totalSamples > MAX_CAPTURE_SECONDS * SAMPLE_RATE) {
      void this.fail(new Error("Qwen 即時字幕已達 15 分鐘上限；停止後可重新開始。"), "capture-limit");
      return;
    }
    const merged = new Float32Array(this.buffer.length + samples.length);
    merged.set(this.buffer);
    merged.set(samples, this.buffer.length);
    this.buffer = merged;
    while (this.buffer.length >= FRAME_SAMPLES) {
      const frame = this.buffer.slice(0, FRAME_SAMPLES);
      this.buffer = this.buffer.slice(FRAME_SAMPLES);
      this.sendFrame(frame);
    }
  }

  sendFrame(frame) {
    const socket = this.socket;
    if (!socket || socket.readyState !== this.WebSocketImpl.OPEN) return;
    if (socket.bufferedAmount > 512 * 1024) {
      void this.fail(new Error("Qwen 推論速度低於即時收音；串流已停止以避免音訊排隊。"), "qwen-stream-backpressure");
      return;
    }
    socket.send(frame.buffer);
  }

  async stop() {
    if (!this.socket && !this.active) {
      this.startAbort?.abort();
      await this.releaseCapture();
      return;
    }
    this.stopping = true;
    this.active = false;
    this.startAbort?.abort();
    if (this.buffer.length) this.sendFrame(this.buffer);
    this.buffer = new Float32Array();
    const socket = this.socket;
    if (socket && socket.readyState === this.WebSocketImpl.OPEN) {
      const final = new Promise(resolve => {
        this.finalResolve = resolve;
        setTimeout(() => resolve({ timeout: true }), 120_000);
      });
      socket.send(JSON.stringify({ op: "stop" }));
      await final;
      this.finalResolve = null;
    }
    this.closeSocket(false);
    await this.releaseCapture();
    this.stopping = false;
    this.onStatus({ providerId: this.id, state: "idle", label: "Qwen 本機串流已停止" });
  }

  async dispose() {
    this.generation += 1;
    this.startAbort?.abort();
    if (this.socket?.readyState === this.WebSocketImpl.OPEN) {
      try { this.socket.send(JSON.stringify({ op: "abort" })); } catch {}
    }
    this.active = false;
    this.stopping = true;
    this.closeSocket(true);
    await this.releaseCapture();
    this.buffer = new Float32Array();
  }

  async fail(error, code) {
    if (!this.active && this.stopping) return;
    this.active = false;
    this.stopping = true;
    this.debug("failed", code);
    this.onError({ providerId: this.id, code, fatal: true, message: error.message });
    this.closeSocket(true);
    await this.releaseCapture();
  }

  closeSocket(abort) {
    const socket = this.socket;
    this.socket = null;
    if (socket && socket.readyState < this.WebSocketImpl.CLOSING) {
      try { socket.close(abort ? 1000 : undefined); } catch {}
    }
  }

  async releaseCapture() {
    const stream = this.stream;
    this.stream = null;
    for (const track of stream?.getTracks?.() ?? []) {
      try { track.stop(); } catch {}
    }
    const context = this.audioContext;
    this.audioContext = null;
    this.processorNode?.disconnect?.();
    this.sourceNode?.disconnect?.();
    this.zeroGainNode?.disconnect?.();
    this.processorNode = null;
    this.sourceNode = null;
    this.zeroGainNode = null;
    this.audioTracks = [];
    this.audioPipeline = null;
    if (context && context.state !== "closed") {
      try { await context.close(); } catch {}
    }
  }
}
