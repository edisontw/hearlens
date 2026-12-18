import test from "node:test";
import assert from "node:assert/strict";
import { ServiceManager } from "./service-manager.mjs";

function fakeWorker(pid) {
  let exit;
  const exited = new Promise(resolve => { exit = resolve; });
  let stopped = false;
  return { pid, exited, crash: exit, get stopped() { return stopped; },
    async stop() { stopped = true; exit(); } };
}
function fixture(options = {}) {
  const workers = [];
  const checks = [];
  const manager = new ServiceManager({
    checkDependencies: async start => { checks.push(start); return { edison: "ok" }; },
    launchWorker: async () => { const worker = fakeWorker(workers.length + 1); workers.push(worker); return worker; },
    retryDelays: [10, 20], ...options,
  });
  return { manager, workers, checks };
}
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
test("start and stop are idempotent and only own the dedicated worker", async () => {
  const { manager, workers, checks } = fixture();
  await Promise.all([manager.start(), manager.start()]);
  assert.equal(workers.length, 1);
  assert.deepEqual(checks, [true]);
  await manager.stop();
  assert.equal(workers[0].stopped, true);
  assert.equal(manager.snapshot().state, "stopped");
  await manager.start();
  assert.equal(workers.length, 2);
  await manager.stop();
});
test("dependency failure leaves no worker", async () => {
  const { manager, workers } = fixture({ checkDependencies: async () => { throw new Error("offline"); } });
  await assert.rejects(manager.start(), /offline/);
  assert.equal(workers.length, 0);
  assert.equal(manager.snapshot().state, "error");
});
test("unexpected exit recovers and stop cancels pending recovery", async () => {
  const { manager, workers, checks } = fixture();
  await manager.start();
  workers[0].crash();
  await delay(35);
  assert.equal(manager.snapshot().state, "running");
  assert.equal(workers.length, 2);
  assert.deepEqual(checks, [true, false]);
  workers[1].crash();
  await delay(1);
  await manager.stop();
  await delay(35);
  assert.equal(workers.length, 2);
  assert.equal(manager.snapshot().state, "stopped");
});
