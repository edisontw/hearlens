import test from "node:test";
import assert from "node:assert/strict";
import { summarizeWarmWorkerRtf } from "./worker-rtf.mjs";

test("warm worker RTF is audio-duration weighted and excludes cold requests", () => {
  const result = summarizeWarmWorkerRtf([
    { status: 200, modelCacheHit: false, duration: 1, pipelineTimings: { worker_inference_ms: 900 } },
    { status: 500, modelCacheHit: true, duration: 30, pipelineTimings: { worker_inference_ms: 1 } },
    { status: 200, modelCacheHit: true, duration: 2, pipelineTimings: { worker_inference_ms: 400 } },
    { status: 200, modelCacheHit: true, duration: 1, pipelineTimings: { worker_inference_ms: 600 } },
  ]);
  assert.equal(result.status, "MEASURED");
  assert.equal(result.aggregateRtf, 0.3333);
  assert.deepEqual(result.perRequestWarmRtf, {
    count: 2, p50NearestRank: 0.2, p95NearestRank: 0.6, max: 0.6,
  });
  assert.equal(result.successfulRequestCount, 3);
  assert.equal(result.failedRequestCount, 1);
  assert.equal(result.coldRequestCount, 1);
  assert.equal(result.totalAudioSeconds, 3);
});

test("warm worker RTF is not measured without warm requests", () => {
  const result = summarizeWarmWorkerRtf([
    { status: 200, modelCacheHit: false, duration: 2, pipelineTimings: { worker_inference_ms: 400 } },
  ]);
  assert.equal(result.status, "NOT_MEASURED");
  assert.equal(result.aggregateRtf, null);
  assert.equal(result.coldRequestCount, 1);
});

test("incomplete warm timing withholds aggregate RTF", () => {
  const result = summarizeWarmWorkerRtf([
    { status: 200, modelCacheHit: true, duration: 2, pipelineTimings: { worker_inference_ms: 400 } },
    { status: 200, modelCacheHit: true, duration: 1, pipelineTimings: null },
  ]);
  assert.equal(result.status, "INCOMPLETE");
  assert.equal(result.measuredWarmRequestCount, 1);
  assert.equal(result.incompleteWarmRequestCount, 1);
  assert.equal(result.aggregateRtf, null);
  assert.equal(result.perRequestWarmRtf.count, 0);
});
