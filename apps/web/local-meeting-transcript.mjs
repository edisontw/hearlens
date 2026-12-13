function formatClock(seconds) {
  const safe = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const remainder = safe % 60;
  return [hours, minutes, remainder]
    .map(value => String(value).padStart(2, "0"))
    .join(":");
}

/**
 * Plain-text export for an explicitly opted-in Edison local meeting.
 * The caller supplies only the current session's confirmed captions. This
 * formatter has no storage, audio, network, or speaker-inference behavior.
 */
export function formatLocalMeetingTranscript(finalizedItems = [], { incomplete = false } = {}) {
  const items = (Array.isArray(finalizedItems) ? finalizedItems : [])
    .map(item => ({
      text: String(item?.text || "").trim(),
      time: Number(item?.segmentTime ?? item?.time),
    }))
    .filter(item => item.text);
  if (!items.length) return "";

  const firstTimedItem = items.find(item => Number.isFinite(item.time));
  const startTime = firstTimedItem?.time ?? null;
  const lines = items.map(item => {
    const relativeSeconds = startTime === null || !Number.isFinite(item.time)
      ? 0
      : Math.max(0, (item.time - startTime) / 1000);
    return `[${formatClock(relativeSeconds)}] ${item.text}`;
  });
  const status = incomplete
    ? "狀態：辨識曾中斷；以下僅含已確認文字，本次內容可能不完整。"
    : "狀態：收音已停止，已送出的本機辨識片段已完成。";

  return [
    "HearLens 本機會議逐字稿",
    "時間為相對時間，以第一段有時間資訊的已確認字幕為起點。",
    status,
    "",
    ...lines,
    "",
  ].join("\n");
}
