// Turns microphone audio into 16 kHz, 16-bit PCM chunks of 100 ms (1600 samples)
// for Gemini Live. Some browsers ignore new AudioContext({ sampleRate: 16000 })
// and run at hardware 44.1 kHz or 48 kHz; when sampleRate !== 16000, we linearly
// resample down to 16 kHz in real time so Gemini always receives valid 16 kHz PCM.
const TARGET_RATE = 16000;
const CHUNK_SAMPLES = 1600; // 100 ms at 16 kHz

class MicPcm extends AudioWorkletProcessor {
  constructor() {
    super();
    this.chunk = new Int16Array(CHUNK_SAMPLES);
    this.n = 0;
    this.ratio = sampleRate / TARGET_RATE;
    this.phase = 0;
    this.prevSample = 0;
    this.hasPrev = false;
  }

  pushSample(v) {
    const s = Math.max(-1, Math.min(1, v));
    this.chunk[this.n++] = s < 0 ? s * 0x8000 : s * 0x7fff;
    if (this.n === this.chunk.length) {
      this.port.postMessage(this.chunk.buffer, [this.chunk.buffer]);
      this.chunk = new Int16Array(CHUNK_SAMPLES);
      this.n = 0;
    }
  }

  process(inputs) {
    const ch = inputs[0]?.[0];
    if (!ch || ch.length === 0) return true;

    if (sampleRate === TARGET_RATE) {
      for (let i = 0; i < ch.length; i++) {
        this.pushSample(ch[i]);
      }
      return true;
    }

    // Linear interpolation resampling from hardware sampleRate to 16 kHz.
    let pos = this.phase;
    const len = ch.length;
    while (pos < len) {
      const idx = Math.floor(pos);
      const frac = pos - idx;
      const s0 = idx === 0 && !this.hasPrev
        ? ch[0]
        : idx < 0
          ? this.prevSample
          : ch[idx];
      const s1 = idx + 1 < len ? ch[idx + 1] : ch[len - 1];
      this.pushSample(s0 + (s1 - s0) * frac);
      pos += this.ratio;
    }
    this.prevSample = ch[len - 1];
    this.hasPrev = true;
    this.phase = pos - len;
    return true;
  }
}
registerProcessor("mic-pcm", MicPcm);
