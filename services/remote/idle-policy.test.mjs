import test from "node:test";
import assert from "node:assert/strict";
import { IDLE_TIMEOUT_MS, shouldStopForIdle } from "./idle-policy.mjs";

test("idle shutdown requires 30 minutes, a running service and no streams", () => {
  const state = { state: "running", activeStreams: 0, lastActivity: 100, now: 100 + IDLE_TIMEOUT_MS };
  assert.equal(shouldStopForIdle(state), true);
  assert.equal(shouldStopForIdle({ ...state, now: state.now - 1 }), false);
  assert.equal(shouldStopForIdle({ ...state, activeStreams: 1 }), false);
  assert.equal(shouldStopForIdle({ ...state, state: "stopped" }), false);
  assert.equal(shouldStopForIdle({ ...state, lastActivity: NaN }), false);
});
