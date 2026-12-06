// Master limiter: stereo-linked, look-ahead peak limiter with a hard ceiling.
//
// 1. Look-ahead: the audio is delayed by `lookahead` seconds while the gain
//    computer sees the samples first, so gain is already down when a peak
//    arrives (no overshoot, no clipped transients).
// 2. Hold → release → box filter: the required gain is held for the
//    look-ahead time, released slowly, then smoothed with a moving average as
//    long as the look-ahead, which reaches the target exactly as the peak passes.
// 3. A final hard clamp at the ceiling is the last line of defence; it should
//    almost never act.
// Reports output peak and gain reduction a few times per block for metering.

class Limiter extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const o = (options && options.processorOptions) || {};
    this.ceiling = Math.pow(10, (o.ceilingDb ?? -1) / 20);
    this.L = Math.max(16, Math.round(sampleRate * (o.lookahead ?? 0.003)));
    this.rel = Math.exp(-1 / (sampleRate * (o.release ?? 0.15)));
    this.dl = new Float32Array(this.L); this.dr = new Float32Array(this.L);
    this.box = new Float32Array(this.L).fill(1);
    this.boxSum = this.L;
    this.w = 0;
    this.held = 1; this.holdLeft = 0; this.g = 1;
    this.peak = 0; this.minGain = 1; this.blocks = 0;
    this.port.onmessage = (e) => {
      if (e.data.ceilingDb != null) this.ceiling = Math.pow(10, e.data.ceilingDb / 20);
    };
  }

  process(inputs, outputs) {
    const inp = inputs[0], out = outputs[0];
    const oL = out[0], oR = out[1] || out[0];
    const iL = inp && inp[0], iR = inp && (inp[1] || inp[0]);
    const n = oL.length, L = this.L, c = this.ceiling;
    for (let j = 0; j < n; j++) {
      const xl = iL ? iL[j] : 0, xr = iR ? iR[j] : 0;
      const pk = Math.max(Math.abs(xl), Math.abs(xr));
      const req = pk > c ? c / pk : 1;
      // Hold the lowest required gain for the look-ahead time.
      if (req <= this.held) { this.held = req; this.holdLeft = L; }
      else if (--this.holdLeft <= 0) this.held = req;
      // Instant attack, slow release.
      this.g = this.held < this.g ? this.held : this.held + (this.g - this.held) * this.rel;
      // Moving average over the look-ahead window.
      const w = this.w;
      this.boxSum += this.g - this.box[w]; this.box[w] = this.g;
      const gain = Math.min(1, this.boxSum / L);
      // Delay line.
      let yl = this.dl[w] * gain, yr = this.dr[w] * gain;
      this.dl[w] = xl; this.dr[w] = xr;
      this.w = w + 1 === L ? 0 : w + 1;
      if (yl > c) yl = c; else if (yl < -c) yl = -c;
      if (yr > c) yr = c; else if (yr < -c) yr = -c;
      oL[j] = yl; if (oR !== oL) oR[j] = yr;
      const a = Math.max(Math.abs(yl), Math.abs(yr));
      if (a > this.peak) this.peak = a;
      if (gain < this.minGain) this.minGain = gain;
    }
    if (++this.blocks % 6 === 0) {
      this.port.postMessage({ peak: this.peak, gr: this.minGain });
      this.peak = 0; this.minGain = 1;
      this.boxSum = 0; for (let i = 0; i < L; i++) this.boxSum += this.box[i]; // stop float drift
    }
    return true;
  }
}
registerProcessor('limiter', Limiter);
