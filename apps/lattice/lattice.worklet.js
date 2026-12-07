// Lattice sound: a small polyphonic synth. Notes arrive with an exact frequency (pure ratios from
// the lattice), so chords are beatless. Three voices: Glass (struck, ringing), Bow (slow swell,
// warmer as it grows), Air (breathy pad). Releases are long, so moving through the lattice leaves trails.
const TAU = Math.PI * 2, SINN = 4096;
const table = (fn) => { const t = new Float32Array(SINN + 1); let mx = 0; for (let i = 0; i <= SINN; i++) { t[i] = fn(i / SINN); mx = Math.max(mx, Math.abs(t[i])); } for (let i = 0; i <= SINN; i++) t[i] /= mx; return t; };
const SIN = table((x) => Math.sin(TAU * x));
const add = (amps) => table((x) => amps.reduce((s, a, k) => s + a * Math.sin(TAU * (k + 1) * x), 0));
const TABLES = {
  glass: add([1, 0.32, 0.12, 0.18, 0.05, 0.06]),
  bow: add(Array.from({ length: 16 }, (_, k) => Math.pow(k + 1, -1.1) * (k % 2 ? 0.8 : 1))),
  air: add([1, 0.18, 0.05]),
};
const SOUNDS = { // attack, decay, sustain, release (s); filter opening (harmonics) and how much it follows the envelope; breath
  glass: { a: 0.004, d: 1.8, s: 0.28, r: 3.2, f0: 5, f1: 18, br: 0, vib: 0 },
  bow:   { a: 0.9, d: 2.5, s: 0.85, r: 2.6, f0: 1.5, f1: 9, br: 0.05, vib: 0.0035 },
  air:   { a: 1.4, d: 3, s: 0.9, r: 4, f0: 3, f1: 6, br: 0.35, vib: 0.002 },
};
const rd = (t, ph) => { const x = ph * SINN, i = x | 0; return t[i] + (t[i + 1] - t[i]) * (x - i); };
const eq = (f) => Math.max(0.35, Math.min(1.15, Math.pow(f / 250, -0.32)));
const MAXV = 20;

class Lattice extends AudioWorkletProcessor {
  constructor() {
    super();
    this.v = Array.from({ length: MAXV }, () => ({ id: null, on: false, f: 0, vel: 0, env: 0, stage: 0, t: 0, p1: Math.random(), p2: Math.random(), lp: [0, 0], b1: 0, b2: 0, vp: Math.random(), age: 0, pan: 0 }));
    this.sound = 'glass'; this.level = 0.7; this.bright = 0.5;
    this.port.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'on') {
        let v = this.v.find((x) => x.id === m.id);
        if (!v) v = this.v.find((x) => !x.on && x.env < 1e-4) || this.v.reduce((a, b) => (!a.on && a.env < b.env) || (a.on === b.on && a.age > b.age) ? a : b);
        Object.assign(v, { id: m.id, on: true, f: m.f, vel: m.vel ?? 0.8, stage: 0, t: 0, age: 0, pan: m.pan ?? (Math.random() - 0.5) * 0.6 });
      } else if (m.type === 'off') { for (const v of this.v) if (v.id === m.id && v.on) { v.on = false; v.stage = 2; } }
      else if (m.type === 'allOff') { for (const v of this.v) if (v.on) { v.on = false; v.stage = 2; } }
      if (m.sound) this.sound = m.sound;
      if (m.level != null) this.level = m.level;
      if (m.bright != null) this.bright = m.bright;
    };
  }
  process(_i, outputs) {
    const L = outputs[0][0], R = outputs[0][1] || L, n = L.length, sr = sampleRate;
    L.fill(0); if (R !== L) R.fill(0);
    const P = SOUNDS[this.sound], T = TABLES[this.sound];
    const ka = 1 - Math.exp(-1 / (P.a * sr)), kd = 1 - Math.exp(-1 / (P.d * sr)), kr = 1 - Math.exp(-1 / (P.r * sr / 4.6));
    let active = 0; for (const v of this.v) active += v.env;
    const norm = this.level * 0.45 / Math.sqrt(1 + active * 0.6);
    for (const v of this.v) {
      if (!v.on && v.env < 1e-5) { v.env = 0; continue; }
      v.age += n;
      const pl = Math.cos((v.pan + 1) * Math.PI / 4), pr = Math.sin((v.pan + 1) * Math.PI / 4), g = eq(v.f) * v.vel * norm;
      v.vp += 4.8 * n / sr; v.vp -= Math.floor(v.vp);
      const vib = 1 + P.vib * Math.sin(TAU * v.vp) * Math.min(1, v.t / (sr * 1.2));
      const i1 = v.f * vib * 1.0009 / sr, i2 = v.f * vib * 0.9991 / sr;
      // Breath: noise band-passed at the note.
      let a1 = 0, a2 = 0, a3 = 0, bk = 0;
      if (P.br) { const gg = Math.tan(Math.PI * Math.min(0.45 * sr, v.f) / sr), k = 1 / 6; a1 = 1 / (1 + gg * (gg + k)); a2 = gg * a1; a3 = gg * a2; bk = k * 2.2; }
      let env = v.env, p1 = v.p1, p2 = v.p2, lp = v.lp[0], b1 = v.b1, b2 = v.b2, stage = v.stage, t = v.t;
      for (let j = 0; j < n; j++) {
        if (stage === 0) { env += (1.02 - env) * ka; if (env >= 1) { env = 1; stage = 1; } }
        else if (stage === 1) env += (P.s - env) * kd;
        else env -= env * kr;
        t++;
        p1 += i1; if (p1 >= 1) p1 -= 1; p2 += i2; if (p2 >= 1) p2 -= 1;
        let s = (rd(T, p1) + rd(T, p2)) * 0.5;
        if (bk) { const v3 = Math.random() * 2 - 1 - b2, w1 = a1 * b1 + a2 * v3, w2 = b2 + a2 * b1 + a3 * v3; b1 = 2 * w1 - b1; b2 = 2 * w2 - b2; s += w1 * bk * P.br; }
        // The tone opens with the envelope: brighter while it swells or strikes, darker as it fades.
        const fc = Math.min(15000, v.f * (P.f0 + (P.f1 - P.f0) * env * (0.4 + 0.6 * this.bright)));
        lp += (s - lp) * (1 - Math.exp(-TAU * fc / sr));
        const y = lp * env * g;
        L[j] += y * pl; R[j] += y * pr;
      }
      Object.assign(v, { env, p1, p2, b1, b2, stage, t }); v.lp[0] = lp;
    }
    return true;
  }
}
registerProcessor('lattice', Lattice);
