// Fractal World: the sounds of rain in a turning terrarium.
// Each sound is fired by the simulation on the page (a raindrop or a trickle hitting something):
//   0 stone   a soft struck stone, like a low marimba bar (rock of the fractal mountains)
//   1 wood    a small glassy tink (the fractal trees)
//   2 crystal a long glass bell (the crystal clusters)
//   3 drip    the bubble "bloop" of a drop landing in water: a sine that slides up as the bubble rings
//   4 swell   a slow soft chord tone (after lightning)
//   5 thunder a long low rumble
// Underneath, a quiet bed of moving water: noise through resonators tuned to the key, as loud as the
// water is moving (the page sends `flow`). Partials are rotating phasors, so many voices stay cheap.
const TAU = Math.PI * 2;
const MAXV = 40;
// partial ratios, levels and decay times (s) per kind
const KIND = [
  { r: [1, 2.76, 5.4], a: [1, 0.32, 0.1], d: [1.7, 0.55, 0.18], att: 0.004 },
  { r: [1, 3.01, 5.21], a: [1, 0.38, 0.16], d: [0.6, 0.2, 0.08], att: 0.002 },
  { r: [1, 2.32, 4.25, 6.8], a: [1, 0.55, 0.28, 0.12], d: [3.4, 2.1, 1.2, 0.6], att: 0.003 },
  null, // drip: its own code
  { r: [1, 2, 3], a: [1, 0.22, 0.06], d: [6.5, 4, 2.5], att: 1.4 },
  null, // thunder: its own code
];

class World extends AudioWorkletProcessor {
  constructor() {
    super();
    this.v = Array.from({ length: MAXV }, () => ({ dead: true, k: 0, t: 0, pan: 0, g: 0, f: 0, np: 0, x: new Float32Array(4), y: new Float32Array(4), c: new Float32Array(4), s: new Float32Array(4), e: new Float32Array(4), kd: new Float32Array(4), pa: new Float32Array(4), ph: 0, n1: 0, n2: 0, len: 0 }));
    this.P = { level: 0.8, bright: 0.5, decay: 0.5 };
    this.flow = 0; this.flowS = 0;
    this.bed = [0, 0, 0].map(() => ({ f: 400, l: 0, b: 0, l2: 0, b2: 0 }));
    this.lpN = [0, 0];
    this.port.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'n') this.note(m);
      else if (m.type === 'p') Object.assign(this.P, m.p);
      else if (m.type === 'flow') this.flow = m.v;
      else if (m.type === 'chord') m.f.forEach((f, i) => { if (this.bed[i]) this.bed[i].f = f; });
    };
  }
  note(m) {
    let v = this.v.find((x) => x.dead);
    if (!v) { // steal the quietest
      let q = Infinity; for (const x of this.v) { const a = x.e[0] * x.g; if (a < q) { q = a; v = x; } }
    }
    const sr = sampleRate, k = m.k, K = KIND[k], vel = Math.min(1, m.vel ?? 0.6);
    v.dead = false; v.k = k; v.t = 0; v.pan = m.pan ?? 0; v.f = m.f;
    // softer notes are darker; loud ones open up
    if (K) {
      const dm = 0.55 + this.P.decay * 0.9;
      v.np = K.r.length;
      for (let i = 0; i < v.np; i++) {
        const f = m.f * K.r[i]; if (f > sr * 0.45) { v.np = i; break; }
        const w = TAU * f / sr; v.c[i] = Math.cos(w); v.s[i] = Math.sin(w); v.x[i] = 1; v.y[i] = 0;
        v.pa[i] = K.a[i] * (i ? (0.4 + 0.6 * vel) * (0.5 + this.P.bright) : 1);
        v.e[i] = 1; v.kd[i] = Math.exp(-1 / (K.d[i] * dm * (k === 4 ? 1 : Math.pow(300 / Math.max(80, m.f), 0.3)) * sr));
      }
      v.att = Math.max(1, K.att * sr); v.len = 0;
      v.g = vel * (k === 4 ? 0.36 : k === 2 ? 0.48 : k === 1 ? 0.55 : 0.78);
    } else if (k === 3) { // drip
      v.ph = 0; v.e[0] = 1; v.kd[0] = Math.exp(-1 / ((0.09 + 0.06 * this.P.decay) * sr)); v.g = vel * 0.66; v.np = 0;
    } else { // thunder
      v.e[0] = 1; v.len = (5 + 3 * Math.random()) * sr; v.g = vel * 0.75; v.n1 = 0; v.n2 = 0; v.ph = 0; v.np = 0;
      v.rum = [Math.random(), Math.random(), Math.random()];
    }
  }
  process(_i, outputs) {
    const L = outputs[0][0], R = outputs[0][1] || L, n = L.length, sr = sampleRate;
    L.fill(0); if (R !== L) R.fill(0);
    let active = 0;
    for (const v of this.v) if (!v.dead) active += Math.min(1, v.e[0] * v.g * 3);
    const norm = this.P.level / Math.sqrt(1 + active * 0.4);
    for (const v of this.v) {
      if (v.dead) continue;
      const pl = Math.cos((v.pan + 1) * Math.PI / 4), pr = Math.sin((v.pan + 1) * Math.PI / 4), g = v.g * norm;
      if (v.k === 3) { // drip: a bubble that rings and rises in pitch
        let e = v.e[0], ph = v.ph, t = v.t; const kd = v.kd[0], f0 = v.f;
        for (let j = 0; j < n; j++) {
          const rise = 1 - Math.exp(-t / (0.025 * sr));
          ph += f0 * (0.62 + 0.75 * rise) / sr; if (ph >= 1) ph -= 1;
          e *= kd; t++;
          const a = t < 48 ? t / 48 : 1;
          const y = Math.sin(TAU * ph) * e * a * g; L[j] += y * pl; R[j] += y * pr;
        }
        v.e[0] = e; v.ph = ph; v.t = t;
        if (e < 1e-4) v.dead = true;
        continue;
      }
      if (v.k === 5) { // thunder: a crack, then rolling swells of dark noise
        let n1 = v.n1, n2 = v.n2, t = v.t;
        for (let j = 0; j < n; j++) {
          const u = t / v.len; t++;
          const cut = 60 + 900 * Math.exp(-u * 9);
          const kc = 1 - Math.exp(-TAU * cut / sr);
          n1 += (Math.random() * 2 - 1 - n1) * kc; n2 += (n1 - n2) * kc;
          const roll = 0.35 + 0.65 * Math.abs(Math.sin(TAU * (u * (2 + v.rum[0] * 3) + v.rum[1])));
          const env = (u < 0.004 ? u / 0.004 : Math.exp(-(u - 0.004) * 4.5)) * roll;
          const y = n2 * env * g * 2.2; L[j] += y * (0.8 + 0.2 * v.rum[2]); R[j] += y * (1 - 0.2 * v.rum[2]);
        }
        v.n1 = n1; v.n2 = n2; v.t = t;
        if (t >= v.len) v.dead = true;
        continue;
      }
      const att = v.att, np = v.np; let t = v.t, top = 0;
      for (let i = 0; i < np; i++) {
        let x = v.x[i], y = v.y[i], e = v.e[i]; const c = v.c[i], s = v.s[i], kd = v.kd[i], a = v.pa[i] * g; let tt = t;
        for (let j = 0; j < n; j++) {
          const nx = x * c - y * s; y = x * s + y * c; x = nx;
          e *= kd;
          const env = tt < att ? tt / att : 1; tt++;
          const o = y * e * env * a; L[j] += o * pl; R[j] += o * pr;
        }
        const m = 1 / Math.hypot(x, y); v.x[i] = x * m; v.y[i] = y * m; v.e[i] = e; if (e > top) top = e;
      }
      v.t = t + n;
      if (top < 2e-4 || np === 0) v.dead = true;
    }
    // the water bed
    const kf = 1 - Math.exp(-1 / (0.25 * sr));
    const P = this.P;
    for (let j = 0; j < n; j++) {
      this.flowS += (this.flow - this.flowS) * kf;
      const fl = this.flowS; if (fl < 1e-4 && j) continue;
      const w = Math.random() * 2 - 1;
      this.lpN[0] += (w - this.lpN[0]) * 0.18;
      let y = this.lpN[0] * 0.05;
      for (let b = 0; b < 3; b++) { // two-pole resonators (state variable), a gurgle at each chord tone
        const B = this.bed[b], F = 2 * Math.sin(Math.PI * Math.min(0.2, B.f / sr)), q = 0.04;
        B.l += F * B.b; const h = w - B.l - q * B.b; B.b += F * h;
        y += B.b * 0.05 * (b === 0 ? 1 : 0.7);
      }
      const o = y * fl * P.level * 0.5;
      L[j] += o; R[j] += o * 0.92;
    }
    for (let j = 0; j < n; j++) { L[j] = Math.tanh(L[j] * 1.2) / 1.2; if (R !== L) R[j] = Math.tanh(R[j] * 1.2) / 1.2; }
    return true;
  }
}
registerProcessor('world', World);
