import { createCaptionNoTextMonitor } from "./caption-stt-health.mjs?v=20261212-edison-outcome-unknown3";
import { stopCaptionProviderSafely, disposeCaptionResourcesSafely } from "./caption-stop.mjs?v=20261212-edison-outcome-unknown3";
import { SESSION_REVIEW_PAGE_SIZE, sessionReviewWindow } from "./transcript-review.mjs?v=20261212-edison-outcome-unknown3";
import { captionSttPrivacyNotice } from "./stt-privacy.mjs?v=20261212-edison-outcome-unknown3";
import { createCaptionFocusMode } from "./caption-focus.mjs?v=20261212-edison-outcome-unknown3";
import { shouldFollowCaptionScroll, preserveCaptionScrollOnLayoutChange } from "./caption-scroll.mjs?v=20261212-edison-outcome-unknown3";
import { createCaptionScreenWakeLock } from "./caption-screen-wake-lock.mjs?v=20261212-edison-outcome-unknown3";
import {
  assertCaptionSessionCurrent,
  shouldInterruptForPageEvent,
} from "./caption-lifecycle.mjs?v=20261212-edison-outcome-unknown3";
import { createSttProvider, describeSttCapabilities, resolveSttProviderId, STT_PROVIDER_IDS, validateEdisonLocalSelection } from "./stt/provider.js?v=20261212-edison-outcome-unknown3";
import {
  ensureTaiwanTraditionalDisplay,
  toTaiwanTraditional,
} from "./zh-display.js?v=20261212-edison-outcome-unknown3";
import {
  currentCaptionText,
  retainedCaptionText,
  recentTranscriptItems,
  recentTranscriptText,
  completeSessionTranscriptText,
  relativeTranscriptTime,
} from "./transcript-window.mjs?v=20261213-local-meeting-export";
import {
  CAPTION_SIZE_LEVELS,
  captionSizePixels,
  normalizeCaptionSizeLevel,
} from "./caption-size.mjs?v=20261212-edison-outcome-unknown3";
import {
  captionLatencySnapshot,
  createCaptionLatencyTelemetry,
  markFirstAudioChunk,
  markFirstFinal,
  markFirstPartial,
} from "./caption-latency.mjs?v=20261212-edison-outcome-unknown3";
import {
  captureAudioConstraints,
} from "./stt/providers/capture-profile.mjs?v=20261212-edison-outcome-unknown3";
import { enumerateAudioInputs } from "./stt/providers/input-devices.mjs?v=20261212-edison-outcome-unknown3";
import { createEdisonAudioPipeline, encodeFloatWav, resamplePcm } from "./stt/providers/edison-audio-pipeline.mjs?v=20261212-edison-outcome-unknown3";
import { submitEdisonAudio, validateEdisonLocalEndpoint } from "./stt/providers/edison-local-asr.mjs?v=20261212-edison-outcome-unknown3";
import {
  QUICK_PRESETS,
  isAndroidPlatform,
  parseCaptureOverride,
  resolveQuickPreset,
} from "./stt/providers/quick-presets.mjs?v=20261212-edison-outcome-unknown3";
import {
  clearAdvancedTuningParams,
  resolveAdvancedTuning,
  writeAdvancedTuningParams,
} from "./stt/providers/tuning-profile.mjs?v=20261212-edison-outcome-unknown3";
import { formatLocalMeetingTranscript } from "./local-meeting-transcript.mjs?v=20261213-local-meeting-export";

const BUILD_ID = "20261213-local-meeting-export";
const DEFAULT_GEMINI_TOKEN_URL = "https://edison.pepepow.net/token";
const ROLLING_WINDOW_MS = 30_000;
const CAPTION_REFRESH_MS = 1_000;
const CAPTION_SIZE_STORAGE_KEY = "hearlens-caption-size-v1";
const MAX_DEBUG_LINES = 120;
const MAX_REPORT_DEBUG_LINES = 5000;

function readRuntimeSttConfig() {
  const params = new URLSearchParams(window.location.search);
  const rawProvider = (params.get("stt") || "gemini").trim().toLowerCase();
  const provider =
    rawProvider === "gemini"
      ? "gemini-live-transcribe"
      : rawProvider === "google"
        ? "google-cloud-streaming"
        : rawProvider === "browser"
          ? "browser-speech"
          : rawProvider;
  const requestedEdisonLanguage = (params.get("edisonLanguage") || "zh").trim().toLowerCase();

  const tuningProfile = resolveAdvancedTuning(params);
  const fixedGainRequested = params.has("gain");
  const requestedGain = Number(params.get("gain") || "1");
  const inputGain = Number.isFinite(requestedGain)
    ? Math.min(8, Math.max(1, requestedGain))
    : 1;
  const captureOverride = parseCaptureOverride(params.get("capture"));
  const quickPreset = resolveQuickPreset({
    presetValue: params.get("preset"),
    captureOverride,
    tuningOverridePresent: tuningProfile.enabled || fixedGainRequested,
    userAgent: navigator.userAgent || "",
    platform: navigator.userAgentData?.platform || navigator.platform || "",
  });

  const tokenUrl = (params.get("token") || DEFAULT_GEMINI_TOKEN_URL).trim();
  const resolvedProvider = resolveSttProviderId(provider, tokenUrl);
  return {
    provider: resolvedProvider,
    localMeeting: resolvedProvider === STT_PROVIDER_IDS.EDISON_LOCAL && params.get("meeting") === "local",
    tokenUrl,
    websocketUrl: (params.get("ws") || "").trim(),
    edisonUrl: (params.get("edison") || "http://127.0.0.1:8765").trim(),
    edisonModel: (params.get("edisonModel") || "breeze-asr-26-q5").trim(),
    edisonLanguageMode: ["auto", "zh", "en"].includes(requestedEdisonLanguage)
      ? requestedEdisonLanguage : "zh",
    inputGain,
    inputMode: fixedGainRequested ? "fixed" : "adaptive",
    preset: quickPreset.preset,
    captureMode: quickPreset.captureMode,
    captureOverride,
    tuningProfile,
    normalizationConfig: tuningProfile.normalizationConfig,
  };
}

const runtimeSttConfig = readRuntimeSttConfig();

const els = {
  start: document.querySelector("#start"),
  sttPrivacyNotice: document.querySelector("#stt-privacy-notice"),
  sttProvider: document.querySelector("#stt-provider"),
  edisonModel: document.querySelector("#edison-model"),
  edisonLanguage: document.querySelector("#edison-language"),
  localMeetingMode: document.querySelector("#local-meeting-mode"),
  localMeetingPanel: document.querySelector("#local-meeting-panel"),
  localMeetingExport: document.querySelector("#local-meeting-export"),
  localMeetingNew: document.querySelector("#local-meeting-new"),
  localMeetingStatus: document.querySelector("#local-meeting-status"),
  edisonModelControls: document.querySelector("#edison-model-controls"),
  edisonInputControls: document.querySelector("#edison-input-controls"),
  audioInputDevice: document.querySelector("#audio-input-device"),
  refreshAudioInputs: document.querySelector("#refresh-audio-inputs"),
  recordAudioDiagnostic: document.querySelector("#record-audio-diagnostic"),
  audioDiagnosticStatus: document.querySelector("#audio-diagnostic-status"),
  audioDiagnosticPlayback: document.querySelector("#audio-diagnostic-playback"),
  compareDiagnosticModels: document.querySelector("#compare-diagnostic-models"),
  modelComparisonOutput: document.querySelector("#model-comparison-output"),
  inputLevelMeter: document.querySelector("#input-level-meter"),
  inputLevelStatus: document.querySelector("#input-level-status"),
  inputLowLevelWarning: document.querySelector("#input-low-level-warning"),
  backgroundListening: document.querySelector("#background-listening"),
  edisonBetaNote: document.querySelector("#edison-beta-note"),
  stop: document.querySelector("#stop"),
  recall: document.querySelector("#recall"),
  recallRecent: document.querySelector("#recall-recent"),
  recallComplete: document.querySelector("#recall-complete"),
  recallLoadEarlier: document.querySelector("#recall-load-earlier"),
  closeRecall: document.querySelector("#close-recall"),
  copyRecentTranscript: document.querySelector("#copy-recent-transcript"),
  copyCompleteTranscript: document.querySelector("#copy-complete-transcript"),
  downloadCompleteTranscript: document.querySelector("#download-complete-transcript"),
  recallList: document.querySelector("#recall-list"),
  recallMeta: document.querySelector("#recall-meta"),
  recallCopyStatus: document.querySelector("#recall-copy-status"),
  captionSizeButtons: [...document.querySelectorAll("[data-caption-size]")],
  quickPreset: document.querySelector("#quick-preset"),
  androidPresetStatus: document.querySelector("#android-preset-status"),
  resetPreset: document.querySelector("#reset-preset"),
  presetHint: document.querySelector("#preset-hint"),
  captionHealthHint: document.querySelector("#caption-health-hint"),
  advancedTuningFieldset: document.querySelector("#advanced-tuning-fieldset"),
  tuningTarget: document.querySelector("#tuning-target"),
  tuningMinGain: document.querySelector("#tuning-min-gain"),
  tuningMaxGain: document.querySelector("#tuning-max-gain"),
  tuningResponse: document.querySelector("#tuning-response"),
  tuningCapture: document.querySelector("#tuning-capture"),
  applyTuning: document.querySelector("#apply-tuning"),
  resetTuning: document.querySelector("#reset-tuning"),
  copyTuningLink: document.querySelector("#copy-tuning-link"),
  tuningSummary: document.querySelector("#active-tuning-summary"),
  tuningCopyStatus: document.querySelector("#tuning-copy-status"),
  captionFocusToggle: document.querySelector("#caption-focus-toggle"),
  caption: document.querySelector("#caption"),
  captionJumpLatest: document.querySelector("#caption-jump-latest"),
  clearCaption: document.querySelector("#clear-caption"),
  recallPanel: document.querySelector("#recall-panel"),
  status: document.querySelector("#status"),
  screenAwake: document.querySelector("#screen-awake-status"),
  diagMic: document.querySelector("#diag-mic"),
  diagStt: document.querySelector("#diag-stt"),
  diagBuild: document.querySelector("#diag-build"),
  diagRuntime: document.querySelector("#diag-runtime"),
  diagRate: document.querySelector("#diag-rate"),
  diagChannels: document.querySelector("#diag-channels"),
  diagBaseLatency: document.querySelector("#diag-base-latency"),
  diagOutputLatency: document.querySelector("#diag-output-latency"),
  diagCaptionPartial: document.querySelector("#diag-caption-partial"),
  diagCaptionFinal: document.querySelector("#diag-caption-final"),
  diagSettings: document.querySelector("#diag-settings"),
  sttLog: document.querySelector("#stt-log"),
  testSourceId: document.querySelector("#test-source-id"),
  testReceiverDevice: document.querySelector("#test-receiver-device"),
  testDistance: document.querySelector("#test-distance"),
  testSourceVolume: document.querySelector("#test-source-volume"),
  testNotes: document.querySelector("#test-notes"),
  copyTestReport: document.querySelector("#copy-test-report"),
  copyTestReportStatus: document.querySelector("#copy-test-report-status"),
};

// Populate the already-visible pre-capture notice from the selected provider.
if (els.sttPrivacyNotice) {
  els.sttPrivacyNotice.textContent = captionSttPrivacyNotice(runtimeSttConfig.provider);
}

function syncRecognitionProviderControls() {
  if (els.sttProvider) els.sttProvider.value = runtimeSttConfig.provider;
  if (els.edisonModel) els.edisonModel.value = runtimeSttConfig.edisonModel;
  if (els.edisonLanguage) els.edisonLanguage.value = runtimeSttConfig.edisonLanguageMode;
  if (els.localMeetingMode) els.localMeetingMode.checked = runtimeSttConfig.localMeeting;
  if (els.localMeetingPanel) els.localMeetingPanel.hidden = !runtimeSttConfig.localMeeting;
  if (els.copyCompleteTranscript) els.copyCompleteTranscript.hidden = runtimeSttConfig.localMeeting;
  if (els.downloadCompleteTranscript) els.downloadCompleteTranscript.hidden = runtimeSttConfig.localMeeting;
  const local = runtimeSttConfig.provider === STT_PROVIDER_IDS.EDISON_LOCAL;
  if (els.edisonModelControls) els.edisonModelControls.hidden = !local;
  if (els.edisonInputControls) els.edisonInputControls.hidden = !local;
  if (els.edisonBetaNote) els.edisonBetaNote.hidden = !local;
  if (els.sttPrivacyNotice) els.sttPrivacyNotice.textContent = captionSttPrivacyNotice(runtimeSttConfig.provider);
}

function applyRecognitionProviderSettings() {
  if (!confirmSettingsReload()) {
    syncRecognitionProviderControls();
    return;
  }
  const url = new URL(window.location.href);
  const selectedProvider = els.sttProvider?.value || STT_PROVIDER_IDS.GEMINI;
  const local = selectedProvider === STT_PROVIDER_IDS.EDISON_LOCAL;
  url.searchParams.set("stt", selectedProvider === STT_PROVIDER_IDS.GEMINI ? "gemini" : selectedProvider);
  if (local) {
    url.searchParams.set("edisonModel", els.edisonModel?.value || "breeze-asr-26-q5");
    url.searchParams.set("edisonLanguage", els.edisonLanguage?.value || "auto");
    if (els.localMeetingMode?.checked) url.searchParams.set("meeting", "local");
    else url.searchParams.delete("meeting");
  } else {
    url.searchParams.delete("edisonModel");
    url.searchParams.delete("edisonLanguage");
    url.searchParams.delete("edison");
    url.searchParams.delete("meeting");
  }
  url.searchParams.delete("_build");
  window.location.assign(url);
}

syncRecognitionProviderControls();
els.sttProvider?.addEventListener("change", applyRecognitionProviderSettings);
els.edisonModel?.addEventListener("change", applyRecognitionProviderSettings);
els.edisonLanguage?.addEventListener("change", applyRecognitionProviderSettings);
els.localMeetingMode?.addEventListener("change", applyRecognitionProviderSettings);

async function refreshAudioInputs() {
  if (!els.audioInputDevice) return;
  try {
    const devices = await enumerateAudioInputs(navigator.mediaDevices);
    const previous = selectedAudioInputDeviceId;
    els.audioInputDevice.replaceChildren(new Option("系統預設麥克風", ""));
    for (const device of devices) els.audioInputDevice.add(new Option(device.label, device.deviceId));
    selectedAudioInputDeviceId = devices.some(device => device.deviceId === previous) ? previous : "";
    els.audioInputDevice.value = selectedAudioInputDeviceId;
    if (els.audioDiagnosticStatus && !diagnosticRecorderActive) {
      els.audioDiagnosticStatus.textContent = devices.length
        ? `已列出 ${devices.length} 個輸入裝置；尚未啟動麥克風。`
        : "尚未列出音訊輸入裝置；尚未啟動麥克風。";
    }
  } catch {
    if (els.audioDiagnosticStatus) els.audioDiagnosticStatus.textContent =
      "無法列舉音訊輸入裝置；尚未啟動麥克風。";
  }
}

function setAudioInputControlsDisabled(disabled) {
  for (const control of [els.audioInputDevice, els.refreshAudioInputs, els.recordAudioDiagnostic]) {
    if (control) control.disabled = disabled;
  }
}

function collectInputChannels(inputBuffer) {
  return Array.from({ length: Math.max(1, inputBuffer.numberOfChannels || 1) },
    (_, channel) => inputBuffer.getChannelData(channel));
}

function joinAudioChunks(chunks) {
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const samples = new Float32Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    samples.set(chunk, offset);
    offset += chunk.length;
  }
  return samples;
}

async function stopAudioDiagnosticResources() {
  const processor = diagnosticRecorderProcessor;
  diagnosticRecorderProcessor = null;
  if (processor) {
    processor.onaudioprocess = null;
    try { processor.disconnect(); } catch { /* Already disconnected. */ }
  }
  for (const node of [diagnosticRecorderSource, diagnosticRecorderGain]) {
    if (node) {
      try { node.disconnect(); } catch { /* Already disconnected. */ }
    }
  }
  diagnosticRecorderSource = null;
  diagnosticRecorderGain = null;
  const priorStream = diagnosticRecorderStream;
  diagnosticRecorderStream = null;
  for (const track of priorStream?.getTracks?.() ?? []) {
    try { track.stop(); } catch { /* Continue releasing remaining tracks. */ }
  }
  const priorContext = diagnosticRecorderContext;
  diagnosticRecorderContext = null;
  if (priorContext && priorContext.state !== "closed") {
    try { await priorContext.close(); } catch { /* Tracks have already been stopped. */ }
  }
}

function renderInputLevel(audio) {
  if (!audio || !els.inputLevelMeter) return;
  els.inputLevelMeter.value = Math.max(0, Math.min(90, 90 + audio.normalizedRmsDbfs));
  els.inputLevelStatus.textContent =
    `原始 ${Number.isFinite(audio.uncenteredRmsDbfs) ? audio.uncenteredRmsDbfs.toFixed(1) : audio.rawRmsDbfs.toFixed(1)} dBFS · ` +
    `去 DC ${audio.rawRmsDbfs.toFixed(1)} dBFS · 正規化 ${audio.normalizedRmsDbfs.toFixed(1)} dBFS · ` +
    `noise ${audio.noiseFloorDbfs.toFixed(1)} · 門檻 ${audio.thresholdDbfs.toFixed(1)} · ` +
    (audio.speechActive ? "VAD：語音" : "VAD：靜音") + ` · gain ${audio.adaptiveGain.toFixed(2)}x`;
  if (!audio.speechActive && audio.rawRmsDbfs < -72) {
    lowLevelSince ??= Date.now();
    if (Date.now() - lowLevelSince >= 2_000 && els.inputLowLevelWarning) {
      els.inputLowLevelWarning.textContent =
        "持續低音量且未觸發 VAD；請確認所選麥克風、音量與距離。不要用提高增益掩蓋靜音。";
    }
  } else {
    lowLevelSince = null;
    if (els.inputLowLevelWarning) els.inputLowLevelWarning.textContent = "";
  }
}

async function recordAudioDiagnostic() {
  if (diagnosticRecorderActive || activeSessionId || captionStartupPending) return;
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    els.audioDiagnosticStatus.textContent = "此頁面無法安全地啟動本機錄音診斷。";
    return;
  }
  if (!window.confirm("將使用目前選取的麥克風錄製 10 秒，僅在此分頁產生播放預覽，不會上傳或送往 ASR。現在開始？")) return;

  diagnosticRecorderActive = true;
  diagnosticRecorderInterrupted = false;
  setAudioInputControlsDisabled(true);
  diagnosticRecordingBlob = null;
  els.compareDiagnosticModels.disabled = true;
  els.modelComparisonOutput.hidden = true;
  els.modelComparisonOutput.textContent = "";
  if (diagnosticPlaybackUrl) URL.revokeObjectURL(diagnosticPlaybackUrl);
  diagnosticPlaybackUrl = "";
  els.audioDiagnosticPlayback.removeAttribute("src");
  els.audioDiagnosticPlayback.hidden = true;
  els.recordAudioDiagnostic.textContent = "錄音中…";
  els.audioDiagnosticStatus.textContent = "錄音診斷已開始；音訊只保留在此分頁記憶體。";
  let chunks = [];
  let latest = null;
  let speechFrames = 0;
  try {
    diagnosticRecorderStream = await navigator.mediaDevices.getUserMedia({
      audio: captureAudioConstraints(runtimeSttConfig.captureMode, selectedAudioInputDeviceId),
      video: false,
    });
    const [track] = diagnosticRecorderStream.getAudioTracks();
    if (!track) throw new Error("沒有取得可用的麥克風音軌。");
    const settings = track.getSettings?.() ?? {};
    actualInputDeviceMatched = !selectedAudioInputDeviceId || settings.deviceId === selectedAudioInputDeviceId;
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) throw new Error("此瀏覽器不支援 Web Audio 錄音診斷。");
    diagnosticRecorderContext = new AudioContextClass({ latencyHint: "interactive" });
    if (diagnosticRecorderContext.state === "suspended") await diagnosticRecorderContext.resume();
    diagnosticRecorderSource = diagnosticRecorderContext.createMediaStreamSource(diagnosticRecorderStream);
    diagnosticRecorderProcessor = diagnosticRecorderContext.createScriptProcessor(4096, 2, 1);
    diagnosticRecorderGain = diagnosticRecorderContext.createGain();
    diagnosticRecorderGain.gain.value = 0;
    const pipeline = createEdisonAudioPipeline({
      inputMode: runtimeSttConfig.inputMode,
      inputGain: runtimeSttConfig.inputGain,
      normalizationConfig: runtimeSttConfig.normalizationConfig,
    });
    diagnosticRecorderProcessor.onaudioprocess = event => {
      const audio = pipeline.process(collectInputChannels(event.inputBuffer),
        diagnosticRecorderContext.sampleRate, resamplePcm);
      if (audio.samples.length) chunks.push(audio.samples);
      if (audio.speechActive) speechFrames += 1;
      latest = audio;
      renderInputLevel(audio);
    };
    diagnosticRecorderSource.connect(diagnosticRecorderProcessor);
    diagnosticRecorderProcessor.connect(diagnosticRecorderGain);
    diagnosticRecorderGain.connect(diagnosticRecorderContext.destination);
    await new Promise(resolve => {
      const timer = window.setTimeout(() => {
        diagnosticRecorderStop = null;
        resolve();
      }, 10_000);
      diagnosticRecorderStop = () => {
        window.clearTimeout(timer);
        diagnosticRecorderStop = null;
        resolve();
      };
    });
    await stopAudioDiagnosticResources();
    const samples = joinAudioChunks(chunks);
    if (!samples.length) throw new Error("未收到音訊樣本；請檢查麥克風及瀏覽器權限。");
    if (diagnosticPlaybackUrl) URL.revokeObjectURL(diagnosticPlaybackUrl);
    diagnosticRecordingBlob = encodeFloatWav(samples);
    diagnosticPlaybackUrl = URL.createObjectURL(diagnosticRecordingBlob);
    els.audioDiagnosticPlayback.src = diagnosticPlaybackUrl;
    els.audioDiagnosticPlayback.hidden = false;
    els.compareDiagnosticModels.disabled = false;
    els.audioDiagnosticStatus.textContent =
      `${diagnosticRecorderInterrupted ? "分頁切到背景，已提前停止" : "完成"} ${(samples.length / 16_000).toFixed(1)} 秒本機錄音，可直接播放。` +
      `${actualInputDeviceMatched ? "符合所選裝置" : "實際裝置與所選裝置不符"}；` +
      `VAD 語音區塊 ${speechFrames}；` +
      (latest ? `原始 ${latest.uncenteredRmsDbfs.toFixed(1)}／去 DC ${latest.rawRmsDbfs.toFixed(1)}／正規化 ${latest.normalizedRmsDbfs.toFixed(1)} dBFS／` +
        `noise floor ${latest.noiseFloorDbfs.toFixed(1)} dBFS。` : "");
  } catch (error) {
    await stopAudioDiagnosticResources();
    els.audioDiagnosticStatus.textContent = error instanceof Error
      ? error.message : "本機錄音診斷失敗。";
  } finally {
    chunks = [];
    diagnosticRecorderActive = false;
    els.recordAudioDiagnostic.textContent = "手動錄製 10 秒診斷音訊";
    setAudioInputControlsDisabled(Boolean(activeSessionId || captionStartupPending));
  }
}

async function compareDiagnosticModels() {
  if (!diagnosticRecordingBlob || activeSessionId || diagnosticRecorderActive) return;
  let endpoint;
  try {
    endpoint = validateEdisonLocalEndpoint(runtimeSttConfig.edisonUrl, window.location.href);
  } catch (error) {
    els.audioDiagnosticStatus.textContent = error instanceof Error
      ? error.message : "比較只允許送到 Edison 本機服務。";
    return;
  }
  if (!window.confirm("將同一段 10 秒診斷音訊依序送至 127.0.0.1 的 Edison Breeze 與 Whisper，結果只顯示在此分頁，不上傳雲端。現在比較？")) return;
  els.compareDiagnosticModels.disabled = true;
  els.modelComparisonOutput.hidden = false;
  els.modelComparisonOutput.textContent = "Edison 本機模型比較中…\n";
  const results = [];
  try {
    for (const model of ["breeze-asr-26-q5", "whisper-large-v3-turbo"]) {
      const startedAt = performance.now();
      const result = await submitEdisonAudio({ endpoint, model,
        wav: diagnosticRecordingBlob, language: runtimeSttConfig.edisonLanguageMode });
      results.push(`${model} (${((performance.now() - startedAt) / 1000).toFixed(2)} s)\n${result.text || "（未偵測到語音）"}`);
      els.modelComparisonOutput.textContent = results.join("\n\n");
    }
    els.audioDiagnosticStatus.textContent =
      "模型比較完成；兩次請求都使用同一個本機錄音與 Edison loopback API。逐字稿只留在此分頁。";
  } catch (error) {
    els.modelComparisonOutput.textContent = results.join("\n\n") +
      `\n\n比較中止：${error instanceof Error ? error.message : "Edison 本機 ASR 失敗"}`;
    els.audioDiagnosticStatus.textContent = "模型比較中止；沒有雲端 fallback。";
  } finally {
    els.compareDiagnosticModels.disabled = false;
  }
}

els.refreshAudioInputs?.addEventListener("click", () => { void refreshAudioInputs(); });
els.audioInputDevice?.addEventListener("change", () => {
  selectedAudioInputDeviceId = els.audioInputDevice.value;
  if (els.audioDiagnosticStatus) els.audioDiagnosticStatus.textContent =
    "裝置選擇已更新；Edison 診斷與 ASR 會使用同一裝置 ID。";
});
els.recordAudioDiagnostic?.addEventListener("click", () => { void recordAudioDiagnostic(); });
els.compareDiagnosticModels?.addEventListener("click", () => { void compareDiagnosticModels(); });
function interruptShortDiagnosticOnLeave() {
  if (!diagnosticRecorderActive || !diagnosticRecorderStop) return;
  diagnosticRecorderInterrupted = true;
  diagnosticRecorderStop();
  void stopAudioDiagnosticResources();
}
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") interruptShortDiagnosticOnLeave();
});
window.addEventListener("pagehide", interruptShortDiagnosticOnLeave);
void refreshAudioInputs();
navigator.mediaDevices?.addEventListener?.("devicechange", () => { void refreshAudioInputs(); });

// Presentation only: no microphone, STT, audio or persistence privileges.
createCaptionFocusMode({
  body: document.body,
  button: els.captionFocusToggle,
  onLayoutChange: applyChange => {
    preserveCaptionScrollOnLayoutChange(els.caption, applyChange);
    syncCaptionJumpLatest();
  },
});

let stream = null;
let audioContext = null;
let sttProvider = null;
let interimText = "";
let rawInterimText = "";
let lastRecognizedText = "";
let lastRecognizedAt = 0;
let captionSizeLevel = CAPTION_SIZE_LEVELS.NORMAL;
let sessionCounter = 0;
let activeSessionId = 0;
let activeInputProfile = null;
let activeCaptureSettings = null;
let activeCaptionLatency = null;
const captionNoTextMonitor = createCaptionNoTextMonitor();
let captionStopRequested = false;
let captionStartupPending = false;
let diagnosticCleanupFailed = false; // Sticky until reload if any diagnostic release rejects.
let selectedAudioInputDeviceId = "";
let diagnosticPlaybackUrl = "";
let diagnosticRecordingBlob = null;
let diagnosticRecorderActive = false;
let diagnosticRecorderStream = null;
let diagnosticRecorderContext = null;
let diagnosticRecorderProcessor = null;
let diagnosticRecorderSource = null;
let diagnosticRecorderGain = null;
let diagnosticRecorderStop = null;
let diagnosticRecorderInterrupted = false;
let lowLevelSince = null;
let actualInputDeviceMatched = null;
let captionRefreshTimer = null;
let lastInterimAt = null;
const transcript = []; // Existing recent-history / recall, independent of clear-screen action.
const displayFinals = []; // Only recent confirmed text visible since last screen clear.
let lastDisplayFinal = null; // Final-only retained caption, never a partial.
let captionManuallyCleared = false;
const sessionFinals = [];
let localMeetingTranscriptReady = false;
let sessionTranscriptIncomplete = false;
let recallView = "recent";
let reviewVisibleCount = SESSION_REVIEW_PAGE_SIZE;
let lastFullReviewSignature = "";
const debugLines = [];
const reportDebugLines = [];

const captionScreenWakeLock = createCaptionScreenWakeLock({
  requestWakeLock: typeof navigator.wakeLock?.request === "function"
    ? (type) => navigator.wakeLock.request(type)
    : null,
  onState: (state) => {
    if (els.screenAwake) {
      els.screenAwake.textContent = {
        requesting: "正在嘗試保持螢幕開啟…",
        held: "聆聽期間已保持螢幕開啟；停止後恢復原本休眠設定。",
        unsupported: "此瀏覽器不支援螢幕常亮；字幕仍可使用。",
        unavailable: "系統未允許螢幕常亮；字幕仍可使用。",
        released: "系統已取消螢幕常亮；請留意鎖屏會暫停字幕。",
        idle: "開始聆聽時會嘗試保持螢幕開啟（可能增加耗電）。",
      }[state] || "";
    }
    appendSttLog("caption-screen-awake " + state);
  },
});

appendSttLog("build " + BUILD_ID);
if (els.diagBuild) {
  els.diagBuild.textContent = BUILD_ID;
}
if (els.diagRuntime) {
  els.diagRuntime.textContent =
    runtimeSttConfig.provider +
    " / " +
    (runtimeSttConfig.inputMode === "adaptive"
      ? "adaptive"
      : "fixed " + runtimeSttConfig.inputGain.toFixed(2) + "x") +
    " / preset=" +
    runtimeSttConfig.preset +
    " / capture=" +
    runtimeSttConfig.captureMode +
    " / target=" +
    runtimeSttConfig.tuningProfile.controls.targetRmsDbfs +
    "dBFS / gain=" +
    runtimeSttConfig.tuningProfile.controls.minGain +
    "-" +
    runtimeSttConfig.tuningProfile.controls.maxGain +
    "x / response=" +
    runtimeSttConfig.tuningProfile.controls.responseSpeed;
}
void ensureTaiwanTraditionalDisplay().then((ready) => {
  appendSttLog("display-script " + (ready ? "zh-TW-ready" : "raw-fallback"));
});
appendSttLog("runtime-provider " + runtimeSttConfig.provider);
if (runtimeSttConfig.tokenUrl) {
  appendSttLog("runtime-token configured");
}
if (runtimeSttConfig.websocketUrl) {
  appendSttLog("runtime-ws configured");
}
appendSttLog(
  "runtime-input " +
    (runtimeSttConfig.inputMode === "adaptive"
      ? "adaptive"
      : "fixed gain=" + runtimeSttConfig.inputGain.toFixed(2) + "x"),
);
appendSttLog("runtime-preset " + runtimeSttConfig.preset);
appendSttLog("runtime-capture " + runtimeSttConfig.captureMode);
appendSttLog(
  "runtime-tuning " + JSON.stringify(runtimeSttConfig.tuningProfile),
);

function renderPresetUi() {
  if (!els.quickPreset) return;
  const android = isAndroidPlatform({
    userAgent: navigator.userAgent || "",
    platform: navigator.userAgentData?.platform || navigator.platform || "",
  });
  // Android Auto and Far both use Voice. No duplicate consumer choice;
  // legacy Far links still resolve to the same Voice path.
  els.quickPreset.hidden = android;
  if (els.androidPresetStatus) {
    els.androidPresetStatus.hidden = !android;
    els.androidPresetStatus.textContent =
      runtimeSttConfig.preset === QUICK_PRESETS.CUSTOM
        ? "工程覆寫（進階設定）" : "自動（建議）";
  }
  if (els.resetPreset) {
    els.resetPreset.hidden = android &&
      runtimeSttConfig.preset !== QUICK_PRESETS.CUSTOM;
  }
  els.quickPreset.value = runtimeSttConfig.preset;
  if (els.presetHint) {
    els.presetHint.textContent =
      runtimeSttConfig.preset === QUICK_PRESETS.FAR_NOISY
        ? "遠距離／吵雜：固定使用 voice 收音；Android 上可能與自動模式相同。"
        : runtimeSttConfig.preset === QUICK_PRESETS.CUSTOM
          ? "目前使用工程參數覆寫；按「恢復自動」可回到標準設定。"
          : runtimeSttConfig.captureMode === "voice"
            ? "自動：Android 優先使用 voice 收音以提高字幕可靠性；目前不會依環境即時切換。"
            : "自動：此平台延續 raw 收音設定；目前不會依環境即時切換。";
  }
}

function selectedAdvancedTuningControls() {
  return {
    targetRmsDbfs: Number(els.tuningTarget?.value),
    minGain: Number(els.tuningMinGain?.value),
    maxGain: Number(els.tuningMaxGain?.value),
    responseSpeed: els.tuningResponse?.value || "balanced",
  };
}

function renderAdvancedTuningUi() {
  const controls = runtimeSttConfig.tuningProfile.controls;

  if (els.tuningTarget) els.tuningTarget.value = String(controls.targetRmsDbfs);
  if (els.tuningMinGain) els.tuningMinGain.value = String(controls.minGain);
  if (els.tuningMaxGain) els.tuningMaxGain.value = String(controls.maxGain);
  if (els.tuningResponse) els.tuningResponse.value = controls.responseSpeed;
  if (els.tuningCapture) {
    els.tuningCapture.value = runtimeSttConfig.captureOverride ?? "";
  }

  if (els.tuningSummary) {
    els.tuningSummary.textContent =
      "目前：" +
      controls.targetRmsDbfs +
      " dBFS · " +
      controls.minGain +
      "–" +
      controls.maxGain +
      "x · " +
      controls.responseSpeed +
      " · capture=" +
      runtimeSttConfig.captureMode +
      (runtimeSttConfig.tuningProfile.enabled ? " · profile v1" : " · default");
  }
}

function setAdvancedTuningDisabled(disabled) {
  if (els.advancedTuningFieldset) {
    els.advancedTuningFieldset.disabled = disabled;
  }
}

// Settings apply via page navigation. A completed conversation is memory-only;
// make the loss explicit before discarding finalized captions on reload.
function confirmSettingsReload() {
  if (sessionFinals.length === 0) return true;
  if (window.confirm("更改收音設定會重新載入頁面並清除本次尚未儲存的字幕。請先使用「複製完整字幕」或「下載本次完整字幕」保留內容。確定繼續？")) {
    return true;
  }
  // A cancelled <select> change must reflect the still-active preset.
  renderPresetUi();
  return false;
}

function applyAdvancedTuning() {
  if (!confirmSettingsReload()) return;
  const url = new URL(window.location.href);
  url.searchParams.delete("gain");
  url.searchParams.delete("_build");
  writeAdvancedTuningParams(
    url.searchParams,
    selectedAdvancedTuningControls(),
  );

  const capture = els.tuningCapture?.value || "";
  if (capture === "raw" || capture === "voice") {
    url.searchParams.set("capture", capture);
  } else {
    url.searchParams.delete("capture");
  }

  window.location.assign(url.toString());
}

async function copyAdvancedTuningLink() {
  const url = new URL(window.location.href);
  url.searchParams.delete("gain");
  url.searchParams.delete("_build");
  url.searchParams.delete("token");
  url.searchParams.delete("ws");
  writeAdvancedTuningParams(
    url.searchParams,
    selectedAdvancedTuningControls(),
  );

  const capture = els.tuningCapture?.value || "";
  if (capture === "raw" || capture === "voice") {
    url.searchParams.set("capture", capture);
  } else {
    url.searchParams.delete("capture");
  }

  try {
    await navigator.clipboard.writeText(url.toString());
    if (els.tuningCopyStatus) {
      els.tuningCopyStatus.textContent = "已複製版本化設定連結";
    }
  } catch {
    if (els.tuningCopyStatus) {
      els.tuningCopyStatus.textContent = "瀏覽器禁止自動複製";
    }
  }
}

function applyQuickPreset(preset) {
  if (!confirmSettingsReload()) return;
  const url = new URL(window.location.href);
  url.searchParams.delete("gain");
  url.searchParams.delete("capture");
  url.searchParams.delete("_build");
  clearAdvancedTuningParams(url.searchParams);

  if (preset === QUICK_PRESETS.FAR_NOISY) {
    url.searchParams.set("preset", QUICK_PRESETS.FAR_NOISY);
  } else {
    url.searchParams.delete("preset");
  }

  window.location.assign(url.toString());
}

renderPresetUi();
renderAdvancedTuningUi();

function readStoredCaptionSize() {
  try {
    return normalizeCaptionSizeLevel(
      window.localStorage.getItem(CAPTION_SIZE_STORAGE_KEY),
    );
  } catch {
    return CAPTION_SIZE_LEVELS.NORMAL;
  }
}

function applyCaptionSize(level, { persist = true } = {}) {
  // A larger font changes the scroll range even when no new caption arrives.
  // Stay on the latest line only if the reader was already following it.
  preserveCaptionScrollOnLayoutChange(els.caption, () => {
    captionSizeLevel = normalizeCaptionSizeLevel(level);
    document.documentElement.style.setProperty(
      "--caption-size",
      captionSizePixels(captionSizeLevel) + "px",
    );
  });

  for (const button of els.captionSizeButtons) {
    const selected = button.dataset.captionSize === captionSizeLevel;
    button.classList.toggle("selected", selected);
    button.setAttribute("aria-pressed", selected ? "true" : "false");
  }

  syncCaptionJumpLatest();
  if (persist) {
    try {
      window.localStorage.setItem(CAPTION_SIZE_STORAGE_KEY, captionSizeLevel);
    } catch {
      // Caption sizing still works when storage is unavailable.
    }
  }
}

applyCaptionSize(readStoredCaptionSize(), { persist: false });

async function ensureLatestBuild() {
  try {
    const buildUrl = new URL("./build.json", window.location.href);
    buildUrl.searchParams.set("_", Date.now().toString());
    const response = await fetch(buildUrl, { cache: "no-store" });
    if (!response.ok) return;

    const latest = await response.json();
    if (!latest?.buildId || latest.buildId === BUILD_ID) return;

    // The build check starts on page load, but a slow response may arrive
    // after the user starts or finishes a caption session. Never discard a
    // live microphone session or an in-memory transcript for an auto-update.
    if (sessionCounter > 0 || activeSessionId || captionStartupPending || captionStopRequested) {
      appendSttLog("stale-build deferred until manual reload latest=" + latest.buildId);
      if (els.diagBuild) {
        els.diagBuild.textContent = BUILD_ID + "（有新版；請完成對話後手動重新整理）";
      }
      return;
    }

    appendSttLog("stale-build latest=" + latest.buildId);
    setStatus("偵測到新版，重新載入中…");

    const reloadUrl = new URL(window.location.href);
    reloadUrl.searchParams.set("_build", latest.buildId);
    window.location.replace(reloadUrl.toString());
  } catch (error) {
    appendSttLog(
      "build-check skipped " +
        (error instanceof Error ? error.message : "unknown"),
    );
  }
}

void ensureLatestBuild();

function setStatus(text, state = "idle") {
  els.status.textContent = text;
  els.status.dataset.state = state;
}

function appendSttLog(message) {
  const time = new Date().toLocaleTimeString("zh-TW", { hour12: false });
  const line = time + " " + message;
  debugLines.push(line);
  reportDebugLines.push(line);

  while (reportDebugLines.length > MAX_REPORT_DEBUG_LINES) {
    reportDebugLines.shift();
  }

  while (debugLines.length > MAX_DEBUG_LINES) {
    debugLines.shift();
  }

  if (els.sttLog) {
    els.sttLog.textContent = debugLines.join("\n");
    els.sttLog.scrollTop = els.sttLog.scrollHeight;
  }
}

function clearCaptionHealthHint() {
  if (els.captionHealthHint) els.captionHealthHint.hidden = true;
}

function trimTranscript(now = Date.now()) {
  while (transcript.length && now - transcript[0].time > ROLLING_WINDOW_MS) {
    transcript.shift();
  }
}

function visibleDisplayTranscript(now = Date.now()) {
  return retainedCaptionText(
    displayFinals, lastDisplayFinal, interimText, lastInterimAt, now, ROLLING_WINDOW_MS);
}

function liveInterim(now = Date.now()) {
  return currentCaptionText([], interimText, lastInterimAt, now, ROLLING_WINDOW_MS);
}

function syncCaptionRefreshTimer() {
  const now = Date.now();
  const needRefresh = Boolean(activeSessionId) ||
    recentTranscriptItems(transcript, now, ROLLING_WINDOW_MS).length > 0 ||
    Boolean(recentRecognizedText(now)) ||
    Boolean(liveInterim(now));
  if (needRefresh && captionRefreshTimer === null) {
    captionRefreshTimer = window.setInterval(refreshCaptionWindow, CAPTION_REFRESH_MS);
  } else if (!needRefresh && captionRefreshTimer !== null) {
    window.clearInterval(captionRefreshTimer);
    captionRefreshTimer = null;
  }
}

function refreshCaptionWindow() {
  const now = Date.now();
  trimTranscript(now);
  while (displayFinals.length && now - displayFinals[0].time > ROLLING_WINDOW_MS) {
    displayFinals.shift();
  }
  if (activeSessionId && !captionStopRequested) {
    renderCaption();
  } else if (!activeSessionId) {
    const text = visibleDisplayTranscript() || (captionManuallyCleared
      ? "" : "字幕會顯示在這裡。");
    updateCaptionDisplay(text);
  }
  // Advisory only: avoid a warning for quiet rooms or short interactions.
  // Never restart capture or change cloud STT policy without user action.
  if (activeSessionId && !captionStopRequested && !captionStartupPending &&
      captionNoTextMonitor.shouldWarn(now)) {
    if (els.captionHealthHint) els.captionHealthHint.hidden = false;
    appendSttLog("S" + activeSessionId +
      " caption-no-text-warning audio-sent speech-active no-transcript");
  }
  if (els.recallPanel && !els.recallPanel.hidden) renderRecall();
  syncCaptionRefreshTimer();
}

function rememberRecognizedText(text, timestamp = Date.now()) {
  const clean = text.trim();
  if (!clean) return;
  lastRecognizedText = clean;
  lastRecognizedAt = timestamp;
}

function recentRecognizedText(now = Date.now()) {
  if (!lastRecognizedText) return "";
  if (now - lastRecognizedAt > ROLLING_WINDOW_MS) return "";
  return lastRecognizedText;
}

function syncCaptionJumpLatest() {
  if (!els.captionJumpLatest) return;
  const { scrollTop, scrollHeight, clientHeight } = els.caption;
  const canScroll = scrollHeight > clientHeight + 2;
  els.captionJumpLatest.hidden = !canScroll ||
    shouldFollowCaptionScroll(scrollTop, scrollHeight, clientHeight);
}

function jumpToLatestCaption() {
  els.caption.scrollTop = els.caption.scrollHeight;
  syncCaptionJumpLatest();
  // The clicked button becomes hidden; keep keyboard/screen-reader users
  // in the caption log instead of leaving focus on a hidden control.
  els.caption.focus({ preventScroll: true });
}

function updateCaptionDisplay(text) {
  if (els.caption.textContent === text) return;
  const follow = shouldFollowCaptionScroll(
    els.caption.scrollTop, els.caption.scrollHeight, els.caption.clientHeight);
  els.caption.textContent = text;
  if (follow) els.caption.scrollTop = els.caption.scrollHeight;
  syncCaptionJumpLatest();
}

function renderCaption() {
  const now = Date.now();
  const combined = visibleDisplayTranscript(now);
  const nextText = combined || (captionManuallyCleared ? "" : "正在聆聽…");
  // No repeat announcement for an unchanged caption, and no forced jump
  // when a user has scrolled up to reread an earlier long sentence.
  updateCaptionDisplay(nextText);
  syncCaptionRefreshTimer();
}

function addFinalTranscript(text, rawText = text, timestamp = Date.now()) {
  const clean = text.trim();
  if (!clean) return;
  const now = Date.now();
  const item = {
    text: clean,
    rawText: rawText.trim(),
    time: now,
    segmentTime: typeof timestamp === "number" && Number.isFinite(timestamp) ? timestamp : now,
  };
  transcript.push(item);
  displayFinals.push(item);
  lastDisplayFinal = item;
  captionManuallyCleared = false;
  // If someone loaded older session captions, keep that oldest sentence in
  // the review window as new finals arrive; otherwise each append silently
  // evicts a sentence from the top while they are reading it.
  if (recallView === "session" && els.recallPanel && !els.recallPanel.hidden &&
      reviewVisibleCount > SESSION_REVIEW_PAGE_SIZE) {
    reviewVisibleCount += 1;
  }
  sessionFinals.push(item);
  syncCompleteTranscriptCopyButton();
  syncLocalMeetingControls();
  rememberRecognizedText(clean, now);
  trimTranscript(now);
  while (displayFinals.length && now - displayFinals[0].time > ROLLING_WINDOW_MS) {
    displayFinals.shift();
  }
  renderCaption();
  if (els.recallPanel && !els.recallPanel.hidden) {
    renderRecall();
  }
  syncCaptionRefreshTimer();
}

function renderRecall() {
  if (!els.recallList || !els.recallMeta) return;

  const full = recallView === "session";
  els.recallRecent?.setAttribute("aria-pressed", String(!full));
  els.recallComplete?.setAttribute("aria-pressed", String(full));
  els.recallList.classList.toggle("full-session-review", full);
  if (els.recallLoadEarlier) els.recallLoadEarlier.hidden = true;

  if (full) {
    // Current-session review is final-only, so it must never show stale or
    // provisional recognition results that were not confirmed by STT.
    els.recallList.setAttribute("aria-live", "off");
    els.recallList.setAttribute("aria-label", "本次已確認字幕，可在框內捲動");
    els.recallList.tabIndex = 0;
    const page = sessionReviewWindow(sessionFinals, reviewVisibleCount);
    els.recallMeta.textContent = page.total
      ? "本次對話 · 顯示 " + page.items.length + " / " + page.total + " 段已確認字幕"
      : "本次對話 · 尚無已確認字幕";
    if (els.recallLoadEarlier) els.recallLoadEarlier.hidden = page.hiddenCount === 0;

    // The 1-second recent-history refresh must not recreate a long list,
    // steal the scroll position or repeatedly announce its contents.
    const signature = sessionCounter + ":" + page.total + ":" + page.items.length;
    if (signature === lastFullReviewSignature) return;
    const priorTop = els.recallList.scrollTop;
    const priorHeight = els.recallList.scrollHeight;
    const wasNearBottom = priorHeight - priorTop - els.recallList.clientHeight <= 56;
    const wasRendered = lastFullReviewSignature !== "";
    els.recallList.replaceChildren();

    if (!page.items.length) {
      const empty = document.createElement("div");
      empty.className = "recall-empty";
      empty.textContent = "本次尚無已確認字幕。";
      els.recallList.append(empty);
    } else {
      page.items.forEach((item, index) => {
        const row = document.createElement("div");
        row.className = "recall-item";
        const time = document.createElement("span");
        time.className = "recall-item-time";
        const timeLabel = Number.isFinite(item.time)
          ? new Date(item.time).toLocaleTimeString("zh-TW", { hour: "2-digit", minute: "2-digit" })
          : "";
        time.textContent = "第 " + (page.hiddenCount + index + 1) + " 段" +
          (timeLabel ? " · " + timeLabel : "");
        const text = document.createElement("div");
        text.className = "recall-item-text";
        text.textContent = item.text;
        row.append(time, text);
        els.recallList.append(row);
      });
    }

    lastFullReviewSignature = signature;
    if (!wasRendered || wasNearBottom) {
      els.recallList.scrollTop = els.recallList.scrollHeight;
    } else {
      els.recallList.scrollTop = priorTop;
    }
    return;
  }

  lastFullReviewSignature = "";
  els.recallList.classList.remove("full-session-review");
  els.recallList.setAttribute("aria-live", "polite");
  els.recallList.removeAttribute("aria-label");
  els.recallList.removeAttribute("tabindex");
  const now = Date.now();
  const items = recentTranscriptItems(transcript, now, ROLLING_WINDOW_MS);
  els.recallList.replaceChildren();

  if (!items.length) {
    const fallback = liveInterim(now) || recentRecognizedText(now);
    const empty = document.createElement("div");
    empty.className = "recall-empty";
    empty.textContent = fallback || "目前沒有最近 30 秒的字幕。";
    els.recallList.append(empty);
    els.recallMeta.textContent = fallback ? "目前辨識中的內容" : "最近 30 秒";
    return;
  }

  for (const item of items) {
    const row = document.createElement("div");
    row.className = "recall-item";

    const time = document.createElement("span");
    time.className = "recall-item-time";
    time.textContent = relativeTranscriptTime(item.time, now);

    const text = document.createElement("div");
    text.className = "recall-item-text";
    text.textContent = item.text;

    row.append(time, text);
    els.recallList.append(row);
  }

  els.recallMeta.textContent = "最近 30 秒 · " + items.length + " 段字幕";
}

function showRecall() {
  recallView = "recent";
  reviewVisibleCount = SESSION_REVIEW_PAGE_SIZE;
  lastFullReviewSignature = "";
  els.recallPanel.hidden = false;
  els.recall.setAttribute("aria-expanded", "true");
  renderRecall();
  syncCaptionRefreshTimer();
  els.recallPanel.scrollIntoView({ behavior: "smooth", block: "nearest" });
  // Announce the newly opened review to keyboard and screen-reader users.
  els.closeRecall.focus({ preventScroll: true });
}

function chooseRecallView(mode) {
  if (mode !== "recent" && mode !== "session") return;
  recallView = mode;
  reviewVisibleCount = SESSION_REVIEW_PAGE_SIZE;
  lastFullReviewSignature = "";
  renderRecall();
}

function loadEarlierSessionCaptions() {
  if (recallView !== "session") return;
  const beforeTop = els.recallList.scrollTop;
  const beforeHeight = els.recallList.scrollHeight;
  reviewVisibleCount += SESSION_REVIEW_PAGE_SIZE;
  renderRecall();
  // Prepending earlier messages should preserve the reader's current
  // sentence rather than unexpectedly jumping to another position.
  els.recallList.scrollTop = beforeTop +
    Math.max(0, els.recallList.scrollHeight - beforeHeight);
}

function syncCompleteTranscriptCopyButton() {
  const empty = sessionFinals.length === 0;
  if (els.copyCompleteTranscript) els.copyCompleteTranscript.disabled = empty;
  if (els.downloadCompleteTranscript) els.downloadCompleteTranscript.disabled = empty;
}

function syncLocalMeetingControls() {
  if (!runtimeSttConfig.localMeeting) return;
  const busy = Boolean(activeSessionId || captionStartupPending || captionStopRequested);
  const hasFinals = sessionFinals.length > 0;
  if (els.localMeetingExport) {
    els.localMeetingExport.disabled = busy || !localMeetingTranscriptReady || !hasFinals;
  }
  if (els.localMeetingNew) els.localMeetingNew.disabled = busy || !hasFinals;
  if (!els.localMeetingStatus) return;
  if (busy) {
    els.localMeetingStatus.textContent = "聆聽／收尾中；字幕只暫存在此分頁，停止後才可匯出。";
  } else if (!hasFinals) {
    els.localMeetingStatus.textContent = "尚無已確認字幕；按「開始聆聽」開始本機會議。";
  } else if (!localMeetingTranscriptReady) {
    els.localMeetingStatus.textContent = "等待本機辨識佇列完成。";
  } else if (sessionTranscriptIncomplete) {
    els.localMeetingStatus.textContent = "辨識曾中斷；可匯出已確認字幕，內容可能不完整。";
  } else {
    els.localMeetingStatus.textContent = "已停止收音並完成本機佇列；可匯出完整字幕。";
  }
}

async function copyCompleteTranscript() {
  // Only finalized text from this one session; never interims or debug logs.
  const text = completeSessionTranscriptText(sessionFinals);
  if (!text) {
    if (els.recallCopyStatus) {
      els.recallCopyStatus.textContent = "本次尚無已確認的字幕";
    }
    return;
  }
  try {
    await navigator.clipboard.writeText(text);
    if (els.recallCopyStatus) {
      els.recallCopyStatus.textContent = "已複製本次完整字幕（僅已確認內容）";
    }
  } catch {
    if (els.recallCopyStatus) {
      els.recallCopyStatus.textContent = "瀏覽器禁止自動複製，尚未儲存字幕";
    }
  }
}

// Explicit local text export for browsers that deny clipboard access.
// Never save or transmit captions without a user-initiated click.
function downloadCompleteTranscript() {
  const text = completeSessionTranscriptText(sessionFinals);
  if (!text) {
    if (els.recallCopyStatus) els.recallCopyStatus.textContent = "本次尚無已確認的字幕";
    return;
  }
  let objectUrl = null;
  let link = null;
  try {
    const blob = new Blob(["\uFEFF", text], { type: "text/plain;charset=utf-8" });
    objectUrl = URL.createObjectURL(blob);
    link = document.createElement("a");
    link.href = objectUrl;
    link.download = "hearlens-transcript-" + new Date().toISOString().slice(0, 10) + ".txt";
    document.body.append(link);
    link.click();
    if (els.recallCopyStatus) {
      els.recallCopyStatus.textContent = "已要求下載完整字幕；請確認瀏覽器下載結果並妥善保管文字檔。";
    }
  } catch {
    if (els.recallCopyStatus) {
      els.recallCopyStatus.textContent = "瀏覽器無法下載字幕；可改用複製完整字幕。";
    }
  } finally {
    link?.remove();
    if (objectUrl) window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
  }
}

function exportLocalMeetingTranscript() {
  if (!runtimeSttConfig.localMeeting || activeSessionId || captionStartupPending ||
      captionStopRequested || !localMeetingTranscriptReady) return;
  const text = formatLocalMeetingTranscript(sessionFinals,
    { incomplete: sessionTranscriptIncomplete });
  if (!text) return;
  let objectUrl = null;
  let link = null;
  try {
    const blob = new Blob(["\uFEFF", text], { type: "text/plain;charset=utf-8" });
    objectUrl = URL.createObjectURL(blob);
    link = document.createElement("a");
    link.href = objectUrl;
    link.download = "hearlens-local-meeting-" + new Date().toISOString().slice(0, 10) + ".txt";
    document.body.append(link);
    link.click();
    if (els.localMeetingStatus) {
      els.localMeetingStatus.textContent = sessionTranscriptIncomplete
        ? "已要求匯出已確認字幕；檔案已標示本次可能不完整。"
        : "已要求匯出本次已確認字幕；請確認瀏覽器下載結果並妥善保管。";
    }
  } catch {
    if (els.localMeetingStatus) els.localMeetingStatus.textContent = "瀏覽器無法下載；字幕仍留在此分頁，可再試一次。";
  } finally {
    link?.remove();
    if (objectUrl) window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
  }
}

function clearLocalMeetingForNewSession() {
  if (!runtimeSttConfig.localMeeting || activeSessionId || captionStartupPending || captionStopRequested) return;
  if (!sessionFinals.length) return;
  if (!window.confirm("另開新會議會清除本次只留在分頁、尚未匯出的字幕。請先匯出需要保留的內容。確定清除並另開新會議？")) return;

  sessionFinals.length = 0;
  transcript.length = 0;
  displayFinals.length = 0;
  lastDisplayFinal = null;
  lastRecognizedText = "";
  lastRecognizedAt = 0;
  interimText = "";
  rawInterimText = "";
  lastInterimAt = null;
  localMeetingTranscriptReady = false;
  sessionTranscriptIncomplete = false;
  reviewVisibleCount = SESSION_REVIEW_PAGE_SIZE;
  lastFullReviewSignature = "";
  captionManuallyCleared = true;
  if (els.recallCopyStatus) els.recallCopyStatus.textContent = "";
  syncCompleteTranscriptCopyButton();
  updateCaptionDisplay("");
  if (els.recallPanel && !els.recallPanel.hidden) renderRecall();
  syncLocalMeetingControls();
}

async function copyRecentTranscript() {
  const items = recentTranscriptItems(
    transcript,
    Date.now(),
    ROLLING_WINDOW_MS,
  );
  const text =
    recentTranscriptText(items) ||
    liveInterim() ||
    recentRecognizedText();

  if (!text) {
    if (els.recallCopyStatus) {
      els.recallCopyStatus.textContent = "目前沒有可複製的近期字幕";
    }
    return;
  }

  try {
    await navigator.clipboard.writeText(text);
    if (els.recallCopyStatus) {
      els.recallCopyStatus.textContent = "已複製近期字幕";
    }
  } catch {
    if (els.recallCopyStatus) {
      els.recallCopyStatus.textContent = "瀏覽器禁止自動複製";
    }
  }
}

function formatCaptionLatency(value, reference) {
  if (!Number.isFinite(value)) return "—";
  return (
    value +
    " ms" +
    (reference === "first-audio-chunk"
      ? "（首音訊後）"
      : reference === "session-start"
        ? "（session 後）"
        : "")
  );
}

function renderCaptionLatencyTelemetry() {
  const snapshot = captionLatencySnapshot(activeCaptionLatency);
  if (els.diagCaptionPartial) {
    els.diagCaptionPartial.textContent = formatCaptionLatency(
      snapshot.firstPartialMs,
      snapshot.reference,
    );
  }
  if (els.diagCaptionFinal) {
    els.diagCaptionFinal.textContent = formatCaptionLatency(
      snapshot.firstFinalMs,
      snapshot.reference,
    );
  }
}

function safeRuntimeConfigForReport() {
  return {
    provider: runtimeSttConfig.provider,
    resolvedProvider:
      runtimeSttConfig.provider === "auto"
        ? runtimeSttConfig.tokenUrl
          ? "gemini-live-transcribe"
          : "browser-speech"
        : runtimeSttConfig.provider,
    inputMode: runtimeSttConfig.inputMode,
    inputGain:
      runtimeSttConfig.inputMode === "fixed"
        ? runtimeSttConfig.inputGain
        : null,
    preset: runtimeSttConfig.preset,
    captureMode: runtimeSttConfig.captureMode,
    tuningProfile: runtimeSttConfig.tuningProfile,
    tokenConfigured: Boolean(runtimeSttConfig.tokenUrl),
    websocketConfigured: Boolean(runtimeSttConfig.websocketUrl),
  };
}

function parsedDiagnostics() {
  try {
    return JSON.parse(els.diagSettings?.textContent || "{}");
  } catch {
    return { raw: els.diagSettings?.textContent || "" };
  }
}

function buildTestReport() {
  const report = {
    schema: "hearlens-test-report-v1",
    createdAt: new Date().toISOString(),
    buildId: BUILD_ID,
    sessionId: activeSessionId || sessionCounter || null,
    test: {
      sourceId: els.testSourceId?.value?.trim() || null,
      receiverDevice: els.testReceiverDevice?.value?.trim() || null,
      distance: els.testDistance?.value?.trim() || null,
      sourceVolume: els.testSourceVolume?.value?.trim() || null,
      notes: els.testNotes?.value?.trim() || null,
    },
    runtime: safeRuntimeConfigForReport(),
    inputProfile: activeInputProfile,
    captureSettings: activeCaptureSettings,
    page: {
      origin: window.location.origin,
      pathname: window.location.pathname,
    },
    browser: {
      userAgent: navigator.userAgent,
      language: navigator.language,
      platform: navigator.userAgentData?.platform || navigator.platform || null,
    },
    diagnostics: parsedDiagnostics(),
    captionLatency: captionLatencySnapshot(activeCaptionLatency),
    transcript: sessionFinals.map((item) => ({
      timestamp: new Date(item.time).toISOString(),
      text: item.text,
      rawText: item.rawText,
    })),
    finalTranscript: sessionFinals.map((item) => item.text).join(" ").trim(),
    eventLog: [...reportDebugLines],
  };
  if (runtimeSttConfig.localMeeting) {
    if (!localMeetingTranscriptReady) {
      report.transcript = [];
      report.finalTranscript = "";
      report.transcriptState = "awaiting-local-stop";
    } else {
      report.transcriptState = sessionTranscriptIncomplete ? "incomplete" : "complete";
    }
  }
  return report;
}

async function copyTestReport() {
  const report = buildTestReport();
  const reportText = JSON.stringify(report, null, 2);

  try {
    await navigator.clipboard.writeText(reportText);
    els.copyTestReportStatus.textContent =
      "已複製 " + report.eventLog.length + " 行記錄";
    appendSttLog("test-report copied");
  } catch {
    els.copyTestReportStatus.textContent =
      "瀏覽器禁止自動複製，請直接複製下方記錄";
  }
}

function renderDiagnostics(track) {
  const settings = track.getSettings?.() ?? {};
  const supported = navigator.mediaDevices.getSupportedConstraints?.() ?? {};
  const requested = captureAudioConstraints(runtimeSttConfig.captureMode,
    runtimeSttConfig.provider === STT_PROVIDER_IDS.EDISON_LOCAL ? selectedAudioInputDeviceId : "");
  const safeRequested = { ...requested, deviceId: Boolean(selectedAudioInputDeviceId) };
  const safeSettings = { ...settings };
  delete safeSettings.deviceId;
  delete safeSettings.groupId;

  els.diagMic.textContent = track.label || "已取得麥克風";
  els.diagRate.textContent = audioContext
    ? audioContext.sampleRate + " Hz"
    : settings.sampleRate
      ? settings.sampleRate + " Hz"
      : "—";
  els.diagChannels.textContent = settings.channelCount ?? "—";
  els.diagBaseLatency.textContent =
    audioContext && Number.isFinite(audioContext.baseLatency)
      ? (audioContext.baseLatency * 1000).toFixed(1) + " ms"
      : "—";
  els.diagOutputLatency.textContent =
    audioContext && Number.isFinite(audioContext.outputLatency)
      ? (audioContext.outputLatency * 1000).toFixed(1) + " ms"
      : "—";

  els.diagSettings.textContent = JSON.stringify(
    {
      requested: safeRequested,
      supported: {
        echoCancellation: Boolean(supported.echoCancellation),
        noiseSuppression: Boolean(supported.noiseSuppression),
        autoGainControl: Boolean(supported.autoGainControl),
        channelCount: Boolean(supported.channelCount),
        sampleRate: Boolean(supported.sampleRate),
      },
      actual: safeSettings,
      selectedDeviceMatched: actualInputDeviceMatched,
      note:
        "The diagnostic permission check is released before the selected provider starts capture; Edison uses the same selected deviceId. Device IDs are omitted from this report.",
    },
    null,
    2,
  );
}

async function releaseDiagnosticCapture(label = "已釋放") {
  // Detach ownership BEFORE awaiting browser cleanup, so concurrent
  // pagehide and startup-finalization cannot close/stop the same resource twice.
  const priorStream = stream;
  stream = null;
  let cleanupError = null;
  for (const track of priorStream?.getTracks?.() ?? []) {
    try {
      track.stop();
    } catch (error) {
      cleanupError ??= error;
    }
  }

  const priorContext = audioContext;
  audioContext = null;
  if (priorContext && priorContext.state !== "closed") {
    try {
      await priorContext.close();
    } catch (error) {
      cleanupError ??= error;
    }
  }

  if (cleanupError !== null) {
    // Even if a later retry sees no owned handles, the earlier failure
    // must not be misclassified as clean microphone release.
    diagnosticCleanupFailed = true;
    throw cleanupError;
  }
  if (label) {
    els.diagMic.textContent = label;
  }
}

// Fatal STT transport failures are terminal for this session.
// Preserve already finalized text and keep the provider's diagnostic visible.
async function failClosedCaptionSession(expectedSessionId, message, code) {
  if (expectedSessionId !== activeSessionId) return;
  if (runtimeSttConfig.localMeeting) {
    sessionTranscriptIncomplete = true;
    localMeetingTranscriptReady = false;
    captionStopRequested = true;
  }
  clearCaptionHealthHint();
  captionStartupPending = false;
  els.stop.textContent = "停止聆聽";
  captionScreenWakeLock.stop();
  activeSessionId = 0; // immediately reject delayed partial/final/status callbacks
  syncLocalMeetingControls();
  els.start.disabled = true;
  els.stop.disabled = true;
  if (els.quickPreset) els.quickPreset.disabled = true;
  if (els.resetPreset) els.resetPreset.disabled = true;
  setAdvancedTuningDisabled(true);
  const reasonLabel = code === "page-hidden" || code === "pagehide"
    ? "字幕已暫停，請重新開始"
    : code === "mic-ended" || code === "mic-muted"
      ? "麥克風已中斷，請重新開始"
      : code === "not-allowed" || code === "service-not-allowed"
        ? "麥克風或語音辨識權限遭拒，請檢查瀏覽器設定"
        : code === "audio-capture"
          ? "無法使用麥克風，請檢查裝置與權限"
          : code === "language-not-supported"
            ? "此瀏覽器不支援所選語音辨識語言"
            : code === "start-failed"
              ? "瀏覽器語音辨識啟動失敗，請改用預設 Gemini 字幕"
              : (code === "edison-request-outcome-unknown" || code === "edison-request-rejected")
                ? message
                : code === "gemini-audio-backlog"
                  ? message
                  : "字幕連線中斷，請重新開始";
  setStatus(reasonLabel, "error");
  appendSttLog("S" + expectedSessionId + " fatal-session " + code);
  const failedProvider = sttProvider;
  sttProvider = null;
  const cleanupOk = (await disposeCaptionResourcesSafely(
    failedProvider,
    () => releaseDiagnosticCapture("未使用"),
    (phase, error) => appendSttLog("S" + expectedSessionId + " " + phase +
      "-cleanup-error " + (error instanceof Error ? error.message : "unknown")),
  )) && !diagnosticCleanupFailed;
  if (runtimeSttConfig.localMeeting) {
    if (!cleanupOk) sessionTranscriptIncomplete = true;
    captionStopRequested = false;
    localMeetingTranscriptReady = true;
    syncLocalMeetingControls();
  }
  interimText = "";
  rawInterimText = "";
  lastInterimAt = null;
  trimTranscript();
  updateCaptionDisplay(
    visibleDisplayTranscript() || (captionManuallyCleared
      ? "" : "字幕已中斷，請重新開始。"));
  els.diagStt.textContent = cleanupOk
    ? message : "字幕資源清理未完成；請重新載入頁面。";
  // A rejected dispose/AudioContext close leaves the old capture uncertain.
  // Do not allow another Start until a full page reload.
  els.start.disabled = !cleanupOk;
  els.stop.disabled = true;
  if (els.quickPreset) els.quickPreset.disabled = false;
  if (els.resetPreset) els.resetPreset.disabled = false;
  setAdvancedTuningDisabled(false);
  setAudioInputControlsDisabled(false);
  if (!cleanupOk) setStatus("字幕清理未完成，請重新載入頁面", "error");
  appendSttLog("S" + expectedSessionId +
    (cleanupOk ? " fatal-cleanup-complete" : " fatal-cleanup-failed"));
  syncCaptionRefreshTimer();
}

function requireActiveCaptionSession(sessionId) {
  assertCaptionSessionCurrent(sessionId, activeSessionId, document.hidden,
    els.backgroundListening?.checked === true);
}

async function startSession() {
  if (!window.isSecureContext) {
    throw new Error("需要 HTTPS 安全連線才能使用麥克風。");
  }

  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error("這個瀏覽器不支援麥克風存取。");
  }

  if (document.hidden) {
    throw new Error("請切回此頁面，再開始字幕。");
  }

  // Reject unknown provider query parameters before requesting microphone access.
  if (![STT_PROVIDER_IDS.BROWSER, STT_PROVIDER_IDS.GEMINI, STT_PROVIDER_IDS.GOOGLE, STT_PROVIDER_IDS.EDISON_LOCAL]
      .includes(runtimeSttConfig.provider)) {
    throw new Error("不支援的語音辨識選項；請使用預設 Gemini 字幕。");
  }
  if (runtimeSttConfig.provider === STT_PROVIDER_IDS.EDISON_LOCAL) {
    validateEdisonLocalSelection({ endpoint: runtimeSttConfig.edisonUrl,
      model: runtimeSttConfig.edisonModel, languageMode: runtimeSttConfig.edisonLanguageMode,
      pageUrl: window.location.href });
  }

  // Unsupported optional browser STT must not request microphone permission
  // or claim to be listening when no recognition engine can start.
  if (runtimeSttConfig.provider === "browser-speech" &&
      !describeSttCapabilities().browserSpeech) {
    throw new Error("此瀏覽器不支援 Browser 語音辨識；請改用預設 Gemini 字幕或支援的瀏覽器。");
  }

  const sessionId = ++sessionCounter;
  activeSessionId = sessionId;
  captionStopRequested = false;
  captionStartupPending = true;
  syncLocalMeetingControls();
  activeInputProfile = null;
  activeCaptureSettings = null;
  activeCaptionLatency = createCaptionLatencyTelemetry(Date.now());
  captionNoTextMonitor.reset();
  clearCaptionHealthHint();
  renderCaptionLatencyTelemetry();
  // Keep the preceding finalized conversation available for review/copy
  // while permission, token or socket startup is still uncertain.
  // Only a confirmed new STT start commits the new transcript boundary.
  syncCaptionRefreshTimer();
  appendSttLog("S" + sessionId + " session-start");

  setStatus("啟動中…");
  els.start.disabled = true;
  // A pending browser permission prompt cannot be aborted. A late grant
  // is stopped by the existing session/epoch guard after cancellation.
  els.stop.textContent = "取消啟動";
  els.stop.disabled = false;
  if (els.quickPreset) els.quickPreset.disabled = true;
  if (els.resetPreset) els.resetPreset.disabled = true;
  setAdvancedTuningDisabled(true);
  setAudioInputControlsDisabled(true);
  lowLevelSince = null;
  if (els.inputLowLevelWarning) els.inputLowLevelWarning.textContent = "";

  // getUserMedia here is used only for permission/device diagnostics.
  // The selected STT provider owns its actual recognition capture.
  const selectedDeviceId = runtimeSttConfig.provider === STT_PROVIDER_IDS.EDISON_LOCAL
    ? selectedAudioInputDeviceId : "";
  const diagnosticStream = await navigator.mediaDevices.getUserMedia({
    audio: captureAudioConstraints(runtimeSttConfig.captureMode, selectedDeviceId),
    video: false,
  });
  try {
    requireActiveCaptionSession(sessionId);
  } catch (error) {
    // Permission may resolve AFTER pagehide or a newer session starts.
    for (const track of diagnosticStream.getTracks()) track.stop();
    throw error;
  }
  stream = diagnosticStream;

  const [track] = stream.getAudioTracks();
  if (!track) {
    throw new Error("沒有取得可用的麥克風。");
  }
  actualInputDeviceMatched = !selectedDeviceId ||
    track.getSettings?.().deviceId === selectedDeviceId;
  if (!actualInputDeviceMatched) throw new Error("實際麥克風與所選裝置不符，已停止收音。請重新選擇裝置。");
  await refreshAudioInputs();

  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  if (AudioContextClass) {
    audioContext = new AudioContextClass({ latencyHint: "interactive" });
    const source = audioContext.createMediaStreamSource(stream);
    const analyser = audioContext.createAnalyser();

    // Diagnostics only: deliberately do NOT connect to destination.
    source.connect(analyser);
  }

  renderDiagnostics(track);
  appendSttLog("S" + sessionId + " diagnostic-mic-ready");

  // Do not keep the diagnostics capture open while the STT provider
  // starts its own microphone/recognition path.
  await releaseDiagnosticCapture("權限正常；已釋放給字幕引擎");
  requireActiveCaptionSession(sessionId);
  appendSttLog("S" + sessionId + " diagnostic-mic-released");
  await new Promise((resolve) => window.setTimeout(resolve, 250));
  requireActiveCaptionSession(sessionId);

  // Some providers may emit text before their start() promise settles.
  // Stage those events instead of mixing a failed attempt with the old
  // complete-session history; replay in order only after startup succeeds.
  const pendingCaptionEvents = [];
  const handleCaptionPartial = ({ text, timestamp }) => {
    if (sessionId !== activeSessionId) return;
    if (text?.trim()) {
      captionNoTextMonitor.onRecognizedText(text);
      clearCaptionHealthHint();
    }
    if (captionStartupPending) {
      pendingCaptionEvents.push({ kind: "partial", text, timestamp });
      return;
    }
    if (text?.trim()) {
      markFirstPartial(activeCaptionLatency, timestamp);
      renderCaptionLatencyTelemetry();
    }
    rawInterimText = text;
    interimText = toTaiwanTraditional(text);
    if (interimText.trim()) captionManuallyCleared = false;
    lastInterimAt = interimText.trim() ? Date.now() : null;
    if (interimText.trim()) {
      rememberRecognizedText(interimText, timestamp);
    }
    renderCaption();
  };
  const handleCaptionFinal = ({ text, timestamp, latencyTimestamp }) => {
    if (sessionId !== activeSessionId) return;
    if (text?.trim()) {
      captionNoTextMonitor.onRecognizedText(text);
      clearCaptionHealthHint();
    }
    if (captionStartupPending) {
      pendingCaptionEvents.push({ kind: "final", text, timestamp });
      return;
    }
    if (text?.trim()) {
      markFirstFinal(activeCaptionLatency, latencyTimestamp ?? timestamp);
      renderCaptionLatencyTelemetry();
    }
    const displayText = toTaiwanTraditional(text);
    rawInterimText = "";
    interimText = "";
    lastInterimAt = null;
    rememberRecognizedText(displayText, timestamp);
    addFinalTranscript(displayText, text, timestamp);
  };

  sttProvider = createSttProvider({
    provider: runtimeSttConfig.provider,
    tokenUrl: runtimeSttConfig.tokenUrl,
    websocketUrl: runtimeSttConfig.websocketUrl,
    edisonUrl: runtimeSttConfig.edisonUrl,
    edisonModel: runtimeSttConfig.edisonModel,
    edisonLanguageMode: runtimeSttConfig.edisonLanguageMode,
    inputDeviceId: selectedDeviceId,
    inputGain: runtimeSttConfig.inputGain,
    inputMode: runtimeSttConfig.inputMode,
    captureMode: runtimeSttConfig.captureMode,
    normalizationConfig: runtimeSttConfig.normalizationConfig,
    language: "zh-TW",
    onPartial: handleCaptionPartial,
    onFinal: handleCaptionFinal,
    onStatus: ({ label, state }) => {
      if (sessionId !== activeSessionId) return;
      els.diagStt.textContent = label;
      if (runtimeSttConfig.provider === STT_PROVIDER_IDS.EDISON_LOCAL) {
        const visibleState = ["loading", "processing", "listening", "error"].includes(state)
          ? state : "idle";
        setStatus(label || "Edison 本機字幕", visibleState);
      }
      appendSttLog("S" + sessionId + " status " + state);
    },
    onError: ({ message, code, fatal }) => {
      if (sessionId !== activeSessionId) return;
      els.diagStt.textContent = message;
      appendSttLog("S" + sessionId + " provider-error " + (code || message));
      // Fatal means the selected STT provider can no longer transcribe.
      // Do not leave Google proxy failures (or future providers) displaying
      // "正在聆聽" while their transport has already closed.
      if (fatal === true) {
        void failClosedCaptionSession(sessionId, message, code);
      }
    },
    onDebug: ({ event, detail, segmentId, timestamp }) => {
      if (sessionId !== activeSessionId) return;
      if (event === "audio-first-chunk") {
        markFirstAudioChunk(activeCaptionLatency, timestamp);
        captionNoTextMonitor.onAudioSent(timestamp ?? Date.now());
        renderCaptionLatencyTelemetry();
      }
      if (event === "audio-level") {
        captionNoTextMonitor.onAudioLevel(detail);
        const rawRms = Number(/raw-rms=(-?[\d.]+)dBFS/.exec(detail || "")?.[1]);
        const uncenteredRms = Number(/raw-before-dc=(-?[\d.]+)dBFS/.exec(detail || "")?.[1]);
        const normalizedRms = Number(/normalized-rms=(-?[\d.]+)dBFS/.exec(detail || "")?.[1]);
        const noise = Number(/noise=(-?[\d.]+)dBFS/.exec(detail || "")?.[1]);
        const threshold = Number(/vad-threshold=(-?[\d.]+)dBFS/.exec(detail || "")?.[1]);
        const gain = Number(/[\s]gain=([\d.]+)x/.exec(detail || "")?.[1]);
        const speechActive = /\bspeech=1\b/.test(detail || "");
        if ([rawRms, normalizedRms, noise, threshold, gain].every(Number.isFinite)) {
          renderInputLevel({ rawRmsDbfs: rawRms, uncenteredRmsDbfs: uncenteredRms,
            normalizedRmsDbfs: normalizedRms,
            noiseFloorDbfs: noise, thresholdDbfs: threshold, adaptiveGain: gain, speechActive });
        }
      }
      if (event === "input-profile" && detail) {
        try {
          activeInputProfile = JSON.parse(detail);
        } catch {
          activeInputProfile = { raw: detail };
        }
      }
      if (event === "capture-settings" && detail) {
        try {
          activeCaptureSettings = JSON.parse(detail);
          if (typeof activeCaptureSettings.selectedDeviceMatched === "boolean") {
            actualInputDeviceMatched = activeCaptureSettings.selectedDeviceMatched;
          }
        } catch {
          activeCaptureSettings = { raw: detail };
        }
      }
      const suffix = detail ? " " + detail : "";
      appendSttLog(
        "S" + sessionId + " seg" + segmentId + " " + event + suffix,
      );
    },
  });

  if (sttProvider) {
    try {
      await sttProvider.start();
      requireActiveCaptionSession(sessionId);
    } catch (error) {
      appendSttLog(
        "S" +
          sessionId +
          " provider-start-failed " +
          (error instanceof Error ? error.message : "unknown"),
      );
      els.diagStt.textContent =
        "字幕引擎無法啟動：" +
        (error instanceof Error ? error.message : "unknown error");
      throw error;
    }
  } else {
    // Recognition availability can change between preflight and provider
    // creation. Never enter the listening state without a real provider.
    throw new Error("此瀏覽器不支援 Browser 語音辨識；請改用預設 Gemini 字幕或支援的瀏覽器。");
  }

  requireActiveCaptionSession(sessionId);
  // Commit a fresh conversation only when the new recognizer is live.
  // A rejected permission/token/socket attempt leaves old finals intact.
  sessionFinals.length = 0;
  syncCompleteTranscriptCopyButton();
  localMeetingTranscriptReady = false;
  sessionTranscriptIncomplete = false;
  syncLocalMeetingControls();
  reviewVisibleCount = SESSION_REVIEW_PAGE_SIZE;
  lastFullReviewSignature = "";
  if (els.recallCopyStatus) els.recallCopyStatus.textContent = "";
  transcript.length = 0;
  displayFinals.length = 0;
  lastDisplayFinal = null;
  captionManuallyCleared = false;
  lastRecognizedText = "";
  lastRecognizedAt = 0;
  interimText = "";
  rawInterimText = "";
  lastInterimAt = null;
  captionStartupPending = false;
  // Preserve final/partial ordering for callbacks delivered during start().
  for (const event of pendingCaptionEvents) {
    if (event.kind === "final") handleCaptionFinal(event);
    else handleCaptionPartial(event);
  }
  // Recent and complete review must both reflect the committed session.
  if (els.recallPanel && !els.recallPanel.hidden) renderRecall();
  els.stop.textContent = "停止聆聽";
  setStatus("正在聆聽", "listening");
  void captionScreenWakeLock.start();
  els.stop.disabled = false;
  renderCaption();
}

async function cancelStartupSession() {
  const sessionId = activeSessionId;
  if (!sessionId || !captionStartupPending || captionStopRequested) return;
  // Invalidate before awaiting cleanup. A late permission grant is rejected
  // and its stream stopped by startSession()/provider.startCapture() guards.
  captionStartupPending = false;
  captionStopRequested = true;
  clearCaptionHealthHint();
  activeSessionId = 0;
  captionScreenWakeLock.stop();
  els.start.disabled = true;
  els.stop.disabled = true;
  els.stop.textContent = "停止聆聽";
  setStatus("正在取消啟動…");
  appendSttLog("S" + sessionId + " startup-cancel-request");

  const pendingProvider = sttProvider;
  sttProvider = null;
  const cleanupOk = (await disposeCaptionResourcesSafely(
    pendingProvider,
    () => releaseDiagnosticCapture("未啟動"),
    (phase, error) => appendSttLog("S" + sessionId + " " + phase +
      "-cleanup-error " + (error instanceof Error ? error.message : "unknown")),
  )) && !diagnosticCleanupFailed;

  interimText = "";
  rawInterimText = "";
  lastInterimAt = null;
  updateCaptionDisplay(visibleDisplayTranscript() || "字幕會顯示在這裡。");
  els.diagStt.textContent = cleanupOk
    ? "已取消啟動；若瀏覽器仍顯示麥克風權限提示，請先關閉提示。"
    : "啟動清理未完成；請重新載入頁面。";
  els.start.disabled = !cleanupOk;
  els.stop.disabled = true;
  if (els.quickPreset) els.quickPreset.disabled = false;
  if (els.resetPreset) els.resetPreset.disabled = false;
  setAdvancedTuningDisabled(false);
  setAudioInputControlsDisabled(false);
  setStatus(cleanupOk ? "已取消啟動" : "啟動清理未完成，請重新載入頁面",
    cleanupOk ? "idle" : "error");
  appendSttLog("S" + sessionId +
    (cleanupOk ? " startup-cancelled" : " startup-cancel-cleanup-failed"));
  captionStopRequested = false;
  syncLocalMeetingControls();
  syncCaptionRefreshTimer();
}

async function stopSession() {
  const sessionId = activeSessionId;
  if (!sessionId || captionStopRequested) return;
  clearCaptionHealthHint();
  captionScreenWakeLock.stop();
  captionStopRequested = true;
  syncLocalMeetingControls();
  els.stop.disabled = true;
  setStatus("停止中…");
  appendSttLog("S" + sessionId + " stop-request");

  // A failed AudioContext close or WebSocket send must not strand the UI in
  // "停止中…" with both controls disabled. Try dispose as a fail-closed fallback.
  const stoppingProvider = sttProvider;
  sttProvider = null;
  let cleanStop = await stopCaptionProviderSafely(stoppingProvider, (phase, error) => {
    appendSttLog("S" + sessionId + " " + phase + "-cleanup-error " +
      (error instanceof Error ? error.message : "unknown"));
  });
  try {
    await releaseDiagnosticCapture(null);
  } catch (error) {
    cleanStop = false;
    appendSttLog("S" + sessionId + " diagnostic-cleanup-error " +
      (error instanceof Error ? error.message : "unknown"));
  }
  if (sessionId !== activeSessionId) return;

  interimText = "";
  rawInterimText = "";
  lastInterimAt = null;
  trimTranscript();
  const retained = visibleDisplayTranscript();
  updateCaptionDisplay(retained || (captionManuallyCleared
    ? "" : "字幕會顯示在這裡。"));
  els.diagMic.textContent = "未使用";
  activeSessionId = 0;
  if (runtimeSttConfig.localMeeting) {
    if (!cleanStop) sessionTranscriptIncomplete = true;
    localMeetingTranscriptReady = true;
  }
  // If cleanup failed, require a page reload rather than risk a second
  // microphone capture while the old browser resource is uncertain.
  els.start.disabled = !cleanStop;
  els.stop.disabled = true;
  if (els.quickPreset) els.quickPreset.disabled = false;
  if (els.resetPreset) els.resetPreset.disabled = false;
  setAdvancedTuningDisabled(false);
  setAudioInputControlsDisabled(false);
  if (!cleanStop) {
    els.diagStt.textContent = "停止清理未完成；請重新載入頁面再開始。";
  }
  setStatus(cleanStop ? "已停止" : "停止異常，請重新載入頁面",
    cleanStop ? "idle" : "error");
  appendSttLog("S" + sessionId + (cleanStop ? " session-stopped" : " session-stop-failed"));
  captionStopRequested = false;
  syncLocalMeetingControls();
  syncCaptionRefreshTimer();
}

async function cleanupFailedStart(error) {
  clearCaptionHealthHint();
  captionStartupPending = false;
  els.stop.textContent = "停止聆聽";
  captionScreenWakeLock.stop();
  appendSttLog(
    "S" +
      activeSessionId +
      " session-start-error " +
      (error instanceof Error ? error.message : "unknown"),
  );

  const failedProvider = sttProvider;
  sttProvider = null;
  const cleanupOk = (await disposeCaptionResourcesSafely(
    failedProvider,
    () => releaseDiagnosticCapture("未啟動"),
    (phase, cleanupError) => appendSttLog("S" + activeSessionId + " " + phase +
      "-cleanup-error " + (cleanupError instanceof Error ? cleanupError.message : "unknown")),
  )) && !diagnosticCleanupFailed;
  activeSessionId = 0;
  lastInterimAt = null;
  syncLocalMeetingControls();
  syncCaptionRefreshTimer();
  return cleanupOk;
}

els.start.addEventListener("click", async () => {
  if (runtimeSttConfig.localMeeting && sessionFinals.length) {
    setStatus("請先匯出或另開新會議", "error");
    if (els.localMeetingStatus) {
      els.localMeetingStatus.textContent = "本次仍有字幕；先匯出，或按「另開新會議」並確認清除，避免覆蓋未匯出內容。";
    }
    return;
  }
  const expectedSessionId = sessionCounter + 1;
  try {
    await startSession();
  } catch (error) {
    // Old in-flight permission/token/socket completions cannot clobber
    // the interruption state or a newly started foreground session.
    if (expectedSessionId <= sessionCounter &&
        expectedSessionId !== activeSessionId) return;
    const cleanupOk = await cleanupFailedStart(error);
    setStatus(cleanupOk ? "無法啟動" : "啟動清理未完成，請重新載入頁面", "error");
    const failureMessage = cleanupOk
      ? (error instanceof Error ? error.message : "無法啟動麥克風。")
      : "啟動失敗且麥克風資源清理未完成，請重新載入頁面。";
    els.diagStt.textContent = failureMessage;
    updateCaptionDisplay(visibleDisplayTranscript() ||
      (captionManuallyCleared ? "" : failureMessage));
    els.start.disabled = !cleanupOk;
    els.stop.disabled = true;
    if (els.quickPreset) els.quickPreset.disabled = false;
    if (els.resetPreset) els.resetPreset.disabled = false;
    setAdvancedTuningDisabled(false);
    setAudioInputControlsDisabled(false);
  }
});

els.stop.addEventListener("click", () => {
  if (captionStartupPending) {
    void cancelStartupSession();
  } else {
    void stopSession();
  }
});

function interruptForPageEvent(eventType) {
  if (!shouldInterruptForPageEvent(eventType, document.visibilityState,
      els.backgroundListening?.checked === true)) return;
  if (!activeSessionId || captionStopRequested) return;
  const code = eventType === "pagehide" ? "pagehide" : "page-hidden";
  const reason = "字幕已暫停；返回頁面後請手動重新開始。";
  void failClosedCaptionSession(activeSessionId, reason, code);
}

document.addEventListener("visibilitychange",
  () => interruptForPageEvent("visibilitychange"));
window.addEventListener("pagehide", () => interruptForPageEvent("pagehide"));
// Deliberately NO pageshow/visibility-visible auto-restart: microphone
// permission and cloud transcription restart require another user action.

els.caption.addEventListener("scroll", syncCaptionJumpLatest, { passive: true });
els.captionJumpLatest?.addEventListener("click", jumpToLatestCaption);
window.addEventListener("resize", syncCaptionJumpLatest);
els.clearCaption?.addEventListener("click", () => {
  // Clear only what the main live caption displays; leave the last-30-second
  // recall and finalized complete-session copy intact.
  displayFinals.length = 0;
  lastDisplayFinal = null;
  interimText = "";
  rawInterimText = "";
  lastInterimAt = null;
  captionManuallyCleared = true;
  updateCaptionDisplay("");
  syncCaptionRefreshTimer();
});
els.localMeetingExport?.addEventListener("click", exportLocalMeetingTranscript);
els.localMeetingNew?.addEventListener("click", clearLocalMeetingForNewSession);
els.recall.addEventListener("click", showRecall);
els.recallRecent?.addEventListener("click", () => chooseRecallView("recent"));
els.recallComplete?.addEventListener("click", () => chooseRecallView("session"));
els.recallLoadEarlier?.addEventListener("click", loadEarlierSessionCaptions);
els.closeRecall.addEventListener("click", () => {
  els.recallPanel.hidden = true;
  els.recall.setAttribute("aria-expanded", "false");
  // Never leave keyboard focus on a button inside a hidden panel.
  els.recall.focus();
  syncCaptionRefreshTimer();
  if (els.recallCopyStatus) els.recallCopyStatus.textContent = "";
});
els.copyRecentTranscript?.addEventListener("click", () => {
  void copyRecentTranscript();
});
els.copyCompleteTranscript?.addEventListener("click", () => {
  void copyCompleteTranscript();
});
els.downloadCompleteTranscript?.addEventListener("click", downloadCompleteTranscript);
syncCompleteTranscriptCopyButton();
syncLocalMeetingControls();
for (const button of els.captionSizeButtons) {
  button.addEventListener("click", () => {
    applyCaptionSize(button.dataset.captionSize);
  });
}
els.quickPreset?.addEventListener("change", (event) => {
  applyQuickPreset(event.target.value);
});
els.resetPreset?.addEventListener("click", () => {
  applyQuickPreset(QUICK_PRESETS.AUTO);
});
els.applyTuning?.addEventListener("click", applyAdvancedTuning);
els.resetTuning?.addEventListener("click", () => {
  applyQuickPreset(QUICK_PRESETS.AUTO);
});
els.copyTuningLink?.addEventListener("click", () => {
  void copyAdvancedTuningLink();
});
els.copyTestReport?.addEventListener("click", () => {
  void copyTestReport();
});

window.addEventListener("pagehide", () => {
  captionScreenWakeLock.stop();
  void sttProvider?.dispose?.();
  void stopAudioDiagnosticResources();
  if (diagnosticPlaybackUrl) URL.revokeObjectURL(diagnosticPlaybackUrl);

  for (const track of stream?.getTracks?.() ?? []) {
    track.stop();
  }
});

const sttCapabilities = describeSttCapabilities();
if (runtimeSttConfig.provider === "gemini-live-transcribe") {
  els.diagStt.textContent = runtimeSttConfig.tokenUrl
    ? "Gemini 3.5 Transcribe Live 已設定"
    : "Gemini 已選擇，但缺少 ?token=https://.../token";
} else if (runtimeSttConfig.provider === "google-cloud-streaming") {
  els.diagStt.textContent = runtimeSttConfig.websocketUrl
    ? "Google Cloud streaming proxy 已設定"
    : "Google Cloud 已選擇，但缺少 ?ws=wss://.../stt";
} else if (runtimeSttConfig.provider === "edison-local-asr") {
  els.diagStt.textContent = "Edison 本機分段字幕 Experimental；模型只在此裝置執行";
} else {
  els.diagStt.textContent = sttCapabilities.browserSpeech
    ? "可用（Browser fallback）"
    : "此瀏覽器無 Browser SpeechRecognition";
}
