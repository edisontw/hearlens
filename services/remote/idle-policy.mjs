export const IDLE_TIMEOUT_MS = 30 * 60 * 1000;

export function shouldStopForIdle({ state, activeStreams, lastActivity, now = Date.now() }) {
  return state === "running" && activeStreams === 0 &&
    Number.isFinite(lastActivity) && now - lastActivity >= IDLE_TIMEOUT_MS;
}
