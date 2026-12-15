export const DEFAULT_MAX_SEGMENT_SECONDS = 2.5;

export function applyMaxSegmentSecondsOverride(source, seconds) {
  if (typeof source !== "string") throw new TypeError("provider source must be a string");
  if (!Number.isFinite(seconds) || seconds < 0.5 || seconds > DEFAULT_MAX_SEGMENT_SECONDS) {
    throw new RangeError("max segment seconds must be between 0.5 and 2.5");
  }
  const pattern = /const MAX_SEGMENT_SECONDS = ([0-9]+(?:\.[0-9]+)?);/g;
  const matches = [...source.matchAll(pattern)];
  if (matches.length !== 1 || Number(matches[0][1]) !== DEFAULT_MAX_SEGMENT_SECONDS) {
    throw new Error("expected exactly one unchanged HearLens default segment-duration marker");
  }
  if (seconds === DEFAULT_MAX_SEGMENT_SECONDS) return source;
  return source.replace(pattern, "const MAX_SEGMENT_SECONDS = " + seconds + ";");
}