import { sessionReviewWindow } from "./transcript-review.mjs";
import { recentTranscriptItems, relativeTranscriptTime } from "./transcript-window.mjs";

// Shared review rendering preserves reading position and displays confirmed session text.
export function renderCaptionRecall({
  els, recallView, sessionFinals, reviewVisibleCount, sessionCounter,
  lastFullReviewSignature, transcript, liveInterim, recentRecognizedText, ROLLING_WINDOW_MS,
}) {
  if (!els.recallList || !els.recallMeta) return lastFullReviewSignature;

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
    if (signature === lastFullReviewSignature) return lastFullReviewSignature;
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
    return lastFullReviewSignature;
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
    return lastFullReviewSignature;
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
  return lastFullReviewSignature;
}
