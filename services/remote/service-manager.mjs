export class ServiceManager {
  constructor({ checkDependencies, launchWorker, retryDelays = [1000, 3000, 10000], onChange = () => {} }) {
    this.checkDependencies = checkDependencies;
    this.launchWorker = launchWorker;
    this.retryDelays = retryDelays;
    this.onChange = onChange;
    this.state = "stopped";
    this.desired = false;
    this.worker = null;
    this.error = null;
    this.dependencies = null;
    this.retries = 0;
    this.timer = null;
    this.queue = Promise.resolve();
  }

  snapshot() {
    return {
      state: this.state, enabled: this.state === "running",
      workerPid: this.worker?.pid ?? null, error: this.error,
      dependencies: this.dependencies,
    };
  }

  change(state, error = null) {
    this.state = state;
    this.error = error;
    this.onChange(this.snapshot());
  }

  serialize(operation) {
    const next = this.queue.then(operation, operation);
    this.queue = next.catch(() => {});
    return next;
  }

  async startWorker(startEdison) {
    this.change("starting");
    this.dependencies = await this.checkDependencies(startEdison);
    const worker = await this.launchWorker();
    this.worker = worker;
    this.change("running");
    worker.exited.then(() => {
      if (this.worker !== worker) return;
      this.worker = null;
      if (this.desired) this.scheduleRecovery();
    });
  }

  scheduleRecovery() {
    if (!this.desired) return;
    if (this.retries >= this.retryDelays.length) {
      this.desired = false;
      this.change("error", "HearLens 專用程序多次中斷，請重新啟用。");
      return;
    }
    this.change("recovering", "HearLens 專用程序中斷，正在嘗試復原。");
    const delay = this.retryDelays[this.retries++];
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.serialize(async () => {
        if (!this.desired || this.worker) return;
        try { await this.startWorker(false); }
        catch { this.scheduleRecovery(); }
      });
    }, delay);
    this.timer.unref?.();
  }

  start() {
    return this.serialize(async () => {
      if (this.state === "running") return this.snapshot();
      clearTimeout(this.timer);
      this.timer = null;
      this.retries = 0;
      this.desired = true;
      try { await this.startWorker(true); }
      catch (error) {
        this.desired = false;
        this.change("error", error.message || "HearLens 啟動失敗。");
        throw error;
      }
      return this.snapshot();
    });
  }

  stop() {
    return this.serialize(async () => {
      this.desired = false;
      clearTimeout(this.timer);
      this.timer = null;
      const worker = this.worker;
      this.worker = null;
      this.change("stopping");
      if (worker) await worker.stop();
      this.change("stopped");
      return this.snapshot();
    });
  }
}
