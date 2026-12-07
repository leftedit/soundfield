// Choir: clouds of detuned voices that pull each other into tune (the Kuramoto model).
//
// Each chord tone is a group of voices whose own pitches are spread around it (Spread). Every voice
// is nudged toward the average phase of its group, with strength K (Coupling):
//     dθᵢ/dt = ωᵢ + K·r·sin(ψ − θᵢ)        (r, ψ: how aligned the group is, and where it points)
// Below a critical K (about 1.6 × the spread) they drift freely: a shimmering, beating cloud. Past
// it they suddenly lock into one pure tone; near the edge, slow pulses come and go as clusters form.
// Stronger still, each group is also pulled toward a just-intonation ratio of the chord's root, so
// the chord itself settles into pure, beatless harmony. Everything here is computed per sample.
const TAU = Math.PI * 2, SINN = 4096, SIN = new Float32Array(SINN + 1);
for (let i = 0; i <= SINN; i++) SIN[i] = Math.sin((i / SINN) * TAU);
const sin1 = (ph) => { const x = ph * SINN, i = x | 0; return SIN[i] + (SIN[i + 1] - SIN[i]) * (x - i); };
// A soft voice: harmonics falling away, with a little extra around 2–4.
const WAV = new Float32Array(SINN + 1);
{ let mx = 0; for (let i = 0; i <= SINN; i++) { let s = 0; for (let k = 1; k <= 12; k++) s += Math.sin(TAU * k * i / SINN) * Math.pow(k, -1.25) * (k >= 2 && k <= 4 ? 1.4 : 1); WAV[i] = s; mx = Math.max(mx, Math.abs(s)); } for (let i = 0; i <= SINN; i++) WAV[i] /= mx; }
const wav = (ph) => { const x = ph * SINN, i = x | 0; return WAV[i] + (WAV[i + 1] - WAV[i]) * (x - i); };
const eq = (f) => Math.max(0.35, Math.min(1.15, Math.pow(f / 250, -0.32)));
const QS = [6, 9, 11], GS = [1, 0.55, 0.3];
const VOWELS = [[300, 870, 2240], [450, 800, 2830], [730, 1090, 2440], [530, 1840, 2480], [270, 2290, 3010]]; // oo oh ah eh ee
const G = 4, PER = 24;

class Choir extends AudioWorkletProcessor {
  constructor() {
    super();
    const N = G * PER; this.N = N;
    this.th = new Float64Array(N); this.dev = new Float32Array(N); this.wan = new Float32Array(N);
    this.c = new Float32Array(N); this.s = new Float32Array(N); this.amp = new Float32Array(N); this.ampT = new Float32Array(N);
    this.pl = new Float32Array(N); this.pr = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      this.th[i] = Math.random();
      let u = 0; for (let k = 0; k < 6; k++) u += Math.random(); this.dev[i] = (u - 3) / 0.707; // ≈ normal
      this.amp[i] = this.ampT[i] = 0.6 + 0.4 * Math.random();
      const pan = (Math.random() * 2 - 1) * 0.8; this.pl[i] = Math.cos((pan + 1) * Math.PI / 4); this.pr[i] = Math.sin((pan + 1) * Math.PI / 4);
    }
    this.cen = new Float64Array(G).fill(220); this.cenT = new Float64Array(G).fill(220);
    this.rho = new Float64Array(G).fill(1); this.on = new Float32Array(G); this.onT = new Float32Array(G).fill(1);
    this.root = 220; this.rootT = 220; this.Phi = 0;
    this.r = new Float32Array(G); this.gn = new Float32Array(G).fill(1);
    this.coup = 0.3; this.spread = 25; this.tide = 0; this.tt = 0; this.vowel = 0.4; this.level = 0.7;
    this.fm = new Float32Array(12); this.vph = 0;
    this.blocks = 0;
    this.port.onmessage = (e) => {
      const m = e.data;
      if (m.chord) { // { root, cents: [semitones of each tone from root], ratio: [just ratios] }
        this.rootT = m.chord.root;
        for (let g = 0; g < G; g++) { const t = m.chord.tones[g]; if (t) { this.cenT[g] = m.chord.root * Math.pow(2, t.semis / 12); this.rho[g] = t.ratio; this.onT[g] = 1; } else this.onT[g] = 0; }
        if (m.snap) { this.root = this.rootT; this.cen.set(this.cenT); }
      }
      for (const k of ['coup', 'spread', 'tide', 'vowel', 'level']) if (m[k] != null) this[k] = m[k];
    };
  }
  process(_i, outputs) {
    const L = outputs[0][0], R = outputs[0][1] || L, n = L.length, sr = sampleRate, N = this.N;
    L.fill(0); if (R !== L) R.fill(0);
    const dtb = n / sr, gl = 1 - Math.exp(-dtb / 2.2); // chord changes glide over ~2 s
    this.root += (this.rootT - this.root) * gl;
    this.tt += dtb;
    const c = Math.max(0, Math.min(1, this.coup + this.tide * 0.32 * Math.sin(TAU * this.tt / 42)));
    this.ceff = c;
    // (scratch arrays are kept, not made each block: garbage here pauses the whole audio thread)
    const Kin = this.Kin || (this.Kin = new Float32Array(G)), Kh = this.Kh || (this.Kh = new Float32Array(G)), sp = Math.pow(2, this.spread / 1200) - 1;
    for (let g = 0; g < G; g++) {
      this.cen[g] += (this.cenT[g] - this.cen[g]) * gl; this.on[g] += (this.onT[g] - this.on[g]) * (1 - Math.exp(-dtb / 1.5));
      const sHz = this.cen[g] * sp + 0.05;
      Kin[g] = c * 2.5 * sHz;                                          // critical near c ≈ 0.64
      Kh[g] = c > 0.55 ? Math.pow((c - 0.55) / 0.45, 2) * 1.6 * sHz + 0.02 : 0; // pull to the pure ratio
    }
    // Each voice's own pitch: its place in the spread, plus a slow wander so the cloud never freezes.
    const f = this.fq || (this.fq = new Float64Array(N));
    for (let i = 0; i < N; i++) {
      const g = (i / PER) | 0;
      this.wan[i] = (this.wan[i] + (Math.random() - 0.5) * 0.04) * 0.996;
      f[i] = this.cen[g] * Math.pow(2, (this.dev[i] + this.wan[i] * 0.6) * this.spread / 1200);
      if (Math.random() < dtb / 4) this.ampT[i] = 0.45 + 0.55 * Math.random(); // breath: each voice swells on its own
      this.amp[i] += (this.ampT[i] - this.amp[i]) * (dtb / 2);
    }
    const gn = this.gn, on = this.on, rho = this.rho, th = this.th, cc = this.c, ss = this.s;
    const Cg = this.Cg || (this.Cg = new Float64Array(G)), Sg = this.Sg || (this.Sg = new Float64Array(G));
    for (let j = 0; j < n; j++) {
      Cg.fill(0); Sg.fill(0);
      let ol = 0, or = 0;
      for (let i = 0; i < N; i++) {
        const t = th[i], s = sin1(t); let tc = t + 0.25; if (tc >= 1) tc -= 1; const co = sin1(tc);
        cc[i] = co; ss[i] = s; const g = (i / PER) | 0; Cg[g] += co; Sg[g] += s;
        const v = wav(t) * this.amp[i];
        ol += v * this.pl[i] * gn[g]; or += v * this.pr[i] * gn[g];
      }
      for (let g = 0; g < G; g++) {
        let A = rho[g] * this.Phi; A -= Math.floor(A); const sa = sin1(A); let A2 = A + 0.25; if (A2 >= 1) A2 -= 1; const ca = sin1(A2);
        const kin = Kin[g] / PER, kh = Kh[g], C = Cg[g], S = Sg[g];
        for (let i = g * PER, e = i + PER; i < e; i++) {
          const pull = kin * (S * cc[i] - C * ss[i]) + kh * (sa * cc[i] - ca * ss[i]);
          let t = th[i] + (f[i] + pull) / sr; t -= Math.floor(t); th[i] = t;
        }
      }
      this.Phi += this.root / sr;
      L[j] = ol; R[j] = or;
    }
    // Level: a free cloud adds up like noise (√n), a locked one like a single loud voice (n).
    // Even that out, keeping a little lift when it locks.
    for (let g = 0; g < G; g++) {
      const r = Math.sqrt(Cg[g] * Cg[g] + Sg[g] * Sg[g]) / PER;
      this.r[g] += (r - this.r[g]) * (1 - Math.exp(-dtb / 0.08));
      const rr = this.r[g];
      gn[g] = on[g] * eq(this.cen[g]) * (1 + 0.45 * rr) / Math.sqrt(PER * (1 + (PER - 1) * rr * rr)) * this.level * 0.25;
    }
    // Vowel: three formants on the mix, drifting a little around the chosen vowel.
    this.vph += dtb / 31;
    const pos = Math.max(0, Math.min(3.999, this.vowel * 4 + 0.25 * Math.sin(TAU * this.vph))), vi = pos | 0, vt = pos - vi;
    const fm = this.fm, co = this.co || (this.co = [new Float64Array(4), new Float64Array(4), new Float64Array(4)]);
    for (let k = 0; k < 3; k++) { const fr = VOWELS[vi][k] + (VOWELS[vi + 1][k] - VOWELS[vi][k]) * vt, gg = Math.tan(Math.PI * fr / sr), kk = 1 / QS[k], a1 = 1 / (1 + gg * (gg + kk)), q = co[k]; q[0] = a1; q[1] = gg * a1; q[2] = gg * gg * a1; q[3] = kk * GS[k] * 2.4; }
    for (let j = 0; j < n; j++) for (let ch = 0; ch < 2; ch++) {
      const X = ch ? R : L; if (ch && R === L) break; const x = X[j]; let y = 0;
      for (let k = 0; k < 3; k++) { const o = ch * 6 + k * 2, q = co[k]; const v3 = x - fm[o + 1], v1 = q[0] * fm[o] + q[1] * v3, v2 = fm[o + 1] + q[1] * fm[o] + q[2] * v3; fm[o] = 2 * v1 - fm[o]; fm[o + 1] = 2 * v2 - fm[o + 1]; y += v1 * q[3]; }
      X[j] = x * 0.35 + y * 0.75;
    }
    if (++this.blocks % 4 === 0) {
      const rel = new Float32Array(N);
      for (let i = 0; i < N; i++) { const g = (i / PER) | 0; let a = th[i] - rho[g] * this.Phi; a -= Math.floor(a); rel[i] = a; }
      this.port.postMessage({ rel, r: Float32Array.from(this.r), on: Float32Array.from(on), c: this.ceff });
    }
    return true;
  }
}
registerProcessor('choir', Choir);
