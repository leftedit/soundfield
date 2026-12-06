// FX pad: a touch-pad effects unit. One program at a time; the finger's X and Y (0..1)
// drive two of its settings. The effect engages while touched (or held) and fades out
// on release; echoes and loops are allowed to ring on naturally.
//
// Programs:
//   lpf     low-pass sweep        X closes (open at the left)  Y resonance
//   hpf     high-pass sweep       X cutoff           Y resonance
//   delay   ping-pong echo        X time             Y feedback
//   loop    freeze and stutter    X loop length      Y speed (pitch)
//   pitch   pitch shifter         X shift ±12 st     Y feedback (cascades)
//   flanger jet flanger           X sweep rate       Y depth and feedback
//   crush   decimator             X lower rate       Y fewer bits  (clean at bottom-left)
//   ring    ring modulator        X carrier pitch    Y mix

const TAU = Math.PI * 2;
const MAXD = 2.5; // seconds of delay / loop memory
// With a tempo (beat > 0), Delay and Loop lengths snap to these fractions of a beat (same lists in fxpad.js).
const DELAY_DIVS = [1 / 16, 1 / 8, 3 / 16, 1 / 4, 1 / 3, 3 / 8, 1 / 2, 2 / 3, 3 / 4, 1];
const LOOP_DIVS = [1 / 32, 1 / 16, 1 / 8, 1 / 4, 1 / 2, 1];
const pick = (divs, x) => divs[Math.min(divs.length - 1, Math.floor(x * divs.length))];

class FxPad extends AudioWorkletProcessor {
  constructor() {
    super();
    const sr = sampleRate, n = Math.ceil(MAXD * sr);
    this.bufL = new Float32Array(n); this.bufR = new Float32Array(n); this.size = n; this.w = 0;
    this.hL = new Float32Array(n); this.hR = new Float32Array(n); // always-on recent history, for Loop
    this.LIVE = 8192; this.liveL = new Float32Array(this.LIVE); this.liveR = new Float32Array(this.LIVE); this.lw = 0; // last ~170 ms of input, never frozen
    this.prog = 'lpf'; this.tx = 0.5; this.ty = 0.5; this.x = 0.5; this.y = 0.5;
    this.touch = false; this.hold = false; this.eng = 0;
    this.sm = 1 - Math.exp(-1 / (0.02 * sr));  // X/Y smoothing (~20 ms)
    this.em = 1 - Math.exp(-1 / (0.012 * sr)); // engage fade (~12 ms)
    this.f = [{ ic1: 0, ic2: 0 }, { ic1: 0, ic2: 0 }];
    this.dA = 0.3 * sr; this.dB = 0; this.xg = -1; this.dlp = [0, 0]; // delay taps; xg = cross-fade progress (-1 idle)
    this.fbr = 1; // feedback ramps in after a switch, so the first echoes arrive gently
    // Verb: a send from the effect into a reverb, so a struck effect rings out instead of stopping dead.
    // A 4-line feedback delay network (Householder mix) with two input diffusers and damping.
    this.verb = false; this.vg = 0; this.rvLive = 0; this.rvHp = 0; this.rvHa = 1 - Math.exp(-TAU * 220 / sr);
    const L = [1931, 2269, 2647, 3001].map((d) => Math.round(d * sr / 48000)), T60 = 4.2;
    this.rv = L.map((len) => ({ b: new Float32Array(len), i: 0, len, g: Math.pow(10, -3 * len / (sr * T60)), lp: 0 }));
    this.ap = [Math.round(142 * sr / 48000), Math.round(379 * sr / 48000), Math.round(107 * sr / 48000)].map((len) => ({ b: new Float32Array(len), i: 0, len }));
    this.sg = 1; this.nextProg = null; // switching effects fades out, swaps, fades back in
    this.frozen = false; this.cap = 0; this.lph = 0;
    // Loop players: normally one; a second overlaps briefly while the loop length changes.
    this.lv = [{ on: false, len: 0, p: 0, g: 0, dg: 0 }, { on: false, len: 0, p: 0, g: 0, dg: 0 }];
    this.pph = 0;
    this.lfo = 0;
    this.sh = [0, 0]; this.shc = 0;
    this.rph = 0;
    this.blocks = 0;
    this.beat = 0; // seconds per beat when synced to a tempo
    this.wet = 1;  // how far the effect is in while engaged (the elastic return fades it out)
    this.port.onmessage = (e) => this.onMsg(e.data);
  }

  onMsg(m) {
    if (m.prog && m.prog !== (this.nextProg || this.prog)) this.nextProg = m.prog === this.prog ? null : m.prog;
    if (m.x != null) this.tx = m.x;
    if (m.y != null) this.ty = m.y;
    if (m.touch != null) {
      if (m.touch && !this.touch) { this.x = this.tx; this.y = this.ty; } // jump to a new touch point
      this.touch = !!m.touch;
    }
    if (m.hold != null) this.hold = !!m.hold;
    if (m.beat != null) this.beat = m.beat;
    if (m.wet != null) this.wet = Math.max(0, Math.min(1, m.wet));
    if (m.verb != null) this.verb = !!m.verb;
  }
  reset() {
    this.bufL.fill(0); this.bufR.fill(0); this.fbr = 0;
    // Pitch and Flanger read recent input from their memory: start it with the last moments of sound
    // rather than silence, so switching to them does not drop out and then pop in.
    if (this.prog === 'pitch' || this.prog === 'flanger') {
      for (let k = 1; k <= this.LIVE; k++) {
        const src = (this.lw - k + this.LIVE) % this.LIVE, dst = (this.w - k + this.size) % this.size;
        this.bufL[dst] = this.liveL[src]; this.bufR[dst] = this.liveR[src];
      }
    }
    this.f.forEach((s) => { s.ic1 = 0; s.ic2 = 0; });
    this.dlp = [0, 0]; this.xg = -1; this.frozen = false; this.eng = 0; this.pph = 0; this.lph = 0;
    this.lv.forEach((v) => { v.on = false; });
  }

  process(inputs, outputs) {
    const inp = inputs[0], out = outputs[0];
    const oL = out[0], oR = out[1] || out[0];
    const iL = inp && inp[0], iR = (inp && (inp[1] || inp[0]));
    const n = oL.length, sr = sampleRate;
    if (!iL) { oL.fill(0); if (oR !== oL) oR.fill(0); return true; }

    if (this.nextProg && this.sg <= 0) { this.prog = this.nextProg; this.nextProg = null; this.reset(); }
    const sgStep = 1 / (0.008 * sr), sgDir = this.nextProg ? -sgStep : sgStep;
    const on = this.touch || this.hold;
    const prog = this.prog, size = this.size;
    // Loop: freeze the memory on engage so the captured moment can be stuttered.
    if (prog === 'loop') {
      if (on && !this.frozen) { this.frozen = true; this.cap = this.w; this.lv[0].on = false; this.lv[1].on = false; }
      else if (!on && this.eng < 0.001) this.frozen = false;
    }
    let fc = 0, fk = 0, fa1 = 0, fa2 = 0, fa3 = 0;
    for (let j = 0; j < n; j++) {
      this.x += (this.tx - this.x) * this.sm;
      this.y += (this.ty - this.y) * this.sm;
      this.eng += ((on ? this.wet : 0) - this.eng) * this.em;
      const x = this.x, y = this.y, e = this.eng;
      if (this.fbr < 1) this.fbr = Math.min(1, this.fbr + 1 / (0.15 * sr));
      const fbr = this.fbr * this.fbr;
      const dl = iL[j], dr = iR[j];
      let wl = dl, wr = dr, insert = true; // insert effects replace the dry sound; others add to it

      if (prog === 'lpf' || prog === 'hpf') {
        if ((j & 15) === 0) {
          fc = prog === 'lpf' ? 60 * Math.pow(2, (1 - x) * 8.3) : 30 * Math.pow(2, x * 9);
          const g = Math.tan(Math.PI * Math.min(fc, sr * 0.45) / sr); fk = 1 / (0.6 + y * y * 14);
          fa1 = 1 / (1 + g * (g + fk)); fa2 = g * fa1; fa3 = g * fa2;
        }
        for (let c = 0; c < 2; c++) {
          const s = this.f[c], xin = c ? dr : dl;
          const v3 = xin - s.ic2, v1 = fa1 * s.ic1 + fa2 * v3, v2 = s.ic2 + fa2 * s.ic1 + fa3 * v3;
          s.ic1 = 2 * v1 - s.ic1; s.ic2 = 2 * v2 - s.ic2;
          const o = (prog === 'lpf' ? v2 : xin - fk * v1 - v2) * (1 / (1 + 0.7 * y * y)); // resonance adds level: take it back
          if (c) wr = o; else wl = o;
        }
      } else if (prog === 'delay') {
        insert = false;
        const target = this.beat > 0 ? Math.min(MAXD - 0.05, pick(DELAY_DIVS, x) * this.beat) * sr
          : 0.03 * Math.pow(2, x * 5.3) * sr; // 30 ms … 1.2 s
        // Small moves bend the echoes like tape (speed change capped at 25%); big jumps (a new beat
        // fraction, a tap elsewhere) cross-fade from the old echo position to the new one over 30 ms.
        if (this.xg < 0) {
          const diff = target - this.dA;
          if (Math.abs(diff) > Math.max(0.15 * this.dA, 0.02 * sr)) { this.dB = target; this.xg = 0; }
          else this.dA += Math.max(-0.25, Math.min(0.25, diff * 0.0004));
        }
        const fb = y * 0.93;
        let rl = this.read(this.bufL, this.dA), rr = this.read(this.bufR, this.dA);
        if (this.xg >= 0) {
          const a = Math.cos(this.xg * Math.PI / 2), b = Math.sin(this.xg * Math.PI / 2);
          rl = rl * a + this.read(this.bufL, this.dB) * b; rr = rr * a + this.read(this.bufR, this.dB) * b;
          this.xg += 1 / (0.03 * sr); if (this.xg >= 1) { this.dA = this.dB; this.xg = -1; }
        }
        this.dlp[0] += (rl - this.dlp[0]) * 0.35; this.dlp[1] += (rr - this.dlp[1]) * 0.35; // darken each repeat
        // ping-pong: each side feeds the other
        this.bufL[this.w] = Math.tanh(dl * e + this.dlp[1] * fb);
        this.bufR[this.w] = Math.tanh(dr * e * 0.5 + this.dlp[0] * fb);
        const comp = 1 / (1 + 0.55 * y); // long feedback piles echoes up: keep the total near the dry level
        wl = rl * comp; wr = rr * comp;
      } else if (prog === 'loop') {
        let len = this.beat > 0 ? Math.min(MAXD - 0.05, pick(LOOP_DIVS, x) * this.beat) * sr
          : 0.025 * Math.pow(2, Math.round(x * 5.3 * 24) / 24) * sr; // 25 ms … 1 s, in small steps when not in time
        len = Math.max(256, len);
        const rate = Math.pow(2, (y - 0.5) * 2); // ½× … 2×
        const lv = this.lv;
        let cur = lv[0].on && lv[0].dg >= 0 ? lv[0] : lv[1].on && lv[1].dg >= 0 ? lv[1] : null;
        if (!cur) { cur = lv[0]; cur.on = true; cur.len = len; cur.p = 0; cur.g = 1; cur.dg = 0; }
        else if (Math.abs(cur.len - len) > 2) {
          // New length: fade the old loop out and the new one in over ~10 ms, keeping the playhead's place.
          const nx = cur === lv[0] ? lv[1] : lv[0];
          if (!nx.on) {
            const d = 1 / (0.01 * sr);
            cur.dg = -d;
            nx.on = true; nx.len = len; nx.p = cur.p % len; nx.g = 0; nx.dg = d;
          }
        }
        wl = 0; wr = 0;
        for (let k = 0; k < 2; k++) {
          const v = lv[k]; if (!v.on) continue;
          // Seamless loop point: over the last few ms, blend into the audio just before the loop start,
          // so the end flows into the beginning without a click.
          const xf = Math.min(0.006 * sr, v.len * 0.25);
          let sl = this.read(this.hL, v.len - v.p, this.cap), sr2 = this.read(this.hR, v.len - v.p, this.cap);
          if (v.p > v.len - xf) {
            const q = (v.p - (v.len - xf)) / xf, a = Math.cos(q * Math.PI / 2), b = Math.sin(q * Math.PI / 2);
            const back = 2 * v.len - v.p;
            sl = sl * a + this.read(this.hL, back, this.cap) * b;
            sr2 = sr2 * a + this.read(this.hR, back, this.cap) * b;
          }
          const gg = Math.sin(v.g * Math.PI / 2); // equal-power fade between old and new lengths
          wl += sl * gg; wr += sr2 * gg;
          v.p += rate; if (v.p >= v.len) v.p -= v.len;
          v.g += v.dg;
          if (v.g >= 1) { v.g = 1; v.dg = 0; } else if (v.g <= 0) { v.g = 0; v.dg = 0; v.on = false; }
        }
      } else if (prog === 'pitch') {
        const ratio = Math.pow(2, (Math.round(x * 24) - 12) / 12); // snaps to semitones
        const win = 0.07 * sr;
        this.pph += 1 - ratio; if (this.pph >= win) this.pph -= win; if (this.pph < 0) this.pph += win;
        wl = 0; wr = 0;
        for (let k = 0; k < 2; k++) {
          let p = this.pph + k * win * 0.5; if (p >= win) p -= win;
          const wdw = Math.sin(Math.PI * p / win);
          wl += this.read(this.bufL, p + 8) * wdw * wdw;
          wr += this.read(this.bufR, p + 8) * wdw * wdw;
        }
        const fb = y * 0.75 * fbr;
        this.bufL[this.w] = dl + wl * fb; this.bufR[this.w] = dr + wr * fb;
      } else if (prog === 'flanger') {
        insert = false;
        this.lfo += (0.05 * Math.pow(2, x * 7.3)) / sr; if (this.lfo > 1) this.lfo -= 1; // 0.05 … 8 Hz
        const depth = 0.2 + y * 0.8, fb = y * 0.7 * fbr;
        const dL = (0.0006 + 0.006 * depth * (0.5 + 0.5 * Math.sin(TAU * this.lfo))) * sr;
        const dR = (0.0006 + 0.006 * depth * (0.5 + 0.5 * Math.sin(TAU * this.lfo + 1.6))) * sr;
        const rl = this.read(this.bufL, dL), rr = this.read(this.bufR, dR);
        this.bufL[this.w] = dl + rl * fb; this.bufR[this.w] = dr + rr * fb;
        const norm = 0.7 * (1 - fb * 0.6);
        wl = rl * norm - dl * 0.3 * e; wr = rr * norm - dr * 0.3 * e;
      } else if (prog === 'crush') {
        // Clean at the bottom-left, crunchier further out (like the other effects, and so Elastic returns to clean).
        const rate = 300 * Math.pow(2, (1 - x) * 6.2) / sr; // ~22 kHz at the left … 300 Hz at the right
        this.shc += rate; if (this.shc >= 1) { this.shc -= 1; this.sh[0] = dl; this.sh[1] = dr; }
        const q = Math.pow(2, 3 + (1 - y) * 9); // 12 bits at the bottom … 4 bits at the top
        wl = Math.round(this.sh[0] * q) / q; wr = Math.round(this.sh[1] * q) / q;
      } else if (prog === 'ring') {
        this.rph += (30 * Math.pow(2, x * 6.5)) / sr; if (this.rph > 1) this.rph -= 1; // 30 Hz … 2.7 kHz
        const c = Math.sin(TAU * this.rph), mix = 0.3 + 0.7 * y;
        wl = dl * (1 - mix) + dl * c * mix * 1.4; wr = dr * (1 - mix) + dr * c * mix * 1.4;
      }

      if (!this.frozen) { this.hL[this.w] = dl; this.hR[this.w] = dr; }
      this.liveL[this.lw] = dl; this.liveR[this.lw] = dr; this.lw = this.lw + 1 >= this.LIVE ? 0 : this.lw + 1;
      this.w = this.w + 1 >= size ? 0 : this.w + 1;

      let ol, or;
      if (insert) { ol = dl + (wl - dl) * e; or = dr + (wr - dr) * e; }
      else if (prog === 'flanger') { ol = dl + wl * e; or = dr + wr * e; }
      else { ol = dl + wl; or = dr + wr; } // echoes keep ringing after release
      // Effect switch: the effect's share of the sound fades to nothing and back (8 ms each way).
      this.sg += sgDir; if (this.sg > 1) this.sg = 1; else if (this.sg < 0) this.sg = 0;
      const sg = this.sg * this.sg * (3 - 2 * this.sg);
      oL[j] = dl + (ol - dl) * sg; oR[j] = dr + (or - dr) * sg;
      // Reverb send: what the effect is making right now (it fades as the effect lets go), plus any
      // echoes. The reverb's own tail is never cut: switching effects or releasing leaves it to decay.
      this.vg += ((this.verb ? 1 : 0) - this.vg) * this.em;
      if (this.vg > 1e-4 || this.rvLive > 0) {
        const send = this.vg * sg * (insert || prog === 'flanger' ? e : 1);
        const [rl2, rr2] = this.reverb((wl + wr) * 0.5 * send);
        oL[j] += rl2; oR[j] += rr2;
      }
    }
    this.rvLive = this.rvLive > 0 ? this.rvLive - n : 0;
    if (++this.blocks % 4 === 0) this.port.postMessage({ eng: this.eng });
    return true;
  }

  // Linear-interpolated read `back` samples behind the write head (or behind `from`).
  // One sample of reverb from a mono send; returns stereo [l, r] in this.rvo (no allocation).
  reverb(x) {
    if (x > 1e-6 || x < -1e-6) this.rvLive = sampleRate * 6; // keep running until the tail has died away
    this.rvHp += (x - this.rvHp) * this.rvHa; x -= this.rvHp; // keep the low end out, so kicks and bass don't turn to boom
    for (const a of this.ap) { // diffusers: smear the input into a dense wash
      const d = a.b[a.i], y = d - 0.6 * x; a.b[a.i] = x + 0.6 * y; a.i = a.i + 1 >= a.len ? 0 : a.i + 1; x = y;
    }
    const rv = this.rv;
    let m = 0;
    for (let k = 0; k < 4; k++) { const l = rv[k]; const o = l.b[l.i]; l.lp += (o - l.lp) * 0.42; m += l.lp; } // damping: highs die first
    m *= 0.5;
    for (let k = 0; k < 4; k++) { const l = rv[k]; l.b[l.i] = x + (l.lp - m) * l.g; l.i = l.i + 1 >= l.len ? 0 : l.i + 1; }
    const o = this.rvo || (this.rvo = [0, 0]);
    o[0] = (rv[0].lp + 0.7 * rv[2].lp - 0.3 * rv[1].lp) * 0.45;
    o[1] = (rv[1].lp + 0.7 * rv[3].lp - 0.3 * rv[2].lp) * 0.45;
    return o;
  }

  read(b, back, from = this.w) {
    let p = from - back; while (p < 0) p += this.size;
    if (p >= this.size) p -= this.size; // rounding can land exactly on the end
    const i = p | 0, t = p - i, i2 = i + 1 >= this.size ? 0 : i + 1;
    return b[i] + (b[i2] - b[i]) * t;
  }
}

registerProcessor('fxpad', FxPad);
