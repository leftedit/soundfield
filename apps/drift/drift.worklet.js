// Drift engine: scanned synthesis (after Verplank, Mathews & Shaw, ~2000).
//
// A closed loop of N masses, each joined to its neighbours by springs and to
// its rest position by a centring spring, moves slowly (roughly 1–15 Hz).
// Fingers grab and pull regions of the loop, a "wind" of slow random forces
// keeps it breathing, and tilt can lean it. Up to MAXV voices read the loop's
// current shape as a wavetable at audio rate, so the shape *is* the timbre.

const N = 128;
const MAXV = 8;
const TAU = Math.PI * 2;
const SUBSTEPS = 4;
const WIND_MODES = 4;

class DriftProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const o = (options && options.processorOptions) || {};
    this.x = new Float32Array(N);     // displacement (fraction of radius)
    this.v = new Float32Array(N);
    this.acc = new Float32Array(N);
    this.prev = new Float32Array(N);  // wavetable at start of block
    this.cur = new Float32Array(N);   // wavetable at end of block
    this.gw = new Float32Array(N);    // grab weight per mass
    this.gt = new Float32Array(N);    // grab target per mass
    this.wf = new Float32Array(N);    // wind force per mass
    this.cosT = new Float32Array(N);
    this.sinT = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      const t = (i / N) * TAU;
      this.cosT[i] = Math.cos(t); this.sinT[i] = Math.sin(t);
      this.x[i] = (Math.random() - 0.5) * 0.02;
    }
    this.windA = new Float32Array(WIND_MODES);
    this.windP = new Float32Array(WIND_MODES);
    for (let m = 0; m < WIND_MODES; m++) { this.windA[m] = Math.random() - 0.5; this.windP[m] = Math.random() * TAU; }

    this.p = {
      tension: 60000,   // neighbour spring (higher = smoother, faster ring modes)
      hold: 300,        // centring spring (higher = snaps back to circle)
      damp: 0.6,        // velocity damping per second (lower = longer sustain)
      wind: 0.5,        // 0..1 slow random excitation
      gravity: 0, gx: 0, gy: 0,
      drive: 1.0, level: 0.8,
      attack: 1.2, release: 3.5,
    };
    Object.assign(this.p, o.params || {});

    /** @type {Map<number,{a:number,w:number,t:number,s:number}>} */
    this.grabs = new Map();
    this.voices = [];
    for (let i = 0; i < MAXV; i++) {
      this.voices.push({ on: false, f: 220, ft: 220, a: 0, phL: Math.random() * N, phR: Math.random() * N, lpL: 0, lpR: 0, dr: 0 });
    }
    (o.voices || []).forEach((f, i) => { const v = this.voices[i]; if (v) { v.on = true; v.f = v.ft = f; v.a = 1; } });

    this.dc = [0, 0, 0, 0];
    this.blocks = 0;
    this.report = o.report !== false;
    this.reportEvery = o.reportEvery || 6;
    this.port.onmessage = (e) => this.onMsg(e.data);
  }

  onMsg(m) {
    switch (m.type) {
      case 'params': Object.assign(this.p, m.params); break;
      case 'grab': this.grabs.set(m.id, { a: m.angle, w: m.width, t: m.target, s: m.strength ?? 1 }); break;
      case 'release': this.grabs.delete(m.id); break;
      case 'voice': {
        const v = this.voices[m.i];
        if (!v) break;
        if (m.freq) { v.ft = m.freq; if (v.a < 1e-4) v.f = m.freq; }
        v.on = !!m.on;
        break;
      }
      case 'reset': this.x.fill(0); this.v.fill(0); break;
    }
  }

  physics(dtBlock) {
    const p = this.p, x = this.x, v = this.v, acc = this.acc, gw = this.gw, gt = this.gt, wf = this.wf;
    const dt = dtBlock / SUBSTEPS;

    // Wind: a few low spatial modes whose amplitudes random-walk and slowly rotate.
    for (let m = 0; m < WIND_MODES; m++) {
      let a = this.windA[m] + (Math.random() - 0.5) * 0.06;
      this.windA[m] = Math.max(-1, Math.min(1, a * 0.9995));
      this.windP[m] += (Math.random() - 0.5) * 0.03 + 0.0015 * (m + 1);
    }
    const W = p.wind * 110;
    for (let i = 0; i < N; i++) {
      const th = (i / N) * TAU;
      let f = 0;
      for (let m = 0; m < WIND_MODES; m++) f += this.windA[m] * Math.sin((m + 1) * th + this.windP[m]);
      wf[i] = f * W;
    }

    // Finger grabs: Gaussian regions pulled toward a target displacement.
    gw.fill(0); gt.fill(0);
    for (const g of this.grabs.values()) {
      const c = (g.a / TAU) * N, sig = g.w, span = Math.ceil(sig * 3), c0 = Math.round(c);
      for (let k = -span; k <= span; k++) {
        const i = (((c0 + k) % N) + N) % N;
        const d = c0 + k - c;
        const wt = Math.exp(-(d * d) / (2 * sig * sig)) * g.s;
        gt[i] = (gt[i] * gw[i] + g.t * wt) / (gw[i] + wt);
        gw[i] += wt;
      }
    }

    const c = p.tension, k = p.hold, d = p.damp;
    const beta = 1.2e-4 * c; // stiffness-proportional damping: high modes die fast, kinks smooth out
    const G = p.gravity * 700, gx = p.gx, gy = p.gy;
    const KF = 20000, CF = 140; // finger spring: strong enough to out-pull the loop tension locally
    for (let s = 0; s < SUBSTEPS; s++) {
      for (let i = 0; i < N; i++) {
        const l = i === 0 ? N - 1 : i - 1, r = i === N - 1 ? 0 : i + 1;
        const xi = x[i], vi = v[i];
        let a = c * (x[l] - 2 * xi + x[r]) - k * xi - d * vi
              + beta * (v[l] - 2 * vi + v[r])
              + wf[i] + G * (gx * this.cosT[i] + gy * this.sinT[i]);
        const w = gw[i];
        if (w > 0) { const ww = w > 1.5 ? 1.5 : w; a += ww * (KF * (gt[i] - xi) - CF * vi); }
        acc[i] = a;
      }
      for (let i = 0; i < N; i++) {
        v[i] += acc[i] * dt;
        let xi = x[i] + v[i] * dt;
        if (xi > 2) { xi = 2; v[i] = 0; } else if (xi < -0.95) { xi = -0.95; v[i] = 0; }
        x[i] = xi;
      }
    }
  }

  process(_inputs, outputs) {
    const out = outputs[0];
    const L = out[0], R = out[1] || out[0];
    const n = L.length, sr = sampleRate, p = this.p;

    // Shape → wavetable (DC removed). prev/cur are cross-faded across the block.
    const tmp = this.prev; this.prev = this.cur; this.cur = tmp;
    this.physics(n / sr);
    let mean = 0;
    for (let i = 0; i < N; i++) mean += this.x[i];
    mean /= N;
    const cur = this.cur, prev = this.prev;
    for (let i = 0; i < N; i++) cur[i] = this.x[i] - mean;

    L.fill(0); if (R !== L) R.fill(0);

    let sumA = 0;
    for (const v of this.voices) sumA += v.a;
    const norm = 1 / Math.sqrt(Math.max(1, sumA));

    for (const v of this.voices) {
      const target = v.on ? 1 : 0;
      if (!v.on && v.a < 1e-5) { v.a = 0; continue; }
      const tau = v.on ? p.attack : p.release;
      const a0 = v.a;
      const a1 = target + (a0 - target) * Math.exp(-n / (sr * tau));
      v.a = a1;
      v.f += (v.ft - v.f) * (1 - Math.exp(-n / (sr * (p.glide || 0.12)))); // glide between pitches
      v.dr = (v.dr + (Math.random() - 0.5) * 0.02) * 0.995; // slow pitch wander
      const base = (v.f * (1 + v.dr * 0.002) / sr) * N;
      const incL = base * 0.99855, incR = base * 1.00145; // ±2.5 cents
      const fc = Math.min(16000, v.f * 18);
      const lpk = 1 - Math.exp((-TAU * fc) / sr);
      let phL = v.phL, phR = v.phR, lpL = v.lpL, lpR = v.lpR;
      for (let j = 0; j < n; j++) {
        const fr = j / n;
        const amp = (a0 + (a1 - a0) * fr) * norm;
        phL += incL; if (phL >= N) phL -= N;
        phR += incR; if (phR >= N) phR -= N;
        lpL += (read(prev, cur, phL, fr) - lpL) * lpk;
        lpR += (read(prev, cur, phR, fr) - lpR) * lpk;
        L[j] += lpL * amp;
        R[j] += lpR * amp;
      }
      v.phL = phL; v.phR = phR; v.lpL = lpL; v.lpR = lpR;
    }

    // DC block, then a soft knee that is perfectly clean below 0.6 and only
    // rounds off rare excursions (the master limiter does the real level control).
    const dc = this.dc, drive = p.drive, lvl = p.level;
    for (let j = 0; j < n; j++) {
      const xl = L[j] * drive;
      const ol = xl - dc[0] + 0.995 * dc[1]; dc[0] = xl; dc[1] = ol; L[j] = soft(ol) * lvl;
      if (R !== L) {
        const xr = R[j] * drive;
        const or = xr - dc[2] + 0.995 * dc[3]; dc[2] = xr; dc[3] = or; R[j] = soft(or) * lvl;
      }
    }

    if (this.report && ++this.blocks % this.reportEvery === 0) {
      let e = 0;
      for (let i = 0; i < N; i++) e += this.x[i] * this.x[i];
      this.port.postMessage({ type: 'state', x: this.x.slice(), amps: this.voices.map((v) => v.a), energy: e / N });
    }
    return true;
  }
}

// Linear below ±0.6, then a tanh curve that never exceeds ±1.
function soft(x) {
  const a = x < 0 ? -x : x;
  if (a <= 0.6) return x;
  const y = 0.6 + 0.4 * Math.tanh((a - 0.6) / 0.4);
  return x < 0 ? -y : y;
}

// Cubic Hermite read from a wavetable cross-faded between two snapshots.
function read(prev, cur, ph, fr) {
  const i = ph | 0, t = ph - i;
  const i0 = (i + N - 1) & (N - 1), i1 = i, i2 = (i + 1) & (N - 1), i3 = (i + 2) & (N - 1);
  const y0 = prev[i0] + (cur[i0] - prev[i0]) * fr;
  const y1 = prev[i1] + (cur[i1] - prev[i1]) * fr;
  const y2 = prev[i2] + (cur[i2] - prev[i2]) * fr;
  const y3 = prev[i3] + (cur[i3] - prev[i3]) * fr;
  const c1 = 0.5 * (y2 - y0);
  const c2 = y0 - 2.5 * y1 + 2 * y2 - 0.5 * y3;
  const c3 = 0.5 * (y3 - y0) + 1.5 * (y1 - y2);
  return ((c3 * t + c2) * t + c1) * t + y1;
}

registerProcessor('drift', DriftProcessor);
