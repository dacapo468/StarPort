'use strict';

// Keep microphone samples off the UI thread. Browsers resample the input to
// the AudioContext rate. Accumulate fractional samples for devices locked to 44.1/48 kHz.
class VoicePCM extends AudioWorkletProcessor {
  constructor() {
    super();
    this.samples = new Int16Array(800);
    this.total = this.count = this.phase = this.offset = 0;
    this.port.onmessage = () => {
      if (this.closed) return;
      this.closed = true;
      if (this.offset) this.port.postMessage(this.samples.slice(0, this.offset));
      this.port.postMessage('flushed');
    };
  }
  process(inputs) {
    if (this.closed) return false;
    const input = inputs[0]?.[0];
    if (!input) return true;
    for (let i = 0; i < input.length; i++) {
      this.total += input[i];
      this.count++;
      this.phase += 16000;
      if (this.phase < sampleRate) continue;
      this.phase -= sampleRate;
      const sample = this.total / this.count;
      this.total = this.count = 0;
      this.samples[this.offset++] = Math.max(-32768, Math.min(32767, Math.round(sample * 32768)));
      if (this.offset === this.samples.length) {
        this.port.postMessage(this.samples, [this.samples.buffer]);
        this.samples = new Int16Array(800);
        this.offset = 0;
      }
    }
    return true;
  }
}

registerProcessor('starport-voice-pcm', VoicePCM);
