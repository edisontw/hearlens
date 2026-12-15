import test from "node:test";
import assert from "node:assert/strict";
import { detectFixtureActivity } from "./fixture-activity.mjs";

const sampleRate = 1000;
function channel(length, activeRuns = []) {
  const samples = new Float32Array(length);
  for (const [start, end, amplitude = 0.2] of activeRuns) samples.fill(amplitude, start, end);
  return samples;
}

test("detects first and last sustained fixture activity across channels", () => {
  const result = detectFixtureActivity([
    channel(1000, [[100, 240], [700, 900]]),
    channel(1000, [[100, 240], [700, 900]]),
  ], sampleRate);
  assert.equal(result.detected, true);
  assert.equal(result.firstActiveStartSeconds, 0.1);
  assert.equal(result.lastActiveEndSeconds, 0.9);
  assert.equal(result.qualifyingRunCount, 2);
});

test("ignores short bursts and respects the played-duration limit", () => {
  const result = detectFixtureActivity([channel(1000, [[40, 100], [250, 550], [700, 950]])],
    sampleRate, { maximumSeconds: 0.6 });
  assert.equal(result.detected, true);
  assert.equal(result.firstActiveStartSeconds, 0.24);
  assert.equal(result.lastActiveEndSeconds, 0.56);
  assert.equal(result.qualifyingRunCount, 1);
});

test("returns an explicit no-activity result below the fixed threshold", () => {
  const result = detectFixtureActivity([channel(500, [[100, 300, 0.001]])], sampleRate);
  assert.equal(result.detected, false);
  assert.equal(result.firstActiveStartSeconds, null);
  assert.equal(result.lastActiveEndSeconds, null);
});

test("rejects invalid activity inputs", () => {
  assert.throws(() => detectFixtureActivity([], sampleRate), /channels/);
  assert.throws(() => detectFixtureActivity([channel(4)], 0), /options/);
});
