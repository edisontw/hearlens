import test from "node:test";
import assert from "node:assert/strict";
import { aggregateReports, nearestRank } from "./repeat-live-acceptance.mjs";

function report(first, final, measurementValid = true) {
  return {
    e2eLatency: {
      measurementValid,
      fixtureActivityToFirstCaptionMs: first,
      lastFixtureActivityToFinalCaptionMs: final,
    },
  };
}

test("nearest-rank percentiles use ceil(p*n)-1", () => {
  assert.equal(nearestRank([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.95), 10);
  assert.equal(nearestRank([4, 1, 3, 2], 0.5), 2);
  assert.equal(nearestRank([], 0.95), null);
});

test("aggregates repeated sessions and excludes the warmup run", () => {
  const result = aggregateReports([
    report(900, 1800),
    report(1000, 2000),
    report(1100, 2200),
    report(1600, 2700),
  ], 1);
  assert.equal(result.evaluation.scoredSessionCount, 3);
  assert.equal(result.metrics.fixtureActivityToFirstCaptionMs.p95NearestRank, 1600);
  assert.equal(result.metrics.lastFixtureActivityToFinalCaptionMs.p95NearestRank, 2700);
  assert.equal(result.provisionalComparisons.firstCaption.status, "FAIL (FIXTURE PROXY)");
  assert.equal(result.provisionalComparisons.finalCaption.equivalentToSpeechOnsetOrHumanUtteranceEnd, false);
});

test("invalid sessions are omitted and insufficient evidence stays NOT TESTED", () => {
  const result = aggregateReports([report(null, null, false), report(900, 2000)], 2);
  assert.equal(result.evaluation.invalidMeasurementSessions, 1);
  assert.equal(result.evaluation.scoredSessionCount, 0);
  assert.equal(result.provisionalComparisons.firstCaption.status, "NOT TESTED");
});
