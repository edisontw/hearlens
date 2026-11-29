const FLOOR = 1e-8;

function dbfs(value) {
  return 20 * Math.log10(Math.max(FLOOR, value));
}

function percentile(values, quantile) {
  if (!values.length) return -96;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1,
    Math.max(0, Math.floor((sorted.length - 1) * quantile)))];
}

function rms(input) {
  if (!input.length) return 0;
  let sum = 0;
  for (const sample of input) sum += sample * sample;
  return Math.sqrt(sum / input.length);
}

export class AdaptiveVoiceActivityDetector {
  constructor({
    sampleRate = 16_000,
    frameMs = 20,
    calibrationMs = 400,
    marginDb = 8,
    minimumDbfs = -86,
    attackFrames = 2,
  } = {}) {
    this.sampleRate = sampleRate;
    this.frameSamples = Math.max(1, Math.round(sampleRate * frameMs / 1000));
    this.calibrationFramesRequired = Math.max(1, Math.ceil(calibrationMs / frameMs));
    this.marginDb = marginDb;
    this.minimumDbfs = minimumDbfs;
    this.attackFrames = attackFrames;
    this.reset();
  }

  reset() {
    this.calibrationLevels = [];
    this.noiseFloorDbfs = -96;
    this.calibrated = false;
    this.speechActive = false;
    this.positiveFrames = 0;
    this.negativeFrames = 0;
    this.recentLevels = [];
    this.lastThresholdDbfs = this.minimumDbfs;
  }

  process(input) {
    const frames = [];
    for (let offset = 0; offset < input.length; offset += this.frameSamples) {
      const end = Math.min(input.length, offset + this.frameSamples);
      const samples = input.subarray(offset, end);
      const levelDbfs = dbfs(rms(samples));
      this.recentLevels.push(levelDbfs);
      if (this.recentLevels.length > 8) this.recentLevels.shift();

      let candidate = false;
      if (!this.calibrated) {
        this.calibrationLevels.push(levelDbfs);
        // While the short noise sample is filling, preserve clearly changing,
        // low-level speech instead of assuming the owner waits to speak.
        const variationDb = this.recentLevels.length >= 4
          ? Math.max(...this.recentLevels) - Math.min(...this.recentLevels)
          : 0;
        candidate = levelDbfs >= this.minimumDbfs && variationDb >= 4;
        if (this.calibrationLevels.length >= this.calibrationFramesRequired) {
          this.noiseFloorDbfs = percentile(this.calibrationLevels, 0.2);
          this.calibrated = true;
        }
      } else {
        this.lastThresholdDbfs = Math.max(
          this.minimumDbfs,
          this.noiseFloorDbfs + this.marginDb,
        );
        candidate = levelDbfs >= this.lastThresholdDbfs;
        const stationaryDbfs = this.recentLevels.length >= 8
          ? Math.max(...this.recentLevels) - Math.min(...this.recentLevels)
          : Infinity;
        if (candidate && stationaryDbfs < 1.5) {
          // Relearn a newly appearing steady hum/fixed signal instead of
          // leaving VAD latched active forever above a stale startup floor.
          this.noiseFloorDbfs += (levelDbfs - this.noiseFloorDbfs) * 0.25;
          candidate = false;
        }
        if (!candidate) {
          const weight = stationaryDbfs < 1.5
            ? 0.25
            : levelDbfs < this.noiseFloorDbfs ? 0.18 : 0.025;
          this.noiseFloorDbfs += (levelDbfs - this.noiseFloorDbfs) * weight;
          this.noiseFloorDbfs = Math.max(-110, Math.min(-20, this.noiseFloorDbfs));
        }
      }

      if (candidate) {
        this.positiveFrames += 1;
        this.negativeFrames = 0;
        if (this.positiveFrames >= this.attackFrames) this.speechActive = true;
      } else {
        this.negativeFrames += 1;
        this.positiveFrames = 0;
        if (this.negativeFrames >= 2) this.speechActive = false;
      }

      frames.push({ samples, speechActive: this.speechActive, levelDbfs });
    }

    this.lastThresholdDbfs = Math.max(
      this.minimumDbfs,
      this.noiseFloorDbfs + this.marginDb,
    );
    return {
      speechActive: frames.some(frame => frame.speechActive),
      calibrated: this.calibrated,
      noiseFloorDbfs: this.noiseFloorDbfs,
      thresholdDbfs: this.lastThresholdDbfs,
      frames,
    };
  }
}
