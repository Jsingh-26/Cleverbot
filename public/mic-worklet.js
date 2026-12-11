// Turns microphone audio into 16-bit PCM chunks of about 100 ms for Gemini
// Live. Runs in an AudioContext created at 16 kHz, so no resampling here.
class MicPcm extends AudioWorkletProcessor {
  constructor() {
    super();
    this.chunk = new Int16Array(1600);
    this.n = 0;
  }
  process(inputs) {
    const ch = inputs[0]?.[0];
    if (!ch) return true;
    for (let i = 0; i < ch.length; i++) {
      const s = Math.max(-1, Math.min(1, ch[i]));
      this.chunk[this.n++] = s < 0 ? s * 0x8000 : s * 0x7fff;
      if (this.n === this.chunk.length) {
        this.port.postMessage(this.chunk.buffer, [this.chunk.buffer]);
        this.chunk = new Int16Array(1600);
        this.n = 0;
      }
    }
    return true;
  }
}
registerProcessor("mic-pcm", MicPcm);
