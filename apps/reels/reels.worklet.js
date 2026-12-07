// Reels: three playheads ("rings") on drum loops, all on one tempo clock.
//
// Each ring reads its own working copy of a loop. Its position runs in 16th-note steps of the loop,
// so changing the tempo repitches it (varispeed, like a sampler). On top of plain playback:
//   chaos  – at each step it may stutter, jump to another slice, reverse, go up or down an octave,
//            drop out or tape-stop, then fall back into place;
//   catch  – a finger holds a slice and repeats it (1 bar down to 1/128 note), or scrubs it like vinyl;
//   wear   – what is played is written back to the tape through a worn tape path (dull, saturated,
//            hissy, with dropouts), so the loop slowly disintegrates where it is played most;
//   drift  – the ring runs a little fast or slow, phasing against the others.
// Every jump in the read position is cross-faded over 3 ms, so glitches are clean unless asked otherwise.
// Spiral: a tempo-synced ping-pong feedback delay with saturation and a wandering filter in the loop;
// past 100% feedback it howls but cannot run away.
const TAU = Math.PI * 2, RINGS = 3;
const EVENTS = [['stutter', 30], ['jump', 20], ['reverse', 15], ['up', 10], ['down', 10], ['drop', 8], ['stop', 7]];
const EVW = EVENTS.reduce((a, e) => a + e[1], 0);
const pickEvent = () => { let r = Math.random() * EVW; for (const [t, w] of EVENTS) { if ((r -= w) < 0) return t; } return 'stutter'; };

class Reels extends AudioWorkletProcessor {
  constructor() {
    super();
    this.bufs = {}; this.bpm = 90; this.clock = 0;
    this.rings = Array.from({ length: RINGS }, (_, i) => ({
      i, id: null, on: false, speed: 1, rev: false, chaos: 0, wear: 0, drift: 0, tone: 0, level: 0.8, send: 0, pan: [0, -0.35, 0.35][i],
      L: null, R: null, len: 0, steps: 64, stepLen: 1, pos: 0, k: -1, ev: null, g: 0, gT: 1, amp: 0,
      prevP: 0, xf: 0, op: 0, oinc: 0, touch: null, sp: 0, wph: Math.random(), wl: [0, 0], drop: 0, dirty: false,
      f: { s1: [0, 0], s2: [0, 0] }, peaksAt: 0,
    }));
    this.sp = { fb: 0.5, div: 3, L: new Float32Array(sampleRate * 4), R: new Float32Array(sampleRate * 4), w: 0, d: 0, lp: [0, 0], hp: [0, 0], ph: 0 };
    this.events = []; this.blocks = 0;
    // In a Session: its clock ({bpm, beat, at, running}) sets the tempo and when the reels run.
    this.ext = null; this.alignAt = false; this.gate = 1; this.gk = 1 - Math.exp(-1 / (0.012 * sampleRate)); this.rg = new Float32Array(128);
    this.port.onmessage = (e) => this.msg(e.data);
  }
  msg(m) {
    const r = m.i != null ? this.rings[m.i] : null;
    switch (m.type) {
      case 'buffer': this.bufs[m.id] = m; break; // { id, L, R, beats, bpm, gain }
      case 'ring': {
        const loopChanged = m.id != null && m.id !== r.id;
        Object.assign(r, m);
        if (loopChanged) this.load(r);
        break;
      }
      case 'restore': if (r && r.id) this.load(r, true); break;
      case 'tempo': if (!this.ext) this.bpm = m.bpm; break;
      case 'clock': {
        const c = m.clock; if (!c) { this.ext = null; break; } // on its own again: runs freely
        const was = !!(this.ext && this.ext.running); this.ext = c; this.bpm = c.bpm;
        if (c.running && (!was || m.restart)) this.alignAt = true; // (re)starting: put every reel where the clock is
        break;
      }
      case 'spiral': if (m.fb != null) this.sp.fb = m.fb; if (m.div != null) this.sp.div = m.div; break;
      case 'align': for (const q of this.rings) { q.pos = ((this.clock * q.speed) % q.steps + q.steps) % q.steps; } break;
      case 'catch': if (r) r.touch = { mode: 'catch', s0: m.pos * r.len, div: m.div, t: 0 }; break;
      case 'scrub': if (r) { if (!r.touch || r.touch.mode !== 'scrub') { r.touch = { mode: 'scrub' }; r.sp = r.prevP; } r.touch.target = m.pos * r.len; } break;
      case 'div': if (r && r.touch && r.touch.mode === 'catch') r.touch.div = m.div; break;
      case 'let': if (r) r.touch = null; break;
    }
  }
  // Load (or restore) a ring's working copy of its loop.
  load(r, keepPos) {
    const b = this.bufs[r.id]; if (!b) { r.L = r.R = null; r.len = 0; r.amp = 0; return; }
    const len = Math.min(b.L.length, Math.round(b.beats * 60 / b.bpm * sampleRate));
    if (!r.L || r.L.length !== len) { r.L = new Float32Array(len); r.R = new Float32Array(len); }
    r.L.set(b.L.subarray(0, len)); r.R.set(b.R.subarray(0, len));
    r.len = len; r.steps = b.beats * 4; r.stepLen = len / r.steps; r.gain = b.gain; r.loopBpm = b.bpm;
    if (!keepPos) { r.pos = ((this.clock * r.speed) % r.steps + r.steps) % r.steps; r.k = -1; }
    r.peaksAt = 0;
  }
  read(r, p, ch) {
    const B = ch ? r.R : r.L, len = r.len;
    p %= len; if (p < 0) p += len;
    const i = p | 0, t = p - i, j = i + 1 >= len ? 0 : i + 1;
    return B[i] + (B[j] - B[i]) * t;
  }
  step(r) { // a new 16th: maybe start a chaos event
    r.ev = null;
    if (r.touch || Math.random() >= r.chaos) return;
    const type = pickEvent(), k = r.k, n = [2, 3, 4, 6][(Math.random() * 4) | 0];
    let src = k;
    if (type === 'jump') src = ((Math.random() * r.steps / 2) | 0) * 2 + (k & 1); // keep the off-beat feel
    r.ev = { type, src, n };
    if (type === 'drop') r.drop = 1;
    this.events.push({ ring: r.i, k, type, n });
  }
  process(_in, outputs) {
    const L = outputs[0][0], R = outputs[0][1] || L, n = L.length, sr = sampleRate;
    L.fill(0); if (R !== L) R.fill(0);
    const sp = this.sp, spIn = this.spIn || (this.spIn = [new Float32Array(128), new Float32Array(128)]);
    spIn[0].fill(0); spIn[1].fill(0);
    const dstep = this.bpm / 60 * 4 / sr; // master steps per sample
    // The Session's transport: the reels stop where they are (the spiral's echoes ring on), and start in line with its clock.
    const E = this.ext, run = !E || (E.running && currentTime >= E.at) ? 1 : 0, rg = this.rg;
    if (E && run && this.alignAt) {
      this.alignAt = false; this.clock = (E.beat + (currentTime - E.at) * E.bpm / 60) * 4;
      for (const q of this.rings) { q.pos = ((this.clock * q.speed) % q.steps + q.steps) % q.steps; q.k = -1; q.touch = null; q.ev = null; }
    }
    for (let j = 0; j < n; j++) { this.gate += (run - this.gate) * this.gk; rg[j] = this.gate; }
    const held = !run && this.gate < 1e-4;
    if (!held) this.clock += dstep * n;
    const xfLen = sr * 0.003;
    for (const r of this.rings) {
      if (!r.L || held) continue;
      const live = r.on && r.level > 0.001;
      if (!live && r.amp < 1e-4) { r.pos = (r.pos + dstep * n * r.speed * (1 + r.drift)) % r.steps; r.k = Math.floor(r.pos); r.amp = 0; continue; }
      const inc = dstep * r.speed * (1 + r.drift), rate = inc * r.stepLen; // steps and samples per output sample
      // Tone: one knob, low-pass to the left, high-pass to the right, open in the middle.
      const t = r.tone, useF = Math.abs(t) > 0.03, hp = t > 0;
      const fc = hp ? 25 * Math.pow(2, t * 9.4) : 20000 * Math.pow(2, t * 8.6);
      const gg = Math.tan(Math.PI * Math.min(0.45 * sr, fc) / sr), kq = 1.3, a1 = 1 / (1 + gg * (gg + kq)), a2 = gg * a1, a3 = gg * a2;
      const pl = Math.cos((r.pan + 1) * Math.PI / 4), pr = Math.sin((r.pan + 1) * Math.PI / 4);
      const lvl = (r.on ? r.level : 0) * r.gain * 0.55, wear = r.wear;
      const wk = 1 - Math.exp(-TAU * (7000 - 5500 * wear) / sr);
      let gT;
      for (let j = 0; j < n; j++) {
        r.amp += (lvl - r.amp) * 0.002;
        r.pos += inc; if (r.pos >= r.steps) r.pos -= r.steps;
        const k = Math.floor(r.pos);
        if (k !== r.k) { r.k = k; r.drop = 0; this.step(r); }
        const u = r.pos - k, sl = r.stepLen;
        let p, mode = 0; gT = 1;
        const T = r.touch;
        if (T && T.mode === 'catch') { // hold a slice: repeat div steps from where the finger caught it
          const Lr = Math.max(48, T.div * sl); p = T.s0 + (T.t % Lr); T.t += rate; mode = 1;
        } else if (T && T.mode === 'scrub') { // vinyl: the read position chases the finger
          let d = T.target - r.sp; d -= r.len * Math.round(d / r.len); r.sp += d * 0.0025; p = r.sp; mode = 1;
        } else if (r.ev) {
          const e = r.ev, base = e.src * sl;
          switch (e.type) {
            case 'stutter': { let q = u * e.n; q -= q | 0; p = base + q * sl / e.n; break; }
            case 'jump': p = base + u * sl; break;
            case 'reverse': p = base + (1 - u) * sl; break;
            case 'up': p = base + 2 * u * sl; break;
            case 'down': p = base + 0.5 * u * sl; break;
            case 'stop': p = base + (u - 0.5 * u * u) * sl; gT = 1 - u * u; break;
            case 'drop': p = r.pos * sl; gT = 0; break;
            default: p = r.pos * sl;
          }
        } else p = r.pos * sl;
        if (wear > 0) { r.wph += (0.3 + 0.5 * wear) / sr; if (r.wph > 1) r.wph -= 1; p += wear * 0.004 * sl * Math.sin(TAU * r.wph); } // tape wow
        if (r.rev && mode === 0) p = r.len - p;
        // Cross-fade any jump in the read position (3 ms), so slices never click.
        let d = p - r.prevP; d -= r.len * Math.round(d / r.len);
        if (Math.abs(d) > Math.abs(rate) * 4 + 2) { r.op = r.prevP; r.oinc = r.lastInc || rate; r.xf = 1; }
        r.lastInc = d; r.prevP = p;
        r.g += (gT - r.g) * 0.01;
        let xl = this.read(r, p, 0), xr = this.read(r, p, 1);
        if (r.xf > 0) {
          r.op += r.oinc; const w = r.xf; r.xf = Math.max(0, r.xf - 1 / xfLen);
          xl = xl * (1 - w) + this.read(r, r.op, 0) * w; xr = xr * (1 - w) + this.read(r, r.op, 1) * w;
        }
        // Wear: write what was just played back onto the tape, dulled, saturated and hissy.
        if (wear > 0.001) {
          const idx = ((Math.floor(p) % r.len) + r.len) % r.len, wl = r.wl;
          wl[0] += (xl - wl[0]) * wk; wl[1] += (xr - wl[1]) * wk;
          const hiss = (Math.random() - 0.5) * 0.004 * wear, dropout = Math.random() < 0.00002 * wear ? 0.2 : 1;
          const amt = wear * 0.14;
          r.L[idx] += ((Math.tanh(wl[0] * 1.4) / 1.25 + hiss) * dropout - r.L[idx]) * amt;
          r.R[idx] += ((Math.tanh(wl[1] * 1.4) / 1.25 + hiss) * dropout - r.R[idx]) * amt;
          r.dirty = true;
        }
        if (useF) {
          const f = r.f;
          for (let c = 0; c < 2; c++) {
            const x = c ? xr : xl, v3 = x - f.s2[c], v1 = a1 * f.s1[c] + a2 * v3, v2 = f.s2[c] + a2 * f.s1[c] + a3 * v3;
            f.s1[c] = 2 * v1 - f.s1[c]; f.s2[c] = 2 * v2 - f.s2[c];
            const y = hp ? x - kq * v1 - v2 : v2; if (c) xr = y; else xl = y;
          }
        }
        const gl = r.g * r.amp * rg[j];
        const ol = xl * gl * pl * 1.41, or = xr * gl * pr * 1.41;
        L[j] += ol; R[j] += or;
        if (r.send > 0) { spIn[0][j] += ol * r.send; spIn[1][j] += or * r.send; }
      }
    }
    // Spiral: tempo-synced ping-pong feedback with saturation and a slowly wandering band in the loop.
    const SL = sp.L, SR = sp.R, size = SL.length;
    const dT = Math.min(size - 4, sp.div * (60 / this.bpm / 4) * sr);
    sp.ph += n / sr / 23; if (sp.ph > 1) sp.ph -= 1;
    const lpk = 1 - Math.exp(-TAU * (1100 * Math.pow(2, 2.2 * (0.5 + 0.5 * Math.sin(TAU * sp.ph)))) / sr), hpk = 1 - Math.exp(-TAU * 140 / sr);
    const fb = sp.fb * 1.15;
    for (let j = 0; j < n; j++) {
      sp.d += (dT - sp.d) * 0.0004; // glide when the tempo or time changes (a little pitch bend, like tape)
      let rp = sp.w - sp.d; if (rp < 0) rp += size; const i0 = rp | 0, t0 = rp - i0, i1 = i0 + 1 >= size ? 0 : i0 + 1;
      const dl = SL[i0] + (SL[i1] - SL[i0]) * t0, dr = SR[i0] + (SR[i1] - SR[i0]) * t0;
      sp.lp[0] += (dr - sp.lp[0]) * lpk; sp.lp[1] += (dl - sp.lp[1]) * lpk; // cross: left feeds right (ping-pong)
      sp.hp[0] += (sp.lp[0] - sp.hp[0]) * hpk; sp.hp[1] += (sp.lp[1] - sp.hp[1]) * hpk;
      const fl = Math.tanh((sp.lp[0] - sp.hp[0]) * fb * 1.2) / 1.2, fr = Math.tanh((sp.lp[1] - sp.hp[1]) * fb * 1.2) / 1.2;
      SL[sp.w] = spIn[0][j] + fl; SR[sp.w] = spIn[1][j] + fr;
      sp.w = sp.w + 1 >= size ? 0 : sp.w + 1;
      L[j] += dl * 0.8; R[j] += dr * 0.8;
    }
    // Reports for the screen.
    if (++this.blocks % 4 === 0) {
      const rings = this.rings.map((r) => ({ p: r.len ? (((r.prevP % r.len) + r.len) % r.len) / r.len : 0, k: r.k, amp: r.amp, ev: r.ev ? r.ev.type : r.touch ? r.touch.mode : null }));
      const msg = { rings };
      if (this.events.length) { msg.events = this.events; this.events = []; }
      // Worn tape: send a fresh outline of the loop now and then.
      for (const r of this.rings) if (r.L && (r.peaksAt === 0 || (r.dirty && this.blocks - r.peaksAt > 250))) {
        const B = 360, pk = new Float32Array(B), per = r.len / B;
        for (let b = 0; b < B; b++) { let m = 0; for (let s = Math.floor(b * per), e = Math.floor((b + 1) * per); s < e; s += 4) { const v = Math.abs(r.L[s]) + Math.abs(r.R[s]); if (v > m) m = v; } pk[b] = m * 0.5; }
        (msg.peaks || (msg.peaks = [])).push({ ring: r.i, pk }); r.peaksAt = this.blocks; r.dirty = false;
      }
      this.port.postMessage(msg);
    }
    return true;
  }
}
registerProcessor('reels', Reels);
