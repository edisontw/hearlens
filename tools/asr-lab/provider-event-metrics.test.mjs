import test from "node:test";
import assert from "node:assert/strict";
import { classifyProviderEvents } from "./provider-event-metrics.mjs";

test("partial preview completions are not counted as final VAD segments", () => {
  const result = classifyProviderEvents([
    { event: "partial-preview-complete", detail: "model=qwen; text=present" },
    { event: "segment-complete", detail: "kind=partial-preview; model=qwen" },
    { event: "segment-complete", detail: "kind=final; model=qwen" },
    { event: "partial-preview-skipped", detail: "asr-queue-busy" },
  ]);
  assert.equal(result.completedPreviews.length, 1);
  assert.equal(result.previewsWithText.length, 1);
  assert.equal(result.skippedPreviews.length, 1);
  assert.equal(result.finalSegments.length, 1);
});

test("unclassified segment completion fails closed instead of inflating final counts", () => {
  const result = classifyProviderEvents([
    { event: "segment-complete", detail: "model=qwen; pending=0" },
    { event: "segment-complete", detail: "kind=partial-preview; model=qwen" },
  ]);
  assert.equal(result.finalSegments.length, 0);
});
