const DEFAULTS = Object.freeze({
  windowMs: 20,
  thresholdDbfs: -45,
  minimumRunMs: 80,
});

export function detectFixtureActivity(channels, sampleRate, options = {}) {
  const windowMs = options.windowMs ?? DEFAULTS.windowMs;
  const thresholdDbfs = options.thresholdDbfs ?? DEFAULTS.thresholdDbfs;
  const minimumRunMs = options.minimumRunMs ?? DEFAULTS.minimumRunMs;
  const maximumSeconds = options.maximumSeconds ?? Number.POSITIVE_INFINITY;
  if (!Array.isArray(channels) || channels.length === 0 ||
      channels.some(channel => !channel || typeof channel.length !== "number" || channel.length === 0)) {
    throw new TypeError("channels must be a non-empty array of non-empty sample arrays");
  }
  if (!Number.isFinite(sampleRate) || sampleRate <= 0 ||
      !Number.isFinite(windowMs) || windowMs <= 0 ||
      !Number.isFinite(thresholdDbfs) || thresholdDbfs > 0 ||
      !Number.isFinite(minimumRunMs) || minimumRunMs <= 0 ||
      !(Number.isFinite(maximumSeconds) || maximumSeconds === Number.POSITIVE_INFINITY) ||
      maximumSeconds <= 0) {
    throw new RangeError("activity options must contain valid positive timing and a non-positive threshold");
  }

  const windowSamples = Math.max(1, Math.round(sampleRate * windowMs / 1000));
  const availableSamples = Math.min(...channels.map(channel => channel.length));
  const sampleLimit = Math.min(availableSamples, Math.floor(maximumSeconds * sampleRate));
  const windowCount = Math.ceil(sampleLimit / windowSamples);
  const minimumWindows = Math.max(1, Math.ceil(minimumRunMs / windowMs));
  const thresholdAmplitude = 10 ** (thresholdDbfs / 20);
  const activeWindows = [];

  for (let frame = 0; frame < windowCount; frame += 1) {
    const start = frame * windowSamples;
    const end = Math.min(start + windowSamples, sampleLimit);
    let sumSquares = 0;
    let sampleCount = 0;
    for (const channel of channels) {
      for (let index = start; index < end; index += 1) {
        const sample = Number(channel[index]);
        sumSquares += sample * sample;
        sampleCount += 1;
      }
    }
    const rms = sampleCount ? Math.sqrt(sumSquares / sampleCount) : 0;
    activeWindows.push(rms >= thresholdAmplitude);
  }

  const qualifyingRuns = [];
  let runStart = -1;
  for (let frame = 0; frame <= activeWindows.length; frame += 1) {
    const active = frame < activeWindows.length && activeWindows[frame];
    if (active && runStart < 0) runStart = frame;
    if (!active && runStart >= 0) {
      if (frame - runStart >= minimumWindows) qualifyingRuns.push({ start: runStart, end: frame });
      runStart = -1;
    }
  }

  const result = {
    method: windowMs + " ms multichannel RMS windows; activity at or above " + thresholdDbfs +
      " dBFS; runs shorter than " + minimumRunMs + " ms ignored",
    windowMs,
    thresholdDbfs,
    minimumRunMs,
    analyzedSeconds: Number((sampleLimit / sampleRate).toFixed(4)),
    activeWindowCount: activeWindows.filter(Boolean).length,
    qualifyingRunCount: qualifyingRuns.length,
    detected: qualifyingRuns.length > 0,
    firstActiveStartSeconds: null,
    lastActiveEndSeconds: null,
  };
  if (qualifyingRuns.length) {
    const first = qualifyingRuns[0];
    const last = qualifyingRuns.at(-1);
    result.firstActiveStartSeconds = Number((first.start * windowSamples / sampleRate).toFixed(4));
    result.lastActiveEndSeconds = Number((Math.min(last.end * windowSamples, sampleLimit) / sampleRate).toFixed(4));
  }
  return result;
}
