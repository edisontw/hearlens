import { shouldFollowCaptionScroll } from "./caption-scroll.mjs";

// The original page and the private gateway share caption rendering and scroll behavior.
export function createCaptionView({ caption, status, jump }) {
  function setStatus(text, state = "idle") {
    status.textContent = text;
    status.dataset.state = state;
  }
  function syncJump() {
    if (!jump) return;
    const { scrollTop, scrollHeight, clientHeight } = caption;
    jump.hidden = scrollHeight <= clientHeight + 2 ||
      shouldFollowCaptionScroll(scrollTop, scrollHeight, clientHeight);
  }
  function jumpLatest() {
    caption.scrollTop = caption.scrollHeight;
    syncJump();
    caption.focus({ preventScroll: true });
  }
  function update(text) {
    if (caption.textContent === text) return;
    const follow = shouldFollowCaptionScroll(
      caption.scrollTop, caption.scrollHeight, caption.clientHeight);
    caption.textContent = text;
    if (follow) caption.scrollTop = caption.scrollHeight;
    syncJump();
  }
  return { setStatus, syncJump, jumpLatest, update };
}
