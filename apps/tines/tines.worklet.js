// Tines: a warm, worn electric piano.
// Each note is a struck tine: a sine carrier frequency-modulated by its own pitch (the "bark" that
// fades as the note rings), a brief high "tink" from the tine, and an asymmetric pickup that growls
// when played hard. Lifting the key drops the damper. Then the whole instrument goes through the
// things that make it lo-fi: a suitcase tremolo (stereo), a tape path (wow, flutter, a little drift
// and saturation, the top rolled off) and vinyl dust (crackle and hiss).
// Notes can be scheduled ahead with `at` (audio time), so progressions land on the beat.
const TAU = Math.PI * 2;
const MAXV = 28;

class Tines extends AudioWorkletProcessor {
  constructor() {
    super();
    this.v = Array.from({ length: MAXV }, () => ({ id: null, on: false, f: 0, vel: 0, t: 0, rel: -1, pc: 0, pm: 0, pt: 0, amp: 0, pan: 0, age: 0, dead: true }));
    this.queue = []; // { at, m }
    this.P = { tone: 0.5, decay: 0.55, bark: 0.4, trem: 0.25, wow: 0.35, dust: 0.3, level: 0.8 };
    this.dustOn = 1; this.dg = 1;
    // tape: a short modulated delay
    this.TL = 4096; this.tL = new Float32Array(this.TL); this.tR = new Float32Array(this.TL); this.tw = 0;
    this.wph = 0; this.fph = 0; this.walk = 0; this.walkT = 0;
    this.lp = [0, 0]; this.lp2 = [0, 0]; this.hp = [0, 0]; this.dc = [0, 0]; this.trph = 0;
    this.crk = 0; this.crkA = 0; this.crkLp = 0; this.hiss = [0, 0];
    this.port.onmessage = (e) => {
      const m = e.data;
      if (m.at != null && m.at > currentTime) { this.queue.push({ at: m.at, m }); return; }
      this.msg(m);
    };
  }
  msg(m) {
    if (m.type === 'on') this.noteOn(m);
    else if (m.type === 'off') { for (const v of this.v) if (v.id === m.id && v.on) { v.on = false; v.rel = 0; } }
    else if (m.type === 'allOff') { for (const v of this.v) if (v.on) { v.on = false; v.rel = 0; } this.queue.length = 0; }
    else if (m.type === 'clearQueue') this.queue.length = 0;
    else if (m.type === 'params') Object.assign(this.P, m.p);
    else if (m.type === 'dust') this.dustOn = m.on ? 1 : 0;
  }
  noteOn(m) {
    let v = this.v.find((x) => x.id === m.id);
    if (!v) v = this.v.find((x) => x.dead) || this.v.reduce((a, b) => ((!a.on && b.on) || (a.on === b.on && a.age > b.age) ? a : b));
    const f = m.f;
    Object.assign(v, { id: m.id, on: true, dead: false, f, vel: m.vel ?? 0.75, t: 0, rel: -1, age: 0, pan: m.pan ?? 0, pm: 0, pt: 0 });
    // keep the carrier phase on a retrigger (a re-struck tine doesn't jump), reset otherwise
    if (v.amp < 1e-3) v.pc = 0;
  }
  process(_i, outputs) {
    const L = outputs[0][0], R = outputs[0][1] || L, n = L.length, sr = sampleRate, P = this.P;
    // scheduled notes due in this block
    if (this.queue.length) {
      const end = currentTime + n / sr;
      const due = this.queue.filter((q) => q.at < end);
      if (due.length) { this.queue = this.queue.filter((q) => q.at >= end); due.sort((a, b) => a.at - b.at); for (const q of due) this.msg(q.m); }
    }
    L.fill(0); if (R !== L) R.fill(0);
    let active = 0; for (const v of this.v) if (!v.dead) active += Math.min(1, v.amp * 2);
    const norm = P.level * 0.5 / Math.sqrt(1 + active * 0.35);
    const toneHz = 1800 * Math.pow(2, P.tone * 3.2); // the tape's top end: 1.8 … 16 kHz
    for (const v of this.v) {
      if (v.dead) continue;
      v.age += n;
      const f = v.f, vel = v.vel;
      // decay: long for low notes, shorter up high; the damper is quick but not a click
      const D = (1.2 + P.decay * 7) * Math.pow(220 / f, 0.45);
      const kLong = Math.exp(-1 / (D * sr)), kFast = Math.exp(-1 / (0.35 * sr)), kRel = Math.exp(-1 / (0.09 * sr));
      const kIdx = Math.exp(-1 / ((0.12 + 0.5 * P.tone) * sr)), kTink = Math.exp(-1 / (0.018 * sr));
      const ic = f / sr, im = f / sr, it = Math.min(7000, f * 7.1) / sr;
      const I0 = (0.6 + 2.4 * vel) * (0.5 + P.tone), bark = P.bark * (0.4 + vel);
      const pl = Math.cos((v.pan + 1) * Math.PI / 4), pr = Math.sin((v.pan + 1) * Math.PI / 4);
      let t = v.t, pc = v.pc, pm = v.pm, pt = v.pt, amp = v.amp;
      let eL = v.eL ?? 1, eF = v.eF ?? 1, eI = v.eI ?? 1, eT = v.eT ?? 1, eR = v.eR ?? 1;
      if (t === 0) { eL = 1; eF = 1; eI = 1; eT = 1; eR = 1; }
      const g = norm * vel * Math.min(1.3, Math.pow(f / 260, -0.28));
      for (let j = 0; j < n; j++) {
        const att = t < 96 ? t / 96 : 1; t++;
        eL *= kLong; eF *= kFast; eI *= kIdx; eT *= kTink; if (v.rel >= 0) eR *= kRel;
        const env = (0.55 * eL + 0.45 * eF) * eR * att;
        pm += im; if (pm >= 1) pm -= 1;
        pc += ic; if (pc >= 1) pc -= 1;
        pt += it; if (pt >= 1) pt -= 1;
        const idx = I0 * (0.12 + 0.88 * eI);
        let s = Math.sin(TAU * pc + idx * Math.sin(TAU * pm));
        s += 0.22 * vel * eT * Math.sin(TAU * pt);           // the tine's tink
        s = s + bark * 0.35 * s * s;                           // pickup asymmetry: growl when hard
        const y = s * env * g;
        L[j] += y * pl; R[j] += y * pr;
      }
      amp = (0.55 * eL + 0.45 * eF) * eR;
      Object.assign(v, { t, pc, pm, pt, amp, eL, eF, eI, eT, eR });
      if (amp < 2e-5 || (v.rel >= 0 && eR < 1e-4)) { v.dead = true; v.on = false; v.amp = 0; }
    }
    // ---- the lo-fi path ----
    const TLm = this.TL - 1, kLp = 1 - Math.exp(-TAU * toneHz / sr), kHp = 1 - Math.exp(-TAU * 70 / sr), kDc = 1 - Math.exp(-TAU * 8 / sr);
    const wowD = P.wow * 0.0026 * sr, flD = P.wow * 0.00022 * sr, base = 0.012 * sr;
    const trD = P.trem * 0.8, trInc = 4.6 / sr;
    // dust: crackles at random (more with Dust), and a quiet hiss
    const crkRate = (P.dust * P.dust * 40) / sr, hissA = P.dust * 0.006;
    const dKill = 1 - Math.exp(-1 / (0.25 * sr));
    for (let j = 0; j < n; j++) {
      // tape wow (slow, with a wandering drift) and flutter
      this.wph += 0.47 / sr; if (this.wph >= 1) this.wph -= 1;
      this.fph += 6.3 / sr; if (this.fph >= 1) this.fph -= 1;
      if (--this.walkT <= 0) { this.walkT = sr * (0.3 + Math.random()); this.walkTo = Math.random() * 2 - 1; }
      this.walk += ((this.walkTo || 0) - this.walk) * (1 / (sr * 0.8));
      const d = base + wowD * (0.7 * Math.sin(TAU * this.wph) + 0.5 * this.walk) + flD * Math.sin(TAU * this.fph);
      this.tL[this.tw] = L[j]; this.tR[this.tw] = R[j];
      let rp = this.tw - d; if (rp < 0) rp += this.TL; const i0 = rp | 0, fr = rp - i0, i1 = (i0 + 1) & TLm;
      let xl = this.tL[i0] + (this.tL[i1] - this.tL[i0]) * fr, xr = this.tR[i0] + (this.tR[i1] - this.tR[i0]) * fr;
      this.tw = (this.tw + 1) & TLm;
      // suitcase tremolo: the sound swings between the speakers
      this.trph += trInc; if (this.trph >= 1) this.trph -= 1;
      const tr = Math.sin(TAU * this.trph) * trD;
      xl *= 1 - Math.max(0, tr) * 0.9; xr *= 1 + Math.min(0, tr) * 0.9;
      // tape saturation, the pickup's DC removed, top rolled off (two poles), the lowest lows thinned
      for (let c = 0; c < 2; c++) {
        let x = c ? xr : xl;
        this.dc[c] += (x - this.dc[c]) * kDc; x -= this.dc[c];
        x = Math.tanh(x * 1.6) / 1.6;
        this.lp[c] += (x - this.lp[c]) * kLp; this.lp2[c] += (this.lp[c] - this.lp2[c]) * kLp;
        this.hp[c] += (this.lp2[c] - this.hp[c]) * kHp;
        const y = this.lp2[c] - this.hp[c];
        if (c) xr = y; else xl = y;
      }
      // vinyl dust
      this.dg += (this.dustOn - this.dg) * dKill;
      if (Math.random() < crkRate) { this.crkA = (0.04 + 0.2 * Math.random() * Math.random()) * (Math.random() < 0.5 ? -1 : 1); this.crk = 1; }
      let dust = 0;
      if (this.crk > 1e-3) { this.crk *= 0.6; dust += this.crkA * this.crk; }
      this.hiss[0] += ((Math.random() * 2 - 1) - this.hiss[0]) * 0.35;
      dust += this.hiss[0] * hissA;
      this.crkLp += (dust - this.crkLp) * 0.5;
      const dd = this.crkLp * this.dg * P.level;
      L[j] = xl + dd; R[j] = xr + dd * 0.9;
    }
    return true;
  }
}
registerProcessor('tines', Tines);
