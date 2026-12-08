import { createContext, addWorklet, createMaster, makeReverbIR, keepAwake, autoSuspend, registerOffline } from '../../packages/core-audio/engine.js';
import { NOTE_NAMES, SCALES, scaleNotes, midiToHz } from '../../packages/core-audio/scales.js';
import { Gestures } from '../../packages/gesture/gesture.js';
import { createFxPad } from '../../packages/core-audio/fxpad.js';
import { iconBtn, linkPanel } from '../../packages/core-audio/icons.js';
import { SOUNDS } from './sounds.js';
import { session } from '../../packages/core-audio/session.js';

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
    { id: 'perc', label: 'Percussion', min: 0, max: 1, def: 0.5 },
  ];
  const DEF = { percOn: false, sound: 'scan', key: 2, scale: 'Pentatonic major', oct: 2, tilt: true, chords: false, prog: 'Float', auto: true, every: 8 };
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
  for (const id of ['key', 'scale', 'oct']) $('#' + id).addEventListener('change', (e) => { S[id] = id === 'scale' ? e.target.value : +e.target.value; retune(); save(); if (id !== 'oct') session?.setKey(S.key, S.scale); });
  $('#tilt').addEventListener('change', (e) => { S.tilt = e.target.checked; if (S.tilt) { askMotion(); recentre(); } apply(); save(); });

  // ---------- kill switch ----------
  function setMute(on) {
    if (!master) return;
    master.mute(on);
    const b = $('#mute');
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', String(on));
    iconBtn(b, on ? 'muted' : 'sound', on ? 'Unmute' : 'Mute');
  }
  $('#mute').addEventListener('pointerdown', (e) => { e.preventDefault(); setMute(!master?.muted); });
  $('#mute').addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setMute(!master?.muted); } });
  addEventListener('keydown', (e) => { if (e.key === 'm' || e.key === 'M' || e.key === 'Escape') setMute(e.key === 'Escape' ? true : !master?.muted); });
  $('#tune').addEventListener('click', () => { $('#sounds').classList.remove('open'); $('#sheet').classList.toggle('open'); });
  $('#close').addEventListener('click', () => $('#sheet').classList.remove('open'));
  $('#calm').addEventListener('click', () => node?.port.postMessage({ type: 'reset' }));

  // ---------- top bar ----------
  iconBtn($('#mute'), 'sound', 'Mute'); iconBtn($('#soundsBtn'), 'sounds', 'Sounds'); iconBtn($('#chordsBtn'), 'chords', 'Chord progressions'); iconBtn($('#percBtn'), 'perc', 'Nature percussion'); iconBtn($('#fxBtn'), 'fx', 'Effects pad');
  $('#chordsBtn').addEventListener('click', () => setChordMode(!S.chords));
  $('#chordsBtn').setAttribute('aria-pressed', String(!!S.chords)); document.body.classList.toggle('chords', !!S.chords); iconBtn($('#tune'), 'settings', 'Settings');
  linkPanel($('#tune'), $('#sheet')); linkPanel($('#soundsBtn'), $('#sounds'));
  // Nature percussion: the loop fires hits as it swings (see the worklet), which echo away.
  function setPerc(on) { S.percOn = on; save(); $('#percBtn').setAttribute('aria-pressed', String(on)); node?.port.postMessage({ type: 'perc', on, amount: S.perc }); }
  $('#percBtn').addEventListener('click', () => setPerc(!S.percOn));
  $('#percBtn').setAttribute('aria-pressed', String(!!S.percOn));

  // ---------- sounds ----------
  const snd = () => SOUNDS.find((x) => x.id === S.sound) || SOUNDS[0];
  $('#sndList').innerHTML = SOUNDS.map((x) => `<button type="button" data-id="${x.id}" aria-pressed="false"><b>${x.name}</b><span>${x.desc}</span></button>`).join('');
  const syncSounds = () => $('#sndList').querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.id === S.sound)));
  function setSound(id) {
    S.sound = id; const x = snd();
    for (const k of ['tension', 'hold', 'sustain', 'wind', 'bright', 'space']) setSlider(k, x.phys[k]);
    syncSounds(); save(); apply();
    node?.port.postMessage({ type: 'sound', sound: x.sound });
  }
  $('#sndList').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) setSound(b.dataset.id); });
  $('#soundsBtn').addEventListener('click', () => { $('#sheet').classList.remove('open'); $('#sounds').classList.toggle('open'); });
  $('#soundsDone').addEventListener('click', () => $('#sounds').classList.remove('open'));
  syncSounds();

  // ---------- FX pad ----------
  const fxPad = createFxPad({ button: $('#fxBtn'), mount: $('#fx'), storageKey: 'drift.fx', colour: [255, 138, 107] });

  // ---------- audio ----------
  let ctx = null, node = null, lp = null, dry = null, wet = null, master = null;
  let shape = new Float32Array(N), amps = new Float32Array(MAXV), energy = 0;
  const ripples = []; // percussion hits to draw: where on the ring, how hard, which echo

  function params() {
    return {
      tension: S.tension, hold: S.hold, damp: 4 * Math.pow(0.02, S.sustain), wind: S.wind, level: S.volume * 0.75,
      gravity: S.tilt ? S.tiltAmt * 0.7 : 0, attack: snd().phys.attack, release: snd().phys.release,
    };
  }
  function apply() {
    if (!node) return;
    node.port.postMessage({ type: 'params', params: params() });
    node.port.postMessage({ type: 'perc', on: !!S.percOn, amount: S.perc });
    const t = ctx.currentTime;
    lp.frequency.setTargetAtTime(250 * Math.pow(2, S.bright * 6.2), t, 0.05);
    if (master?.reverbIn) master.space(S.space * 0.9); else wet.gain.setTargetAtTime(S.space * 0.9, t, 0.05);
    dry.gain.setTargetAtTime(1 - S.space * 0.45, t, 0.05);
  }

  async function begin() {
    $('#err').textContent = '';
    try {
      ctx = await createContext();
      await addWorklet(ctx, new URL('./drift.worklet.js', import.meta.url).href);
      node = new AudioWorkletNode(ctx, 'drift', { numberOfInputs: 0, numberOfOutputs: 2, outputChannelCount: [2, 2], processorOptions: { params: params(), sound: snd().sound } });
      lp = new BiquadFilterNode(ctx, { type: 'lowpass', Q: 0.5 });
      dry = new GainNode(ctx); wet = new GainNode(ctx);
      // A light touch: only the loudest moments are eased, so quiet passages stay quiet (ambient needs room to breathe).
      master = await createMaster(ctx, { ceilingDb: -1, glue: { threshold: -16, knee: 12, ratio: 1.6, attack: 0.05, release: 0.6 }, makeup: 1 });
      // In a Session the reverb is shared (Space sets the send to it); on its own, Drift has its own.
      const conv = master.reverbIn ? master.reverbIn : new ConvolverNode(ctx, { buffer: makeReverbIR(ctx, 6, 2.2) });
      const fx = await fxPad.attach(ctx, addWorklet);
      const sum = new GainNode(ctx);
      node.connect(lp, 0); lp.connect(dry); if (!master.reverbIn) { lp.connect(conv); conv.connect(wet); }
      node.connect(conv, 1); // percussion echoes, drifting into the distance
      dry.connect(sum); wet.connect(sum); sum.connect(fx); fx.connect(master.input);
      node.port.onmessage = (e) => { const m = e.data; if (m.type === 'state') { shape = m.x; amps = Float32Array.from(m.amps); energy = m.energy; } else if (m.type === 'hits') { const t = performance.now(); for (const h of m.hits) ripples.push({ ...h, t }); if (ripples.length > 60) ripples.splice(0, ripples.length - 60); } };
      apply();
      autoSuspend(ctx);
      keepAwake();
      if (S.tilt) askMotion();
      if (S.chords) setChordMode(true);
      // Start with a gentle chord: root, fifth, octave.
      const notes = S.chords ? [] : currentNotes();
      for (const target of [0, 7, 12]) {
        let best = -1, bd = 0.6;
        notes.forEach((n, i) => { const d = Math.abs(n.semis - target); if (d < bd) { bd = d; best = i; } });
        if (best >= 0 && !dots[best].on) toggleDot(best, true);
      }
      $('#mute').disabled = false;
      $('#intro').remove();
      if (session) {
        session.on('key', (k) => { if (k.key === S.key && k.scale === S.scale) return; S.key = k.key; if (SCALES[k.scale]) S.scale = k.scale; $('#key').value = S.key; $('#scale').value = S.scale; save(); retune(); });
        session.on('clock', () => syncAuto());
        // The Session's transport: pause or stop lets every note ring off; play brings them back.
        let tstate = null, held = null;
        session.on('transport', (t) => {
          const prev = tstate; tstate = t.state; if (prev === t.state) return; // on joining a stopped or paused Session, it holds its notes too
          if (t.state !== 'playing' && !held) {
            held = { dots: dots.map((d, i) => (d.on ? i : -1)).filter((i) => i >= 0), chords: S.chords, perc: S.percOn };
            if (S.chords) for (let k = 0; k < MAXV; k++) node.port.postMessage({ type: 'voice', i: k, on: false });
            else for (const i of held.dots) toggleDot(i, true);
            node.port.postMessage({ type: 'perc', on: false, amount: S.perc });
          } else if (t.state === 'playing' && held) {
            const h = held; held = null;
            if (h.chords && S.chords) playChord(ci, true);
            else if (!S.chords && !dots.some((d) => d.on)) for (const i of h.dots) toggleDot(i, true);
            node.port.postMessage({ type: 'perc', on: !!S.percOn, amount: S.perc });
          }
        });
      }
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
  }
  function retune() {
    if (S.chords) { if (node) playChord(ci, true); return; }
    const notes = currentNotes();
    dots.forEach((d, i) => { if (d.on) node?.port.postMessage({ type: 'voice', i: d.voice, on: true, freq: notes[i].freq }); });
  }

  // ---------- chords ----------
  // Chord mode: the note row becomes a row of chord pads for a progression in the current key.
  // Tap a pad, or slide along the row, to change chord; Auto steps through on its own.
  // Each chord is voiced to move as little as possible from the last, and the notes glide.
  const Q = {
    maj: [[0, 4, 7], ''], min: [[0, 3, 7], 'm'], maj7: [[0, 4, 7, 11], 'maj7'], m7: [[0, 3, 7, 10], 'm7'],
    add9: [[0, 4, 7, 14], 'add9'], madd9: [[0, 3, 7, 14], 'm(add9)'], maj9: [[0, 4, 7, 11, 14], 'maj9'], m9: [[0, 3, 7, 10, 14], 'm9'],
    dom7: [[0, 4, 7, 10], '7'], dom9: [[0, 4, 7, 10, 14], '9'], sus2: [[0, 2, 7], 'sus2'], sus4: [[0, 5, 7], 'sus4'], m11: [[0, 3, 7, 10, 17], 'm11'],
  };
  // [semitones above the key, quality, roman numeral]
  const PROGS = {
    'Float': [[0, 'maj9', 'I'], [5, 'maj9', 'IV']],
    'Lydian lift': [[0, 'maj7', 'I'], [2, 'add9', 'II']],
    'Pop': [[0, 'add9', 'I'], [7, 'sus4', 'V'], [9, 'm7', 'vi'], [5, 'maj7', 'IV']],
    'Melancholy': [[9, 'm9', 'vi'], [5, 'maj7', 'IV'], [0, 'add9', 'I'], [7, 'sus4', 'V']],
    'Dorian': [[0, 'm9', 'i'], [5, 'dom9', 'IV']],
    'Minor drift': [[0, 'm7', 'i'], [8, 'maj7', '♭VI'], [3, 'maj7', '♭III'], [10, 'add9', '♭VII']],
    'Andalusian': [[0, 'm11', 'i'], [10, 'maj', '♭VII'], [8, 'maj7', '♭VI'], [7, 'dom7', 'V']],
    'Suspended': [[0, 'sus2', 'I'], [5, 'sus2', 'IV'], [9, 'madd9', 'vi'], [7, 'sus4', 'V']],
    'Canon': [[0, 'add9', 'I'], [7, 'maj', 'V'], [9, 'm7', 'vi'], [4, 'min', 'iii'], [5, 'maj7', 'IV'], [0, 'maj', 'I'], [5, 'add9', 'IV'], [7, 'sus4', 'V']],
  };
  if (!PROGS[S.prog]) S.prog = 'Float';
  let ci = 0, chordAt = 0, upper = null; // current chord index, when it started, last upper voicing (midi)
  const progList = () => PROGS[S.prog];
  const chordName = (c) => NOTE_NAMES[(S.key + c[0]) % 12] + Q[c[1]][1];
  // Voicing: bass on the root, the other tones in a band above, chosen to move least from the last chord.
  function voice(c) {
    const base = 12 * (S.oct + 1) + S.key; // the key's root at the chosen octave (as in the note row)
    let bass = base + c[0]; if (c[0] > 6) bass -= 12;
    const tones = Q[c[1]][0].map((t) => (S.key + c[0] + t) % 12); // pitch classes
    const lo = base + 10, cands = [];
    for (let r = 0; r < tones.length; r++) {
      const rot = tones.slice(r).concat(tones.slice(0, r));
      for (const startOct of [0, 12]) {
        const v = [lo + ((rot[0] - lo) % 12 + 12) % 12 + startOct]; // lowest upper tone at or above lo, or an octave up
        for (let k = 1; k < rot.length; k++) { let n = v[k - 1] + ((rot[k] - v[k - 1]) % 12 + 12) % 12; if (n === v[k - 1]) n += 12; v.push(n); }
        cands.push(v);
        if (v.length >= 4) { const d2 = v.slice(); d2[d2.length - 2] -= 12; d2.sort((a, b) => a - b); if (d2[0] >= lo - 5) cands.push(d2); } // drop-2: more open
      }
    }
    const target = lo + 9;
    // Close intervals sound muddy low down: penalise seconds below about G3, and crowding the bass.
    const mud = (v) => { let m = 0; for (let k = 1; k < v.length; k++) if (v[k] - v[k - 1] <= 2 && v[k - 1] < 55) m += 8; if (v[0] - bass < 5) m += 6; return m; };
    const score = (v) => mud(v) + sc0(v);
    const sc0 = (v) => {
      if (!upper) return Math.abs(v.reduce((a, b) => a + b, 0) / v.length - target);
      let sc = 0;
      for (const n of v) sc += Math.min(...upper.map((u) => Math.abs(u - n)));
      return sc + 0.3 * Math.abs(v.reduce((a, b) => a + b, 0) / v.length - target); // stay near the middle over time
    };
    const best = cands.filter((v) => v[v.length - 1] <= lo + 26).sort((a, b) => score(a) - score(b))[0] || cands[0];
    upper = best;
    return [bass, ...best];
  }
  function playChord(i, quiet) {
    const list = progList(); ci = ((i % list.length) + list.length) % list.length; chordAt = performance.now();
    const notes = voice(list[ci]);
    for (let k = 0; k < MAXV; k++) {
      if (k < notes.length) node?.port.postMessage({ type: 'voice', i: k, on: true, freq: midiToHz(notes[k]) });
      else node?.port.postMessage({ type: 'voice', i: k, on: false });
    }
  }
  function setChordMode(on) {
    S.chords = on; save();
    $('#chordsBtn').setAttribute('aria-pressed', String(on));
    document.body.classList.toggle('chords', on);
    layout();
    if (!node) return;
    node.port.postMessage({ type: 'params', params: { glide: on ? 0.45 : 0.12 } });
    if (on) {
      dots.forEach((d) => { d.on = false; d.voice = -1; }); owner.fill(-1);
      upper = null; playChord(ci, true);
    } else {
      for (let k = 0; k < MAXV; k++) node.port.postMessage({ type: 'voice', i: k, on: false });
    }
  }
  $('#prog').innerHTML = Object.keys(PROGS).map((n) => `<option>${n}</option>`).join('');
  $('#prog').value = S.prog;
  $('#prog').addEventListener('change', (e) => { S.prog = e.target.value; save(); if (S.chords && node) playChord(0); });
  // In a Session the progression moves on the bar line: about `every` seconds, rounded to whole bars.
  const barsPer = () => Math.max(1, Math.round(S.every * session.clock.bpm / 60 / 4));
  const onBars = () => !!(session && session.clock.running);
  const syncAuto = () => { $('#auto').setAttribute('aria-pressed', String(S.auto)); $('#everyOut').textContent = onBars() ? `${barsPer()} bar${barsPer() > 1 ? 's' : ''}` : `${Math.round(S.every)} s`; };
  if (session) {
    let lastBar = null;
    setInterval(() => { // a timer, not the drawing loop: keeps time while Drift is off screen
      if (!onBars() || !node) { lastBar = null; return; }
      const bar = Math.floor(session.beatNow() / 4);
      if (lastBar !== null && bar !== lastBar && S.chords && S.auto && bar % barsPer() === 0) playChord(ci + 1, true);
      lastBar = bar;
    }, 25);
  }
  $('#auto').addEventListener('click', () => { S.auto = !S.auto; chordAt = performance.now(); save(); syncAuto(); });
  $('#every').value = S.every;
  $('#every').addEventListener('input', (e) => { S.every = +e.target.value; save(); syncAuto(); });
  syncAuto();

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
    stripH = S.chords ? 150 : 96;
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
      if (S.chords && p.y > H - 96) { p.data.kind = 'chord'; pickChord(p); return; }
      if (p.y > H - stripH) {
        if (S.chords) { p.data.kind = 'none'; return; }
        let best = 0, bd = Infinity;
        for (let i = 0; i < DOTS; i++) { const d = Math.abs(dotPos(i).x - p.x); if (d < bd) { bd = d; best = i; } }
        p.data.kind = 'note';
        toggleDot(best);
        return;
      }
      p.data.kind = 'grab';
      sendGrab(p);
      startPinch();
    },
    onMove(p) {
      if (p.data.kind === 'chord') { pickChord(p); return; }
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
      if (gest.pointers.size < 2) { if (pinch) save(); pinch = null; }
    },
  });
  let pinch = null;
  // The chord row is also a slider: slide along it to move through the chords.
  function pickChord(p) {
    const n = progList().length, i = clamp(Math.floor((p.x / W) * n), 0, n - 1);
    if (i !== ci || p.data.first === undefined) { p.data.first = false; if (i !== ci) playChord(i); else chordAt = performance.now(); }
  }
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

    // Percussion: a ripple where each hit fired; its echoes ripple further out, smaller and fainter.
    const now = performance.now();
    for (let k = ripples.length - 1; k >= 0; k--) {
      const h = ripples[k], age = (now - h.t) / 1400;
      if (age >= 1) { ripples.splice(k, 1); continue; }
      const i = Math.round((h.a / TAU) * N) % N, rr = R * (1 + (node ? shape[i] : 0)) + h.rep * 16;
      const x = cx + Math.cos(h.a) * rr, y = cy + Math.sin(h.a) * rr;
      g.beginPath(); g.arc(x, y, 3 + age * (10 + 26 * h.g) / (1 + h.rep * 0.3), 0, TAU);
      g.strokeStyle = `rgba(${h.rep ? '238,243,238' : '255,138,107'},${(1 - age) * (0.25 + 0.6 * h.g) / (1 + h.rep * 0.6)})`;
      g.lineWidth = 1.5; g.stroke();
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
    if (S.chords) drawChords(); else drawNotes();
    drawMeter();
    fxPad.draw();
    requestAnimationFrame(frame);
  }
  function drawChords() {
    const list = progList(), n = list.length, pw = W / n, top = H - 96 + 10, ph = 66;
    if (!onBars() && S.auto && node && performance.now() - chordAt > S.every * 1000) playChord(ci + 1, true);
    const prog = onBars() ? (session.beatNow() / 4 % barsPer()) / barsPer() : clamp((performance.now() - chordAt) / (S.every * 1000), 0, 1);
    g.textAlign = 'center';
    list.forEach((c, i) => {
      const x = i * pw + 4, w = pw - 8, on = i === ci;
      g.fillStyle = on ? 'rgba(255,138,107,0.9)' : 'rgba(238,243,238,0.06)';
      g.strokeStyle = on ? 'rgba(255,138,107,1)' : 'rgba(238,243,238,0.22)'; g.lineWidth = 1;
      g.beginPath(); g.roundRect(x, top, w, ph, 12); g.fill(); g.stroke();
      if (on && S.auto) { g.fillStyle = 'rgba(42,15,8,0.35)'; g.fillRect(x + 10, top + ph - 7, (w - 20) * prog, 3); }
      g.fillStyle = on ? '#2a0f08' : '#eef3ee';
      g.font = `600 ${n > 6 ? 13 : 16}px "Instrument Sans", system-ui, sans-serif`;
      g.fillText(chordName(c), x + w / 2, top + 28);
      g.fillStyle = on ? 'rgba(42,15,8,0.7)' : '#9fbcb8'; g.font = '12px "Instrument Sans", system-ui, sans-serif';
      g.fillText(c[2], x + w / 2, top + 47);
    });
  }
  function drawNotes() {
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
