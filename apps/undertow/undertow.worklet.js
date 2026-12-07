// Undertow: one bass voice and the step sequencer that plays it.
// Sources: band-limited saw/pulse (with a detuned second saw for a Reese), sine and sub-octave sine,
// a plucked string (Karplus-Strong) and a bowed string (saw + stick-slip bow noise). Then a 4-pole
// ladder filter with an envelope, a wooden body, a growl (a vowel filter that opens on each note and
// wobbles in time), asymmetric tube-ish drive, warmth/colour tilt and an analogue roll-off.
// Messages: { type: 'p', ...params } · { type: 'pat', steps, len, queued } · { type: 'tempo', bpm, swing }
//           { type: 'play', on } · { type: 'live', m, on, vel }
const TAU = Math.PI * 2;
const blep = (t, dt) => { if (t < dt) { t /= dt; return t + t - t * t - 1; } if (t > 1 - dt) { t = (t - 1) / dt; return t * t + t + t + 1; } return 0; };
const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);
const KS = 8192;

// Zero-delay state-variable filter (Cytomic): returns band-pass in .bp, low-pass in .lp.
class SVF {
  constructor() { this.a = 0; this.b = 0; this.g = 0.1; this.k = 1; this.a1 = 0; this.a2 = 0; this.a3 = 0; this.bp = 0; this.lp = 0; }
  set(fc, q) { const g = Math.tan(Math.PI * Math.min(fc, sampleRate * 0.45) / sampleRate), k = 1 / q; this.g = g; this.k = k; this.a1 = 1 / (1 + g * (g + k)); this.a2 = g * this.a1; this.a3 = g * this.a2; }
  run(x) { const v3 = x - this.b, v1 = this.a1 * this.a + this.a2 * v3, v2 = this.b + this.a2 * this.a + this.a3 * v3; this.a = 2 * v1 - this.a; this.b = 2 * v2 - this.b; this.bp = v1; this.lp = v2; return v1; }
}
const VOWELS = [[320, 760], [450, 880], [720, 1180], [560, 1650]]; // u → o → a → e

class Undertow extends AudioWorkletProcessor {
  constructor() {
    super();
    this.P = {
      saw: 1, pulse: 0, reese: 0, sine: 0, sub: 0, str: 0, bow: 0, pw: 0.5, pwm: 0, det: 12,
      a: 0.003, d: 0.5, s: 0.5, r: 0.1, cut: 400, env: 3, fd: 0.25, res: 0.3, kt: 0.4,
      body: 0, bodyF: 1, bright: 0.4, t60: 2, vib: 0, scoop: 0, pitchEnv: 0, pitchDec: 0.04,
      drive: 0.2, growl: 0, warm: 0.5, tex: 0.1, colour: 0, gain: 1, gate: 0.6, glide: 0, accent: 1, level: 0.8,
    };
    // voice
    this.lf = Math.log2(55); this.lft = this.lf; this.gc = 1; this.slideC = 1 - Math.exp(-1 / (0.06 * sampleRate));
    this.p1 = 0; this.p2 = 0.37; this.ps = 0; this.pn = 0; this.amp = 0; this.stage = 0; this.fenv = 0; this.vel = 0.8; this.acc = 0;
    this.noteT = 0; this.penv = 0; this.scoopE = 0; this.cents = 0; this.wander = 0; this.wv = 0; this.held = false;
    this.ks = new Float32Array(KS); this.kw = 0; this.klp = 0; this.exc = 0; this.excN = 0; this.excK = 0; this.excB = 0; this.kfbH = 0.999; this.kfbO = 0.9;
    this.l = [0, 0, 0, 0]; this.lg = 0.1; this.lres = 0;
    this.f1 = new SVF(); this.f2 = new SVF(); this.b1 = new SVF(); this.b2 = new SVF(); this.b3 = new SVF();
    this.tl = 0; this.r1 = 0; this.r2 = 0; this.dc = 0; this.dcx = 0; this.nlp = 0; this.bn = 0; this.growlPh = 0; this.slip = 0;
    // sequencer
    this.bpm = 94; this.swing = 0.1; this.playing = false; this.steps = []; this.len = 16; this.next = null;
    this.idx = -1; this.cnt = 0; this.gateCnt = 0; this.live = null; this.blocks = 0; this.lastStep = -1; this.wrapped = false;
    this.port.onmessage = (e) => this.msg(e.data);
  }
  msg(m) {
    switch (m.type) {
      case 'p': { const { type, ...rest } = m; Object.assign(this.P, rest); break; }
      case 'pat': if (m.queued && this.playing) this.next = m; else { this.steps = m.steps; this.len = m.len; } break;
      case 'tempo': this.bpm = m.bpm; this.swing = m.swing; break;
      case 'clock': { // in a Session: steps come from the shared clock (beat at context time `at`)
        const was = this.clock?.running; this.clock = m.clock;
        if (!m.clock) { this.playing = false; this.off(); break; } // back on our own clock
        this.bpm = m.clock.bpm;
        if (m.clock.running && !was) { this.g = null; this.idx = -1; if (this.next) { this.steps = this.next.steps; this.len = this.next.len; this.next = null; } }
        this.playing = m.clock.running; if (!this.playing && !this.live) this.off();
        break;
      }
      case 'play':
        this.playing = m.on; this.idx = -1; this.cnt = 0; if (this.next) { this.steps = this.next.steps; this.len = this.next.len; this.next = null; }
        if (!m.on && !this.live) this.off();
        break;
      case 'live':
        if (m.on) { const legato = this.live != null && this.held; this.live = m.m; this.on(m.m, m.vel ?? 0.85, 0, legato); }
        else if (this.live === m.m) { this.live = null; this.off(); }
        break;
    }
  }
  // ---- voice ----
  on(midi, vel, acc, legato) {
    const P = this.P, lt = Math.log2(mtof(midi));
    this.lft = lt;
    if (legato) { this.gc = this.slideC; this.held = true; return; }
    const sounding = this.amp > 0.02;
    if (P.glide > 0.001 && sounding) this.gc = 1 - Math.exp(-1 / (P.glide * sampleRate)); else { this.lf = lt; this.gc = 1; }
    this.vel = vel; this.acc = acc; this.held = true; this.stage = 1; this.fenv = 1; this.noteT = 0; this.penv = 1; this.scoopE = 1;
    this.cents = (Math.random() * 2 - 1) * (1.5 + 5 * P.tex); // every note a touch differently in tune
    if (P.str > 0) { // pluck: damp what's ringing, then excite the string with a finger-shaped burst
      const f = Math.pow(2, this.lf), N = Math.max(8, Math.min(KS - 4, Math.round(sampleRate / f)));
      for (let i = 0; i < KS; i++) this.ks[i] *= 0.25;
      this.excN = N; this.excK = 0; this.excB = 0;
    }
  }
  off() { this.held = false; if (this.stage) this.stage = 3; }
  trigger(i) {
    const s = this.steps[i], len = this.len, prev = this.steps[(i - 1 + len) % len];
    if (this.live != null) return;
    if (s && s.m != null) {
      const legato = prev && prev.m != null && prev.s && this.held;
      this.on(s.m, s.a ? 1 : 0.72, s.a ? 1 : 0, legato);
      const nx = this.steps[(i + 1) % len];
      this.gateCnt = s.s && nx && nx.m != null ? Infinity : this.stepLen(i) * this.P.gate;
    }
  }
  stepLen(i) { const base = 60 / this.bpm / 4 * sampleRate; return base * (i % 2 === 0 ? 1 + this.swing : 1 - this.swing); }

  process(_in, outputs) {
    const out = outputs[0], L = out[0], R = out[1] || out[0], n = L.length, P = this.P, sr = sampleRate;
    // per-block coefficients
    const decayK = (t) => Math.exp(-1 / (Math.max(0.001, t) * sr));
    const kA = 1 / Math.max(1, P.a * sr), kD = 1 - decayK(P.d * (this.acc ? 0.8 : 1)), kR = 1 - decayK(P.r), kF = decayK(P.fd * (this.acc ? 0.7 : 1));
    const kP = decayK(P.pitchDec), kS = decayK(0.09);
    const tone = Math.pow(2, P.colour * 1.3), warm = P.warm;
    // body resonances (wood): three peaks
    const bf = P.bodyF; this.b1.set(98 * bf, 2.5); this.b2.set(240 * bf, 3.5); this.b3.set(690 * bf, 4);
    // growl: a vowel filter that opens with each note and wobbles in eighth notes
    const gr = P.growl;
    let gm = 0;
    if (gr > 0.001) {
      this.growlPh = (this.growlPh + n * this.bpm / 60 * 2 / sr) % 1;
      const wob = 0.5 - 0.5 * Math.cos(TAU * this.growlPh);
      gm = Math.min(2.999, 3 * Math.min(1, 0.15 + 0.55 * this.fenv * gr + 0.6 * gr * wob));
      const i = Math.floor(gm), t = gm - i, v0 = VOWELS[i], v1 = VOWELS[i + 1];
      this.f1.set(v0[0] + (v1[0] - v0[0]) * t, 5 + 4 * gr); this.f2.set(v0[1] + (v1[1] - v0[1]) * t, 7 + 5 * gr);
    }
    const drive = P.drive * (1 + 0.35 * this.acc), dk = 1 + 30 * drive * drive, bias = 0.25 * drive, tb = Math.tanh(bias), dcomp = 1 / Math.sqrt(1 + dk * 0.55);
    const lowC = 1 - Math.exp(-TAU * 200 / sr), roll = 1 - Math.exp(-TAU * (7000 + 5000 * (P.colour + 1) / 2) / sr), dcC = 1 - Math.exp(-TAU * 25 / sr);
    const vibOn = P.vib > 0, kfbOff = Math.pow(0.001, 1 / 0.07);
    const lvl = P.gain * P.level;

    for (let j = 0; j < n; j++) {
      // ---- sequencer ----
      const C = this.clock;
      if (C && C.running) { // the 16th we are on, from the shared beat (odd 16ths pushed late by swing)
        const t = (currentFrame + j) / sr;
        if (t >= C.at) {
          const q = (C.beat + (t - C.at) * C.bpm / 60) * 4, pair = Math.floor(q / 2), g = 2 * pair + (q - 2 * pair < 1 + this.swing ? 0 : 1);
          if (g !== this.g) {
            this.g = g; let i = ((g % this.len) + this.len) % this.len;
            if (i === 0) { if (this.next) { this.steps = this.next.steps; this.len = this.next.len; this.next = null; } this.wrapped = true; }
            this.idx = i; this.trigger(i);
          }
        }
        if (this.gateCnt > 0 && --this.gateCnt <= 0 && this.live == null) this.off();
      } else if (this.playing && !C) {
        if (--this.cnt <= 0) {
          let i = this.idx + 1;
          if (i >= this.len) { i = 0; if (this.next) { this.steps = this.next.steps; this.len = this.next.len; this.next = null; } this.wrapped = true; }
          this.idx = i; this.cnt += this.stepLen(i); this.trigger(i);
        }
        if (this.gateCnt > 0 && --this.gateCnt <= 0 && this.live == null) this.off();
      }
      // ---- pitch ----
      this.lf += (this.lft - this.lf) * this.gc;
      this.wv += ((Math.random() * 2 - 1) - this.wv) * 0.00005; this.wander += (this.wv - this.wander) * 0.0002;
      let semi = (this.cents + this.wander * 40 * (0.3 + P.tex)) / 100;
      if (P.pitchEnv) { semi += P.pitchEnv * this.penv; this.penv *= kP; }
      if (P.scoop) { semi -= P.scoop * this.scoopE; this.scoopE *= kS; }
      if (vibOn) { const ramp = Math.min(1, Math.max(0, (this.noteT - 0.3 * sr) / (0.6 * sr))); semi += P.vib * ramp * Math.sin(TAU * 5.1 * this.noteT / sr); }
      this.noteT++;
      const f = Math.pow(2, this.lf + semi / 12), w = f / sr;
      if ((j & 7) === 0 && P.str) { this.kfbH = Math.pow(0.001, 1 / (f * P.t60)); this.kfbO = Math.pow(kfbOff, 1 / f); }

      // ---- sources ----
      let x = 0;
      const nz = Math.random() * 2 - 1;
      this.p1 += w; if (this.p1 >= 1) this.p1 -= 1;
      if (P.saw || P.bow) { const s = 2 * this.p1 - 1 - blep(this.p1, w); x += P.saw * s; if (P.bow) { // bowed: saw plus stick-slip noise bursts
        this.slip += ((this.p1 < 0.18 ? 1 : 0.15) - this.slip) * 0.3; this.bn += (nz - this.bn) * 0.35;
        x += P.bow * (0.62 * s + this.bn * this.slip * (0.25 + 0.9 * P.tex)); } }
      if (P.pulse) { const pw = Math.min(0.92, Math.max(0.08, P.pw + P.pwm * 0.4 * Math.sin(TAU * this.growlPh * 0.5 + this.noteT / sr))); let q = this.p1 < pw ? 1 : -1; q += blep(this.p1, w); let t2 = this.p1 - pw; if (t2 < 0) t2 += 1; q -= blep(t2, w); x += P.pulse * q; }
      if (P.reese) { const w2 = w * Math.pow(2, P.det / 1200); this.p2 += w2; if (this.p2 >= 1) this.p2 -= 1; x += P.reese * (2 * this.p2 - 1 - blep(this.p2, w2)); }
      if (P.sine) { this.pn += w; if (this.pn >= 1) this.pn -= 1; x += P.sine * Math.sin(TAU * this.pn) * 1.4; }
      if (P.sub) { this.ps += w * 0.5; if (this.ps >= 1) this.ps -= 1; x += P.sub * Math.sin(TAU * this.ps) * 1.3; }
      if (P.str) { // plucked string
        const per = Math.min(KS - 4, Math.max(4, sr / f - 0.5)), rp = this.kw - per, ri = Math.floor(rp), fr = rp - ri;
        const a = this.ks[(ri + KS) & (KS - 1)], b = this.ks[(ri + 1 + KS) & (KS - 1)], y = a + (b - a) * fr;
        const damp = this.held ? P.bright : P.bright * 0.35;
        this.klp += damp * (y - this.klp);
        let e = 0;
        if (this.excK < this.excN) { // finger: a soft half-sine with some grit
          const k = this.excK++ / this.excN; this.excB += (nz - this.excB) * (0.08 + 0.5 * P.tex);
          e = this.vel * (0.9 * Math.sin(Math.PI * k) * (1 - 0.6 * k) + (0.35 + 0.6 * P.tex) * this.excB);
        }
        const fb = this.held || this.stage !== 3 ? this.kfbH : this.kfbO;
        this.ks[this.kw] = e + this.klp * fb; this.kw = (this.kw + 1) & (KS - 1);
        let sOut = y * 1.6;
        const th = 0.5; if (P.tex > 0.05 && Math.abs(sOut) > th) sOut += P.tex * 0.5 * (sOut - Math.sign(sOut) * th) * (nz * 0.5 + 0.5); // fret buzz
        x += P.str * sOut;
      }
      // texture: breath and grain under everything
      this.nlp += (nz - this.nlp) * 0.12;
      x += P.tex * 0.14 * this.nlp * (0.3 + this.fenv);

      // ---- envelopes ----
      if (this.stage === 1) { this.amp += kA; if (this.amp >= 1) { this.amp = 1; this.stage = 2; } }
      else if (this.stage === 2) this.amp += (P.s - this.amp) * kD;
      else if (this.stage === 3) { this.amp -= this.amp * kR; if (this.amp < 1e-5) { this.amp = 0; this.stage = 0; } }
      this.fenv *= kF;
      const ampG = P.str ? (this.stage === 3 ? this.amp : 1) * (this.stage ? 1 : 0) : this.amp;

      // ---- ladder filter (every 8 samples for the coefficient) ----
      if ((j & 7) === 0) {
        const fc = Math.min(16000, P.cut * Math.pow(2, P.env * this.fenv * (1 + 0.5 * this.acc * P.accent)) * Math.pow(f / 110, P.kt));
        this.lg = 1 - Math.exp(-TAU * fc / sr); this.lres = Math.min(0.97, P.res + 0.12 * this.acc * P.accent);
      }
      const l = this.l, g = this.lg;
      const u = Math.tanh(x * 0.7 - 3.9 * this.lres * l[3]);
      l[0] += g * (u - l[0]); l[1] += g * (l[0] - l[1]); l[2] += g * (l[1] - l[2]); l[3] += g * (l[2] - l[3]);
      let y = l[3] * (1.4 + 1.6 * this.lres);

      // ---- body ----
      if (P.body) y += P.body * (this.b1.run(y) * 0.9 + this.b2.run(y) * 0.7 + this.b3.run(y) * 0.45);
      // ---- growl ----
      if (gm) { const v = this.f1.run(y) * 1.8 + this.f2.run(y) * 1.1; y = y * (1 - 0.75 * gr) + v * gr * 1.6; }
      // ---- drive: asymmetric, so it adds even harmonics like a valve ----
      y = (Math.tanh(dk * y + bias) - tb) * dcomp * 1.6;
      // ---- warmth and colour: lows lifted, highs tilted, then an analogue roll-off ----
      this.tl += lowC * (y - this.tl);
      y = this.tl * (1 + 0.7 * warm) + (y - this.tl) * tone * (1 - 0.3 * warm);
      y += warm * 0.12 * y * y;
      this.r1 += roll * (y - this.r1); this.r2 += roll * (this.r1 - this.r2); y = this.r2;
      this.dc += dcC * (y - this.dc); y -= this.dc;
      y *= ampG * lvl * (0.75 + 0.25 * this.vel);
      L[j] = y; R[j] = y;
    }
    // report: the step, the level, the pitch
    if (++this.blocks % 3 === 0 || this.idx !== this.lastStep) {
      this.port.postMessage({ step: this.playing ? this.idx : -1, amp: this.amp * (this.stage ? 1 : 0), f: Math.pow(2, this.lf), t: currentTime, wrap: this.wrapped });
      this.lastStep = this.idx; this.wrapped = false;
    }
    return true;
  }
}
registerProcessor('undertow', Undertow);
