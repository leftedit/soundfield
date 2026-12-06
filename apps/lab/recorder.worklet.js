// Keeps the last two seconds of microphone input in a ring buffer and hands
// out snapshots, tagged with the context frame at which the snapshot ends.
class Recorder extends AudioWorkletProcessor {
  constructor() {
    super();
    this.len = Math.floor(sampleRate * 2);
    this.buf = new Float32Array(this.len);
    this.w = 0;
    this.endFrame = 0;
    this.port.onmessage = (e) => {
      const m = e.data;
      if (m.type !== 'snap') return;
      const n = Math.min(this.len, Math.floor(m.seconds * sampleRate));
      const out = new Float32Array(n);
      let s = (this.w - n + this.len) % this.len;
      for (let i = 0; i < n; i++) { out[i] = this.buf[s]; if (++s === this.len) s = 0; }
      this.port.postMessage({ type: 'snap', id: m.id, data: out, endFrame: this.endFrame }, [out.buffer]);
    };
  }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    const n = ch ? ch.length : 128;
    for (let i = 0; i < n; i++) {
      this.buf[this.w] = ch ? ch[i] : 0;
      if (++this.w === this.len) this.w = 0;
    }
    this.endFrame = currentFrame + n;
    return true;
  }
}
registerProcessor('recorder', Recorder);
