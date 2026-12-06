import { createContext, addWorklet, createMaster, makeReverbIR, keepAwake, autoSuspend, haptic, registerOffline } from '../../packages/core-audio/engine.js';
import { NOTE_NAMES, SCALES, scaleNotes } from '../../packages/core-audio/scales.js';
import { Gestures } from '../../packages/gesture/gesture.js';

{
  const N = 128, MAXV = 8, DOTS = 10, TAU = Math.PI * 2;
  const $ = (s) => document.querySelector(s);
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  // ---------- settings ----------
  const SLIDERS = [
    { id: 'tension', label: 'Tension', min: 8000, max: 250000, log: true, def: 60000 },
    { id: 'hold', label: 'Hold', min: 20, max: 2000, log: true, def: 300 },
    { id: 'sustain', label: 'Sustain', min: 0, max: 1, def: 0.55 },
    { id: 'wind', label: 'Wind', min: 0, max: 1, def: 0.5 },
    { id: 'bright', label: 'Brightness', min: 0, max: 1, def: 0.7 },
    { id: 'space', label: 'Space', min: 0, max: 1, def: 0.45 },
    { id: 'volume', label: 'Volume', min: 0, max: 1, def: 0.8 },
    { id: 'tiltAmt', label: 'Tilt amount', min: 0, max: 1, def: 0.5 },
  ];
  const DEF = { key: 2, scale: 'Pentatonic major', oct: 2, tilt: true, fxProg: 'lpf' };
  for (const s of SLIDERS) DEF[s.id] = s.def;
  let S = { ...DEF };
  try { Object.assign(S, JSON.parse(localStorage.getItem('drift.v0') || '{}')); } catch {}
  const save = () => { try { localStorage.setItem('drift.v0', JSON.stringify(S)); } catch {} };

  // ---------- settings UI ----------
  const toPos = (s, v) => s.log ? 1000 * Math.log(v / s.min) / Math.log(s.max / s.min) : 1000 * (v - s.min) / (s.max - s.min);
  const fromPos = (s, p) => s.log ? s.min * Math.pow(s.max / s.min, p / 1000) : s.min + (s.max - s.min) * p / 1000;
  const fmt = (s, v) => s.log ? (v >= 1000 ? Math.round(v / 1000) + 'k' : Math.round(v)) : Math.round(v * 100);
  $('#sliders').innerHTML = SLIDERS.map((s) =>
    `<div class="row"><label for="s-${s.id}">${s.label}</label><input id="s-${s.id}" type="range" min="0" max="1000" step="1"><output id="o-${s.id}"></output></div>`).join('');
  for (const s of SLIDERS) {
    const el = $('#s-' + s.id);
    el.value = toPos(s, S[s.id]);
    $('#o-' + s.id).textContent = fmt(s, S[s.id]);
    el.addEventListener('input', () => { S[s.id] = fromPos(s, +el.value); $('#o-' + s.id).textContent = fmt(s, S[s.id]); apply(); save(); });
  }
  const setSlider = (id, v) => { const s = SLIDERS.find((x) => x.id === id); S[id] = v; $('#s-' + id).value = toPos(s, v); $('#o-' + id).textContent = fmt(s, v); };
  $('#key').innerHTML = NOTE_NAMES.map((n, i) => `<option value="${i}">${n}</option>`).join('');
  $('#scale').innerHTML = Object.keys(SCALES).map((n) => `<option>${n}</option>`).join('');
  $('#key').value = S.key; $('#scale').value = S.scale; $('#oct').value = S.oct; $('#tilt').checked = S.tilt;
  for (const id of ['key', 'scale', 'oct']) $('#' + id).addEventListener('change', (e) => { S[id] = id === 'scale' ? e.target.value : +e.target.value; retune(); save(); });
  $('#tilt').addEventListener('change', (e) => { S.tilt = e.target.checked; if (S.tilt) { askMotion(); recentre(); } apply(); save(); });

  // ---------- kill switch ----------
  function setMute(on) {
    if (!master) return;
    master.mute(on);
    const b = $('#mute');
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', String(on));
    b.textContent = on ? 'Muted' : 'Mute';
    haptic(on ? 20 : 8);
  }
  $('#mute').addEventListener('pointerdown', (e) => { e.preventDefault(); setMute(!master?.muted); });
  $('#mute').addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setMute(!master?.muted); } });
  addEventListener('keydown', (e) => { if (e.key === 'm' || e.key === 'M' || e.key === 'Escape') setMute(e.key === 'Escape' ? true : !master?.muted); });
  $('#tune').addEventListener('click', () => $('#sheet').classList.toggle('open'));
  $('#close').addEventListener('click', () => $('#sheet').classList.remove('open'));
  $('#calm').addEventListener('click', () => node?.port.postMessage({ type: 'reset' }));

  // ---------- FX pad ----------
  // Effects in the style of a touch-pad effects unit: X and Y drive two settings of one effect.
  const FX = [
    ['lpf', 'Low-pass', 'Cutoff', 'Resonance'], ['hpf', 'High-pass', 'Cutoff', 'Resonance'],
    ['delay', 'Delay', 'Time', 'Feedback'], ['loop', 'Loop', 'Length', 'Speed'],
    ['pitch', 'Pitch', 'Shift (semitones)', 'Feedback'], ['flanger', 'Flanger', 'Rate', 'Depth'],
    ['crush', 'Lo-fi', 'Sample rate', 'Bits'], ['ring', 'Ring mod', 'Pitch', 'Mix'],
  ];
  if (!FX.some((f) => f[0] === S.fxProg)) S.fxProg = 'lpf';
  let fx = null, fxEng = 0, fxHold = false, padPtr = null, padXY = null;
  const padTrail = [];
  $('#progs').innerHTML = FX.map(([id, name]) => `<button type="button" data-p="${id}" aria-pressed="false">${name}</button>`).join('');
  function setProg(id) {
    S.fxProg = id; save();
    const f = FX.find((q) => q[0] === id);
    document.querySelectorAll('#progs button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.p === id)));
    $('#axX').textContent = `→ ${f[2]}`; $('#axY').textContent = `↑ ${f[3]}`;
    fx?.port.postMessage({ prog: id });
  }
  $('#progs').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) { setProg(b.dataset.p); haptic(6); } });
  setProg(S.fxProg);
  function setFxOpen(on) {
    $('#fx').classList.toggle('open', on);
    $('#fxBtn').setAttribute('aria-pressed', String(on));
    if (!on) { setHold(false); padUp(); }
    if (on) sizePad();
  }
  $('#fxBtn').addEventListener('click', () => setFxOpen(!$('#fx').classList.contains('open')));
  function setHold(on) {
    fxHold = on; $('#hold').setAttribute('aria-pressed', String(on));
    fx?.port.postMessage({ hold: on });
  }
  $('#hold').addEventListener('click', () => { setHold(!fxHold); haptic(8); });
  $('#hold').addEventListener('pointerdown', (e) => e.stopPropagation());
  const pad = $('#pad'), pcv = $('#padCv'), pg = pcv.getContext('2d');
  function sizePad() {
    const r = pad.getBoundingClientRect(), d = Math.min(2, devicePixelRatio || 1);
    pcv.width = Math.round(r.width * d); pcv.height = Math.round(r.height * d); pg.setTransform(d, 0, 0, d, 0, 0);
  }
  addEventListener('resize', sizePad);
  function padPoint(e) {
    const r = pad.getBoundingClientRect();
    const x = clamp((e.clientX - r.left) / r.width, 0, 1), y = clamp(1 - (e.clientY - r.top) / r.height, 0, 1);
    padXY = { x, y }; padTrail.push({ x, y, t: performance.now() });
    fx?.port.postMessage({ x, y });
  }
  pad.addEventListener('pointerdown', (e) => {
    if (padPtr != null || e.target.id === 'hold') return;
    padPtr = e.pointerId; try { pad.setPointerCapture(e.pointerId); } catch {}
    padPoint(e); fx?.port.postMessage({ touch: true }); pad.classList.add('live'); haptic(6);
  });
  pad.addEventListener('pointermove', (e) => { if (e.pointerId === padPtr) padPoint(e); });
  function padUp(e) {
    if (e && e.pointerId !== padPtr) return;
    padPtr = null; pad.classList.remove('live'); fx?.port.postMessage({ touch: false });
  }
  pad.addEventListener('pointerup', padUp); pad.addEventListener('pointercancel', padUp);
  function drawPad() {
    if (!$('#fx').classList.contains('open')) return;
    const w = pcv.width / Math.min(2, devicePixelRatio || 1), h = pcv.height / Math.min(2, devicePixelRatio || 1), now = performance.now();
    pg.clearRect(0, 0, w, h);
    while (padTrail.length && now - padTrail[0].t > 600) padTrail.shift();
    for (const q of padTrail) {
      const a = 1 - (now - q.t) / 600;
      pg.fillStyle = `rgba(255,138,107,${0.35 * a})`; pg.beginPath(); pg.arc(q.x * w, (1 - q.y) * h, 4 + 10 * a, 0, TAU); pg.fill();
    }
    if (padXY) {
      const px = padXY.x * w, py = (1 - padXY.y) * h, live = padPtr != null || fxHold;
      const a = live ? 0.9 : 0.3 + 0.6 * fxEng;
      pg.strokeStyle = `rgba(255,138,107,${a * 0.5})`; pg.lineWidth = 1;
      pg.beginPath(); pg.moveTo(px, 0); pg.lineTo(px, h); pg.moveTo(0, py); pg.lineTo(w, py); pg.stroke();
      pg.fillStyle = `rgba(255,138,107,${a})`; pg.beginPath(); pg.arc(px, py, 10 + 14 * fxEng, 0, TAU); pg.fill();
    }
  }

  // ---------- audio ----------
  let ctx = null, node = null, lp = null, dry = null, wet = null, master = null;
  let shape = new Float32Array(N), amps = new Float32Array(MAXV), energy = 0;

  function params() {
    return {
      tension: S.tension, hold: S.hold, damp: 4 * Math.pow(0.02, S.sustain), wind: S.wind, level: S.volume * 0.75,
      gravity: S.tilt ? S.tiltAmt * 0.7 : 0,
    };
  }
  function apply() {
    if (!node) return;
    node.port.postMessage({ type: 'params', params: params() });
    const t = ctx.currentTime;
    lp.frequency.setTargetAtTime(250 * Math.pow(2, S.bright * 6.2), t, 0.05);
    wet.gain.setTargetAtTime(S.space * 0.9, t, 0.05);
    dry.gain.setTargetAtTime(1 - S.space * 0.45, t, 0.05);
  }

  async function begin() {
    $('#err').textContent = '';
    try {
      ctx = await createContext();
      await addWorklet(ctx, new URL('./drift.worklet.js', import.meta.url).href);
      node = new AudioWorkletNode(ctx, 'drift', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2], processorOptions: { params: params() } });
      lp = new BiquadFilterNode(ctx, { type: 'lowpass', Q: 0.5 });
      const conv = new ConvolverNode(ctx, { buffer: makeReverbIR(ctx, 6, 2.2) });
      dry = new GainNode(ctx); wet = new GainNode(ctx);
      master = await createMaster(ctx, { ceilingDb: -1 });
      await addWorklet(ctx, new URL('../../packages/core-audio/fxpad.worklet.js', import.meta.url).href);
      fx = new AudioWorkletNode(ctx, 'fxpad', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2] });
      fx.port.onmessage = (e) => { fxEng = e.data.eng; };
      fx.port.postMessage({ prog: S.fxProg, hold: false });
      const sum = new GainNode(ctx);
      node.connect(lp); lp.connect(dry); lp.connect(conv); conv.connect(wet);
      dry.connect(sum); wet.connect(sum); sum.connect(fx); fx.connect(master.input);
      node.port.onmessage = (e) => { const m = e.data; if (m.type === 'state') { shape = m.x; amps = Float32Array.from(m.amps); energy = m.energy; } };
      apply();
      autoSuspend(ctx);
      keepAwake();
      if (S.tilt) askMotion();
      // Start with a gentle chord: root, fifth, octave.
      const notes = currentNotes();
      for (const target of [0, 7, 12]) {
        let best = -1, bd = 0.6;
        notes.forEach((n, i) => { const d = Math.abs(n.semis - target); if (d < bd) { bd = d; best = i; } });
        if (best >= 0 && !dots[best].on) toggleDot(best, true);
      }
      $('#mute').disabled = false;
      $('#intro').remove();
      haptic(12);
    } catch (err) {
      console.error(err);
      $('#err').textContent = 'Audio could not start: ' + (err?.message || err);
    }
  }
  $('#begin').addEventListener('click', begin);

  // ---------- notes / voices ----------
  const dots = Array.from({ length: DOTS }, () => ({ on: false, voice: -1, since: 0 }));
  const owner = new Array(MAXV).fill(-1);
  const currentNotes = () => scaleNotes(S.key, S.oct, S.scale, DOTS);

  function toggleDot(i, quiet) {
    const d = dots[i], notes = currentNotes();
    if (d.on) {
      node?.port.postMessage({ type: 'voice', i: d.voice, on: false });
      owner[d.voice] = -1; d.on = false; d.voice = -1;
    } else {
      // Prefer a silent voice; otherwise steal the oldest sounding note.
      let v = -1;
      for (let k = 0; k < MAXV; k++) if (owner[k] < 0 && (v < 0 || amps[k] < amps[v])) v = k;
      if (v < 0) {
        let oldest = -1;
        dots.forEach((o, j) => { if (o.on && (oldest < 0 || o.since < dots[oldest].since)) oldest = j; });
        v = dots[oldest].voice; dots[oldest].on = false; dots[oldest].voice = -1;
      }
      owner[v] = i; d.on = true; d.voice = v; d.since = performance.now();
      node?.port.postMessage({ type: 'voice', i: v, on: true, freq: notes[i].freq });
    }
    if (!quiet) haptic(10);
  }
  function retune() {
    const notes = currentNotes();
    dots.forEach((d, i) => { if (d.on) node?.port.postMessage({ type: 'voice', i: d.voice, on: true, freq: notes[i].freq }); });
  }

  // ---------- tilt ----------
  let motionAsked = false;
  function askMotion() {
    if (motionAsked) return;
    motionAsked = true;
    const D = window.DeviceOrientationEvent;
    if (D && typeof D.requestPermission === 'function') D.requestPermission().catch(() => {});
  }
  // Gravity straight from the accelerometer (devicemotion): faster and less
  // smoothed than the fused orientation angles. Measured relative to how the
  // phone was held when tilt was switched on, so any comfortable angle is "level".
  const IOS = /iP(hone|ad|od)/.test(navigator.userAgent);
  let neutral = null, tiltX = 0, tiltY = 0, lastTilt = 0, lastMotion = 0;
  function recentre() { neutral = null; }
  window.addEventListener('devicemotion', (e) => {
    const a = e.accelerationIncludingGravity;
    if (!S.tilt || !node || !a || a.x == null) return;
    const sgn = IOS ? -1 : 1;
    // Screen-space gravity: +x right, +y down (screen), in g units.
    const gx = (-sgn * a.x) / 9.81, gy = (sgn * a.y) / 9.81;
    if (!neutral) neutral = { x: gx, y: gy };
    const now = performance.now();
    const dt = lastMotion ? Math.min(0.1, (now - lastMotion) / 1000) : 0.016;
    lastMotion = now;
    const k = 1 - Math.exp(-dt / 0.03); // 30 ms smoothing: removes jitter, keeps it quick
    tiltX += (clamp((gx - neutral.x) * 1.6, -1, 1) - tiltX) * k;
    tiltY += (clamp((gy - neutral.y) * 1.6, -1, 1) - tiltY) * k;
    if (now - lastTilt < 15) return;
    lastTilt = now;
    node.port.postMessage({ type: 'params', params: { gx: tiltX, gy: tiltY } });
  });

  // ---------- geometry ----------
  const cv = $('#stage'), g = cv.getContext('2d');
  let W = 0, H = 0, DPR = 1, cx = 0, cy = 0, R = 0, stripH = 96;
  function layout() {
    DPR = Math.min(2, window.devicePixelRatio || 1);
    W = innerWidth; H = innerHeight;
    cv.width = Math.round(W * DPR); cv.height = Math.round(H * DPR);
    g.setTransform(DPR, 0, 0, DPR, 0, 0);
    stripH = 96;
    const top = 60, avail = H - stripH - top;
    cx = W / 2; cy = top + avail / 2;
    R = 0.32 * Math.min(W, avail);
    g.fillStyle = '#0b2a2c'; g.fillRect(0, 0, W, H);
  }
  addEventListener('resize', layout);
  layout();
  const dotPos = (i) => ({ x: (W / DOTS) * (i + 0.5), y: H - stripH / 2 - 8 });

  // ---------- touch ----------
  const gest = new Gestures(cv, {
    onDown(p) {
      if (!node) return;
      if (p.y > H - stripH) {
        let best = 0, bd = Infinity;
        for (let i = 0; i < DOTS; i++) { const d = Math.abs(dotPos(i).x - p.x); if (d < bd) { bd = d; best = i; } }
        p.data.kind = 'note';
        toggleDot(best);
        return;
      }
      p.data.kind = 'grab';
      sendGrab(p);
      haptic(5);
      startPinch();
    },
    onMove(p) {
      if (p.data.kind !== 'grab') return;
      sendGrab(p);
      const pr = gest.pair();
      if (pr && pinch && pr.a.data.kind === 'grab' && pr.b.data.kind === 'grab') {
        const t = clamp(pinch.t0 * Math.pow(pr.dist / pinch.d0, 2), 8000, 250000);
        setSlider('tension', t); apply();
      }
    },
    onUp(p) {
      if (p.data.kind !== 'grab') return;
      node?.port.postMessage({ type: 'release', id: p.id });
      if (Math.abs(p.data.target || 0) > 0.35) haptic(14);
      if (gest.pointers.size < 2) { if (pinch) save(); pinch = null; }
    },
  });
  let pinch = null;
  function startPinch() {
    const pr = gest.pair();
    if (pr) pinch = { d0: Math.max(30, pr.dist), t0: S.tension };
  }
  function sendGrab(p) {
    const dx = p.x - cx, dy = p.y - cy;
    let angle = Math.atan2(dy, dx); if (angle < 0) angle += TAU;
    const target = clamp((Math.hypot(dx, dy) - R) / R, -0.9, 1.8);
    const perMass = (TAU * R) / N;
    const width = p.size ? clamp((0.5 * p.size) / perMass, 1.2, 14) : (p.type === 'mouse' ? 2.5 : 3.5);
    const strength = p.type === 'pen' && p.pressure > 0 ? clamp(p.pressure * 1.6, 0.2, 1.5) : 1;
    p.data.target = target; p.data.angle = angle; p.data.width = width;
    node.port.postMessage({ type: 'grab', id: p.id, angle, width, target, strength });
  }

  // ---------- drawing ----------
  const bone = [238, 243, 238], coral = [255, 138, 107];
  const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));
  function frame(ts) {
    g.globalCompositeOperation = 'source-over';
    g.fillStyle = 'rgba(11,42,44,0.24)';
    g.fillRect(0, 0, W, H);

    // Ring points (idle breathing before audio starts).
    const pts = new Array(N);
    for (let i = 0; i < N; i++) {
      const th = (i / N) * TAU;
      const x = node ? shape[i] : 0.03 * Math.sin(3 * th + ts / 900) * Math.sin(ts / 1300);
      const r = R * (1 + x);
      pts[i] = [cx + Math.cos(th) * r, cy + Math.sin(th) * r];
    }
    const glow = clamp(Math.sqrt(energy) * 3, 0, 1);
    const col = mix(bone, coral, glow * 0.55);
    g.globalCompositeOperation = 'lighter';
    for (const [w, a] of [[16, 0.05], [7, 0.12], [2.2, 0.9]]) {
      g.beginPath();
      const m0 = mid(pts[N - 1], pts[0]);
      g.moveTo(m0[0], m0[1]);
      for (let i = 0; i < N; i++) { const p = pts[i], q = pts[(i + 1) % N], m = mid(p, q); g.quadraticCurveTo(p[0], p[1], m[0], m[1]); }
      g.closePath();
      g.lineWidth = w; g.strokeStyle = `rgba(${col},${a})`; g.stroke();
    }

    // Fingers.
    for (const p of gest.pointers.values()) {
      if (p.data.kind !== 'grab') continue;
      const a = p.data.angle || 0;
      const rx = cx + Math.cos(a) * R, ry = cy + Math.sin(a) * R;
      g.strokeStyle = 'rgba(255,138,107,0.35)'; g.lineWidth = 1.2;
      g.beginPath(); g.moveTo(rx, ry); g.lineTo(p.x, p.y); g.stroke();
      g.beginPath(); g.arc(p.x, p.y, Math.max(12, (p.size || 24) / 2), 0, TAU);
      g.strokeStyle = 'rgba(255,138,107,0.8)'; g.lineWidth = 2; g.stroke();
    }

    // Note row.
    g.globalCompositeOperation = 'source-over';
    g.fillStyle = '#0b2a2c'; g.fillRect(0, H - stripH, W, stripH);
    g.strokeStyle = 'rgba(238,243,238,0.10)'; g.lineWidth = 1;
    g.beginPath(); g.moveTo(0, H - stripH + 0.5); g.lineTo(W, H - stripH + 0.5); g.stroke();
    const notes = currentNotes();
    g.font = '13px "Instrument Sans", system-ui, sans-serif'; g.textAlign = 'center';
    for (let i = 0; i < DOTS; i++) {
      const { x, y } = dotPos(i), d = dots[i];
      const amp = d.voice >= 0 ? amps[d.voice] || 0 : 0;
      g.beginPath(); g.arc(x, y, 8 + amp * 7, 0, TAU);
      if (d.on || amp > 0.01) { g.fillStyle = `rgba(255,138,107,${0.25 + 0.75 * Math.max(amp, d.on ? 0.15 : 0)})`; g.fill(); }
      g.strokeStyle = d.on ? 'rgba(255,138,107,0.9)' : 'rgba(238,243,238,0.35)'; g.lineWidth = 1.5; g.stroke();
      g.fillStyle = d.on ? '#eef3ee' : '#9fbcb8';
      g.fillText(notes[i].label, x, y + 30);
    }
    drawMeter();
    drawPad();
    requestAnimationFrame(frame);
  }
  // Output meter under the top bar: level, the −1 dBFS ceiling, and limiter gain reduction.
  let meterPeak = 0;
  function drawMeter() {
    if (!master) return;
    const { peak = 0, gr = 1 } = master.meter;
    meterPeak = Math.max(peak, meterPeak * 0.92);
    const db = (v) => 20 * Math.log10(Math.max(v, 1e-5));
    const pos = (d) => clamp((d + 48) / 48, 0, 1); // −48…0 dBFS
    const x = 14, y = 62, w = 120, h = 4;
    g.fillStyle = 'rgba(238,243,238,0.12)'; g.fillRect(x, y, w, h);
    g.fillStyle = master.muted ? 'rgba(238,243,238,0.25)' : '#eef3ee';
    g.fillRect(x, y, w * pos(db(meterPeak)), h);
    g.fillStyle = '#ff8a6b'; g.fillRect(x + w * pos(-1) - 1, y - 2, 2, h + 4);
    const red = -db(gr); // dB of gain reduction
    if (red > 0.1) { g.fillStyle = 'rgba(255,138,107,0.9)'; g.fillRect(x + w, y + 6, -Math.min(w, red * 10), 3); }
  }
  const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  requestAnimationFrame(frame);

  registerOffline('../../sw.js');
}
