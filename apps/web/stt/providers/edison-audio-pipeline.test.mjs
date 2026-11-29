import assert from "node:assert/strict";
import test from "node:test";

import { AdaptiveVoiceActivityDetector } from "./adaptive-vad.mjs";
import { createEdisonAudioPipeline, downmixToMono, resamplePcm } from "./edison-audio-pipeline.mjs";

const RATE = 16_000;
const FRAME = 320;

function sineFrame(amplitude, phase = 0, frequency = 220) {
  return Float32Array.from({ length: FRAME }, (_, i) =>
    amplitude * Math.sin((2 * Math.PI * frequency * i / RATE) + phase));
}

function speechEnvelope(amplitudes) {
  const frames = amplitudes.map((amplitude, index) => sineFrame(amplitude, index * 0.17));
  const result = new Float32Array(frames.reduce((sum, frame) => sum + frame.length, 0));
  let offset = 0;
  for (const frame of frames) { result.set(frame, offset); offset += frame.length; }
  return result;
}

function calibrateSilence(detector) {
  for (let i = 0; i < 20; i += 1) detector.process(new Float32Array(FRAME));
}

test("adaptive VAD detects normal and 0.0001–0.0007 RMS speech over a calibrated quiet floor", () => {
  for (const amplitudes of [
    Array.from({ length: 30 }, (_, i) => 0.06 + (i % 5) * 0.035),
    Array.from({ length: 30 }, (_, i) => [0.0001, 0.00025, 0.0007, 0.0003, 0.00055][i % 5]),
  ]) {
    const detector = new AdaptiveVoiceActivityDetector();
    calibrateSilence(detector);
    const result = detector.process(speechEnvelope(amplitudes));
    assert.equal(result.calibrated, true);
    assert.equal(result.speechActive, true);
  }
});

test("steady low noise is learned as the noise floor and does not activate VAD", () => {
  const detector = new AdaptiveVoiceActivityDetector();
  let state;
  const noise = Float32Array.from({ length: FRAME }, (_, i) =>
    (((i * 73) % 101) / 50 - 1) * 0.00035);
  for (let i = 0; i < 45; i += 1) state = detector.process(noise);
  assert.equal(state.calibrated, true);
  assert.equal(state.speechActive, false);
});

test("a steady noise source that begins after calibration does not keep VAD latched", () => {
  const detector = new AdaptiveVoiceActivityDetector();
  calibrateSilence(detector);
  const noise = Float32Array.from({ length: FRAME }, (_, i) =>
    (((i * 73) % 101) / 50 - 1) * 0.00035);
  let state;
  for (let i = 0; i < 60; i += 1) state = detector.process(noise);
  assert.equal(state.speechActive, false);
});

test("DC offset and a steady 0.061 signal do not become continuous speech", () => {
  const detector = new AdaptiveVoiceActivityDetector();
  calibrateSilence(detector);
  const fixed = Float32Array.from({ length: FRAME }, (_, i) =>
    0.31 + 0.061 * Math.sin(2 * Math.PI * 440 * i / RATE));
  const mono = downmixToMono([fixed]);
  assert.ok(Math.abs(mono.dcOffset - 0.31) < 0.003);
  assert.ok(Math.abs(mono.acRms - 0.061 / Math.sqrt(2)) < 0.002);
  detector.process(mono.samples);
  let result;
  for (let i = 0; i < 30; i += 1) result = detector.process(mono.samples);
  assert.equal(result.speechActive, false);
});

test("stereo channel selection avoids phase cancellation and selects the stronger input", () => {
  const left = sineFrame(0.0003);
  const right = Float32Array.from(left, sample => -sample * 2);
  const result = downmixToMono([left, right]);
  assert.equal(result.channelCount, 2);
  assert.equal(result.selectedChannel, 1);
  assert.ok(result.acRms > 0.0003);
});

test("VAD closes on a pause and detects speech after it resumes", () => {
  const detector = new AdaptiveVoiceActivityDetector();
  calibrateSilence(detector);
  const voice = speechEnvelope(Array.from({ length: 14 }, (_, i) => 0.002 + (i % 4) * 0.001));
  assert.equal(detector.process(voice).speechActive, true);
  let paused;
  for (let i = 0; i < 8; i += 1) paused = detector.process(new Float32Array(FRAME));
  assert.equal(paused.speechActive, false);
  assert.equal(detector.process(voice).speechActive, true);
});

test("adaptive normalization lifts quiet speech without clipping and leaves silence unamplified", () => {
  const pipeline = createEdisonAudioPipeline({ inputMode: "adaptive" });
  const silence = new Float32Array(RATE * 0.5);
  pipeline.process([silence], RATE, resamplePcm);
  const weak = speechEnvelope(Array.from({ length: 30 }, (_, i) =>
    [0.0001, 0.00025, 0.0007, 0.00035, 0.0006][i % 5]));
  const audio = pipeline.process([weak], RATE, resamplePcm);
  assert.equal(audio.speechActive, true);
  assert.ok(audio.normalizedRmsDbfs > audio.rawRmsDbfs);
  assert.ok(audio.normalizedPeakDbfs <= 20 * Math.log10(0.95) + 0.01);
  assert.equal(audio.clippedPercent, 0);
});

test("resampling keeps duration and output mono samples at 16 kHz", () => {
  const samples = new Float32Array(48_000).fill(0.25);
  assert.equal(resamplePcm(samples, 48_000, RATE).length, RATE);
});
