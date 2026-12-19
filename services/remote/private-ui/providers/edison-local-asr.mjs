import { captureAudioConstraints } from "./capture-profile.mjs?v=20261129-edison-input-vad1";
import { createEdisonAudioPipeline } from "./edison-audio-pipeline.mjs?v=20261219-q8-sentence1";

const SAMPLE_RATE = 16_000;
const MAX_SECONDS = 15 * 60;
const MAX_SEGMENT_SECONDS = 2.5;
const MAX_SEGMENT_SAMPLES = Math.round(MAX_SEGMENT_SECONDS * SAMPLE_RATE);
const SILENCE_HANGOVER_SAMPLES = Math.round(0.45 * SAMPLE_RATE);
const PRE_ROLL_SAMPLES = Math.round(0.2 * SAMPLE_RATE);
const OVERLAP_SAMPLES = Math.round(0.25 * SAMPLE_RATE);
const MIN_SPEECH_SAMPLES = Math.round(0.15 * SAMPLE_RATE);
const QUALITY_HANGOVER_SAMPLES = Math.round(0.8 * SAMPLE_RATE);
const QUALITY_SENTENCE_END_SAMPLES = Math.round(1.35 * SAMPLE_RATE);
const QUALITY_MAX_WINDOW_SAMPLES = Math.round(3.8 * SAMPLE_RATE);
const QUALITY_TAIL_SAMPLES = Math.round(0.18 * SAMPLE_RATE);
const QUALITY_MIN_SPEECH_SAMPLES = Math.round(0.20 * SAMPLE_RATE);
const QUALITY_STOP_MIN_SPEECH_SAMPLES = Math.round(0.12 * SAMPLE_RATE);
const MAX_PENDING_SEGMENTS = 20;
const LOCAL_API_REQUEST_TIMEOUT_MS = 15_000;
const TRANSCRIPTION_REQUEST_TIMEOUT_MS = 120_000;
const LOCAL_MODELS = new Set([
  "whisper-large-v3-turbo",
  "qwen3-asr-1.7b-q8",
  "breeze-asr-26-q5",
]);
const PRELOAD_MODELS = new Set([
  "qwen3-asr-1.7b-q8",
  "breeze-asr-26-q5",
]);

function isLoopback(hostname) {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1" || hostname === "[::1]";
}

async function fetchEdison(url, options = {}, fetchImpl = fetch, timeoutMs = LOCAL_API_REQUEST_TIMEOUT_MS,
  consumeResponse = response => response) {
  const upstreamSignal = options.signal;
  const controller = new AbortController();
  let timedOut = false;
  const abortFromCaller = () => controller.abort();
  if (upstreamSignal?.aborted) abortFromCaller();
  else upstreamSignal?.addEventListener("abort", abortFromCaller, { once: true });
  const timeout = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  try {
    let response;
    try {
      response = await fetchImpl(url, { ...options, signal: controller.signal });
    } catch (error) {
      if (timedOut) throw new Error("Edison 本機服務回應逾時；請確認服務狀態。");
      if (upstreamSignal?.aborted) throw error;
      if (error?.name === "AbortError") throw error;
      throw new Error("Edison 本機服務連線中斷；請確認服務狀態。未轉送雲端。");
    }
    try {
      return await consumeResponse(response);
    } catch (error) {
      if (timedOut) throw new Error("Edison 本機服務回應逾時；請確認服務狀態。");
      if (upstreamSignal?.aborted) throw error;
      throw error;
    }
  } finally {
    clearTimeout(timeout);
    upstreamSignal?.removeEventListener("abort", abortFromCaller);
  }
}

async function checkEdisonHealth(endpoint, { fetchImpl = fetch, signal,
  requestTimeoutMs = LOCAL_API_REQUEST_TIMEOUT_MS } = {}) {
  let response;
  try {
    response = await fetchEdison(endpoint + "/health", {
      cache: "no-store", credentials: "omit", signal,
    }, fetchImpl, requestTimeoutMs);
  } catch (error) {
    if (error?.name === "AbortError") throw error;
    throw new Error("無法連線至 Edison 本機服務；請確認 127.0.0.1:8765 正在執行。未轉送雲端。");
  }
  if (!response.ok) throw new Error("Edison 本機服務目前無法使用；未轉送雲端。");
  return response;
}

export function validateEdisonLocalEndpoint(endpoint, pageUrl) {
  const page = new URL(pageUrl);
  const target = new URL(endpoint, page);
  if (page.protocol !== "http:" || !isLoopback(page.hostname)) {
    throw new Error("Edison 本機 ASR 只可由同一台電腦上的 localhost 網頁使用。");
  }
  if (target.protocol !== "http:" || target.hostname !== "127.0.0.1" ||
      target.username || target.password || target.search || target.hash || target.pathname !== "/") {
    throw new Error("Edison URL 必須使用 127.0.0.1 的本機 HTTP listener，不接受其他主機或帶路徑的 URL。");
  }
  return target.origin;
}

export function validateEdisonGatewayEndpoint(endpoint, pageUrl, allowedOrigin = null) {
  const page = new URL(pageUrl);
  const target = new URL(endpoint);
  const privateHttps = page.protocol === "https:" && allowedOrigin === page.origin;
  const localPreview = page.protocol === "http:" && page.hostname === "127.0.0.1" && page.port === "18445";
  if ((!privateHttps && !localPreview) || target.origin !== page.origin || target.username
      || target.password || target.pathname !== "/" || target.search || target.hash) {
    throw new Error("Edison 遠端字幕必須使用 HearLens 私人服務的同一來源。");
  }
  return target.origin;
}

export function validateEdisonLocalSelection({ endpoint, model, languageMode, pageUrl, sameOrigin = false, allowedOrigin }) {
  const baseUrl = sameOrigin ? validateEdisonGatewayEndpoint(endpoint, pageUrl, allowedOrigin) :
    validateEdisonLocalEndpoint(endpoint, pageUrl);
  if (!LOCAL_MODELS.has(model)) throw new Error("不支援所選的 Edison ASR 模型。");
  if (!["auto", "zh", "en"].includes(languageMode)) throw new Error("不支援所選的 Edison 語言模式。");
  return baseUrl;
}

export function resampleLinear(input, sourceRate, targetRate = SAMPLE_RATE) {
  if (sourceRate === targetRate) return input.slice();
  if (!input.length || sourceRate <= 0 || targetRate <= 0) return new Float32Array();
  const ratio = sourceRate / targetRate;
  const output = new Float32Array(Math.max(1, Math.round(input.length / ratio)));
  for (let i = 0; i < output.length; i += 1) {
    const position = i * ratio;
    const left = Math.min(Math.floor(position), input.length - 1);
    const right = Math.min(left + 1, input.length - 1);
    const fraction = position - left;
    output[i] = input[left] * (1 - fraction) + input[right] * fraction;
  }
  return output;
}

export function encodeWav16kMono(chunks) {
  const sampleCount = chunks.reduce((total, chunk) => total + chunk.length, 0);
  if (!sampleCount) throw new Error("沒有收到可辨識的麥克風音訊。");
  const buffer = new ArrayBuffer(44 + sampleCount * 2);
  const view = new DataView(buffer);
  const writeText = (offset, value) => {
    for (let i = 0; i < value.length; i += 1) view.setUint8(offset + i, value.charCodeAt(i));
  };
  writeText(0, "RIFF");
  view.setUint32(4, buffer.byteLength - 8, true);
  writeText(8, "WAVE");
  writeText(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, SAMPLE_RATE, true);
  view.setUint32(28, SAMPLE_RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeText(36, "data");
  view.setUint32(40, sampleCount * 2, true);
  let offset = 44;
  for (const chunk of chunks) {
    for (const raw of chunk) {
      const sample = Math.max(-1, Math.min(1, raw));
      view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
      offset += 2;
    }
  }
  return new Blob([buffer], { type: "audio/wav" });
}

export async function submitEdisonAudio({ endpoint, model, wav, language = "zh", fetchImpl = fetch, signal,
  requestTimeoutMs = TRANSCRIPTION_REQUEST_TIMEOUT_MS, transient = false }) {
  if (!LOCAL_MODELS.has(model)) throw new Error("不支援所選的 Edison ASR 模型。");
  if (!["auto", "zh", "en"].includes(language)) throw new Error("不支援所選的 Edison 語言模式。");
  const health = await checkEdisonHealth(endpoint, { fetchImpl, signal });
  if (transient) {
    const capabilities = await health.json().catch(() => ({}));
    if (capabilities.capabilities?.transient_transcription?.available !== true ||
        capabilities.capabilities?.transient_transcription?.purged_before_response !== true) {
      throw new Error("Edison 未提供暫存清理保證，分段字幕未傳送。");
    }
  }
  const form = new FormData();
  form.append("file", wav, "hearlens-local-capture.wav");
  form.append("model", model);
  form.append("language", language);
  form.append("response_format", "verbose_json");
  form.append("task_class", "interactive");
  if (transient) form.append("transient", "true");
  const { response, result } = await fetchEdison(endpoint + "/v1/audio/transcriptions", {
    method: "POST",
    body: form,
    cache: "no-store",
    credentials: "omit",
    signal,
  }, fetchImpl, requestTimeoutMs, async response => {
    try {
      return { response, result: await response.json() };
    } catch (error) {
      if (error?.name === "AbortError") throw error;
      throw new Error("Edison 本機 ASR 回傳無法讀取的結果。");
    }
  });
  if (!response.ok) {
    throw new Error(typeof result?.detail === "string" ? result.detail :
      typeof result?.error === "string" ? result.error : "Edison 本機轉錄失敗。");
  }
  if (transient && response.headers?.get("x-edison-transient") !== "true") {
    throw new Error("Edison 未確認暫存清理，已停止字幕。");
  }
  if (typeof result?.text !== "string" || (!result.text.trim() && result.no_speech !== true)) {
    throw new Error("Edison 本機 ASR 沒有回傳逐字稿。");
  }
  return result;
}

async function readEdisonJson(response, fallback) {
  try {
    return await response.json();
  } catch {
    throw new Error(fallback);
  }
}

function delayOrAbort(milliseconds, signal) {
  return new Promise((resolve, reject) => {
    const cleanup = () => signal?.removeEventListener("abort", abort);
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, milliseconds);
    const abort = () => {
      clearTimeout(timer);
      cleanup();
      reject(new DOMException("模型載入已取消。", "AbortError"));
    };
    if (signal?.aborted) abort();
    else signal?.addEventListener("abort", abort, { once: true });
  });
}

export async function ensureEdisonModelLoaded({ endpoint, model, fetchImpl = fetch, signal,
  onStatus = () => {}, pollIntervalMs = 750, timeoutMs = 240_000,
  requestTimeoutMs = LOCAL_API_REQUEST_TIMEOUT_MS }) {
  if (!PRELOAD_MODELS.has(model)) {
    return { state: "deferred", detail: "Whisper 會由 Edison 在第一段轉錄前載入並檢查 GPU。" };
  }
  const statusUrl = endpoint + "/api/v1/asr/status";
  const readStatus = async () => {
    const { response, value } = await fetchEdison(statusUrl,
      { cache: "no-store", credentials: "omit", signal }, fetchImpl, requestTimeoutMs,
      async response => ({ response, value: await readEdisonJson(response, "無法讀取 Edison 模型狀態。") }));
    if (!response.ok) throw new Error(value?.detail || "無法讀取 Edison 模型狀態。");
    return value;
  };
  let status = await readStatus();
  if (status.active_model_id === model && ["available", "busy"].includes(status.status)) return status;

  onStatus({ providerId: "edison-local-asr", state: "loading", label: `Edison 正在檢查 GPU 並載入 ${model}…` });
  const { load, loadResult } = await fetchEdison(endpoint + `/api/v1/asr/models/${encodeURIComponent(model)}/load`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
    cache: "no-store",
    credentials: "omit",
    signal,
  }, fetchImpl, requestTimeoutMs,
  async load => ({ load, loadResult: await readEdisonJson(load, "Edison 無法啟動模型載入。") }));
  if (!load.ok) throw new Error(loadResult?.detail || loadResult?.error || "Edison 無法啟動模型載入。");
  if (loadResult?.state === "available") return { ...status, ...loadResult, status: "available", active_model_id: model };

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (signal?.aborted) throw new DOMException("模型載入已取消。", "AbortError");
    await delayOrAbort(pollIntervalMs, signal);
    status = await readStatus();
    if (status.active_model_id === model && ["available", "busy"].includes(status.status)) return status;
    if (status.status === "error" && !status.loading_model_id) {
      throw new Error(status.last_error || "Edison 模型載入失敗。");
    }
    if (status.loading_model_id && status.loading_model_id !== model) {
      throw new Error("Edison 正在載入另一個 ASR 模型，請稍後重試。");
    }
  }
  throw new Error("Edison 模型載入逾時；請查看 Edison GPU 與模型狀態。");
}

export class EdisonLocalAsrProvider {
  constructor({
    endpoint = "http://127.0.0.1:8765",
    model = "breeze-asr-26-q5",
    sameOrigin = false,
    allowedOrigin = null,
    fetchImpl = fetch,
    language = "zh-TW",
    languageMode = "zh",
    inputDeviceId = "",
    inputMode = "adaptive",
    inputGain = 1,
    captureMode = "raw",
    normalizationConfig = {},
    sentenceAware = false,
    onPartial = () => {},
    onFinal = () => {},
    onStatus = () => {},
    onError = () => {},
    onDebug = () => {},
  } = {}) {
    this.id = "edison-local-asr";
    this.label = "Edison 本機分段 ASR（Experimental）";
    this.endpoint = endpoint;
    this.model = model;
    this.sameOrigin = sameOrigin === true;
    this.allowedOrigin = allowedOrigin;
    this.fetchImpl = this.sameOrigin ? (url, options) => fetchImpl(url, { ...options, credentials: "same-origin" }) : fetchImpl;
    this.language = language;
    this.languageMode = languageMode;
    this.inputDeviceId = String(inputDeviceId || "");
    this.inputMode = inputMode === "fixed" ? "fixed" : "adaptive";
    this.inputGain = inputGain;
    this.captureMode = captureMode;
    this.normalizationConfig = normalizationConfig;
    this.sentenceAware = sentenceAware === true && model === "qwen3-asr-1.7b-q8";
    this.qualityBoundaryPending = false;
    this.qualityQuietSamples = 0;
    this.qualityTextOpen = false;
    this.qualityPendingPunctuation = "";
    this.qualitySpeechLevels = [];
    this.onPartial = onPartial;
    this.onFinal = onFinal;
    this.onStatus = onStatus;
    this.onError = onError;
    this.onDebug = onDebug;
    this.active = false;
    this.stopping = false;
    this.stream = null;
    this.audioTracks = [];
    this.trackListeners = [];
    this.audioContext = null;
    this.sourceNode = null;
    this.processorNode = null;
    this.zeroGainNode = null;
    this.currentChunks = [];
    this.currentSamples = 0;
    this.currentSpeechSamples = 0;
    this.silenceSamples = 0;
    this.preRoll = new Float32Array();
    this.overlapPrefix = new Float32Array();
    this.resetTranscriptOverlapOnNextSegment = false;
    this.pendingSegments = [];
    this.drainPromise = null;
    this.requestAbort = null;
    this.startupAbort = null;
    this.fatalError = false;
    this.totalCaptureSamples = 0;
    this.lastEmittedText = "";
    this.segmentId = 0;
    this.generation = 0;
    this.captureStartedAt = 0;
    this.firstAudioAt = 0;
    this.lastLevelAt = 0;
    this.audioPipeline = null;
  }

  debug(event, detail = "") {
    this.onDebug({ providerId: this.id, event, detail, segmentId: this.segmentId, timestamp: Date.now() });
  }

  hasMutedInput() {
    return this.audioTracks.some(track => track.muted === true);
  }

  publishCaptureStatus() {
    if (!this.active || this.stopping) return;
    if (this.hasMutedInput()) {
      const processing = Boolean(this.drainPromise || this.pendingSegments.length);
      this.onStatus({ providerId: this.id, state: "processing",
        label: processing ? "本機麥克風暫停；正在完成已收音字幕片段" : "本機麥克風暫停，等待音訊恢復" });
      return;
    }
    this.onStatus({ providerId: this.id, state: "listening",
      label: `本機收音中；待辨識 ${this.pendingSegments.length} 段` });
  }

  async start() {
    if (this.active) return;
    this.endpoint = validateEdisonLocalSelection({ endpoint: this.endpoint, model: this.model,
      languageMode: this.languageMode, pageUrl: window.location.href, sameOrigin: this.sameOrigin,
      allowedOrigin: this.allowedOrigin });
    if (!navigator.mediaDevices?.getUserMedia || !(window.AudioContext || window.webkitAudioContext)) {
      throw new Error("此瀏覽器無法建立本機麥克風音訊串流。");
    }
    this.stopping = false;
    this.active = false;
    const generation = ++this.generation;
    const startupAbort = new AbortController();
    this.startupAbort = startupAbort;
    this.currentChunks = [];
    this.currentSamples = 0;
    this.currentSpeechSamples = 0;
    this.silenceSamples = 0;
    this.preRoll = new Float32Array();
    this.overlapPrefix = new Float32Array();
    this.resetTranscriptOverlapOnNextSegment = false;
    this.pendingSegments = [];
    this.totalCaptureSamples = 0;
    this.lastEmittedText = "";
    this.qualityBoundaryPending = false;
    this.qualityQuietSamples = 0;
    this.qualityTextOpen = false;
    this.qualityPendingPunctuation = "";
    this.qualitySpeechLevels = [];
    this.firstAudioAt = 0;
    this.lastLevelAt = 0;
    this.fatalError = false;
    this.segmentId += 1;
    this.onStatus({ providerId: this.id, state: "connecting", label: this.label });
    try {
      let preparedCapture = null;
      if (this.sameOrigin) {
        // Safari needs the microphone and audio context requested in the button gesture.
        const AudioContextClass = window.AudioContext || window.webkitAudioContext;
        const context = new AudioContextClass();
        this.audioContext = context;
        const resumed = context.state === "suspended" ? context.resume() : Promise.resolve();
        const microphone = navigator.mediaDevices.getUserMedia({
          audio: captureAudioConstraints(this.captureMode, this.inputDeviceId), video: false,
        }).then(stream => {
          if (generation !== this.generation || this.stopping || startupAbort.signal.aborted) {
            for (const track of stream.getTracks()) track.stop();
            throw new DOMException("Aborted", "AbortError");
          }
          this.stream = stream;
          this.audioTracks = stream.getAudioTracks?.() ?? stream.getTracks().filter(track => track.kind === "audio");
          for (const track of this.audioTracks) track.enabled = false;
          return stream;
        });
        preparedCapture = Promise.all([microphone, resumed]).then(([stream]) => stream);
      }
      const checking = (async () => {
        await checkEdisonHealth(this.endpoint, { signal: startupAbort.signal, fetchImpl: this.fetchImpl });
        if (generation !== this.generation) return null;
        return ensureEdisonModelLoaded({ endpoint: this.endpoint, model: this.model,
          signal: startupAbort.signal, onStatus: this.onStatus, fetchImpl: this.fetchImpl });
      })();
      const [modelState, prepared] = await Promise.all([checking, preparedCapture]);
      if (generation !== this.generation || this.stopping || !modelState) return;
      if (modelState.status === "busy") {
        this.onStatus({ providerId: this.id, state: "processing", label: "Edison 模型已載入，GPU 目前忙碌；字幕片段會依序排隊" });
      }
      const requestedAudio = captureAudioConstraints(this.captureMode, this.inputDeviceId);
      const stream = prepared || await navigator.mediaDevices.getUserMedia({
        audio: requestedAudio,
        video: false,
      });
      if (generation !== this.generation || this.stopping) {
        for (const track of stream.getTracks()) track.stop();
        return;
      }
      this.stream = stream;
      const tracks = stream.getTracks?.() ?? [];
      const streamAudioTracks = stream.getAudioTracks?.();
      this.audioTracks = streamAudioTracks?.length
        ? streamAudioTracks
        : tracks.filter(track => track.kind !== "video");
      const captureTrack = this.audioTracks[0];
      const trackSettings = captureTrack?.getSettings?.() ?? {};
      const actualDeviceId = trackSettings.deviceId || "";
      const safeTrackSettings = { ...trackSettings };
      delete safeTrackSettings.deviceId;
      delete safeTrackSettings.groupId;
      this.debug("capture-settings", JSON.stringify({
        requested: { ...requestedAudio, deviceId: Boolean(this.inputDeviceId) },
        actual: safeTrackSettings,
        selectedDeviceMatched: !this.inputDeviceId || actualDeviceId === this.inputDeviceId,
      }));
      if (tracks.some(track => track.readyState === "ended")) {
        throw new Error("本機麥克風串流已中斷，請確認麥克風後重新開始。");
      }
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      const context = this.audioContext || new AudioContextClass();
      this.audioContext = context;
      if (context.state === "suspended") await context.resume();
      if (this.sameOrigin) for (const track of this.audioTracks) track.enabled = true;
      if (generation !== this.generation || this.stopping) {
        await this.releaseCapture();
        return;
      }
      this.sourceNode = context.createMediaStreamSource(stream);
      this.processorNode = context.createScriptProcessor(4096, 2, 1);
      this.zeroGainNode = context.createGain();
      this.zeroGainNode.gain.value = 0;
      this.audioPipeline = createEdisonAudioPipeline({
        inputMode: this.inputMode,
        inputGain: this.inputGain,
        normalizationConfig: this.normalizationConfig,
        measureSpeechSamples: this.sentenceAware,
      });
      this.debug("input-profile", JSON.stringify(this.audioPipeline.getProfile()));
      this.processorNode.onaudioprocess = (event) => {
        if (!this.active || this.stopping) return;
        const channels = [];
        const channelCount = Math.max(1, event.inputBuffer.numberOfChannels || 1);
        for (let channel = 0; channel < channelCount; channel += 1) {
          channels.push(event.inputBuffer.getChannelData(channel));
        }
        const captureChannels = this.hasMutedInput()
          ? channels.map(input => new Float32Array(input.length))
          : channels;
        const audio = this.audioPipeline.process(captureChannels, context.sampleRate, resampleLinear);
        const chunk = audio.samples;
        if (!chunk.length) return;
        this.totalCaptureSamples += chunk.length;
        const now = Date.now();
        if (!this.firstAudioAt) {
          this.firstAudioAt = now;
          this.debug("audio-first-chunk", `samples=${chunk.length}`);
        }
        if (this.totalCaptureSamples > MAX_SECONDS * SAMPLE_RATE) {
          void this.fail("capture-limit", "本機字幕收音已達 15 分鐘上限，請停止後重新開始。", true);
          return;
        }
        const isSpeech = audio.speechActive;
        if (now - this.lastLevelAt >= 500) {
          this.lastLevelAt = now;
          this.debug("audio-level", `raw-rms=${audio.rawRmsDbfs.toFixed(1)}dBFS` +
            ` raw-before-dc=${audio.uncenteredRmsDbfs.toFixed(1)}dBFS` +
            ` normalized-rms=${audio.normalizedRmsDbfs.toFixed(1)}dBFS` +
            ` noise=${audio.noiseFloorDbfs.toFixed(1)}dBFS` +
            ` vad-threshold=${audio.thresholdDbfs.toFixed(1)}dBFS` +
            ` speech=${isSpeech ? 1 : 0} active=${isSpeech ? 1 : 0}` +
            ` gain=${audio.adaptiveGain.toFixed(2)}x` +
            ` dc=${audio.dcOffset.toFixed(5)}` +
            ` channels=${audio.channelCount} selected=${audio.selectedChannel}` +
            ` clipped=${audio.clippedPercent.toFixed(2)}%` +
            (audio.calibrated ? " calibrated=1" : " calibrated=0"));
        }

        if (isSpeech) {
          if (this.sentenceAware) this.qualityQuietSamples = 0;
          if (!this.currentChunks.length) {
            if (this.overlapPrefix.length) {
              this.currentChunks.push(this.overlapPrefix);
              this.currentSamples += this.overlapPrefix.length;
              this.overlapPrefix = new Float32Array();
            } else if (this.preRoll.length) {
              const preRoll = this.audioPipeline.normalizePreRoll(this.preRoll);
              this.currentChunks.push(preRoll);
              this.currentSamples += preRoll.length;
            }
            this.currentSpeechSamples = 0;
            this.silenceSamples = 0;
          }
          this.currentChunks.push(chunk);
          this.currentSamples += chunk.length;
          this.currentSpeechSamples += this.sentenceAware ? audio.speechSamples : chunk.length;
          if (this.sentenceAware) this.qualitySpeechLevels.push(...audio.speechLevels);
          this.silenceSamples = 0;
          this.preRoll = new Float32Array();
          if (this.currentSpeechSamples >= MAX_SEGMENT_SAMPLES ||
              (this.sentenceAware && this.currentSamples >= QUALITY_MAX_WINDOW_SAMPLES)) {
            this.finalizeSegment("max-duration");
          }
        } else if (this.currentChunks.length) {
          this.currentChunks.push(chunk);
          this.currentSamples += chunk.length;
          this.silenceSamples += chunk.length;
          const hangover = this.sentenceAware ? QUALITY_HANGOVER_SAMPLES : SILENCE_HANGOVER_SAMPLES;
          if (this.silenceSamples >= hangover) this.finalizeSegment("vad-silence");
        } else {
          if (this.sentenceAware && this.qualityBoundaryPending) {
            this.qualityQuietSamples += chunk.length;
            if (this.qualityQuietSamples >= QUALITY_SENTENCE_END_SAMPLES) this.queueQualityBoundary();
          }
          if (this.overlapPrefix.length) {
            this.silenceSamples += chunk.length;
            const hangover = this.sentenceAware ? QUALITY_HANGOVER_SAMPLES : SILENCE_HANGOVER_SAMPLES;
            if (this.silenceSamples >= hangover) {
              this.overlapPrefix = new Float32Array();
              this.resetTranscriptOverlapOnNextSegment = true;
              this.silenceSamples = 0;
            }
          }
          this.preRoll = keepTail(this.preRoll, audio.rawSamples, PRE_ROLL_SAMPLES);
        }
      };
      this.captureStartedAt = Date.now();
      this.active = true;
      for (const track of tracks) {
        if (typeof track.addEventListener !== "function") continue;
        const endedListener = () => {
          if (generation !== this.generation || !this.active || this.stopping) return;
          void this.fail("microphone-track-ended",
            "本機麥克風串流已中斷，Edison 收音已停止；請確認麥克風後重新開始。", true);
        };
        track.addEventListener("ended", endedListener, { once: true });
        this.trackListeners.push({ track, type: "ended", listener: endedListener });
        if (!this.audioTracks.includes(track)) continue;
        for (const type of ["mute", "unmute"]) {
          const listener = () => {
            if (generation !== this.generation || !this.active || this.stopping) return;
            this.publishCaptureStatus();
          };
          track.addEventListener(type, listener);
          this.trackListeners.push({ track, type, listener });
        }
      }
      if (tracks.some(track => track.readyState === "ended")) {
        throw new Error("本機麥克風串流已中斷，請確認麥克風後重新開始。");
      }
      this.sourceNode.connect(this.processorNode);
      this.processorNode.connect(this.zeroGainNode);
      this.zeroGainNode.connect(context.destination);
    } catch (error) {
      const cancelled = generation !== this.generation || startupAbort.signal.aborted;
      if (generation === this.generation) {
        startupAbort.abort();
        this.active = false;
        await this.releaseCapture();
        this.stopping = false;
      }
      if (cancelled) return;
      throw error;
    } finally {
      if (this.startupAbort === startupAbort) this.startupAbort = null;
    }
    this.publishCaptureStatus();
    this.debug("capture-ready", `model=${this.model}; mode=vad-segments; segment-max=${MAX_SEGMENT_SECONDS}s; overlap=${OVERLAP_SAMPLES / SAMPLE_RATE}s; sample-rate=${SAMPLE_RATE}`);
  }

  finalizeSegment(reason) {
    if (!this.currentChunks.length) return;
    const chunks = this.currentChunks;
    const sampleCount = this.currentSamples;
    const speechSamples = this.currentSpeechSamples;
    const silenceSamples = this.silenceSamples;
    const speechLevels = this.qualitySpeechLevels;
    this.qualitySpeechLevels = [];
    const startSample = Math.max(0, this.totalCaptureSamples - sampleCount);
    const resetTranscriptOverlap = this.resetTranscriptOverlapOnNextSegment;
    this.resetTranscriptOverlapOnNextSegment = false;
    this.currentChunks = [];
    this.currentSamples = 0;
    this.currentSpeechSamples = 0;
    this.silenceSamples = 0;
    if (reason === "max-duration") this.overlapPrefix = tailSamples(chunks, OVERLAP_SAMPLES);
    else this.overlapPrefix = new Float32Array();
    if (reason === "vad-silence") this.resetTranscriptOverlapOnNextSegment = true;
    const minimumSpeech = this.sentenceAware
      ? (reason === "user-stop" ? QUALITY_STOP_MIN_SPEECH_SAMPLES : QUALITY_MIN_SPEECH_SAMPLES)
      : MIN_SPEECH_SAMPLES;
    if (speechSamples < minimumSpeech) return;
    if (this.sentenceAware && !hasSpeechEvidence(speechLevels)) {
      this.overlapPrefix = new Float32Array();
      return;
    }
    if (this.pendingSegments.length >= MAX_PENDING_SEGMENTS) {
      void this.fail("local-asr-overloaded", "本機 ASR 處理速度跟不上收音，為避免字幕延遲持續累積，已停止本機收音。", true);
      return;
    }
    const trimmed = this.sentenceAware ? Math.max(0, silenceSamples - QUALITY_TAIL_SAMPLES) : 0;
    const segment = {
      chunks: trimmed ? trimTailSamples(chunks, trimmed) : chunks,
      resetTranscriptOverlap,
      timestamp: this.captureStartedAt + Math.max(0, Math.round(startSample * 1000 / SAMPLE_RATE)),
      duration: (sampleCount - trimmed) / SAMPLE_RATE,
    };
    if (this.sentenceAware) {
      this.qualityBoundaryPending = true;
      this.qualityQuietSamples = reason === "vad-silence" ? silenceSamples : 0;
    }
    this.pendingSegments.push(segment);
    this.debug("segment-queued", `reason=${reason}; duration=${segment.duration.toFixed(2)}s; pending=${this.pendingSegments.length}; silence=${(silenceSamples / SAMPLE_RATE).toFixed(2)}s`);
    void this.drainQueue();
  }

  queueQualityBoundary() {
    if (!this.qualityBoundaryPending) return;
    this.qualityBoundaryPending = false;
    this.qualityQuietSamples = 0;
    this.pendingSegments.push({ qualityBoundary: true });
    void this.drainQueue();
  }

  async releaseCapture() {
    const processor = this.processorNode;
    this.processorNode = null;
    if (processor) processor.onaudioprocess = null;
    for (const node of [this.sourceNode, processor, this.zeroGainNode]) {
      try { node?.disconnect(); } catch { /* already disconnected */ }
    }
    this.sourceNode = null;
    this.zeroGainNode = null;
    for (const { track, type, listener } of this.trackListeners.splice(0)) {
      try { track.removeEventListener?.(type, listener); } catch { /* track already ended */ }
    }
    this.audioTracks = [];
    const stream = this.stream;
    this.stream = null;
    for (const track of stream?.getTracks?.() ?? []) track.stop();
    const context = this.audioContext;
    this.audioContext = null;
    if (context && context.state !== "closed") await context.close();
  }

  async stop() {
    if (this.stopping) return;
    this.stopping = true;
    const hadCapture = this.active;
    this.active = false;
    const startupAbort = this.startupAbort;
    if (startupAbort) {
      this.generation += 1;
      startupAbort.abort();
      if (this.startupAbort === startupAbort) this.startupAbort = null;
    }
    if (hadCapture && this.currentChunks.length) this.finalizeSegment("user-stop");
    if (this.sentenceAware) this.queueQualityBoundary();
    await this.releaseCapture();
    if (!hadCapture && !this.pendingSegments.length && !this.drainPromise) {
      this.stopping = false;
      if (startupAbort) {
        this.onStatus({ providerId: this.id, state: "stopped", label: "Edison 本機收音啟動已取消" });
        this.debug("startup-cancelled", "stop-request");
      }
      return;
    }
    if (!this.pendingSegments.length && !this.drainPromise) {
      this.stopping = false;
      if (this.sentenceAware) {
        this.onStatus({ providerId: this.id, state: "stopped", label: "Edison 本機分段辨識完成" });
        return;
      }
      this.onError({ providerId: this.id, code: "no-speech", message: "沒有偵測到可辨識的語音。", fatal: false });
      this.onStatus({ providerId: this.id, state: "error", label: "沒有偵測到可辨識的語音" });
      return;
    }
    this.onStatus({ providerId: this.id, state: "processing", label: "正在完成佇列中的本機字幕片段" });
    try {
      if (this.sentenceAware) {
        do { await this.drainQueue(); }
        while (!this.fatalError && (this.pendingSegments.length || this.drainPromise));
      } else await this.drainQueue();
      if (!this.fatalError) this.onStatus({ providerId: this.id, state: "stopped", label: "Edison 本機分段辨識完成" });
    } finally {
      this.stopping = false;
    }
  }

  async drainQueue() {
    if (this.drainPromise) return this.drainPromise;
    const generation = this.generation;
    const drainPromise = (async () => {
      while (generation === this.generation && this.pendingSegments.length && !this.fatalError) {
        const segment = this.pendingSegments.shift();
        if (segment.qualityBoundary) {
          if (this.qualityTextOpen && this.qualityPendingPunctuation) {
            this.onFinal({ providerId: this.id, text: this.qualityPendingPunctuation,
              continuation: true, punctuationOnly: true, timestamp: Date.now() });
          }
          this.qualityTextOpen = false;
          this.qualityPendingPunctuation = "";
          this.lastEmittedText = "";
          continue;
        }
        if (segment.resetTranscriptOverlap) this.lastEmittedText = "";
        this.onStatus({ providerId: this.id, state: "processing", label: `Edison 本機辨識中；待處理 ${this.pendingSegments.length} 段` });
        this.debug("segment-submit", `duration=${segment.duration.toFixed(2)}s; pending=${this.pendingSegments.length}`);
        const controller = new AbortController();
        this.requestAbort = controller;
        const timeout = window.setTimeout(() => controller.abort(), 120_000);
        try {
          const wav = encodeWav16kMono(segment.chunks);
          const result = await submitEdisonAudio({ endpoint: this.endpoint, model: this.model, wav,
            language: this.languageMode, fetchImpl: this.fetchImpl, signal: controller.signal, transient: this.sameOrigin });
          if (generation !== this.generation || this.fatalError) break;
          const receivedAt = Date.now();
          const segmentDuration = Number.isFinite(segment.duration) ? Math.max(0, segment.duration) : 0;
          if (this.sentenceAware) {
            let text = result.no_speech ? "" : removeTranscriptOverlap(result.text || "", this.lastEmittedText);
            const ending = text.match(/[。！？!?….]+$/u)?.[0] || "";
            if (ending) text = text.slice(0, -ending.length).trimEnd();
            if (text) {
              const continuation = this.qualityTextOpen;
              this.lastEmittedText = (this.lastEmittedText + " " + text).slice(-240);
              this.qualityTextOpen = true;
              this.qualityPendingPunctuation = ending;
              this.onFinal({ providerId: this.id, text, continuation, timestamp: segment.timestamp,
                latencyTimestamp: receivedAt,
                latencyMs: Math.max(0, Math.round(receivedAt - segment.timestamp - segment.duration * 1000)) });
            }
          } else {
            const outputs = Array.isArray(result.segments) && result.segments.length
              ? result.segments.map(item => {
                const requestedStart = Number(item?.start);
                const start = Number.isFinite(requestedStart)
                  ? Math.min(segmentDuration, Math.max(0, requestedStart))
                  : 0;
                return { text: item?.text, start };
              })
              : [{ text: result.text, start: 0 }];
            for (const item of outputs) {
              const text = removeTranscriptOverlap(item.text || "", this.lastEmittedText);
              if (!text) continue;
              this.lastEmittedText = (this.lastEmittedText + " " + text).slice(-240);
              this.onFinal({ providerId: this.id, text,
                timestamp: segment.timestamp + Math.max(0, Math.round(item.start * 1000)), latencyTimestamp: receivedAt,
                latencyMs: Math.max(0, Math.round(receivedAt - segment.timestamp - segment.duration * 1000)) });
            }
          }
          if (this.active) this.publishCaptureStatus();
          else this.onStatus({ providerId: this.id, state: "processing", label: "正在完成本機字幕片段" });
          this.debug("segment-complete", `model=${this.model}; audio=${Number(result.duration || segment.duration).toFixed(2)}s; pending=${this.pendingSegments.length}`);
        } catch (error) {
          if (generation !== this.generation || this.fatalError) break;
          const message = error?.name === "AbortError"
            ? "Edison 本機 ASR 等待逾時，已停止本機收音；請確認 Edison 服務與 GPU 狀態。"
            : (error instanceof Error ? error.message : "Edison 本機轉錄失敗。");
          await this.fail("edison-local-asr-failed", message, true);
        } finally {
          window.clearTimeout(timeout);
          if (this.requestAbort === controller) this.requestAbort = null;
        }
      }
    })();
    try {
      this.drainPromise = drainPromise;
      await drainPromise;
    } finally {
      if (this.drainPromise === drainPromise) this.drainPromise = null;
      if ((generation !== this.generation || this.sentenceAware) && !this.fatalError && this.pendingSegments.length) {
        void this.drainQueue();
      }
    }
  }

  async fail(code, message, fatal) {
    if (this.fatalError) return;
    this.fatalError = true;
    this.active = false;
    this.pendingSegments = [];
    this.audioPipeline = null;
    this.currentChunks = [];
    this.currentSamples = 0;
    this.requestAbort?.abort();
    await this.releaseCapture();
    this.onError({ providerId: this.id, code, message, fatal });
    this.onStatus({ providerId: this.id, state: "error", label: message });
    this.debug("provider-failed", code);
  }

  async dispose() {
    this.generation += 1;
    this.active = false;
    this.stopping = true;
    this.fatalError = true;
    const drainPromise = this.drainPromise;
    this.startupAbort?.abort();
    this.startupAbort = null;
    this.requestAbort?.abort();
    await this.releaseCapture();
    this.currentChunks = [];
    this.currentSamples = 0;
    this.pendingSegments = [];
    if (drainPromise) await drainPromise;
    this.stopping = false;
    if (!this.fatalError) this.onStatus({ providerId: this.id, state: "stopped", label: "Edison 本機收音已取消" });
  }
}

function hasSpeechEvidence(levels) {
  if (levels.length < 5) return false;
  const sorted = [...levels].sort((a, b) => a - b);
  const at = fraction => sorted[Math.floor((sorted.length - 1) * fraction)];
  // Quiet, steady tones and noise can briefly open the energy-based VAD.
  // Retain strong signals and quiet signals with a changing speech envelope.
  return at(0.5) >= -45 || at(0.85) - at(0.15) >= 2.5;
}

function trimTailSamples(chunks, count) {
  const result = [...chunks];
  while (count > 0 && result.length) {
    const last = result.pop();
    if (last.length > count) {
      result.push(last.subarray(0, last.length - count));
      break;
    }
    count -= last.length;
  }
  return result;
}

function keepTail(previous, next, limit) {
  if (next.length >= limit) return next.slice(next.length - limit);
  const joined = new Float32Array(previous.length + next.length);
  joined.set(previous);
  joined.set(next, previous.length);
  return joined.length > limit ? joined.slice(joined.length - limit) : joined;
}

function tailSamples(chunks, limit) {
  let remaining = limit;
  const tail = [];
  for (let index = chunks.length - 1; index >= 0 && remaining > 0; index -= 1) {
    const chunk = chunks[index];
    const take = Math.min(remaining, chunk.length);
    tail.unshift(chunk.slice(chunk.length - take));
    remaining -= take;
  }
  const result = new Float32Array(limit - remaining);
  let offset = 0;
  for (const chunk of tail) {
    result.set(chunk, offset);
    offset += chunk.length;
  }
  return result;
}

export function removeTranscriptOverlap(nextText, previousText) {
  const next = String(nextText || "").trim();
  const previous = String(previousText || "").trim();
  if (!next || !previous) return next;
  const normalized = value => [...value.normalize("NFKC").toLocaleLowerCase().replace(/[\s\p{P}\p{S}]/gu, "")];
  const oldChars = normalized(previous.slice(-100));
  const newChars = normalized(next);
  const max = Math.min(oldChars.length, newChars.length);
  let overlap = 0;
  for (let size = max; size >= 2; size -= 1) {
    if (oldChars.slice(-size).join("") === newChars.slice(0, size).join("")) {
      overlap = size;
      break;
    }
  }
  if (!overlap) return next;
  let seen = 0;
  let cut = 0;
  for (const match of next.matchAll(/[\p{L}\p{N}]/gu)) {
    if (seen === overlap) break;
    seen += normalized(match[0]).length;
    cut = match.index + match[0].length;
  }
  return next.slice(cut).replace(/^[\s\p{P}\p{S}]+/u, "").trim();
}
