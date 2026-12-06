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
const SINN = 4096, SIN = new Float32Array(SINN + 1);
for (let i = 0; i <= SINN; i++) SIN[i] = Math.sin((i / SINN) * TAU);
const sin1 = (ph) => { const x = ph * SINN, i = x | 0; return SIN[i] + (SIN[i + 1] - SIN[i]) * (x - i); }; // ph in [0,1)

// Sound: how each voice is built on top of the scanned wavetable. Every number glides when the sound
// changes, so switching sounds never clicks. Partials (p1–p3) are extra reads of the wavetable (pt 1)
// or pure sines (pt 0) at a frequency ratio; they can grow in slowly (pin s) or ring and die (pdec s).
const SND = {
  gain: 1, tableG: 1, spread: 2.5,         // base wavetable level; L/R detune in cents
  toneLo: 18, toneHi: 18, bloomT: 4,       // voice filter, in harmonics: opens from Lo to Hi over bloomT s; closes as it fades
  p1r: 2, p1g: 0, p1t: 1, p1in: 0, p1dec: 0,
  p2r: 3, p2g: 0, p2t: 0, p2in: 0, p2dec: 0,
  p3r: 4, p3g: 0, p3t: 0, p3in: 0, p3dec: 0,
  sub: 0,                                  // sine an octave down
  breath: 0, breathQ: 8, breathR: 1,       // pitched breath noise (band-pass at breathR × the note)
  vowel: 0, vowelRate: 0.03,               // formant filter on the mix, drifting through vowels
  trem: 0, tremRate: 0.2,                  // slow swell in level
  wow: 0, wowRate: 0.3, drift: 1,          // pitch wobble (cents), random wander
  sag: 0,                                  // cents the pitch sinks as a note fades
  fold: 0, foldLfo: 0,                     // wavefolding, with a very slow sweep
  sparkle: 0, sparkleDec: 0.5,             // high glints per second per voice, and their ring time
  swell: 0.25,                             // slow random rise and fall of each voice (0–1: up to −24 dB dips)
  follow: 0.6,                             // how much the added layers follow the loop's movement (calm = quiet)
};
// Equal loudness, roughly: the ear hears 1–4 kHz far louder than the bass, so higher sounds are turned down.
const eq = (f) => Math.max(0.35, Math.min(1.15, Math.pow(f / 250, -0.32)));

// ---------- Nature percussion ----------
// Twelve sensors sit around the loop. When the loop swings through its resting line at a sensor
// fast enough (compared with how it usually moves), that sensor may fire a hit: the loop's own
// motion decides when, where and how hard. Where on the ring it fires picks the sound (ground
// sounds at the bottom, air and water at the top) and which way the loop was moving picks between
// two. Each hit then echoes away: every repeat is quieter, darker, wider and further into the
// reverb, and the gaps either quicken (a flutter, when the loop swung outward) or stretch (inward).
const SENS = 12;
const KINDS = {
  //        target Hz, partial ratios, levels, decays (s),  pitch start, noise: level, band Hz (× f if <20), Q, decay, grains
  earth:  { f: 70, r: [1, 2.3], a: [1, 0.15], d: [0.32, 0.08], pe: 1.8, pt: 0.03, n: 0.12, nb: 220, nq: 0.7, nd: 0.02 },
  hollow: { f: 320, r: [1, 2.02, 3.1], a: [1, 0.3, 0.12], d: [0.16, 0.07, 0.04], n: 0.18, nb: 1, nq: 3, nd: 0.008 },
  wood:   { f: 620, r: [1, 2.76, 5.4], a: [1, 0.45, 0.25], d: [0.1, 0.045, 0.022], n: 0.3, nb: 2200, nq: 1, nd: 0.003 },
  pebble: { f: 2400, r: [1, 1.63], a: [0.5, 0.35], d: [0.014, 0.01], n: 0.7, nb: 4200, nq: 2, nd: 0.004, gr: [2, 0.025, 0.06] },
  seed:   { f: 3000, r: [], a: [], d: [], n: 1, nb: 3600, nq: 1.4, nd: 0.006, gr: [9, 0.004, 0.13] },
  leaf:   { f: 2000, r: [], a: [], d: [], n: 0.8, nb: 2300, nq: 0.8, nd: 0.11, na: 0.03 },
  drop:   { f: 950, r: [1, 2.3], a: [1, 0.08], d: [0.06, 0.02], pe: 0.55, pt: 0.012 },
  tick:   { f: 4800, r: [], a: [], d: [], n: 1, nb: 5200, nq: 6, nd: 0.003, gr: [4, 0.016, 0.02] },
};
// Regions from the bottom of the ring to the top: [swinging outward, swinging inward].
const REGIONS = [['earth', 'hollow'], ['wood', 'pebble'], ['seed', 'leaf'], ['drop', 'tick']];

class Perc {
  constructor(sr) {
    this.sr = sr; this.on = false; this.amount = 0.5;
    this.hits = []; this.queue = []; this.now = 0; this.next = 0;
    this.px = new Float32Array(SENS); this.ready = new Float64Array(SENS);
    this.vRef = 0; this.events = []; this.tokens = 1;
  }
  // Called once per block with the loop state; decides whether anything fires.
  sense(x, v, p, freqs, n) {
    const sr = this.sr; this.now += n;
    let m = 0; for (let i = 0; i < N; i++) m += Math.abs(v[i]); m /= N;
    this.vRef = this.vRef ? this.vRef + (m - this.vRef) * (n / sr / 20) : m; // ~20 s memory of how it usually moves
    // Echoes due now.
    for (let i = this.queue.length - 1; i >= 0; i--) { const e = this.queue[i]; if (e.at <= this.now) { this.queue.splice(i, 1); this.spawn(e, freqs); } }
    if (!this.on) { for (let i = 0; i < SENS; i++) this.px[i] = x[Math.round(i * N / SENS)]; return; }
    const a = this.amount, thr = 1 + (1 - a) * 1.6;
    // Budget: on its own the loop may only fire every so often (about one hit per 25 s at the lowest
    // setting, one every 2 s at the highest). A strong swing (a pull and release) can spend beyond it.
    this.tokens = Math.min(1 + 3 * a, this.tokens + (n / sr) * (0.04 + 0.46 * a * a));
    for (let i = 0; i < SENS; i++) {
      const idx = Math.round(i * N / SENS), xi = x[idx], vi = v[idx], was = this.px[i]; this.px[i] = xi;
      if ((xi > 0) === (was > 0) || this.now < this.ready[i] || this.now < this.next) continue;
      const sp = Math.abs(vi) / (this.vRef + 1e-6);
      if (sp < thr || Math.random() > 0.15 + 0.55 * a) continue;
      const st = Math.min(1, sp / (thr * 3));
      if (this.tokens < 1 && !(st > 0.7 && this.tokens > -2)) continue;
      this.tokens -= 1;
      this.fire(i, vi > 0, st, p, freqs);
    }
    // Now and then, even a still loop lets something fall.
    if (this.tokens >= 1 && Math.random() < a * 0.04 * n / sr) this.tokens -= 1, this.fire((Math.random() * SENS) | 0, Math.random() < 0.5, 0.1 + Math.random() * 0.2, p, freqs);
  }
  fire(i, outward, strength, p, freqs) {
    const sr = this.sr, ang = (i / SENS) * TAU;
    this.ready[i] = this.now + sr * (1 + Math.random() * 4) / (0.4 + this.amount);
    this.next = this.now + sr * 0.22;
    const s = Math.sin(ang); // +1 at the bottom of the screen
    const reg = s > 0.5 ? 0 : s > 0 ? 1 : s > -0.5 ? 2 : 3;
    const kind = REGIONS[reg][outward ? 0 : 1];
    // The loop's character shapes the echoes: more sustain → more repeats; tighter → quicker.
    const sus = Math.max(0, Math.min(1, 1 - Math.log((p.damp || 0.5) / 0.08) / Math.log(50)));
    const tight = Math.pow(60000 / (p.tension || 60000), 0.2);
    const e = {
      kind, ang, at: this.now, g: 0.15 + 0.85 * Math.pow(strength, 1.5),
      fKey: null, rep: 0, reps: Math.round(2 + 6 * sus), fb: 0.5 + 0.25 * sus,
      gap: (0.12 + 0.35 * Math.random()) * tight, ratio: outward ? 0.78 + 0.12 * Math.random() : 1.06 + 0.1 * Math.random(),
      pan: Math.cos(ang) * 0.6, drift: Math.cos(ang) >= 0 ? 1 : -1, cut: 14000, wet: 0.15, dry: 1, pitch: 1,
      dec: Math.max(0.6, Math.min(1.6, Math.pow(300 / (p.hold || 300), 0.15))),
    };
    this.spawn(e, freqs);
  }
  // Start one sounding hit for event e, and queue its next echo.
  spawn(e, freqs) {
    const K = KINDS[e.kind], sr = this.sr;
    if (e.fKey == null) { // tune to a note that is playing, moved into this sound's range
      let f = K.f;
      if (freqs.length) { f = freqs[(Math.random() * freqs.length) | 0]; while (f < K.f / 1.42) f *= 2; while (f > K.f * 1.42) f /= 2; }
      e.fKey = f;
    }
    const f = e.fKey * e.pitch * (1 + (Math.random() - 0.5) * 0.02);
    if (this.hits.length < 24) {
      const h = { t: 0, f, K, g: e.g, ph: K.r.map(() => Math.random()), env: K.a.slice(), dk: K.d.map((d) => Math.exp(-1 / (d * e.dec * sr))),
        lp: 0, lpk: 1 - Math.exp(-TAU * Math.min(16000, e.cut) / sr), b1: 0, b2: 0,
        gl: Math.cos((e.pan + 1) * Math.PI / 4), gr: Math.sin((e.pan + 1) * Math.PI / 4), dry: e.dry, wet: e.wet, grains: null, life: 0 };
      if (K.n) {
        const fb = K.nb < 20 ? f * K.nb : K.nb * (0.85 + Math.random() * 0.3) * Math.min(1.3, Math.max(0.75, e.pitch));
        const gg = Math.tan(Math.PI * Math.min(0.45 * sr, fb) / sr), k = 1 / K.nq;
        h.a1 = 1 / (1 + gg * (gg + k)); h.a2 = gg * h.a1; h.a3 = gg * h.a2; h.nk = k * Math.sqrt(K.nq);
        h.nd = Math.exp(-1 / (K.nd * e.dec * sr)); h.na = K.na ? K.na * sr : 0; h.ne = h.na ? 0 : 1;
        if (K.gr) { const [cnt, gap, spread] = K.gr; h.grains = []; let at = 0; const c = cnt + ((Math.random() * 3) | 0) - 1; for (let j = 0; j < c; j++) { h.grains.push([Math.round(at * sr), 0.4 + Math.random() * 0.6, 0]); at += gap + Math.random() * spread / c; } }
      }
      h.life = Math.round(sr * (Math.max(0.05, ...K.d, (K.nd || 0) * 6, (K.na || 0) * 2) * e.dec * 4.6 + (h.grains ? h.grains[h.grains.length - 1][0] / sr : 0)));
      this.hits.push(h);
      this.events.push({ a: e.ang, g: e.g, rep: e.rep, kind: e.kind });
    }
    if (e.rep < e.reps) {
      const nx = { ...e, rep: e.rep + 1, at: this.now + Math.round(e.gap * sr) };
      nx.gap = e.gap * e.ratio; nx.g = e.g * e.fb * (0.8 + Math.random() * 0.35); nx.cut = e.cut * 0.62; nx.wet = Math.min(1, e.wet + 0.2);
      nx.dry = e.dry * 0.7; nx.pitch = e.pitch * 0.988; nx.pan = Math.max(-1, Math.min(1, e.pan + e.drift * (0.12 + Math.random() * 0.12)));
      if (nx.g > 0.01) this.queue.push(nx);
    }
  }
  render(L, R, WL, WR, n, gain) {
    const sr = this.sr;
    for (let k = this.hits.length - 1; k >= 0; k--) {
      const h = this.hits[k], K = h.K, nm = K.r.length;
      for (let j = 0; j < n; j++) {
        const t = h.t++;
        let s = 0;
        if (nm) {
          const pe = K.pe ? 1 + (K.pe - 1) * Math.exp(-t / (K.pt * sr)) : 1;
          for (let m = 0; m < nm; m++) {
            let ph = h.ph[m] + h.f * K.r[m] * pe / sr; ph -= ph | 0; h.ph[m] = ph;
            s += sin1(ph) * h.env[m]; h.env[m] *= h.dk[m];
          }
          if (t < 48) s *= t / 48; // a 1 ms onset: no click, still crisp
        }
        if (K.n) {
          let ne;
          if (h.grains) { ne = 0; for (const gr of h.grains) { if (t === gr[0]) gr[2] = gr[1]; ne += gr[2]; gr[2] *= h.nd; } }
          else if (t < h.na) ne = t / h.na;
          else { ne = h.ne; h.ne *= h.nd; }
          const v3 = Math.random() * 2 - 1 - h.b2, v1 = h.a1 * h.b1 + h.a2 * v3, v2 = h.b2 + h.a2 * h.b1 + h.a3 * v3;
          h.b1 = 2 * v1 - h.b1; h.b2 = 2 * v2 - h.b2;
          s += v1 * h.nk * K.n * ne;
        }
        h.lp += (s - h.lp) * h.lpk;
        const y = h.lp * h.g * gain, d = y * h.dry, w = y * h.wet;
        L[j] += d * h.gl; R[j] += d * h.gr; WL[j] += w * h.gl; WR[j] += w * h.gr;
      }
      if (h.t > h.life) this.hits.splice(k, 1);
    }
  }
}

const VOWELS = [[800, 1150, 2900], [350, 2000, 2800], [270, 2140, 2950], [450, 800, 2830], [325, 700, 2700]]; // a e i o u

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
    for (const v of this.voices) Object.assign(v, { sw: 0, swT: 0, swg: 1, swN: 0, age: 0, bl: 0, sg: 0, pp: [0, 0, 0], sub: 0, b1: 0, b2: 0, tph: Math.random(), wph: Math.random(), gr: [{ on: false }, { on: false }, { on: false }] });
    this.snd = { ...SND, ...(o.sound || {}) }; this.sndT = { ...this.snd };
    this.vph = Math.random(); this.fph = Math.random(); this.fm = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    (o.voices || []).forEach((f, i) => { const v = this.voices[i]; if (v) { v.on = true; v.f = v.ft = f; v.a = 1; } });

    this.dc = [0, 0, 0, 0];
    this.blocks = 0;
    this.report = o.report !== false;
    this.reportEvery = o.reportEvery || 6;
    this.perc = new Perc(sampleRate);
    this.port.onmessage = (e) => this.onMsg(e.data);
  }

  onMsg(m) {
    switch (m.type) {
      case 'params': Object.assign(this.p, m.params); break;
      case 'sound': this.sndT = { ...SND, ...m.sound }; break;
      case 'grab': this.grabs.set(m.id, { a: m.angle, w: m.width, t: m.target, s: m.strength ?? 1 }); break;
      case 'release': this.grabs.delete(m.id); break;
      case 'voice': {
        const v = this.voices[m.i];
        if (!v) break;
        if (m.on && (!v.on || v.a < 0.02 || (m.freq && Math.abs(Math.log2(m.freq / v.ft)) > 0.04))) v.age = 0; // a new note: partials start again
        if (m.freq) { v.ft = m.freq; if (v.a < 1e-4) v.f = m.freq; }
        v.on = !!m.on;
        break;
      }
      case 'perc': if (m.on != null) this.perc.on = !!m.on; if (m.amount != null) this.perc.amount = m.amount; break;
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

    // Sound settings glide toward the chosen sound (~130 ms).
    const q = this.snd, qt = this.sndT;
    for (const k in qt) q[k] += (qt[k] - q[k]) * 0.02;
    const dtb = n / sr;
    // Shared swell: the whole texture slowly rises and falls together (each voice adds a little of its own).
    if ((this.gsN = (this.gsN ?? 0) - dtb) <= 0) { this.gsN = 5 + Math.random() * 12; this.gsT = Math.random() ** 1.3; }
    this.gs = (this.gs ?? 0) + ((this.gsT ?? 0) - (this.gs ?? 0)) * (1 - Math.exp(-dtb / 5));
    // How much the loop is moving (smoothed RMS of its shape): the added layers follow it.
    let e2 = 0; for (let i = 0; i < N; i++) e2 += cur[i] * cur[i];
    // Measured against this sound's own usual movement (a ~25 s average), since a stiff loop barely moves.
    const e = Math.sqrt(e2 / N) + 1e-4;
    this.tr = this.tr == null ? e : this.tr + (e - this.tr) * 0.01;
    this.trS = this.trS == null ? e : this.trS + (this.tr - this.trS) * (dtb / 25);
    const lay = (1 - q.follow) + q.follow * Math.max(0.15, Math.min(1.8, (this.tr / this.trS) ** 1.5));

    for (const v of this.voices) {
      const target = v.on ? 1 : 0;
      if (!v.on && v.a < 1e-5) { v.a = 0; v.bl = 0; continue; }
      const tau = v.on ? p.attack : p.release;
      const a0 = v.a;
      const a1 = target + (a0 - target) * Math.exp(-n / (sr * tau));
      v.a = a1;
      v.age += dtb;
      v.f += (v.ft - v.f) * (1 - Math.exp(-n / (sr * (p.glide || 0.12)))); // glide between pitches
      v.dr = (v.dr + (Math.random() - 0.5) * 0.02) * 0.995; // slow pitch wander
      // Bloom: the filter opens while the note is held, and closes as it fades, so tails darken naturally.
      v.bl += ((v.on ? 1 : 0) - v.bl) * (1 - Math.exp(-dtb / (v.on ? Math.max(0.05, q.bloomT) : p.release * 0.5)));
      v.sg += ((v.on ? 0 : 1) - v.sg) * (1 - Math.exp(-dtb / (p.release * 0.7))); // sag: pitch sinks as it fades
      v.tph = (v.tph + q.tremRate * dtb) % 1; v.wph = (v.wph + q.wowRate * dtb) % 1;
      const cents = v.dr * 3.46 * q.drift + q.wow * sin1(v.wph) - q.sag * v.sg;
      const fr0 = v.f * Math.pow(2, cents / 1200); v.fr0 = fr0;
      const base = (fr0 / sr) * N;
      const sp = q.spread * 0.000578; // cents → ratio
      const incL = base * (1 - sp), incR = base * (1 + sp);
      const fc = Math.min(16000, fr0 * (q.toneLo + (q.toneHi - q.toneLo) * v.bl));
      const lpk = 1 - Math.exp((-TAU * fc) / sr);
      // Swell: every few seconds each voice picks a new level and drifts to it, so the texture breathes.
      if ((v.swN -= dtb) <= 0) { v.swN = 3 + Math.random() * 9; v.swT = Math.random() ** 1.5; }
      v.sw += (v.swT - v.sw) * (1 - Math.exp(-dtb / 3.5));
      const swg = Math.pow(10, -q.swell * 30 * (0.65 * this.gs + 0.35 * v.sw) / 20);
      const trem = (1 - q.trem * (0.5 + 0.5 * sin1(v.tph))) * swg * eq(fr0); v.swg = swg;
      // Partials: block-rate envelopes (grow in, or ring and die).
      const pg = [0, 0, 0], pinc = [0, 0, 0], ptab = [0, 0, 0];
      for (let k = 0; k < 3; k++) {
        const g = q['p' + (k + 1) + 'g']; if (g < 1e-3) continue;
        const pin = q['p' + (k + 1) + 'in'], pdec = q['p' + (k + 1) + 'dec'];
        let e = g; if (pin > 0.01) e *= 1 - Math.exp(-v.age / pin); if (pdec > 0.01) e *= Math.exp(-v.age / pdec);
        const r = q['p' + (k + 1) + 'r'];
        if (fr0 * r > 15000) continue;
        pg[k] = e * lay * eq(fr0 * r) / eq(fr0); pinc[k] = fr0 * r / sr; ptab[k] = q['p' + (k + 1) + 't'];
      }
      const subInc = fr0 * 0.5 / sr, subG = q.sub * lay;
      // Breath: noise through a band-pass at the note (TPT state-variable filter).
      const bG = q.breath * lay * eq(fr0 * q.breathR) / eq(fr0);
      let ba1 = 0, ba2 = 0, ba3 = 0, bk = 1;
      if (bG > 1e-3) {
        const gg = Math.tan(Math.PI * Math.min(0.45 * sr, fr0 * q.breathR) / sr); bk = 1 / Math.max(0.5, q.breathQ);
        ba1 = 1 / (1 + gg * (gg + bk)); ba2 = gg * ba1; ba3 = gg * ba2;
      }
      const bNorm = bk * Math.sqrt(Math.max(0.5, q.breathQ)) * 0.9;
      const fa = q.fold * (1 + q.foldLfo * sin1(this.fph)), fk = (1 + 4 * fa) * Math.PI / 2, doFold = fa > 0.01;
      // Sparkle: now and then a short high glint at a harmonic, panned somewhere in the field.
      if (q.sparkle > 1e-3 && v.on && Math.random() < q.sparkle * dtb) {
        const g = v.gr.find((x) => !x.on);
        const R = [2, 3, 4, 5, 6, 8][(Math.random() * 6) | 0];
        if (g && fr0 * R < 12000) Object.assign(g, { on: true, ph: 0, inc: fr0 * R / sr, t: 0, dec: q.sparkleDec * (0.6 + Math.random() * 0.8), pan: Math.random(), amp: 0.5 / Math.sqrt(R) * eq(fr0 * R) / eq(fr0) * lay });
      }
      let phL = v.phL, phR = v.phR, lpL = v.lpL, lpR = v.lpR, pp = v.pp, sub = v.sub, b1 = v.b1, b2 = v.b2;
      const tg = q.tableG;
      for (let j = 0; j < n; j++) {
        const fr = j / n;
        const amp = (a0 + (a1 - a0) * fr) * norm * trem;
        phL += incL; if (phL >= N) phL -= N;
        phR += incR; if (phR >= N) phR -= N;
        let sl = read(prev, cur, phL, fr) * tg, sr2 = read(prev, cur, phR, fr) * tg;
        for (let k = 0; k < 3; k++) {
          if (pg[k] === 0) continue;
          let ph = pp[k] + pinc[k]; if (ph >= 1) ph -= 1; pp[k] = ph;
          const x = (ptab[k] > 0.5 ? read(prev, cur, ph * N, fr) * 2.2 : sin1(ph) * 0.35) * pg[k];
          if (k === 1) { sl += x * 0.7; sr2 += x * 1.3; } else if (k === 2) { sl += x * 1.3; sr2 += x * 0.7; } else { sl += x; sr2 += x; }
        }
        if (subG > 1e-3) { sub += subInc; if (sub >= 1) sub -= 1; const x = sin1(sub) * 0.35 * subG; sl += x; sr2 += x; }
        if (bG > 1e-3) {
          const v3 = Math.random() * 2 - 1 - b2, v1 = ba1 * b1 + ba2 * v3, v2 = b2 + ba2 * b1 + ba3 * v3;
          b1 = 2 * v1 - b1; b2 = 2 * v2 - b2;
          const x = v1 * bNorm * bG; sl += x; sr2 += x;
        }
        if (doFold) { sl = Math.sin(sl * fk) / fk * 1.4; sr2 = Math.sin(sr2 * fk) / fk * 1.4; }
        lpL += (sl - lpL) * lpk;
        lpR += (sr2 - lpR) * lpk;
        L[j] += lpL * amp * q.gain;
        R[j] += lpR * amp * q.gain;
      }
      v.phL = phL; v.phR = phR; v.lpL = lpL; v.lpR = lpR; v.sub = sub; v.b1 = b1; v.b2 = b2;
      for (const g of v.gr) {
        if (!g.on) continue;
        const gl = Math.cos(g.pan * Math.PI / 2), gr = Math.sin(g.pan * Math.PI / 2), A = g.amp * norm * q.gain * Math.min(1, v.a * 3) * v.swg * eq(v.fr0);
        for (let j = 0; j < n; j++) {
          g.ph += g.inc; if (g.ph >= 1) g.ph -= 1; g.t += 1 / sr;
          const e = (1 - Math.exp(-g.t / 0.006)) * Math.exp(-g.t / g.dec), x = sin1(g.ph) * e * A;
          L[j] += x * gl; R[j] += x * gr;
        }
        if (g.t > g.dec * 7) g.on = false;
      }
    }
    this.fph = (this.fph + dtb / 50) % 1; // fold sweep: ~50 s

    // Vowel: three formant band-passes on the mix, wandering slowly through a-e-i-o-u.
    if (q.vowel > 1e-3) {
      this.vph = (this.vph + q.vowelRate * dtb) % 1;
      const pos = (0.5 + 0.5 * sin1(this.vph)) * 3.999, vi = pos | 0, vt = pos - vi;
      const fm = this.fm, QS = [5, 8, 10], GS = [1, 0.6, 0.35], co = [];
      for (let k = 0; k < 3; k++) {
        const f = VOWELS[vi][k] + (VOWELS[vi + 1][k] - VOWELS[vi][k]) * vt;
        const gg = Math.tan(Math.PI * f / sr), kk = 1 / QS[k], a1 = 1 / (1 + gg * (gg + kk));
        co.push([a1, gg * a1, gg * gg * a1, kk * GS[k] * 2.2]);
      }
      const w = q.vowel;
      for (let j = 0; j < n; j++) {
        for (let c = 0; c < 2; c++) {
          const ch = c === 0 ? L : R; if (c === 1 && R === L) break;
          const x = ch[j]; let y = 0;
          for (let k = 0; k < 3; k++) {
            const o = c * 6 + k * 2, cc = co[k];
            const v3 = x - fm[o + 1], v1 = cc[0] * fm[o] + cc[1] * v3, v2 = fm[o + 1] + cc[1] * fm[o] + cc[2] * v3;
            fm[o] = 2 * v1 - fm[o]; fm[o + 1] = 2 * v2 - fm[o + 1];
            y += v1 * cc[3];
          }
          ch[j] = x * (1 - w) + y * w;
        }
      }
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

    // Nature percussion: the loop decides when; dry hits go out with the drone, the distance send to the reverb.
    const W = outputs[1], WL = W && W[0], WR = W && (W[1] || W[0]);
    if (WL) { WL.fill(0); if (WR !== WL) WR.fill(0); }
    const pc = this.perc;
    const freqs = []; for (const v of this.voices) if (v.on) freqs.push(v.ft);
    pc.sense(this.x, this.v, p, freqs, n);
    if (pc.hits.length) pc.render(L, R, WL || new Float32Array(n), WR || new Float32Array(n), n, 0.35 * (p.level ?? 0.8));
    if (pc.events.length && this.report) { this.port.postMessage({ type: 'hits', hits: pc.events }); pc.events = []; } else pc.events.length = 0;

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
