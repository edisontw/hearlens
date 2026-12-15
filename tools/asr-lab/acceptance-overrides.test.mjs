import assert from "node:assert/strict";
import test from "node:test";
import { applyMaxSegmentSecondsOverride, DEFAULT_MAX_SEGMENT_SECONDS } from "./acceptance-overrides.mjs";

const provider = "const MAX_SEGMENT_SECONDS = 2.5;";

test("default A/B setting leaves the checked-in provider source unchanged", () => {
  assert.equal(applyMaxSegmentSecondsOverride(provider, DEFAULT_MAX_SEGMENT_SECONDS), provider);
});

test("experimental chunk duration changes only the served in-memory source", () => {
  assert.equal(applyMaxSegmentSecondsOverride(provider, 1), "const MAX_SEGMENT_SECONDS = 1;");
});

test("override refuses drifted or ambiguous provider source", () => {
  assert.throws(() => applyMaxSegmentSecondsOverride("no marker", 1), /exactly one unchanged/);
  assert.throws(() => applyMaxSegmentSecondsOverride(provider + String.fromCharCode(10) + provider, 1), /exactly one unchanged/);
  assert.throws(() => applyMaxSegmentSecondsOverride("const MAX_SEGMENT_SECONDS = 2;", 1), /exactly one unchanged/);
});

test("override refuses unsafe or unsupported durations", () => {
  for (const value of [NaN, 0.49, 2.51, Infinity]) {
    assert.throws(() => applyMaxSegmentSecondsOverride(provider, value), RangeError);
  }
});