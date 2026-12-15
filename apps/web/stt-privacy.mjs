/**
 * User-visible disclosure before microphone capture.
 * Display text depends on the selected STT provider. Do not assume browser
 * SpeechRecognition is on-device or promise cloud-provider retention terms.
 * This module performs no capture, network, consent, or persistence actions.
 */
export function captionSttPrivacyNotice(provider) {
  switch (provider) {
    case "gemini-live-transcribe":
      return "開始後，麥克風聲音會傳送至 Google Gemini 進行雲端辨識。請先告知對話者。";
    case "browser-speech":
      return "開始後，語音會交由瀏覽器的辨識服務處理，可能使用雲端。請先告知對話者。";
    case "google-cloud-streaming":
      return "開始後，麥克風聲音會經由語音代理傳送至 Google Cloud 辨識。請先告知對話者。";
    case "edison-local-asr":
      return "開始後，語音會切成短片段送至本機 Edison 辨識；音檔與結果依 D:\\AIData 任務保留規則清理，不會自動轉送雲端。此本機字幕功能仍屬 Experimental。";
    case "edison-qwen3-stream":
      return "開始後，16 kHz 音訊會持續送至本機 Edison Qwen3-ASR；partial/final 只回傳辨識文字，音訊不寫入檔案且不會自動轉送雲端。停止或連線中斷時會清除串流狀態。";
    default:
      return "開始後，語音可能傳送至外部辨識服務。請先告知對話者。";
  }
}
