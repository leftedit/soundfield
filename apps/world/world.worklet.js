// Fractal World: a light synth that the falling sand plays, a note per grain that lands, and thunder.
//   kind 0  a soft FM pluck: a sine whose brightness (the FM index) falls away quickly, with a slightly
//           detuned twin on the other side, so each grain is a small clean blip of light
//   kind 5  thunder: a long low rumble of dark noise
// Then a ping-pong echo on the beat (a dotted eighth) and a gentle soft clip.
const TAU = Math.PI * 2;
const MAXV = 24;

class World extends AudioWorkletProcessor {
  constructor() {
    super();
    this.v = Array.from({ length: MAXV }, () => ({ dead: true }));
    this.P = { level: 0.8, bright: 0.5, decay: 0.5, echo: 0.35, delayT: 0.5 };
    this.DL = 1 << 17; this.dL = new Float32Array(this.DL); this.dR = new Float32Array(this.DL); this.dw = 0;
    this.dT = 0.5 * sampleRate; this.fbL = 0; this.fbR = 0;
    this.port.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'n') this.note(m);
      else if (m.type === 'p') Object.assign(this.P, m.p);
    };
  }
  note(m) {
    let v = this.v.find((x) => x.dead);
    if (!v) { let q = Infinity; for (const x of this.v) if (x.k === 0 && x.e < q) { q = x.e; v = x; } if (!v) return; }
    const sr = sampleRate, vel = Math.min(1, m.vel ?? 0.6);
    Object.assign(v, { dead: false, k: m.k, t: 0, pan: m.pan ?? 0, f: m.f, vel, e: 1, p1: 0, p2: 0, pm: 0 });
    if (m.k === 0) {
      v.kd = Math.exp(-1 / ((0.22 + this.P.decay * 1.3) * Math.pow(400 / Math.max(100, m.f), 0.25) * sr));
      v.ki = Math.exp(-1 / (0.07 * sr));
      v.I = (0.4 + 2.2 * this.P.bright) * (0.5 + 0.5 * vel); v.ie = 1;
      v.g = 0.3 * (0.25 + 0.75 * vel);
    } else {
      v.len = (5 + 3 * Math.random()) * sr; v.g = 0.6 * vel; v.n1 = 0; v.n2 = 0; v.rum = [Math.random(), Math.random(), Math.random()];
    }
  }
  process(_i, outputs) {
    const L = outputs[0][0], R = outputs[0][1] || L, n = L.length, sr = sampleRate, P = this.P;
    L.fill(0); if (R !== L) R.fill(0);
    let active = 0; for (const v of this.v) if (!v.dead && v.k === 0) active += v.e;
    const norm = P.level / Math.sqrt(1 + active * 0.3);
    for (const v of this.v) {
      if (v.dead) continue;
      if (v.k === 5) { // thunder: a crack, then rolling swells of dark noise
        let n1 = v.n1, n2 = v.n2, t = v.t; const g = v.g * P.level;
        for (let j = 0; j < n; j++) {
          const u = t / v.len; t++;
          const kc = 1 - Math.exp(-TAU * (55 + 800 * Math.exp(-u * 9)) / sr);
          n1 += (Math.random() * 2 - 1 - n1) * kc; n2 += (n1 - n2) * kc;
          const roll = 0.35 + 0.65 * Math.abs(Math.sin(TAU * (u * (2 + v.rum[0] * 3) + v.rum[1])));
          const env = (u < 0.004 ? u / 0.004 : Math.exp(-(u - 0.004) * 4.5)) * roll;
          const y = n2 * env * g * 2.2; L[j] += y * (0.8 + 0.2 * v.rum[2]); R[j] += y * (1 - 0.2 * v.rum[2]);
        }
        v.n1 = n1; v.n2 = n2; v.t = t;
        if (t >= v.len) v.dead = true;
        continue;
      }
      const pl = Math.cos((v.pan + 1) * Math.PI / 4), pr = Math.sin((v.pan + 1) * Math.PI / 4);
      const i1 = v.f / sr, i2 = v.f * 1.0042 / sr, g = v.g * norm, kd = v.kd, ki = v.ki, I = v.I;
      let p1 = v.p1, p2 = v.p2, pm = v.pm, e = v.e, ie = v.ie, t = v.t;
      for (let j = 0; j < n; j++) {
        p1 += i1; if (p1 >= 1) p1 -= 1; p2 += i2; if (p2 >= 1) p2 -= 1; pm += i1; if (pm >= 1) pm -= 1;
        e *= kd; ie *= ki; t++;
        const a = t < 160 ? t / 160 : 1, idx = I * (0.08 + 0.92 * ie), m = Math.sin(TAU * pm) * idx;
        const s1 = Math.sin(TAU * p1 + m) * e * a * g, s2 = Math.sin(TAU * p2 + m * 0.6) * e * a * g * 0.55;
        L[j] += s1 * pl + s2 * pr; R[j] += s1 * pr + s2 * pl;
      }
      Object.assign(v, { p1, p2, pm, e, ie, t });
      if (e < 1e-4) v.dead = true;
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
