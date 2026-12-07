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

  // Drum-machine voices ('drum'): up to two pitched tones, filtered noise, and a "metal" bank of
  // square oscillators, mixed then optionally driven and bit-reduced.
  // 808-style: analog circuits (bridged-T resonators, six detuned squares for the cymbals).
  bd8: { kind: 'drum', tones: [{ f: 49, sweep: 0.6, sweepT: 0.012, dec: 0.55, amp: 1 }], noise: { mode: 'lp', fc: 3000, q: 0.7, dec: 0.002, amp: 0.3 }, drive: 1.2 },
  sd8: { kind: 'drum', tones: [{ f: 185, sweep: 0.15, sweepT: 0.01, dec: 0.11, amp: 0.7 }, { f: 330, sweep: 0.1, sweepT: 0.01, dec: 0.06, amp: 0.4 }], noise: { mode: 'hp', fc: 1800, q: 0.7, dec: 0.16, amp: 0.8 } },
  cp8: { kind: 'drum', noise: { mode: 'bp', fc: 1100, q: 1.2, bursts: [0, 10, 21, 32], burstDec: 3.5, tail: 0.6, tailDec: 110, amp: 1.6 } },
  ch8: { kind: 'drum', metal: { freqs: [205.3, 304.4, 369.6, 522.7, 540, 800], fc: 8000, q: 0.8, hp: 6500, dec: 0.045, amp: 1.4 } },
  oh8: { kind: 'drum', metal: { freqs: [205.3, 304.4, 369.6, 522.7, 540, 800], fc: 8000, q: 0.8, hp: 6500, dec: 0.38, amp: 1.4 } },
  cb8: { kind: 'drum', metal: { freqs: [540, 800], fc: 2640, q: 2, hp: 300, dec: 0.015, dec2: 0.28, mix2: 0.4, amp: 1.2 } },
  rs8: { kind: 'drum', tones: [{ f: 455, dec: 0.012, amp: 0.6 }, { f: 1667, dec: 0.01, amp: 0.8 }], noise: { mode: 'hp', fc: 5000, q: 0.7, dec: 0.004, amp: 0.3 }, drive: 2.5 },
  cl8: { kind: 'drum', tones: [{ f: 2500, dec: 0.025, amp: 1 }] },
  lt8: { kind: 'drum', tones: [{ f: 95, sweep: 0.25, sweepT: 0.05, dec: 0.3, amp: 1 }], noise: { mode: 'lp', fc: 2500, q: 0.7, dec: 0.03, amp: 0.15 } },
  // 707-style: the 707 played short 6-bit recordings, so these are punchier and bit-reduced.
  bd7: { kind: 'drum', tones: [{ f: 58, sweep: 2.2, sweepT: 0.008, dec: 0.22, amp: 1 }], noise: { mode: 'bp', fc: 3500, q: 0.8, dec: 0.006, amp: 0.6 }, drive: 1.8, crush: 64 },
  sd7: { kind: 'drum', tones: [{ f: 210, sweep: 0.4, sweepT: 0.006, dec: 0.07, amp: 0.7 }, { f: 340, dec: 0.05, amp: 0.35 }], noise: { mode: 'bp', fc: 5000, q: 0.6, dec: 0.2, amp: 1 }, drive: 1.5, crush: 64 },
  cp7: { kind: 'drum', noise: { mode: 'bp', fc: 1500, q: 1, bursts: [0, 8, 16, 25], burstDec: 3, tail: 0.7, tailDec: 140, amp: 1.6 }, crush: 64 },
  ch7: { kind: 'drum', metal: { freqs: [317, 471, 593, 781, 1021, 1355], fc: 9000, q: 0.9, hp: 7500, dec: 0.06, amp: 2.6 }, noise: { mode: 'hp', fc: 9000, q: 0.7, dec: 0.05, amp: 1 }, crush: 64 },
  oh7: { kind: 'drum', metal: { freqs: [317, 471, 593, 781, 1021, 1355], fc: 9000, q: 0.9, hp: 7500, dec: 0.45, amp: 2.6 }, noise: { mode: 'hp', fc: 9000, q: 0.7, dec: 0.35, amp: 1 }, crush: 64 },
  cb7: { kind: 'drum', metal: { freqs: [587, 845], fc: 2800, q: 2.5, hp: 300, dec: 0.012, dec2: 0.18, mix2: 0.4, amp: 1.2 }, crush: 64 },
  rs7: { kind: 'drum', tones: [{ f: 520, dec: 0.01, amp: 0.6 }, { f: 1800, dec: 0.008, amp: 0.8 }], noise: { mode: 'hp', fc: 5000, q: 0.7, dec: 0.006, amp: 0.35 }, drive: 2, crush: 64 },
  tb7: { kind: 'drum', noise: { mode: 'bp', fc: 8000, q: 1.5, bursts: [0, 30, 55], burstDec: 25, tail: 0.4, tailDec: 120, amp: 1.4 }, crush: 64 },
  tm7: { kind: 'drum', tones: [{ f: 120, sweep: 0.4, sweepT: 0.03, dec: 0.25, amp: 1 }], noise: { mode: 'lp', fc: 3000, q: 0.7, dec: 0.02, amp: 0.2 }, crush: 64 },
};

// Topology-preserving state-variable filter; tick() leaves lp/bp/hp on the object (no allocation).
function mkSvf(fc, q) { return setSvf({ ic1: 0, ic2: 0, lp: 0, bp: 0, hp: 0 }, fc, q); }
function setSvf(f, fc, q) {
  const g = Math.tan(Math.PI * Math.min(Math.max(fc, 10), sampleRate * 0.45) / sampleRate), k = 1 / q, a1 = 1 / (1 + g * (g + k));
  f.a1 = a1; f.a2 = g * a1; f.a3 = g * g * a1; f.k = k;
  return f;
}
function svfTick(f, x) {
  const v3 = x - f.ic2, v1 = f.a1 * f.ic1 + f.a2 * v3, v2 = f.ic2 + f.a2 * f.ic1 + f.a3 * v3;
  f.ic1 = 2 * v1 - f.ic1; f.ic2 = 2 * v2 - f.ic2;
  f.lp = v2; f.bp = v1; f.hp = x - f.k * v1 - v2;
}

class Body {
  constructor() {
    this.on = false; this.muted = false; this.held = false;
    this.r = 1; this.off = 0; this.ph = 0; this.det = Math.random() * 2 - 1; this.walk = 0; this.inc = 0;
    this.gain = 1; this.pan = 0; this.freq = 100; this.setVoice('kick');
    this.pendingHit = false;
    this.pk = 0;
    // Sound shaping (per circle): pitch, envelope, tone, drive, pitch bend and an LFO on pitch.
    this.P = 1; this.D = 1; this.att = 0; this.tone = 0; this.drv = 0; this.bend = 0; this.mod = 0; this.lrate = 5; this.lph = 0;
    this.pm = 1; this.dpk = 0; this.tf = mkSvf(20000, 0.707); this.dk = 1; this.dkn = Math.tanh(1);
  }
  setShape(sh = {}) {
    this.P = Math.pow(2, (sh.pitch || 0) / 12);
    this.D = sh.decay || 1;
    this.att = sh.attack || 0;
    this.tone = sh.tone || 0;
    this.drv = sh.drive || 0; this.dk = 1 + this.drv * 6; this.dkn = Math.tanh(this.dk);
    this.bend = sh.bend || 0; this.mod = sh.mod || 0; this.lrate = sh.rate || 5;
    // Tone: left of centre is a low-pass (darker), right a high-pass (thinner, brighter).
    if (this.tone < 0) setSvf(this.tf, 20000 * Math.pow(2, this.tone * 7), 0.707);
    else if (this.tone > 0) setSvf(this.tf, 20 * Math.pow(2, this.tone * 8), 0.707);
    this.retune(this.P);
  }
  // Move the voice's filters with its current pitch.
  retune(pm) {
    const v = this.v;
    if (v.kind === 'noise' || v.kind === 'clap') {
      const g = Math.tan(Math.PI * Math.min(v.fc * pm, sampleRate * 0.45) / sampleRate), k = 1 / v.q;
      this.sa1 = 1 / (1 + g * (g + k)); this.sa2 = g * this.sa1; this.sa3 = g * this.sa2; this.sk = k;
    } else if (v.kind === 'drum') {
      if (v.noise) { setSvf(this.nf, v.noise.fc * pm, v.noise.q); setSvf(this.nhp, v.noise.fc * pm * 0.5, 0.7); }
      if (v.metal) { setSvf(this.mf, v.metal.fc * pm, v.metal.q); setSvf(this.mhp, v.metal.hp * pm, 0.7); }
    }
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
    } else if (v.kind === 'drum') {
      this.tph = new Float64Array(2); this.mph = new Float64Array(6);
      for (let k = 0; k < 6; k++) this.mph[k] = Math.random();
      if (v.noise) { this.nf = mkSvf(v.noise.fc, v.noise.q); this.nhp = mkSvf(v.noise.fc * 0.5, 0.7); }
      if (v.metal) { this.mf = mkSvf(v.metal.fc, v.metal.q); this.mhp = mkSvf(v.metal.hp, 0.7); }
      if (this.P) this.retune(this.P);
    } else if (v.kind === 'noise' || v.kind === 'clap') {
      const g = Math.tan(Math.PI * Math.min(v.fc, sampleRate * 0.45) / sampleRate), k = 1 / v.q;
      this.sa1 = 1 / (1 + g * (g + k)); this.sa2 = g * this.sa1; this.sa3 = g * this.sa2; this.sk = k;
      if (this.P) this.retune(this.P);
    }
  }
  strike(vel) { this.t = 0; this.amp = vel; this.kph = 0; this.dpk = 0; if (this.tph) this.tph.fill(0); }

  // One sample of a drum-machine voice at time t (samples since the strike), peak about 1.
  drum(v, t, sr) {
    let s = 0;
    if (v.tones) {
      for (let k = 0; k < v.tones.length; k++) {
        const tn = v.tones[k];
        const f = tn.f * this.pm * (1 + (tn.sweep || 0) * Math.exp(-t / ((tn.sweepT || 0.01) * sr)));
        let ph = this.tph[k] + f / sr; if (ph >= 1) ph -= 1; this.tph[k] = ph;
        s += Math.sin(TAU * ph) * Math.exp(-t / (tn.dec * this.D * sr)) * tn.amp;
      }
      s *= Math.min(1, t / (0.0003 * sr)); // a fraction of a millisecond, so the start does not click
    }
    if (v.noise) {
      const nz = v.noise, ms = t / sr * 1000;
      let env;
      if (nz.bursts) {
        env = 0;
        for (let q = 0; q < nz.bursts.length; q++) { const o = nz.bursts[q]; if (ms >= o) env += Math.exp(-(ms - o) / nz.burstDec); }
        env = env * (1 - nz.tail) + Math.exp(-ms / (nz.tailDec * this.D)) * nz.tail;
      } else {
        env = Math.exp(-t / (nz.dec * this.D * sr));
        if (nz.att) env *= Math.min(1, t / (nz.att * sr));
      }
      if (env > 1e-5) {
        const f = this.nf; svfTick(f, (Math.random() * 2 - 1) * env);
        let y = nz.mode === 'hp' ? f.hp : nz.mode === 'lp' ? f.lp : f.bp * 1.6;
        if (nz.mode === 'bp') { svfTick(this.nhp, y); y = this.nhp.hp; }
        s += y * nz.amp;
      }
    }
    if (v.metal) {
      const m = v.metal, fr = m.freqs, ph = this.mph;
      let x = 0;
      const pm = this.pm;
      for (let k = 0; k < fr.length; k++) { let p = ph[k] + fr[k] * pm / sr; if (p >= 1) p -= 1; ph[k] = p; x += p < 0.5 ? 1 : -1; }
      x /= fr.length;
      let env = Math.exp(-t / (m.dec * this.D * sr));
      if (m.dec2) env = env * (1 - m.mix2) + Math.exp(-t / (m.dec2 * this.D * sr)) * m.mix2;
      svfTick(this.mf, x); svfTick(this.mhp, this.mf.bp);
      s += this.mhp.hp * env * m.amp;
    }
    if (v.drive) s = Math.tanh(s * v.drive) / Math.tanh(v.drive);
    if (v.crush) s = Math.round(s * v.crush) / v.crush;
    return s;
  }

  // Render this voice into L/R from sample `start`, triggering at `trig` (-1 = no trigger).
  render(L, R, n, trig) {
    if (trig < 0 && this.t > sampleRate * 3 * this.D && (this.v.kind !== 'drone' || this.lvl < 1e-5)) return;
    const dyn = this.bend !== 0 || this.mod > 0;
    const v = this.v, sr = sampleRate;
    const gl = this.gain * Math.sqrt(0.5 * (1 - this.pan)), gr = this.gain * Math.sqrt(0.5 * (1 + this.pan));
    for (let j = 0; j < n; j++) {
      if (j === trig) this.strike(0.85 + 0.15 * Math.random());
      const t = this.t, a = this.amp;
      let s = 0;
      if (dyn) {
        let pm = this.P;
        if (this.bend) pm *= Math.pow(2, this.bend * 2 * Math.exp(-t / (0.06 * this.D * sr))); // up to ±2 octaves, settling
        if (this.mod) { this.lph += this.lrate / sr; if (this.lph > 1) this.lph -= 1; pm *= Math.pow(2, this.mod * 0.6 * Math.sin(TAU * this.lph)); }
        this.pm = pm;
        if ((j & 31) === 0) this.retune(pm);
      } else this.pm = this.P;
      if (v.kind === 'kick') {
        const f = this.freq * this.pm * (1 + v.sweep * Math.exp(-t / (v.sweepT * sr)));
        this.kph += f / sr; if (this.kph > 1) this.kph -= 1;
        s = Math.sin(TAU * this.kph) * Math.exp(-t / (v.dec * this.D * sr)) * a * Math.min(1, t / (0.002 * sr));
        if (v.click && t < sr * 0.004) s += (Math.random() * 2 - 1) * Math.exp(-t / (0.0015 * sr)) * v.click * a;
      } else if (v.kind === 'drum') {
        s = this.drum(v, t, sr) * a;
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
          env = env * 0.5 + Math.exp(-ms / (80 * this.D)) * 0.5;
          env *= a;
        } else {
          env = Math.exp(-t / (v.dec * this.D * sr)) * a;
          if (v.att) env *= Math.min(1, t / (v.att * sr));
        }
        const x0 = (Math.random() * 2 - 1) * env;
        const v3 = x0 - this.ic2, v1 = this.sa1 * this.ic1 + this.sa2 * v3, v2 = this.ic2 + this.sa2 * this.ic1 + this.sa3 * v3;
        this.ic1 = 2 * v1 - this.ic1; this.ic2 = 2 * v2 - this.ic2;
        s = v.mode === 'hp' ? x0 - this.sk * v1 - v2 : v1 * (v.kind === 'clap' ? 2.2 : 1.6);
      }
      if (this.att > 0 && t < this.att * sr) s *= t / (this.att * sr);
      if (this.drv > 0) {
        // Saturate relative to this hit's own peak so the loudest point stays put and the body fattens.
        const as = s < 0 ? -s : s; if (as > this.dpk) this.dpk = as;
        if (this.dpk > 1e-6) s = Math.tanh(s * this.dk / this.dpk) / this.dkn * this.dpk;
      }
      if (this.tone !== 0) { svfTick(this.tf, s); s = this.tone < 0 ? this.tf.lp : this.tf.hp; }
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
      b.setVoice(d.voice); b.setShape(d.shape);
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
      case 'shape': if (b) b.setShape(m.shape); break;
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
      case 'clock': // in a Session: follow the shared clock (beat at context time `at`, at `bpm`)
        this.clock = m.clock; if (!m.clock) break; this.p.bpm = m.clock.bpm; this.p.running = m.clock.running; if (m.clock.running && m.restart) this.realignAt = true; break;
      case 'realign': for (const x of this.bodies) x.ph = ((x.r * this.Phi + x.off) % 1 + 1) % 1; break;
    }
  }

  process(_in, outputs) {
    const out = outputs[0], L = out[0], R = out[1] || out[0];
    const n = L.length, sr = sampleRate, p = this.p;
    const f0 = p.bpm / 60;
    const C = this.clock;
    if (C && C.running) { // the session's clock sets where we are; wait for its downbeat
      const t = currentFrame / sr;
      if (t < C.at) p.running = false;
      else { p.running = true; this.Phi = C.beat + (t - C.at) * C.bpm / 60; if (this.realignAt) { this.realignAt = false; for (const x of this.bodies) x.ph = ((x.r * this.Phi + x.off) % 1 + 1) % 1; } }
    }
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
    if (p.running && !(C && C.running)) this.Phi += f0 * n / sr; // stopped: the clock and every body freeze in place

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
