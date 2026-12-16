// Capture PCM on the audio rendering thread. The main thread acknowledges
// each transferred block so a stalled UI cannot grow an unbounded queue.
const BLOCK_SAMPLES = 4096;
const MAX_PENDING_BLOCKS = 64;

class EdisonQwenCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buffers = [];
    this.offset = 0;
    this.pending = 0;
    this.stopped = false;
    this.firstFrame = null;
    this.lastFrameEnd = null;
    this.renderedFrames = 0;
    this.gapFrames = 0;
    this.port.onmessage = ({ data }) => {
      if (data?.type === "ack") this.pending = Math.max(0, this.pending - 1);
      if (data?.type === "discard") {
        for (const buffer of this.buffers) buffer.fill(0);
        this.buffers = [];
        this.offset = 0;
        this.stopped = true;
        this.port.postMessage({ type: "discarded" });
      }
      if (data?.type === "flush") {
        this.flush();
        this.stopped = true;
        this.buffers = [];
        this.port.postMessage({ type: "flushed", stats: {
          sampleRate, firstFrame: this.firstFrame, lastFrameEnd: this.lastFrameEnd,
          renderedFrames: this.renderedFrames, gapFrames: this.gapFrames } });
      }
    };
  }

  flush() {
    if (!this.offset || this.stopped) return;
    if (this.pending >= MAX_PENDING_BLOCKS) {
      for (const buffer of this.buffers) buffer.fill(0);
      this.buffers = [];
      this.offset = 0;
      this.stopped = true;
      this.port.postMessage({ type: "overflow" });
      return;
    }
    const channels = this.buffers.map(buffer => buffer.slice(0, this.offset));
    for (const buffer of this.buffers) buffer.fill(0, 0, this.offset);
    this.port.postMessage({ type: "samples", channels }, channels.map(channel => channel.buffer));
    this.pending += 1;
    this.offset = 0;
  }

  process(inputs, outputs) {
    if (this.stopped) return false;
    const input = inputs[0] || [];
    const count = Math.max(1, input.length);
    const length = input[0]?.length || outputs[0]?.[0]?.length || 128;
    if (this.firstFrame === null) this.firstFrame = currentFrame;
    if (this.lastFrameEnd !== null) this.gapFrames += Math.max(0, currentFrame - this.lastFrameEnd);
    this.renderedFrames += length;
    this.lastFrameEnd = currentFrame + length;
    if (this.buffers.length !== count) {
      this.flush();
      if (this.stopped) return false;
      this.buffers = Array.from({ length: count }, () => new Float32Array(BLOCK_SAMPLES));
    }
    let position = 0;
    while (position < length) {
      const size = Math.min(BLOCK_SAMPLES - this.offset, length - position);
      for (let channel = 0; channel < count; channel += 1) {
        if (input[channel]) this.buffers[channel].set(input[channel].subarray(position, position + size), this.offset);
        else this.buffers[channel].fill(0, this.offset, this.offset + size);
      }
      this.offset += size;
      position += size;
      if (this.offset === BLOCK_SAMPLES) this.flush();
      if (this.stopped) return false;
    }
    return true;
  }
}

registerProcessor("edison-qwen-capture", EdisonQwenCaptureProcessor);
