// Pulse engine: entrained rhythm bodies + synthesised percussion, all on the audio thread.
//
// A master tempo clock Φ (in beats) runs at bpm/60. Each body i has a phase φᵢ in
// [0,1) and strikes when φᵢ wraps past 1. Its speed is its ratio rᵢ of the tempo,
// detuned by `drift`, plus an Adler/Kuramoto pull toward its slot rᵢΦ + offsetᵢ:
//
//   dφᵢ/dt = rᵢ·f₀·(1 + drift·0.08·δᵢ) + pull·0.25·rᵢ·f₀·sin 2π(rᵢΦ + offᵢ − φᵢ)
//
// Hits are found to the exact sample, so timing never depends on the main thread.

const MAXB = 8;
const TAU = Math.PI * 2;
const CLAP_OFFS = [0, 9, 18]; // ms between the hand-claps in one clap

const VOICES = {
  // Soft, ambient voices (the default "Sparse" pattern).
  thump:  { kind: 'kick', dec: 0.7, sweep: 0.6, sweepT: 0.04, click: 0 },
  bowl:   { kind: 'modal', ratios: [1, 2.71, 5.15, 8.4], decs: [4, 2.5, 1.4, 0.8], amps: [1, 0.5, 0.25, 0.12], noise: 0, soft: 0.006 },
  drop:   { kind: 'drop', rise: 0.7, riseT: 0.018, dec: 0.22 },
  brush:  { kind: 'noise', mode: 'bp', fc: 2800, q: 0.7, dec: 0.14, att: 0.035 },
  tine:   { kind: 'modal', ratios: [1, 5.95, 9.8], decs: [1.6, 0.25, 0.08], amps: [1, 0.35, 0.15], noise: 0.0015 }, // kalimba
  breath: { kind: 'noise', mode: 'bp', fc: 900, q: 0.9, dec: 0.45, att: 0.14 },
  rim:    { kind: 'modal', ratios: [1, 2.3, 3.9], decs: [0.035, 0.022, 0.015], amps: [1, 0.5, 0.3], noise: 0.0008, soft: 0.0015 },
  drone:  { kind: 'drone', rise: 1.2, fall: 3.5, hold: 0.8 },
  // Brighter, punchier voices.
  kick:   { kind: 'kick', dec: 0.32, sweep: 2.5, sweepT: 0.025, click: 0.25 },
  tom:    { kind: 'modal', ratios: [1, 1.59, 2.14, 2.3], decs: [0.45, 0.25, 0.18, 0.15], amps: [1, 0.5, 0.3, 0.2], noise: 0.004 },
  bell:   { kind: 'modal', ratios: [1, 2.756, 5.404, 8.933], decs: [1.3, 0.6, 0.3, 0.15], amps: [1, 0.45, 0.22, 0.1], noise: 0 },
  wood:   { kind: 'modal', ratios: [1, 2.57, 4.1], decs: [0.07, 0.045, 0.03], amps: [1, 0.4, 0.2], noise: 0.001 },
  hat:    { kind: 'noise', mode: 'hp', fc: 7500, q: 0.8, dec: 0.045, att: 0 },
  shaker: { kind: 'noise', mode: 'bp', fc: 5200, q: 1.1, dec: 0.08, att: 0.012 },
  clap:   { kind: 'clap', fc: 1300, q: 1.4 },
};

class Body {
  constructor() {
    this.on = false; this.muted = false; this.held = false;
    this.r = 1; this.off = 0; this.ph = 0; this.det = Math.random() * 2 - 1; this.walk = 0; this.inc = 0;
    this.gain = 1; this.pan = 0; this.freq = 100; this.setVoice('kick');
    this.pendingHit = false;
    this.pk = 0;
  }
  setVoice(name) {
    this.vname = name; this.v = VOICES[name] || VOICES.kick;
    this.t = 1e9; this.amp = 0; this.kph = 0;
    const m = this.v.ratios ? this.v.ratios.length : 0;
    this.y1 = new Float64Array(m); this.y2 = new Float64Array(m);
    this.ic1 = 0; this.ic2 = 0;
    this.lvl = 0; this.dp1 = 0; this.dp2 = 0; this.dp3 = 0; this.dlp = 0;
    this.coef();
  }
  coef() {
    const v = this.v;
    if (v.kind === 'modal') {
      const m = v.ratios.length;
      this.a1 = new Float64Array(m); this.a2 = new Float64Array(m); this.sw = new Float64Array(m);
      for (let k = 0; k < m; k++) {
        const f = Math.min(sampleRate * 0.45, this.freq * v.ratios[k]);
        const w = TAU * f / sampleRate, r = Math.exp(-1 / (v.decs[k] * sampleRate));
        this.a1[k] = 2 * r * Math.cos(w); this.a2[k] = r * r; this.sw[k] = Math.sin(w);
      }
    } else if (v.kind === 'noise' || v.kind === 'clap') {
      const g = Math.tan(Math.PI * Math.min(v.fc, sampleRate * 0.45) / sampleRate), k = 1 / v.q;
      this.sa1 = 1 / (1 + g * (g + k)); this.sa2 = g * this.sa1; this.sa3 = g * this.sa2; this.sk = k;
    }
  }
  strike(vel) { this.t = 0; this.amp = vel; this.kph = 0; }

  // Render this voice into L/R from sample `start`, triggering at `trig` (-1 = no trigger).
  render(L, R, n, trig) {
    if (trig < 0 && this.t > sampleRate * 3 && (this.v.kind !== 'drone' || this.lvl < 1e-5)) return;
    const v = this.v, sr = sampleRate;
    const gl = this.gain * Math.sqrt(0.5 * (1 - this.pan)), gr = this.gain * Math.sqrt(0.5 * (1 + this.pan));
    for (let j = 0; j < n; j++) {
      if (j === trig) this.strike(0.85 + 0.15 * Math.random());
      const t = this.t, a = this.amp;
      let s = 0;
      if (v.kind === 'kick') {
        const f = this.freq * (1 + v.sweep * Math.exp(-t / (v.sweepT * sr)));
        this.kph += f / sr; if (this.kph > 1) this.kph -= 1;
        s = Math.sin(TAU * this.kph) * Math.exp(-t / (v.dec * sr)) * a * Math.min(1, t / (0.002 * sr));
        if (v.click && t < sr * 0.004) s += (Math.random() * 2 - 1) * Math.exp(-t / (0.0015 * sr)) * v.click * a;
      } else if (v.kind === 'drone') {
        // Swelling drone: each strike swells the level up (no restart click), then it fades slowly.
        const tgt = t < v.hold * sr ? a : 0;
        this.lvl += (tgt - this.lvl) * (1 - Math.exp(-1 / ((tgt > this.lvl ? v.rise : v.fall) * sr)));
        const f = this.freq;
        this.dp1 += f / sr; this.dp2 += f * 1.0035 / sr; this.dp3 += f * 2.0 / sr;
        if (this.dp1 > 1) this.dp1 -= 1; if (this.dp2 > 1) this.dp2 -= 1; if (this.dp3 > 1) this.dp3 -= 1;
        s = (Math.sin(TAU * this.dp1) + 0.8 * Math.sin(TAU * this.dp2) + 0.25 * Math.sin(TAU * this.dp3)) * 0.5 * this.lvl;
      } else if (v.kind === 'drop') {
        // Water drop: a sine that glides upward as it fades.
        const f = this.freq * (1 + v.rise * (1 - Math.exp(-t / (v.riseT * sr))));
        this.kph += f / sr; if (this.kph > 1) this.kph -= 1;
        s = Math.sin(TAU * this.kph) * Math.exp(-t / (v.dec * sr)) * Math.min(1, t / (0.002 * sr)) * a;
      } else if (v.kind === 'modal') {
        let x;
        if (v.soft) {
          // Soft mallet: spread the strike over a few ms (raised cosine), which rounds off the highs.
          const N = v.soft * sr;
          x = t < N ? a * (1 - Math.cos(TAU * t / N)) / N : 0;
        } else x = t === 0 ? a : 0;
        if (v.noise && t < v.noise * sr) x += (Math.random() * 2 - 1) * a * 0.2;
        for (let k = 0; k < this.a1.length; k++) {
          const y = this.a1[k] * this.y1[k] - this.a2[k] * this.y2[k] + x * this.sw[k] * v.amps[k];
          this.y2[k] = this.y1[k]; this.y1[k] = y; s += y;
        }
        s *= 0.8;
      } else {
        let env;
        if (v.kind === 'clap') {
          const ms = t / sr * 1000;
          env = 0;
          for (let q = 0; q < 3; q++) { const o = CLAP_OFFS[q]; if (ms >= o) env += Math.exp(-(ms - o) / 4); }
          env = env * 0.5 + Math.exp(-ms / 80) * 0.5;
          env *= a;
        } else {
          env = Math.exp(-t / (v.dec * sr)) * a;
          if (v.att) env *= Math.min(1, t / (v.att * sr));
        }
        const x0 = (Math.random() * 2 - 1) * env;
        const v3 = x0 - this.ic2, v1 = this.sa1 * this.ic1 + this.sa2 * v3, v2 = this.ic2 + this.sa2 * this.ic1 + this.sa3 * v3;
        this.ic1 = 2 * v1 - this.ic1; this.ic2 = 2 * v2 - this.ic2;
        s = v.mode === 'hp' ? x0 - this.sk * v1 - v2 : v1 * (v.kind === 'clap' ? 2.2 : 1.6);
      }
      this.t = t + 1;
      L[j] += s * gl; R[j] += s * gr;
      const o = (s < 0 ? -s : s) * this.gain; if (o > this.pk) this.pk = o; // channel meter
    }
  }
}

class PulseProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const o = (options && options.processorOptions) || {};
    this.p = { bpm: 96, pull: 0.6, drift: 0.3, level: 0.8, running: true };
    Object.assign(this.p, o.params || {});
    this.Phi = 0;
    this.bodies = Array.from({ length: MAXB }, () => new Body());
    if (o.bodies) this.setBodies(o.bodies);
    this.blocks = 0;
    this.report = o.report !== false;
    this.phOut = new Float32Array(MAXB); this.rateOut = new Float32Array(MAXB); this.lvOut = new Float32Array(MAXB);
    this.port.onmessage = (e) => this.onMsg(e.data);
  }

  setBodies(list) {
    for (let i = 0; i < MAXB; i++) {
      const b = this.bodies[i], d = list[i];
      if (!d) { b.on = false; continue; }
      b.on = true; b.r = d.r; b.off = d.off || 0; b.gain = d.gain ?? 1; b.pan = d.pan || 0;
      b.freq = d.freq || 100; b.muted = !!d.muted; b.held = false;
      b.setVoice(d.voice);
      b.ph = ((b.r * this.Phi + b.off) % 1 + 1) % 1;
    }
  }

  onMsg(m) {
    const b = this.bodies[m.i];
    switch (m.type) {
      case 'params': Object.assign(this.p, m.params); break;
      case 'bodies': this.setBodies(m.list); break;
      case 'mute': if (b) b.muted = !!m.muted; break;
      case 'freq': if (b) { b.freq = m.freq; b.coef(); } break;
      case 'gain': if (b) b.gain = m.gain; break;
      case 'pan': if (b) b.pan = m.pan; break;
      case 'rate': if (b) b.r = m.r; break;
      case 'voice': if (b) { b.freq = m.freq || b.freq; b.gain = m.gain ?? b.gain; b.setVoice(m.voice); } break;
      case 'hold': {
        if (!b) break;
        // Scrub: follow the finger; crossing the top (in either direction) strikes.
        let d = m.phase - b.ph; d -= Math.round(d);
        if (b.held && ((b.ph + d >= 1) || (b.ph + d < 0))) b.pendingHit = true;
        b.ph = ((b.ph + d) % 1 + 1) % 1;
        b.held = true;
        break;
      }
      case 'release': if (b) b.held = false; break;
      case 'realign': for (const x of this.bodies) x.ph = ((x.r * this.Phi + x.off) % 1 + 1) % 1; break;
    }
  }

  process(_in, outputs) {
    const out = outputs[0], L = out[0], R = out[1] || out[0];
    const n = L.length, sr = sampleRate, p = this.p;
    const f0 = p.bpm / 60;
    L.fill(0); if (R !== L) R.fill(0);
    let cr = 0, ci = 0, cn = 0;

    for (let i = 0; i < MAXB; i++) {
      const b = this.bodies[i];
      if (!b.on) continue;
      let trig = -1;
      if (b.pendingHit) { trig = 0; b.pendingHit = false; }
      let e = b.r * this.Phi + b.off - b.ph; e -= Math.round(e);
      if (!b.held && p.running) {
        b.walk = b.walk * 0.9995 + (Math.random() - 0.5) * 0.004;
        const natural = b.r * f0 * (1 + p.drift * 0.08 * (b.det + b.walk));
        const pullHz = p.pull * 0.25 * b.r * f0 * Math.sin(TAU * e);
        const rate = Math.max(0, natural + pullHz); // cycles per second
        b.inc = rate / sr;
        const next = b.ph + b.inc * n;
        if (next >= 1) {
          if (trig < 0) trig = Math.min(n - 1, Math.max(0, Math.ceil((1 - b.ph) / b.inc)));
          b.ph = next - 1;
        } else b.ph = next;
        this.rateOut[i] = rate;
      } else this.rateOut[i] = 0;
      if (b.muted) trig = -1;
      b.render(L, R, n, trig);
      cr += Math.cos(TAU * e); ci += Math.sin(TAU * e); cn++;
      this.phOut[i] = b.ph;
    }
    if (p.running) this.Phi += f0 * n / sr; // stopped: the clock and every body freeze in place

    const lvl = p.level;
    for (let j = 0; j < n; j++) { L[j] = soft(L[j]) * lvl; if (R !== L) R[j] = soft(R[j]) * lvl; }

    if (this.report && ++this.blocks % 3 === 0) {
      this.port.postMessage({
        type: 'state', time: (currentFrame + n) / sr, ph: this.phOut.slice(), rate: this.rateOut.slice(),
        levels: this.bodies.map((b) => { const v = b.pk * p.level; b.pk = 0; return v; }),
        lock: cn ? Math.hypot(cr, ci) / cn : 0, Phi: this.Phi,
      });
    }
    return true;
  }
}

function soft(x) {
  const a = x < 0 ? -x : x;
  if (a <= 0.6) return x;
  const y = 0.6 + 0.4 * Math.tanh((a - 0.6) / 0.4);
  return x < 0 ? -y : y;
}

registerProcessor('pulse', PulseProcessor);
