import { AdaptiveVoiceActivityDetector } from "./adaptive-vad.mjs";
import { AdaptiveInputNormalizer, processInputAudio } from "./input-audio.mjs?v=20261129-edison-input-vad1";

const SAMPLE_RATE = 16_000;
const FLOOR = 1e-8;

function dbfs(value) {
  return 20 * Math.log10(Math.max(FLOOR, value));
}

function measure(input) {
  let squares = 0;
  let peak = 0;
  for (const sample of input) {
    squares += sample * sample;
    peak = Math.max(peak, Math.abs(sample));
  }
  return {
    rms: input.length ? Math.sqrt(squares / input.length) : 0,
    peak,
  };
}

export function resamplePcm(input, sourceRate, targetRate = SAMPLE_RATE) {
  if (sourceRate === targetRate) return input.slice();
  if (!input.length || sourceRate <= 0 || targetRate <= 0) return new Float32Array();
  const ratio = sourceRate / targetRate;
  const output = new Float32Array(Math.max(1, Math.round(input.length / ratio)));
  for (let i = 0; i < output.length; i += 1) {
    const position = i * ratio;
    const left = Math.min(Math.floor(position), input.length - 1);
    const right = Math.min(left + 1, input.length - 1);
    const fraction = position - left;
    output[i] = input[left] * (1 - fraction) + input[right] * fraction;
  }
  return output;
}

// Select the cleanest mono channel instead of averaging out-of-phase stereo
// microphones. DC is removed per captured block before resampling and VAD.
export function downmixToMono(channels) {
  const usable = (channels || []).filter(channel => channel?.length);
  if (!usable.length) {
    return {
      samples: new Float32Array(),
      channelCount: 0,
      selectedChannel: -1,
      dcOffset: 0,
      rawRms: 0,
      acRms: 0,
      peak: 0,
    };
  }

  const length = Math.min(...usable.map(channel => channel.length));
  let selectedChannel = 0;
  let selectedMean = 0;
  let selectedAcRms = -1;
  let selectedRawRms = 0;
  let selectedPeak = 0;

  for (let channelIndex = 0; channelIndex < usable.length; channelIndex += 1) {
    const channel = usable[channelIndex];
    let sum = 0;
    for (let i = 0; i < length; i += 1) sum += Number.isFinite(channel[i]) ? channel[i] : 0;
    const mean = length ? sum / length : 0;
    let acSquares = 0;
    let rawSquares = 0;
    let peak = 0;
    for (let i = 0; i < length; i += 1) {
      const sample = Number.isFinite(channel[i]) ? channel[i] : 0;
      const centered = sample - mean;
      acSquares += centered * centered;
      rawSquares += sample * sample;
      peak = Math.max(peak, Math.abs(centered));
    }
    const acRms = length ? Math.sqrt(acSquares / length) : 0;
    if (acRms > selectedAcRms) {
      selectedChannel = channelIndex;
      selectedMean = mean;
      selectedAcRms = acRms;
      selectedRawRms = length ? Math.sqrt(rawSquares / length) : 0;
      selectedPeak = peak;
    }
  }

  const samples = new Float32Array(length);
  const selected = usable[selectedChannel];
  for (let i = 0; i < length; i += 1) {
    const sample = Number.isFinite(selected[i]) ? selected[i] : 0;
    samples[i] = sample - selectedMean;
  }
  return {
    samples,
    channelCount: usable.length,
    selectedChannel,
    dcOffset: selectedMean,
    rawRms: selectedRawRms,
    acRms: selectedAcRms,
    peak: selectedPeak,
  };
}

export function createEdisonAudioPipeline({
  inputMode = "adaptive",
  inputGain = 1,
  normalizationConfig = {},
  measureSpeechSamples = false,
} = {}) {
  const detector = new AdaptiveVoiceActivityDetector({ sampleRate: SAMPLE_RATE });
  const normalizer = inputMode === "adaptive"
    ? new AdaptiveInputNormalizer(normalizationConfig)
    : null;

  function normalize(samples, speechActive, noiseFloorDbfs = detector.noiseFloorDbfs) {
    return normalizer
      ? normalizer.process(samples, SAMPLE_RATE, { speechActive, noiseFloorDbfs })
      : processInputAudio(samples, inputGain);
  }

  return {
    downmixToMono,
    process(channels, sourceRate, resample) {
      const mono = downmixToMono(channels);
      const samples = resample(mono.samples, sourceRate, SAMPLE_RATE);
      const vad = detector.process(samples);
      const processed = normalize(samples, vad.speechActive, vad.noiseFloorDbfs);
      const output = measure(processed.samples);
      return {
        rawSamples: samples,
        samples: processed.samples,
        speechActive: vad.speechActive,
        ...(measureSpeechSamples ? (() => {
          const frames = vad.frames.filter(frame => frame.speechActive && frame.levelDbfs >= vad.thresholdDbfs);
          return { speechSamples: frames.reduce((count, frame) => count + frame.samples.length, 0),
            speechLevels: frames.map(frame => frame.levelDbfs) };
        })() : {}),
        calibrated: vad.calibrated,
        rawRmsDbfs: dbfs(mono.acRms),
        uncenteredRmsDbfs: dbfs(mono.rawRms),
        rawPeakDbfs: dbfs(mono.peak),
        normalizedRmsDbfs: dbfs(output.rms),
        normalizedPeakDbfs: dbfs(output.peak),
        noiseFloorDbfs: vad.noiseFloorDbfs,
        thresholdDbfs: vad.thresholdDbfs,
        dcOffset: mono.dcOffset,
        channelCount: mono.channelCount,
        selectedChannel: mono.selectedChannel,
        adaptiveGain: processed.adaptiveGain ?? inputGain,
        clippedPercent: processed.clippedPercent,
      };
    },
    normalizePreRoll(samples) {
      return normalize(samples, true, detector.noiseFloorDbfs).samples;
    },
    getProfile() {
      return {
        mode: inputMode,
        sampleRate: SAMPLE_RATE,
        normalization: normalizer?.getProfile() ?? { mode: "fixed", gain: inputGain },
        vad: { calibrationMs: 400, noiseMarginDb: 8, minimumDbfs: -86 },
      };
    },
  };
}

export function encodeFloatWav(samples, sampleRate = SAMPLE_RATE) {
  if (!samples?.length) throw new Error("沒有可播放的本機診斷音訊。");
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  const writeText = (offset, value) => {
    for (let i = 0; i < value.length; i += 1) view.setUint8(offset + i, value.charCodeAt(i));
  };
  writeText(0, "RIFF");
  view.setUint32(4, 36 + samples.length * 2, true);
  writeText(8, "WAVE");
  writeText(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeText(36, "data");
  view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i += 1) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(44 + i * 2, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
  }
  return new Blob([buffer], { type: "audio/wav" });
}

export function buildFloatWavUrl(samples, sampleRate = SAMPLE_RATE, objectUrlApi = URL) {
  return objectUrlApi.createObjectURL(encodeFloatWav(samples, sampleRate));
}
