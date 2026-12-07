// Coral sound: a bank of tones, one per band of the field (low at the bottom, high at the top).
// The page reads the field under the moving scan line and sends each band's level ~60 times a second;
// tones rise quickly and fade slowly, so coral edges are heard as soft onsets and long tails.
const TAU = Math.PI * 2, SINN = 4096, SIN = new Float32Array(SINN + 1);
for (let i = 0; i <= SINN; i++) SIN[i] = Math.sin((i / SINN) * TAU);
const sin1 = (ph) => { const x = ph * SINN, i = x | 0; return SIN[i] + (SIN[i + 1] - SIN[i]) * (x - i); };
const eq = (f) => Math.max(0.35, Math.min(1.15, Math.pow(f / 250, -0.32))); // high tones sound louder: turn them down
const MAXB = 48;

class Coral extends AudioWorkletProcessor {
  constructor() {
    super();
    this.f = new Float32Array(MAXB); this.tgt = new Float32Array(MAXB); this.a = new Float32Array(MAXB);
    this.p1 = new Float64Array(MAXB); this.p2 = new Float64Array(MAXB);
    this.pl = new Float32Array(MAXB); this.pr = new Float32Array(MAXB); this.dt = new Float32Array(MAXB);
    for (let b = 0; b < MAXB; b++) { const pan = (b % 2 ? 1 : -1) * (0.15 + 0.35 * Math.random()); this.pl[b] = Math.cos((pan + 1) * Math.PI / 4); this.pr[b] = Math.sin((pan + 1) * Math.PI / 4); this.p1[b] = Math.random(); this.p2[b] = Math.random(); }
    this.nb = 0; this.bright = 0.5; this.level = 0.7; this.norm = 1;
    this.port.onmessage = (e) => {
      const m = e.data;
      if (m.f) { this.nb = Math.min(MAXB, m.f.length); for (let b = 0; b < this.nb; b++) this.f[b] = m.f[b]; for (let b = this.nb; b < MAXB; b++) this.tgt[b] = 0; }
      if (m.a) for (let b = 0; b < Math.min(this.nb, m.a.length); b++) this.tgt[b] = m.a[b];
      if (m.bright != null) this.bright = m.bright;
      if (m.level != null) this.level = m.level;
    };
  }
  process(_i, outputs) {
    const L = outputs[0][0], R = outputs[0][1] || L, n = L.length, sr = sampleRate;
    L.fill(0); if (R !== L) R.fill(0);
    const up = 1 - Math.exp(-1 / (0.04 * sr)), down = 1 - Math.exp(-1 / (0.35 * sr));
    let sum = 0; for (let b = 0; b < MAXB; b++) sum += this.a[b];
    // Dense fields get quieter per tone, so a full screen isn't a wall of sound (but is still fuller).
    const tn = this.level * 0.15 / Math.sqrt(0.5 + sum); this.norm += (tn - this.norm) * 0.05;
    const h2 = 0.3 * this.bright, h3 = 0.18 * this.bright * this.bright, nm = this.norm;
    for (let b = 0; b < MAXB; b++) {
      const tg = this.tgt[b]; let a = this.a[b];
      if (a < 1e-5 && tg < 1e-5) { this.a[b] = 0; continue; }
      this.dt[b] = (this.dt[b] + (Math.random() - 0.5) * 0.02) * 0.995; // slow wander: never perfectly still
      const f = this.f[b], i1 = f * (1 + 0.0017 + this.dt[b] * 0.001) / sr, i2 = f * (1 - 0.0017) / sr, g = eq(f) * nm;
      const k = tg > a ? up : down, pl = this.pl[b], pr = this.pr[b];
      let p1 = this.p1[b], p2 = this.p2[b];
      for (let j = 0; j < n; j++) {
        a += (tg - a) * k;
        p1 += i1; if (p1 >= 1) p1 -= 1; p2 += i2; if (p2 >= 1) p2 -= 1;
        let p1b = p1 * 2; p1b -= p1b | 0; let p1c = p1 * 3; p1c -= p1c | 0;
        const s = (sin1(p1) + sin1(p2) + h2 * sin1(p1b) + h3 * sin1(p1c)) * a * g;
        L[j] += s * pl; R[j] += s * pr;
      }
      this.a[b] = a; this.p1[b] = p1; this.p2[b] = p2;
    }
    return true;
  }
}
registerProcessor('coral', Coral);
