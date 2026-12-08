// Fractal World: the sound of the sand. One note for every grain that lands or comes to rest, in one of
// five sounds (P.voice):
//   0 synth   a soft FM pluck: a sine that starts a little bright and settles pure, with a detuned twin
//   1 harp    a plucked string (Karplus-Strong): a burst of soft noise circulating in a delay line one
//             period long, losing its highs each time round, so it rings warm and darkens as it fades
//   2 wood    a soft mallet on a wooden bar: the bar's own partials (1 : 3.9 : 9.2), the high ones short
//   3 felt    a felt-hammered piano string: soft harmonics (slightly stretched), the top ones dying first
//   4 breath  a puff of breath through a reed: noise through a narrow resonance at the note, a slow swell
//   5 crystal a very light drop on glass: a pure tone two octaves up that slides into pitch in a few ms
//             (the way a drop's ring rises as it lands), with a glassy tick that's gone in 20 ms
//   6 grain   almost nothing: a pitched tok a few ms long (a sine that drops into pitch as it dies) and a
//             speck of click. It's sent hard into the reverb (output 2) and the echo, which keep it alive.
// Each note also has a `tone` (0…1) from the page: busier moments are darker. The page sends a frame's
// grains together; they're spread evenly across the frame, so a pouring dune is a stream, not a chord.
// Then a ping-pong echo on the beat (a dotted eighth) and a gentle soft clip.
const TAU = Math.PI * 2;
const MAXV = 32, KSN = 4096, KSM = KSN - 1;
const GAIN = [0.16, 0.195, 0.265, 0.23, 0.75, 0.21, 0.37]; // per sound, so they sit at about the same loudness (halved: it was too loud)
const SEND = [0, 0, 0, 0, 0, 0, 2.2]; // extra reverb send per sound (on output 2)

class World extends AudioWorkletProcessor {
  constructor() {
    super();
    this.v = Array.from({ length: MAXV }, () => ({ dead: true, buf: new Float32Array(KSN), x: new Float32Array(6), y: new Float32Array(6), c: new Float32Array(6), s: new Float32Array(6), e: new Float32Array(6), kd: new Float32Array(6), pa: new Float32Array(6) }));
    this.P = { level: 0.8, bright: 0.5, decay: 0.5, echo: 0.35, delayT: 0.5, voice: 1 };
    this.DL = 1 << 17; this.dL = new Float32Array(this.DL); this.dR = new Float32Array(this.DL); this.dw = 0;
    this.dT = 0.5 * sampleRate; this.fbL = 0; this.fbR = 0;
    this.q = []; this.clock = 0; // grains waiting to sound: [sample, f, vel, pan, tone]
    this.port.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'ns') {
        const l = m.l, c = l.length / 4, span = Math.min(0.05, m.span || 0.016) * sampleRate;
        for (let i = 0; i < c; i++) this.q.push([this.clock + (i + Math.random() * 0.5) * span / c, l[i * 4], l[i * 4 + 1], l[i * 4 + 2], l[i * 4 + 3]]);
      } else if (m.type === 'p') Object.assign(this.P, m.p);
    };
  }
  note(f, vel, pan, tone) {
    let v = this.v.find((x) => x.dead);
    if (!v) { let q = Infinity; for (const x of this.v) if (x.lvl * x.g < q) { q = x.lvl * x.g; v = x; } } // the quietest gives way
    const sr = sampleRate, P = this.P, k = P.voice | 0, br = (0.3 + 0.7 * P.bright) * tone, ring = P.decay;
    Object.assign(v, { dead: false, k, t: 0, pan, f, lvl: 1, g: GAIN[k] * (0.2 + 0.8 * vel) });
    const sinPartials = (ratios, amps, taus, att) => {
      v.np = 0;
      for (let i = 0; i < ratios.length; i++) {
        const fi = f * ratios[i]; if (fi > sr * 0.42 || amps[i] < 0.004) continue;
        const n = v.np++, w = TAU * fi / sr;
        v.c[n] = Math.cos(w); v.s[n] = Math.sin(w); v.x[n] = 1; v.y[n] = 0; v.e[n] = 1; v.pa[n] = amps[i];
        v.kd[n] = Math.exp(-1 / (taus[i] * sr));
      }
      v.att = Math.max(1, att * sr); v.ld = v.kd[0];
    };
    const lowLong = Math.pow(300 / Math.max(60, f), 0.3); // low notes ring longer
    if (k === 0) { // synth
      v.p1 = 0; v.p2 = 0; v.pm = 0; v.e1 = 1; v.ie = 1;
      v.kd1 = Math.exp(-1 / ((0.22 + ring * 1.3) * lowLong * sr)); v.ki = Math.exp(-1 / (0.06 * sr));
      v.I = (0.2 + 1.6 * br) * (0.5 + 0.5 * vel); v.att = 0.006 * sr; v.ld = v.kd1;
    } else if (k === 1) { // harp: fill one period of the string with soft noise, then let it circulate
      const lc = 0.5 - 0.32 * br; // loop filter: more averaging is darker (and adds lc samples of delay)
      const D = sr / f - lc, L = Math.min(KSN - 2, Math.ceil(D) + 2), kl = 0.05 + 0.5 * br * (0.4 + 0.6 * vel);
      let lp = 0, m = 0, ss = 0; const b = v.buf;
      for (let i = 0; i < L; i++) { lp += (Math.random() * 2 - 1 - lp) * kl; b[i] = lp; m += lp; }
      m /= L; for (let i = 0; i < L; i++) { b[i] -= m; ss += b[i] * b[i]; }
      const nrm = 1 / Math.sqrt(ss / L + 1e-9); for (let i = 0; i < L; i++) b[i] *= nrm;
      for (let i = L; i < KSN; i++) b[i] = 0;
      const tau = (0.5 + 2.6 * ring) * lowLong;
      v.D = D; v.lc = lc; v.w = L; v.rho = Math.exp(-1 / (tau * f)); v.ld = Math.exp(-1 / (tau * sr)); v.att = 0.0025 * sr; v.life = tau * 7 * sr;
    } else if (k === 2) { // wood
      const hi = 0.15 + 0.85 * br;
      sinPartials([1, 3.93, 9.24], [1, 0.32 * hi, 0.12 * hi * hi], [(0.18 + 0.7 * ring) * lowLong, 0.07, 0.025], 0.0015);
    } else if (k === 3) { // felt piano
      const fall = 1.5 - 1.1 * br, base = (0.5 + 2.4 * ring) * lowLong, B = 0.0003, r = [], a = [], t = [];
      for (let n = 1; n <= 6; n++) { r.push(n * Math.sqrt(1 + B * n * n)); a.push(Math.pow(n, -1.1) * Math.exp(-(n - 1) * fall)); t.push(base / Math.pow(n, 0.8)); }
      sinPartials(r, a, t, 0.007);
    } else if (k === 6) { // grain
      v.f = f * 2; v.ph = 0; v.e1 = 1; v.ec = 1; v.hp = 0; v.nz = 0;
      v.kd1 = Math.exp(-1 / ((0.005 + 0.014 * ring) * sr)); v.kc = Math.exp(-1 / (0.0007 * sr));
      v.cl = 0.1 + 0.25 * br; v.att = 0.0002 * sr; v.ld = v.kd1;
    } else if (k === 5) { // crystal drop
      v.f = f * 4; v.ph = 0; v.pt = 0; v.e1 = 1; v.et = 1;
      v.kd1 = Math.exp(-1 / ((0.12 + 0.55 * ring) * Math.pow(800 / Math.min(4000, v.f), 0.35) * sr));
      v.kt = Math.exp(-1 / (0.02 * sr)); v.ta = 0.12 + 0.35 * br; v.att = 0.0007 * sr; v.ld = v.kd1;
    } else { // breath
      v.lo = 0; v.bp = 0; v.ph = 0; v.e1 = 0; v.qq = 1 / (14 + 16 * (1 - br));
      v.F = 2 * Math.sin(Math.PI * Math.min(0.24, f / sr));
      v.att = (0.03 + 0.03 * (1 - vel)) * sr; v.kd1 = Math.exp(-1 / ((0.18 + 0.7 * ring) * sr)); v.ld = v.kd1;
    }
  }
  process(_i, outputs) {
    const L = outputs[0][0], R = outputs[0][1] || L, n = L.length, sr = sampleRate, P = this.P;
    const WL = outputs[1]?.[0], WR = outputs[1]?.[1] || WL; // the reverb send
    L.fill(0); if (R !== L) R.fill(0);
    if (this.q.length) { // grains due in this block
      const end = this.clock + n; let w = 0;
      for (const g of this.q) { if (g[0] < end) this.note(g[1], g[2], g[3], g[4]); else this.q[w++] = g; }
      this.q.length = w;
    }
    this.clock += n;
    let active = 0; for (const v of this.v) if (!v.dead) active += v.lvl;
    const norm = P.level / Math.sqrt(1 + active * 0.3);
    for (const v of this.v) {
      if (v.dead) continue;
      const pl = Math.cos((v.pan + 1) * Math.PI / 4), pr = Math.sin((v.pan + 1) * Math.PI / 4), g = v.g * norm, att = v.att;
      let t = v.t;
      if (v.k === 0) {
        const i1 = v.f / sr, i2 = v.f * 1.0042 / sr, kd = v.kd1, ki = v.ki, I = v.I;
        let p1 = v.p1, p2 = v.p2, pm = v.pm, e = v.e1, ie = v.ie;
        for (let j = 0; j < n; j++) {
          p1 += i1; if (p1 >= 1) p1 -= 1; p2 += i2; if (p2 >= 1) p2 -= 1; pm += i1; if (pm >= 1) pm -= 1;
          e *= kd; ie *= ki; t++;
          const a = t < att ? t / att : 1, m = Math.sin(TAU * pm) * I * (0.05 + 0.95 * ie);
          const s1 = Math.sin(TAU * p1 + m) * e * a * g, s2 = Math.sin(TAU * p2 + m * 0.6) * e * a * g * 0.55;
          L[j] += s1 * pl + s2 * pr; R[j] += s1 * pr + s2 * pl;
        }
        Object.assign(v, { p1, p2, pm, e1: e, ie }); v.lvl = e; if (e < 1e-4) v.dead = true;
      } else if (v.k === 1) {
        const b = v.buf, D = v.D, lc = v.lc, rho = v.rho; let w = v.w;
        for (let j = 0; j < n; j++) {
          let rp = w - D; const i0 = Math.floor(rp), fr = rp - i0;
          const a0 = b[i0 & KSM], a1 = b[(i0 + 1) & KSM], am = b[(i0 - 1) & KSM];
          const ya = a0 + (a1 - a0) * fr, yb = am + (a0 - am) * fr; // at D and at D + 1
          const y = rho * ((1 - lc) * ya + lc * yb);
          b[w & KSM] = y; w++; t++;
          const o = y * (t < att ? t / att : 1) * g; L[j] += o * pl; R[j] += o * pr;
        }
        v.w = w; v.lvl *= Math.pow(v.ld, n);
        if (t > v.life || v.lvl < 1e-3) v.dead = true;
      } else if (v.k === 6) {
        const f0 = v.f, kd = v.kd1, kc = v.kc, cl = v.cl, sl = SEND[6] * pl, sr2 = SEND[6] * pr; let ph = v.ph, e = v.e1, ec = v.ec, hp = v.hp;
        for (let j = 0; j < n; j++) {
          const ch = Math.exp(-t / (0.002 * sr)); // drops into pitch as it dies
          ph += f0 * (1 + 0.25 * ch) / sr; if (ph >= 1) ph -= 1;
          e *= kd; ec *= kc; t++;
          const wn = Math.random() * 2 - 1; hp += (wn - hp) * 0.5; // the click: noise with its lows taken out
          const o = (Math.sin(TAU * ph) * e * (t < att ? t / att : 1) + (wn - hp) * ec * cl) * g;
          L[j] += o * pl; R[j] += o * pr;
          if (WL) { WL[j] += o * sl; WR[j] += o * sr2; }
        }
        Object.assign(v, { ph, e1: e, ec, hp }); v.lvl = e; if (e < 1e-4 && ec < 1e-4) v.dead = true;
      } else if (v.k === 5) {
        const f0 = v.f, kd = v.kd1, kt = v.kt, ta = v.ta, kg = Math.exp(-1 / (0.006 * sr)); let ph = v.ph, pt = v.pt, e = v.e1, et = v.et, gl = v.gl ?? 1;
        if (t === 0) gl = 1;
        for (let j = 0; j < n; j++) {
          gl *= kg; ph += f0 * (1 - 0.035 * gl) / sr; if (ph >= 1) ph -= 1; // slides up into tune
          pt += f0 * 2.72 / sr; if (pt >= 1) pt -= 1;
          e *= kd; et *= kt; t++;
          const a = t < att ? t / att : 1, o = (Math.sin(TAU * ph) * e + Math.sin(TAU * pt) * et * ta) * a * g;
          L[j] += o * pl; R[j] += o * pr;
        }
        Object.assign(v, { ph, pt, e1: e, et, gl }); v.lvl = e; if (e < 1e-4) v.dead = true;
      } else if (v.k === 4) {
        const F = v.F, qq = v.qq, kd = v.kd1, inc = v.f / sr; let lo = v.lo, bp = v.bp, ph = v.ph, e = v.e1;
        for (let j = 0; j < n; j++) {
          const wn = Math.random() * 2 - 1;
          lo += F * bp; const hp = wn - lo - qq * bp; bp += F * hp;
          ph += inc; if (ph >= 1) ph -= 1;
          t++; if (t < att) e = t / att; else e *= kd;
          const o = (bp * qq * 3.2 + Math.sin(TAU * ph) * 0.3) * e * g; L[j] += o * pl; R[j] += o * pr;
        }
        Object.assign(v, { lo, bp, ph, e1: e }); v.lvl = e; if (t > att && e < 1e-4) v.dead = true;
      } else { // wood, felt: decaying partials (rotating phasors)
        let top = 0;
        for (let i = 0; i < v.np; i++) {
          let x = v.x[i], y = v.y[i], e = v.e[i], tt = t; const c = v.c[i], s = v.s[i], kd = v.kd[i], a = v.pa[i] * g;
          for (let j = 0; j < n; j++) {
            const nx = x * c - y * s; y = x * s + y * c; x = nx; e *= kd;
            const o = y * e * (tt < att ? tt / att : 1) * a; tt++; L[j] += o * pl; R[j] += o * pr;
          }
          const m = 1 / Math.hypot(x, y); v.x[i] = x * m; v.y[i] = y * m; v.e[i] = e; if (e > top) top = e;
        }
        t += n; v.lvl = v.e[0]; if (top < 1e-4 || !v.np) v.dead = true;
      }
      v.t = t;
    }
    // ping-pong echo on the beat
    const DM = this.DL - 1, wet = P.echo * 0.55, fb = 0.3 + P.echo * 0.25, kT = 1 - Math.exp(-1 / (0.2 * sr));
    for (let j = 0; j < n; j++) {
      this.dT += (P.delayT * sr - this.dT) * kT;
      let rp = this.dw - this.dT; if (rp < 0) rp += this.DL;
      const i0 = rp | 0, fr = rp - i0, i1 = (i0 + 1) & DM;
      const yl = this.dL[i0] + (this.dL[i1] - this.dL[i0]) * fr, yr = this.dR[i0] + (this.dR[i1] - this.dR[i0]) * fr;
      this.fbL += (yl - this.fbL) * 0.35; this.fbR += (yr - this.fbR) * 0.35; // darker each time round
      const inM = (L[j] + R[j]) * 0.5;
      this.dL[this.dw] = inM + this.fbR * fb; this.dR[this.dw] = this.fbL * fb; // left feeds right feeds left
      this.dw = (this.dw + 1) & DM;
      L[j] = Math.tanh((L[j] + yl * wet) * 1.1) / 1.1; if (R !== L) R[j] = Math.tanh((R[j] + yr * wet) * 1.1) / 1.1;
    }
    return true;
  }
}
registerProcessor('world', World);
