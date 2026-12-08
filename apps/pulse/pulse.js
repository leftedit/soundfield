import { createContext, addWorklet, createMaster, makeReverbIR, keepAwake, autoSuspend, registerOffline } from '../../packages/core-audio/engine.js';
import { Gestures } from '../../packages/gesture/gesture.js';
import { createFxPad } from '../../packages/core-audio/fxpad.js';
import { iconBtn, linkPanel } from '../../packages/core-audio/icons.js';
import { session } from '../../packages/core-audio/session.js';

{
  const TAU = Math.PI * 2;
  const $ = (s) => document.querySelector(s);
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  // ---------- patterns ----------
  // r: speed as a ratio of the beat; off: slot offset in cycles; deg/oct: scale degree for tonal voices.
  // Bodies are listed in order of importance: the Circles setting keeps the first N.
  // Four sounds only (kick, hi-hat, shaker, clap); circles share them at different speeds and offsets.
  // gain is relative to each sound's natural level (1 = 0 dB on the fader).
  const P = (voice, r, off, g, pan) => ({ voice, r, off, g, pan });
  const BASE = { kick: 0.72, clap: 0.76, hat: 0.45, shaker: 0.45 };
  // Hit: a circle that plays `voice` once every `every` beats, landing on beat `at` (beats from the bar line;
  // 0.25 = one sixteenth). g: level (1 = the sound's natural level). The kits' voices work here too.
  const Hit = (voice, every, at, g, pan = 0) => ({ voice, r: 1 / every, off: ((-at / every) % 1 + 1) % 1, g, pan });
  // Sparse patterns are lifted (dB) so every pattern plays at about the same loudness (ambient a little softer).
  const lift = (db, list) => list.map((b) => ({ ...b, g: b.g * Math.pow(10, db / 20) }));
  // Swung eighths: the off-beat lands late (0.62 of a beat, between straight 0.5 and a triplet's 0.67).
  const SW = 0.62;
  const GROUPED = [
    ['Pulse', {
    'Sparse': [
      P('kick', 0.5, 0, 1, 0),
      P('hat', 1, 0.5, 0.5, -0.3),
      P('clap', 0.25, 0.5, 0.6, 0.15),
      P('shaker', 2, 0.25, 0.35, 0.4),
      P('kick', 0.375, 0.5, 0.5, 0),
      P('hat', 0.75, 0, 0.35, 0.55),
      P('shaker', 1 / 3, 0.5, 0.45, -0.5),
      P('clap', 0.2, 0.75, 0.4, -0.2),
    ],
    'Polyrhythm': [
      P('kick', 1, 0, 1, 0),
      P('clap', 0.5, 0.5, 0.7, 0.1),
      P('hat', 2, 0, 0.6, -0.35),
      P('shaker', 3, 0, 0.45, 0.4),
      P('hat', 1.5, 0.25, 0.45, 0.5),
      P('kick', 0.75, 0, 0.6, 0),
      P('shaker', 4, 0, 0.3, -0.5),
      P('clap', 1 / 3, 0.5, 0.45, -0.25),
    ],
    'Steady': [
      P('kick', 1, 0, 1, 0),
      P('clap', 0.5, 0.5, 0.7, 0.1),
      P('hat', 2, 0.5, 0.6, -0.35),
      P('shaker', 4, 0, 0.35, 0.4),
      P('hat', 1, 0.5, 0.45, 0.45),
      P('kick', 0.5, 0.75, 0.55, 0),
      P('clap', 0.25, 0.875, 0.4, -0.3),
      P('shaker', 2, 0.25, 0.35, -0.5),
    ],
    'Phasing': [
      P('hat', 3, 0, 0.6, -0.5),
      P('hat', 3, 0, 0.6, 0.5),
      P('kick', 0.75, 0, 0.9, 0),
      P('shaker', 1.5, 0, 0.45, -0.25),
      P('shaker', 1.5, 0, 0.45, 0.25),
      P('clap', 0.375, 0.5, 0.5, 0),
    ],
    }],
    ['Minimal techno', {
      'Tick': [ // a dry, ticking loop that never quite repeats: the clave runs in threes
        Hit('bd8', 1, 0, 1), Hit('ch8', 1, 0.5, 0.45, 0.25), Hit('rs8', 2, 0.75, 0.45, 0.3), Hit('cl8', 3, 0.25, 0.35, -0.4),
        Hit('ch8', 0.5, 0.25, 0.18, -0.5), Hit('cp8', 8, 3, 0.4, 0.1), Hit('shaker', 0.25, 0, 0.16, 0.5), Hit('rs8', 8, 6.75, 0.3, -0.25),
      ],
      'Rolling': [ // a dotted-eighth tom against the four-to-the-floor: the 3-against-4 roll
        Hit('bd7', 1, 0, 1), Hit('oh7', 1, 0.5, 0.35, 0.2), Hit('tm7', 0.75, 0, 0.35, -0.2), Hit('cp7', 2, 1, 0.5, 0.1),
        Hit('ch7', 0.25, 0, 0.18, -0.35), Hit('rs7', 0.75, 0.25, 0.28, 0.45), Hit('cb7', 4, 2.75, 0.22, -0.4), Hit('tb7', 0.5, 0.25, 0.14, 0.5),
      ],
      'Click & cut': [ // sparse and clicky; the clave cycles every five eighths, drifting across the bar
        Hit('kick', 1, 0, 1), Hit('ch8', 1, 0.75, 0.32, 0.3), Hit('cl8', 2.5, 0.5, 0.35, -0.45), Hit('shaker', 0.5, 0.25, 0.22, 0.4),
        Hit('rs8', 4, 1.25, 0.3, -0.2), Hit('cp8', 8, 7.5, 0.35, 0.15),
      ],
      'Pressure': [ // hypnotic warehouse: rumbling ghost kick, open hats, a rim in threes
        Hit('bd8', 1, 0, 1), Hit('oh8', 1, 0.5, 0.4, 0.15), Hit('lt8', 1, 0.75, 0.3, 0), Hit('cp8', 2, 1, 0.4, -0.1),
        Hit('ch8', 0.25, 0, 0.16, -0.4), Hit('rs8', 3, 1.25, 0.3, 0.4), Hit('cb8', 16, 14.5, 0.2, -0.3),
      ],
      'Skeleton': [ // almost nothing: kick, off-beat hat, and a rim on a seven-beat cycle
        Hit('bd7', 1, 0, 1), Hit('ch7', 1, 0.5, 0.4, 0.2), Hit('rs7', 7, 3.5, 0.35, -0.3), Hit('shaker', 1, 0.25, 0.15, 0.45),
      ],
    }],
    ['Dub techno', {
      'Dub pulse': [ // soft kick, wide hats and a lonely rim for the reverb to carry
        Hit('bd8', 1, 0, 0.9), Hit('oh8', 1, 0.5, 0.3, 0.25), Hit('ch8', 0.5, 0.25, 0.14, -0.45), Hit('rs8', 4, 2.75, 0.35, 0.35),
        Hit('shaker', 0.25, 0, 0.14, 0.5), Hit('cp8', 4, 3, 0.3, -0.15),
      ],
      'Fog': [ // half-time haze
        Hit('kick', 1, 0, 0.9), Hit('oh8', 1, 0.5, 0.25, -0.2), Hit('cp8', 4, 2, 0.4, 0.1), Hit('rs8', 1.5, 0.5, 0.25, 0.4),
        Hit('shaker', 0.5, 0.25, 0.16, -0.5), Hit('lt8', 8, 7.25, 0.25, 0),
      ],
      'Echo chamber': [ // dotted rims and claves that sound like a tape delay
        Hit('bd8', 1, 0, 0.95), Hit('rs8', 0.75, 0.5, 0.28, 0.4), Hit('cl8', 0.75, 0.75, 0.18, -0.4), Hit('oh8', 2, 0.5, 0.25, 0.15),
        Hit('tm7', 3, 1.5, 0.3, -0.2), Hit('ch8', 0.5, 0.25, 0.12, 0.5),
      ],
    }],
    ['Microhouse', {
      'Shuffle': [ // swung shakers and tambourine over a deep-house skeleton
        Hit('bd7', 1, 0, 1), Hit('oh7', 1, 0.5, 0.3, 0.2), Hit('cp7', 2, 1, 0.45, -0.1), Hit('shaker', 1, SW, 0.25, 0.4),
        Hit('shaker', 1, 0, 0.18, 0.4), Hit('tb7', 2, 1 + SW, 0.18, -0.45), Hit('rs7', 4, 3.25, 0.3, 0.3), Hit('cb7', 8, 6.5, 0.2, -0.3),
      ],
      'Glitch house': [ // rims in dotted eighths, claves in fives: never the same bar twice
        Hit('kick', 1, 0, 1), Hit('rs8', 0.75, 0, 0.3, 0.35), Hit('cl8', 1.25, 0.5, 0.28, -0.4), Hit('ch8', 0.5, 0.25, 0.25, 0.2),
        Hit('cp8', 4, 3.75, 0.35, -0.15), Hit('oh8', 2, 1.5, 0.22, 0.45),
      ],
      'Afterhours': [ // deep and late: ghost snare, cowbell in threes
        Hit('bd8', 1, 0, 1), Hit('oh8', 1, 0.5, 0.32, 0.2), Hit('ch8', 0.25, 0, 0.13, -0.35), Hit('sd8', 4, 3.75, 0.25, 0.1),
        Hit('cb8', 3, 0.75, 0.2, -0.4), Hit('shaker', 0.5, 0.25, 0.18, 0.45), Hit('cp8', 2, 1, 0.3, -0.1),
      ],
    }],
    ['Lo-fi', {
      'Dusty': lift(3, [ // boom-bap with swung hats
        Hit('bd8', 4, 0, 1), Hit('sd8', 2, 1, 0.7, 0.05), Hit('bd8', 4, 2.5, 0.8), Hit('ch8', 1, 0, 0.32, -0.25),
        Hit('ch8', 1, SW, 0.22, -0.25), Hit('shaker', 1, 0.5, 0.16, 0.45), Hit('rs8', 8, 7.75, 0.3, 0.3), Hit('oh8', 8, 3 + SW, 0.2, 0.2),
      ]),
      'Tape bench': lift(3.5, [ // rimshot backbeat, lazy kick
        Hit('bd7', 4, 0, 1), Hit('rs7', 2, 1, 0.5, 0.1), Hit('bd7', 4, 2.75, 0.75), Hit('ch7', 1, 0, 0.25, -0.3),
        Hit('ch7', 1, SW, 0.18, -0.3), Hit('tb7', 2, 1 + SW, 0.15, 0.45), Hit('cp7', 4, 3, 0.3, -0.1), Hit('oh7', 8, 7 + SW, 0.18, 0.3),
      ]),
      'Late night': lift(4.5, [ // half-time, lots of room
        Hit('bd8', 8, 0, 1), Hit('sd8', 4, 2, 0.65, 0.05), Hit('bd8', 8, 5.5, 0.8), Hit('ch8', 1, 0, 0.26, -0.3),
        Hit('ch8', 1, SW, 0.18, -0.3), Hit('shaker', 1, 0.75, 0.15, 0.4), Hit('cl8', 8, 6.75, 0.25, 0.35),
      ]),
      'Rainy window': lift(5, [ // the soft Pulse kit, swung and gentle
        Hit('kick', 4, 0, 0.9), Hit('clap', 2, 1, 0.45, 0.05), Hit('kick', 4, 2.5, 0.7), Hit('hat', 1, 0, 0.3, -0.3),
        Hit('hat', 1, SW, 0.2, -0.3), Hit('shaker', 2, 1 + SW, 0.2, 0.45),
      ]),
    }],
    ['Ambient', {
      'Heartbeat': lift(3, [ // lub-dub, with things around it in slow, different cycles
        Hit('kick', 4, 0, 0.75), Hit('kick', 4, 0.5, 0.45), Hit('shaker', 2, 1, 0.18, 0.4), Hit('hat', 3, 1.5, 0.14, -0.5),
        Hit('lt8', 8, 6, 0.25, 0.1),
      ]),
      'Drips': lift(10.5, [ // clicks on cycles of 5, 7, 9 and 13 sixteenths: they line up only now and then
        Hit('cl8', 1.25, 0, 0.3, -0.35), Hit('rs8', 1.75, 0.5, 0.25, 0.35), Hit('cl8', 2.25, 1, 0.22, 0.6), Hit('ch8', 3.25, 0.25, 0.16, -0.6),
        Hit('shaker', 2.75, 0.75, 0.15, 0.2), Hit('kick', 8, 0, 0.5),
      ]),
      'Breath': lift(10.5, [ // slow swells of noise, a far-off kick
        Hit('shaker', 4, 0, 0.25, -0.3), Hit('shaker', 3, 1, 0.2, 0.35), Hit('hat', 5, 2, 0.14, 0.55), Hit('tb7', 7, 3, 0.12, -0.55),
        Hit('kick', 8, 0, 0.5), Hit('lt8', 6, 4.5, 0.2, 0),
      ]),
      'Glacier': lift(9, [ // very slow: low toms and bells far apart
        Hit('kick', 8, 0, 0.6), Hit('tm7', 6, 3, 0.28, -0.25), Hit('cb7', 10, 5, 0.14, 0.4), Hit('ch8', 1.5, 0.75, 0.1, -0.5),
        Hit('shaker', 5, 2.5, 0.15, 0.3),
      ]),
      'Music for clicks': lift(6, [ // two identical claves that drift apart and back (more Drift, more phasing)
        Hit('cl8', 0.5, 0, 0.25, -0.6), Hit('cl8', 0.5, 0, 0.25, 0.6), Hit('rs8', 1.5, 0.5, 0.2, 0), Hit('kick', 4, 0, 0.55),
        Hit('ch8', 0.75, 0.25, 0.1, 0.3),
      ]),
    }],
  ];
  const PRESETS = Object.assign({}, ...GROUPED.map(([, p]) => p));

  // ---------- settings ----------
  const SLIDERS = [
    { id: 'count', label: 'Circles', min: 1, max: 8, step: 1, def: 4, fmt: (v) => Math.round(v) },
    { id: 'bpm', label: 'Tempo', min: 40, max: 180, step: 1, def: 72, fmt: (v) => Math.round(v) },
    { id: 'volume', label: 'Volume', min: 0, max: 1, def: 0.8, fmt: (v) => Math.round(v * 100) },
    { id: 'space', label: 'Space', min: 0, max: 1, def: 0.5, fmt: (v) => Math.round(v * 100) },
    { id: 'sync', label: 'Sync', min: -80, max: 80, def: 0, fmt: (v) => (v > 0 ? '+' : '') + Math.round(v) + 'ms' },
  ];
  const DEF = { preset: 'Sparse', pull: 0.7, drift: 0.15 };
  for (const s of SLIDERS) DEF[s.id] = s.def;
  let S = { ...DEF };
  try { Object.assign(S, JSON.parse(localStorage.getItem('pulse.v1') || '{}')); } catch {}
  if (S.mixV !== 2) { S.mix = {}; S.mixV = 2; } // patterns were rebuilt: old mixes no longer fit
  delete S.key; delete S.scale;
  if (!PRESETS[S.preset]) S.preset = DEF.preset;
  const save = () => { try { localStorage.setItem('pulse.v1', JSON.stringify(S)); } catch {} };

  $('#sliders').innerHTML = SLIDERS.map((s) =>
    `<div class="row"><label for="s-${s.id}">${s.label}</label><input id="s-${s.id}" type="range" min="${s.min}" max="${s.max}" step="${s.step || (s.max - s.min) / 200}"><output id="o-${s.id}"></output></div>`).join('');
  for (const s of SLIDERS) {
    const el = $('#s-' + s.id);
    el.value = S[s.id]; $('#o-' + s.id).textContent = s.fmt(S[s.id]);
    el.addEventListener('input', () => { S[s.id] = +el.value; $('#o-' + s.id).textContent = s.fmt(S[s.id]); if (s.id === 'count') loadPreset(); else { apply(); if (s.id === 'volume') syncMixer(); } save(); });
  }
  $('#preset').innerHTML = GROUPED.map(([g, p]) => `<optgroup label="${g}">${Object.keys(p).map((n) => `<option>${n}</option>`).join('')}</optgroup>`).join('');
  $('#preset').value = S.preset;
  // A new pattern brings all its circles (the Circles slider can thin it out again).
  $('#preset').addEventListener('change', (e) => { S.preset = e.target.value; S.count = PRESETS[S.preset].length; $('#s-count').value = S.count; $('#o-count').textContent = S.count; loadPreset(); save(); });
  $('#tune').addEventListener('click', () => { $('#mix').classList.remove('open'); $('#sheet').classList.toggle('open'); });
  $('#close').addEventListener('click', () => $('#sheet').classList.remove('open'));
  $('#realign').addEventListener('click', () => { node?.port.postMessage({ type: 'realign' }); });

  // ---------- top bar ----------
  iconBtn($('#stop'), 'stop', 'Stop'); iconBtn($('#mute'), 'sound', 'Mute');
  iconBtn($('#mixBtn'), 'mix', 'Mixer'); iconBtn($('#fxBtn'), 'fx', 'Effects pad'); iconBtn($('#tune'), 'settings', 'Settings');
  linkPanel($('#mixBtn'), $('#mix')); linkPanel($('#tune'), $('#sheet'));

  // ---------- FX pad ----------
  // Delay and Loop lock to the tempo.
  const fxPad = createFxPad({ button: $('#fxBtn'), mount: $('#fx'), storageKey: 'pulse.fx', colour: [232, 67, 46], beat: () => 60 / S.bpm });
  $('#fxBtn').addEventListener('click', () => { $('#mix').classList.remove('open'); $('#sheet').classList.remove('open'); });

  // ---------- audio ----------
  let ctx = null, node = null, master = null, dry = null, wet = null;
  let bodies = [], muted = [], solo = [];
  let st = null; // latest engine state
  let running = true;

  // Every sound the engine can make: name, natural level, and how it is pitched
  // `base` puts every sound at the same short-term loudness (measured: loudest 50 ms and
  // 400 ms windows), trimmed for bright noise (sounds louder) and boosted for deep sounds
  // (phone speakers barely reproduce bass). 0 dB on a fader = this level.
  // (a fixed frequency, or a scale degree in an octave so it follows the key).
  const VOICES = {
    kick: { label: 'Kick', base: BASE.kick, freq: 52 },
    hat: { label: 'Hi-hat', base: BASE.hat },
    shaker: { label: 'Shaker', base: BASE.shaker },
    clap: { label: 'Clap', base: BASE.clap },
    // 808-style and 707-style kits. base: measured loudness, with the same trims as above
    // (bass boosted for phone speakers, bright noise trimmed).
    bd8: { label: 'Kick', short: 'Kick', kit: '808', base: 0.5 },
    sd8: { label: 'Snare', short: 'Snare', kit: '808', base: 0.3 },
    cp8: { label: 'Clap', short: 'Clap', kit: '808', base: 0.67 },
    ch8: { label: 'Closed hat', short: 'C hat', kit: '808', base: 3.8 },
    oh8: { label: 'Open hat', short: 'O hat', kit: '808', base: 2.25 },
    cb8: { label: 'Cowbell', short: 'Bell', kit: '808', base: 0.6 },
    rs8: { label: 'Rimshot', short: 'Rim', kit: '808', base: 0.51 },
    cl8: { label: 'Clave', short: 'Clave', kit: '808', base: 0.5 },
    lt8: { label: 'Low tom', short: 'Tom', kit: '808', base: 0.44 },
    bd7: { label: 'Kick', short: 'Kick', kit: '707', base: 0.58 },
    sd7: { label: 'Snare', short: 'Snare', kit: '707', base: 0.29 },
    cp7: { label: 'Clap', short: 'Clap', kit: '707', base: 0.51 },
    ch7: { label: 'Closed hat', short: 'C hat', kit: '707', base: 0.43 },
    oh7: { label: 'Open hat', short: 'O hat', kit: '707', base: 0.27 },
    cb7: { label: 'Cowbell', short: 'Bell', kit: '707', base: 0.6 },
    rs7: { label: 'Rimshot', short: 'Rim', kit: '707', base: 0.58 },
    tb7: { label: 'Tambourine', short: 'Tamb', kit: '707', base: 0.18 },
    tm7: { label: 'Tom', short: 'Tom', kit: '707', base: 0.45 },
  };
  const GROUPS = [['Pulse', ['kick', 'hat', 'shaker', 'clap']], ['808-style', ['bd8', 'sd8', 'cp8', 'ch8', 'oh8', 'cb8', 'rs8', 'cl8', 'lt8']],
    ['707-style', ['bd7', 'sd7', 'cp7', 'ch7', 'oh7', 'cb7', 'rs7', 'tb7', 'tm7']]];
  const MIN_DB = -40; // fader bottom = silent
  const dbToGain = (db) => (db <= MIN_DB ? 0 : Math.pow(10, db / 20));
  const bodyGain = (b) => (VOICES[b.voice]?.base ?? 0.5) * dbToGain(b.db);
  const audible = (i) => !muted[i] && (!solo.some(Boolean) || !!solo[i]);

  const freqOf = (b) => b.freq || VOICES[b.voice]?.freq || 100;
  function bodyList() { return bodies.map((b, i) => ({ ...b, gain: bodyGain(b), freq: freqOf(b), muted: !audible(i) })); }

  // Mixer changes are remembered per pattern: S.mix[pattern][circle] = { voice, db, muted, solo }.
  function mixFor(preset) { S.mix = S.mix || {}; return (S.mix[preset] = S.mix[preset] || []); }
  function remember(i, key, val) { const m = mixFor(S.preset); m[i] = { ...(m[i] || {}), [key]: val }; save(); }
  function loadPreset() {
    const mix = mixFor(S.preset);
    bodies = PRESETS[S.preset].slice(0, Math.round(S.count)).map((b, i) => {
      const x = { ...b };
      x.db = Math.min(12, +(20 * Math.log10(b.g)).toFixed(1));
      const o = mix[i];
      if (o?.voice && VOICES[o.voice] && o.voice !== b.voice) x.voice = o.voice;
      if (o?.db != null) x.db = o.db;
      if (o?.r != null) x.r = o.r;
      if (o?.pan != null) x.pan = o.pan;
      x.shape = { ...SHAPE_DEF, ...(o?.shape || {}) };
      return x;
    });
    muted = bodies.map((_, i) => !!mix[i]?.muted);
    solo = bodies.map((_, i) => !!mix[i]?.solo);
    flash = bodies.map(() => 0); prevDisp = bodies.map(() => null);
    node?.port.postMessage({ type: 'bodies', list: bodyList() });
    renderMixer();
  }
  function sendMutes() { bodies.forEach((_, i) => node?.port.postMessage({ type: 'mute', i, muted: !audible(i) })); }

  // ---------- sound shaping ----------
  // Per-circle knobs. v is the stored value; the knob works on 0..1 (to/from).
  const lin = (min, max) => ({ to: (v) => (v - min) / (max - min), from: (k) => min + k * (max - min) });
  const logm = (min, max) => ({ to: (v) => Math.log(v / min) / Math.log(max / min), from: (k) => min * Math.pow(max / min, k) });
  const sgn = (v) => (v > 0 ? '+' : v < 0 ? '−' : '');
  const SHAPE = [
    { id: 'pitch', label: 'Pitch', def: 0, ...lin(-24, 24), snap: (v) => Math.round(v), fmt: (v) => `${sgn(v)}${Math.abs(Math.round(v))} st`, help: 'Tune in semitones' },
    { id: 'decay', label: 'Decay', def: 1, ...logm(0.25, 4), snap: (v) => (Math.abs(Math.log2(v)) < 0.06 ? 1 : v), fmt: (v) => `×${v.toFixed(2)}`, help: 'Length of the sound' },
    { id: 'attack', label: 'Attack', def: 0, ...lin(0, 0.08), fmt: (v) => `${Math.round(v * 1000)} ms`, help: 'Fade-in: softens the hit' },
    { id: 'tone', label: 'Tone', def: 0, ...lin(-1, 1), snap: (v) => (Math.abs(v) < 0.04 ? 0 : v), fmt: (v) => (v === 0 ? 'flat' : v < 0 ? `dark ${Math.round(-v * 100)}` : `thin ${Math.round(v * 100)}`), help: 'Left darker, right thinner and brighter' },
    { id: 'drive', label: 'Drive', def: 0, ...lin(0, 1), fmt: (v) => `${Math.round(v * 100)}`, help: 'Saturation: thicker and grittier' },
    { id: 'bend', label: 'Bend', def: 0, ...lin(-1, 1), snap: (v) => (Math.abs(v) < 0.04 ? 0 : v), fmt: (v) => (v === 0 ? 'off' : `${sgn(v)}${Math.round(Math.abs(v) * 24)} st`), help: 'Pitch swoop at the start of each hit' },
    { id: 'mod', label: 'Mod', def: 0, ...lin(0, 1), fmt: (v) => `${Math.round(v * 100)}`, help: 'Wobble the pitch with an LFO' },
    { id: 'rate', label: 'Rate', def: 5, ...logm(0.2, 30), fmt: (v) => `${v < 10 ? v.toFixed(1) : Math.round(v)} Hz`, help: 'LFO speed' },
  ];
  const SHAPE_DEF = Object.fromEntries(SHAPE.map((k) => [k.id, k.def]));
  const knobDeg = (k) => (k - 0.5) * 270;

  // ---------- mixer ----------
  // Speed = strikes per beat.
  const SPEEDS = [[0.125, '⅛'], [0.2, '⅕'], [0.25, '¼'], [1 / 3, '⅓'], [0.375, '⅜'], [0.5, '½'], [2 / 3, '⅔'], [0.75, '¾'], [1, '1'],
    [1.25, '1¼'], [4 / 3, '1⅓'], [1.5, '1½'], [2, '2'], [3, '3'], [4, '4']];
  const nearestSpeed = (r) => SPEEDS.reduce((a, b) => (Math.abs(b[0] - r) < Math.abs(a[0] - r) ? b : a));
  const fmtPan = (p) => (Math.abs(p) < 0.03 ? 'C' : (p < 0 ? 'L ' : 'R ') + Math.round(Math.abs(p) * 100));
  const fmtDb = (db) => (db <= MIN_DB ? '−∞' : (db > 0 ? '+' : '') + db.toFixed(1));
  const SHORT = { kick: 'Kick', hat: 'Hi-hat', shaker: 'Shaker', clap: 'Clap' };

  // Console-style fader law: the top three quarters cover −20…+12 dB (where you mix),
  // the bottom quarter −40…−20 dB, and the very bottom is off.
  const posToDb = (p) => (p < 0.02 ? MIN_DB : p < 0.25 ? -40 + ((p - 0.02) / 0.23) * 20 : -20 + ((p - 0.25) / 0.75) * 32);
  const dbToPos = (db) => (db <= MIN_DB ? 0 : db < -20 ? 0.02 + ((db + 40) / 20) * 0.23 : 0.25 + ((db + 20) / 32) * 0.75);
  const snapDb = (db) => { const r = Math.round(db * 2) / 2; return Math.abs(r) < 0.75 ? 0 : r; }; // 0 dB has a gentle detent
  const TICKS = [[12, '+12'], [6, '+6'], [0, '0'], [-6, '−6'], [-12, '−12'], [-20, '−20'], [-30, '−30'], [MIN_DB, '−∞']];
  const scaleHtml = TICKS.map(([db, l]) => `<span style="bottom:${(dbToPos(db) * 100).toFixed(1)}%">${l}</span>`).join('');

  // Relative drag control for faders and knobs: drag for fine control, double-tap resets, arrow keys step.
  function dragCtl(el, { get, set, reset, span = 176, step = 0.02, both = false, onStart, onEnd }) {
    let start = null, lastTap = 0;
    el.addEventListener('pointerdown', (e) => {
      e.preventDefault(); el.focus({ preventScroll: true });
      try { el.setPointerCapture(e.pointerId); } catch {}
      const now = performance.now();
      if (now - lastTap < 300) { reset(); lastTap = 0; start = null; return; }
      lastTap = now; onStart?.();
      start = { x: e.clientX, y: e.clientY, v: get() };
    });
    el.addEventListener('pointermove', (e) => {
      if (!start) return;
      const d = (start.y - e.clientY) + (both ? e.clientX - start.x : 0);
      set(clamp(start.v + d / span, 0, 1));
    });
    const end = () => { if (start) onEnd?.(); start = null; };
    el.addEventListener('pointerup', end); el.addEventListener('pointercancel', end);
    el.addEventListener('keydown', (e) => {
      const k = { ArrowUp: step, ArrowRight: step, ArrowDown: -step, ArrowLeft: -step }[e.key];
      if (k) { e.preventDefault(); set(clamp(get() + k, 0, 1)); }
    });
  }

  function faderHtml(id, label) {
    return `<div class="fz"><div class="scale" aria-hidden="true">${scaleHtml}</div>
      <div class="fader" id="${id}" role="slider" tabindex="0" aria-label="${label}" aria-valuemin="-40" aria-valuemax="12"><div class="slot"></div><div class="cap" id="cap-${id}"></div></div>
      <div class="meter" aria-hidden="true"><i id="mt-${id}"></i></div></div>`;
  }
  function renderMixer() {
    const opts = GROUPS.map(([g, list]) => `<optgroup label="${g}">${list.map((v) => `<option value="${v}">${VOICES[v].label}</option>`).join('')}</optgroup>`).join('');
    const speedOpts = SPEEDS.map(([, l], k) => `<option value="${k}">×${l}</option>`).join('');
    $('#channels').innerHTML = bodies.map((b, i) => `
      <div class="strip" id="ch${i}">
        <div class="sh"><span class="num" id="num${i}">${i + 1}</span><span class="nm" id="nm${i}"></span></div>
        <select class="sel" id="v${i}" aria-label="Circle ${i + 1} sound">${opts}</select>
        <select class="sel" id="r${i}" aria-label="Circle ${i + 1} speed, strikes per beat">${speedOpts}</select>
        <div class="shape">${SHAPE.map((k) => `<div class="kc"><div class="knob sm" id="k${k.id}${i}" role="slider" tabindex="0" aria-label="Circle ${i + 1} ${k.label}: ${k.help}" aria-valuemin="0" aria-valuemax="100"><i></i></div><span class="kl" id="kl${k.id}${i}">${k.label}</span></div>`).join('')}</div>
        <div class="knob" id="p${i}" role="slider" tabindex="0" aria-label="Circle ${i + 1} pan" aria-valuemin="-100" aria-valuemax="100"><i></i></div>
        <output class="ro" id="po${i}"></output>
        <div class="ms"><button class="tog m" id="m${i}" type="button" aria-label="Mute circle ${i + 1}" aria-pressed="false">M</button><button class="tog s" id="so${i}" type="button" aria-label="Solo circle ${i + 1}" aria-pressed="false">S</button></div>
        ${faderHtml('l' + i, `Circle ${i + 1} level`)}
        <output class="ro" id="lo${i}"></output>
      </div>`).join('') + `
      <div class="strip master" id="chM">
        <div class="sh"><span class="nm">Master</span></div>
        ${faderHtml('lM', 'Master level')}
        <output class="ro" id="loM"></output>
      </div>`;
    bodies.forEach((b, i) => {
      $('#v' + i).value = b.voice;
      $('#r' + i).value = String(SPEEDS.indexOf(nearestSpeed(b.r)));
      $('#v' + i).addEventListener('change', (e) => {
        b.voice = e.target.value; delete b.freq;
        node?.port.postMessage({ type: 'voice', i, voice: b.voice, freq: freqOf(b), gain: bodyGain(b) });
        remember(i, 'voice', b.voice); syncMixer();
      });
      $('#r' + i).addEventListener('change', (e) => {
        b.r = SPEEDS[+e.target.value][0];
        node?.port.postMessage({ type: 'rate', i, r: b.r });
        remember(i, 'r', b.r);
      });
      for (const k of SHAPE) {
        const el = $(`#k${k.id}${i}`), lab = $(`#kl${k.id}${i}`);
        let tm = 0;
        const show = () => { clearTimeout(tm); lab.textContent = k.fmt(b.shape[k.id]); lab.classList.add('on'); };
        const hide = () => { tm = setTimeout(() => { lab.textContent = k.label; lab.classList.remove('on'); }, 900); };
        const put = (v) => { b.shape[k.id] = v; node?.port.postMessage({ type: 'shape', i, shape: b.shape }); remember(i, 'shape', { ...b.shape }); syncMixer(); show(); };
        dragCtl(el, {
          get: () => k.to(b.shape[k.id]), span: 140, both: true, step: 0.02,
          set: (kv) => put(k.snap ? k.snap(k.from(kv)) : k.from(kv)),
          reset: () => { put(k.def); hide(); },
          onStart: show, onEnd: hide,
        });
        el.addEventListener('keyup', hide);
      }
      dragCtl($('#p' + i), {
        get: () => ((b.pan || 0) + 1) / 2, span: 120, both: true, step: 0.025,
        set: (v) => { b.pan = Math.round((v * 2 - 1) * 20) / 20; node?.port.postMessage({ type: 'pan', i, pan: b.pan }); remember(i, 'pan', b.pan); syncMixer(); },
        reset: () => { b.pan = 0; node?.port.postMessage({ type: 'pan', i, pan: 0 }); remember(i, 'pan', 0); syncMixer(); },
      });
      dragCtl($('#l' + i), {
        get: () => dbToPos(b.db),
        set: (v) => { b.db = snapDb(posToDb(v)); node?.port.postMessage({ type: 'gain', i, gain: bodyGain(b) }); remember(i, 'db', b.db); syncMixer(); },
        reset: () => { b.db = 0; node?.port.postMessage({ type: 'gain', i, gain: bodyGain(b) }); remember(i, 'db', 0); syncMixer(); },
      });
      $('#m' + i).addEventListener('click', () => { muted[i] = !muted[i]; sendMutes(); remember(i, 'muted', muted[i]); syncMixer(); });
      $('#so' + i).addEventListener('click', () => { solo[i] = !solo[i]; sendMutes(); remember(i, 'solo', solo[i]); syncMixer(); });
    });
    // Master fader = the Volume setting (−∞…+6 dB).
    const MASTER_MAX = dbToPos(6);
    const volDb = () => (S.volume <= 0.01 ? MIN_DB : 20 * Math.log10(S.volume));
    const setVol = (db) => { S.volume = db <= MIN_DB ? 0 : Math.pow(10, db / 20); const el = $('#s-volume'); if (el) { el.value = Math.min(1, S.volume); $('#o-volume').textContent = Math.round(S.volume * 100); } apply(); save(); syncMixer(); };
    dragCtl($('#lM'), { get: () => dbToPos(volDb()), set: (v) => setVol(snapDb(posToDb(Math.min(v, MASTER_MAX)))), reset: () => setVol(0) });
    syncMixer();
  }
  function placeFader(id, db) {
    const cap = $('#cap-' + id); if (!cap) return;
    cap.style.top = `${(1 - dbToPos(db)) * 100}%`;
    $('#' + id).setAttribute('aria-valuenow', String(db <= MIN_DB ? -40 : db));
    $('#' + id).setAttribute('aria-valuetext', db <= MIN_DB ? 'off' : `${fmtDb(db)} dB`);
  }
  function syncMixer() {
    bodies.forEach((b, i) => {
      const m = $('#m' + i); if (!m) return;
      m.setAttribute('aria-pressed', String(muted[i]));
      $('#so' + i).setAttribute('aria-pressed', String(solo[i]));
      $('#ch' + i).classList.toggle('off', !audible(i));
      const vv = VOICES[b.voice] || {};
      $('#nm' + i).innerHTML = `<small>${vv.kit || 'Pulse'}</small>${vv.short || SHORT[b.voice] || b.voice}`;
      $('#lo' + i).textContent = fmtDb(b.db);
      placeFader('l' + i, b.db);
      const pan = b.pan || 0;
      $('#po' + i).textContent = fmtPan(pan);
      for (const k of SHAPE) {
        const el = document.getElementById(`k${k.id}${i}`); if (!el) continue;
        const v = b.shape[k.id];
        el.firstElementChild.style.transform = `rotate(${knobDeg(k.to(v))}deg)`;
        el.classList.toggle('set', Math.abs(v - k.def) > 1e-6);
        el.setAttribute('aria-valuenow', String(Math.round(k.to(v) * 100)));
        el.setAttribute('aria-valuetext', k.fmt(v));
      }
      $('#p' + i).firstElementChild.style.transform = `rotate(${pan * 135}deg)`;
      $('#p' + i).setAttribute('aria-valuenow', String(Math.round(pan * 100)));
    });
    const vdb = S.volume <= 0.01 ? MIN_DB : 20 * Math.log10(S.volume);
    if ($('#loM')) { $('#loM').textContent = fmtDb(vdb); placeFader('lM', vdb); }
  }
  // Meters: peak level per channel (post-fader) and master, −48…0 dBFS, with a falling hold.
  const meterHold = new Float32Array(9);
  function drawMeters() {
    const set = (k, id, peak) => {
      const el = document.getElementById('mt-' + id); if (!el) return;
      meterHold[k] = Math.max(peak, meterHold[k] * 0.9);
      const db = 20 * Math.log10(Math.max(meterHold[k], 1e-5));
      el.style.height = `${clamp((db + 48) / 48, 0, 1) * 100}%`;
      el.style.background = db > -3 ? '#e8432e' : db > -12 ? '#d99a1e' : '#4f8a5b';
    };
    bodies.forEach((_, i) => set(i, 'l' + i, st?.levels?.[i] || 0));
    set(8, 'lM', master?.meter?.peak || 0);
  }
  $('#mixBtn').addEventListener('click', () => { $('#sheet').classList.remove('open'); $('#mix').classList.toggle('open'); });
  $('#mixClose').addEventListener('click', () => $('#mix').classList.remove('open'));
  $('#mixReset').addEventListener('click', () => { S.mix[S.preset] = []; loadPreset(); save(); });
  let joined = false; // in a Session, once following its clock
  function apply() {
    if (!node) return;
    node.port.postMessage({ type: 'params', params: { bpm: S.bpm, pull: S.pull, drift: S.drift, level: S.volume * 0.8 } });
    if (joined) session.setTempo(S.bpm); // in a Session the tempo is shared
    const t = ctx.currentTime;
    wet.gain.setTargetAtTime(S.space * 0.8, t, 0.05);
    dry.gain.setTargetAtTime(1 - S.space * 0.3, t, 0.05);
  }

  async function begin() {
    $('#err').textContent = '';
    try {
      ctx = await createContext();
      await addWorklet(ctx, new URL('./pulse.worklet.js', import.meta.url).href);
      loadPreset();
      node = new AudioWorkletNode(ctx, 'pulse', {
        numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2],
        processorOptions: { params: { bpm: S.bpm, pull: S.pull, drift: S.drift, level: S.volume * 0.8 }, bodies: bodyList() },
      });
      master = await createMaster(ctx, { ceilingDb: -1 });
      const conv = new ConvolverNode(ctx, { buffer: makeReverbIR(ctx, 1.6, 3) });
      dry = new GainNode(ctx); wet = new GainNode(ctx);
      const fx = await fxPad.attach(ctx, addWorklet);
      node.connect(dry).connect(fx);
      node.connect(conv).connect(wet).connect(fx);
      fx.connect(master.input);
      window.__soundfield = { ctx, out: fx }; // for the loudness tests
      node.port.onmessage = (e) => { if (e.data.type === 'state') st = e.data; };
      apply();
      autoSuspend(ctx);
      keepAwake();
      $('#mute').disabled = false; $('#stop').disabled = false;
      $('#intro').remove();
      if (session) { // follow the session's clock: its tempo, its bars, its play and stop
        let was = null;
        session.on('clock', (c) => {
          if (c.linked === false) { node.port.postMessage({ type: 'clock', clock: null }); was = null; return; } // the Session closed: back on our own clock
          S.bpm = c.bpm; $('#s-bpm').value = S.bpm; $('#o-bpm').textContent = S.bpm;
          node.port.postMessage({ type: 'clock', clock: { ...c }, restart: c.running && was !== true });
          if (c.running !== running) setRunning(c.running); was = c.running;
        });
        joined = true;
      }
    } catch (err) {
      console.error(err);
      $('#err').textContent = 'Audio could not start: ' + (err?.message || err);
    }
  }
  $('#begin').addEventListener('click', begin);

  // ---------- stop / play ----------
  function setRunning(on) {
    running = on;
    node?.port.postMessage({ type: 'params', params: { running } });
    const b = $('#stop');
    iconBtn(b, running ? 'stop' : 'play', running ? 'Stop' : 'Play');
    b.classList.toggle('on', !running);
  }
  const toggleRun = () => (session?.linked ? session.setRunning(!running) : setRunning(!running));
  $('#stop').addEventListener('click', toggleRun);
  window.__transportToggle = toggleRun; // the space bar (packages/core-audio/session.js)

  // ---------- kill switch ----------
  function setMute(on) {
    if (!master) return;
    master.mute(on);
    const b = $('#mute');
    b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); iconBtn(b, on ? 'muted' : 'sound', on ? 'Unmute' : 'Mute');
  }
  $('#mute').addEventListener('pointerdown', (e) => { e.preventDefault(); setMute(!master?.muted); });
  $('#mute').addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setMute(!master?.muted); } });
  addEventListener('keydown', (e) => { if (e.key === 'm' || e.key === 'M' || e.key === 'Escape') setMute(e.key === 'Escape' ? true : !master?.muted); });

  // ---------- geometry ----------
  const cv = $('#stage'), g = cv.getContext('2d');
  let W = 0, H = 0, cx = 0, cy = 0, rIn = 0, rOut = 0;
  const STRIP = 52;
  const GAP = 72; // keep the strips clear of Android's bottom gesture area
  function layout() {
    const DPR = Math.min(2, devicePixelRatio || 1);
    W = innerWidth; H = innerHeight;
    cv.width = Math.round(W * DPR); cv.height = Math.round(H * DPR);
    g.setTransform(DPR, 0, 0, DPR, 0, 0);
    const top = 70, bottom = STRIP * 2 + 12 + GAP, avail = H - top - bottom;
    const m = Math.min(W, avail);
    cx = W / 2; cy = top + avail / 2;
    rOut = 0.47 * m; rIn = 0.17 * m;
  }
  addEventListener('resize', layout);
  layout();
  const ringR = (i) => bodies.length < 2 ? rOut : rIn + (i * (rOut - rIn)) / (bodies.length - 1);
  const step = () => (bodies.length < 2 ? rOut : (rOut - rIn) / (bodies.length - 1));
  function ringAt(x, y) {
    const d = Math.hypot(x - cx, y - cy);
    let best = -1, bd = Infinity;
    for (let i = 0; i < bodies.length; i++) { const e = Math.abs(d - ringR(i)); if (e < bd) { bd = e; best = i; } }
    return bd < Math.max(18, step() * 0.6) ? best : -1;
  }
  const phaseAt = (x, y) => { let a = Math.atan2(y - cy, x - cx) + Math.PI / 2; a /= TAU; return a - Math.floor(a); };
  const stripTop = (k) => H - GAP - STRIP * (2 - k) - 6 + 3;
  const stripAt = (y) => { for (let k = 0; k < 2; k++) if (y >= stripTop(k) - 3 && y < stripTop(k) + STRIP) return k; return -1; }; // 0 = pull, 1 = drift

  // ---------- touch ----------
  let pinch = null;
  const gest = new Gestures(cv, {
    onDown(p) {
      if (!node) return;
      const sIdx = stripAt(p.y);
      if (sIdx >= 0) { p.data.kind = 'strip'; p.data.strip = sIdx; setStrip(sIdx, p.x); return; }
      if (gest.pointers.size === 2) {
        // Second finger: become a pinch; let go of any body the first finger held.
        for (const q of gest.pointers.values()) {
          if (q.data.kind === 'ring' && q.data.moved) node.port.postMessage({ type: 'release', i: q.data.ring });
          if (q.data.kind !== 'strip') q.data.kind = 'pinch';
        }
        const pr = gest.pair();
        pinch = { d0: Math.max(40, pr.dist), pull0: S.pull };
        return;
      }
      if (Math.hypot(p.x - cx, p.y - cy) < rIn * 0.85) { p.data = { kind: 'tempo', y0: p.y, bpm0: S.bpm, tick: Math.round(S.bpm / 2) }; return; }
      const ring = ringAt(p.x, p.y);
      if (ring < 0 || p.y > stripTop(0) - 6) { p.data.kind = 'none'; return; }
      p.data = { kind: 'ring', ring, moved: false, t0: performance.now(), last: null };
    },
    onMove(p) {
      const k = p.data.kind;
      if (k === 'strip') { setStrip(p.data.strip, p.x); return; }
      if (k === 'pinch' && pinch) {
        const pr = gest.pair();
        if (pr) { S.pull = clamp(pinch.pull0 * Math.pow(pinch.d0 / pr.dist, 1.3), 0, 1); apply(); }
        return;
      }
      if (k === 'tempo') {
        if (!p.data.dragged && Math.abs(p.y - p.data.y0) < 6) return;
        p.data.dragged = true;
        S.bpm = clamp(Math.round(p.data.bpm0 + (p.data.y0 - p.y) / 4), 40, 180); // 4 px per bpm, up = faster
        $('#s-bpm').value = S.bpm; $('#o-bpm').textContent = S.bpm;
        const tk = Math.round(S.bpm / 2); if (tk !== p.data.tick) { p.data.tick = tk; }
        apply();
        return;
      }
      if (k !== 'ring') return;
      if (!p.data.moved && Math.hypot(p.x - p.x0, p.y - p.y0) > 8) { p.data.moved = true; }
      if (!p.data.moved) return;
      const ph = phaseAt(p.x, p.y);
      p.data.last = ph; p.data.ph = ph;
      node.port.postMessage({ type: 'hold', i: p.data.ring, phase: ph });
    },
    onUp(p) {
      const k = p.data.kind;
      if (k === 'ring') {
        if (!p.data.moved && performance.now() - p.data.t0 < 350) {
          const i = p.data.ring;
          muted[i] = !muted[i];
          sendMutes(); remember(i, 'muted', muted[i]); syncMixer();
        } else if (p.data.moved) node.port.postMessage({ type: 'release', i: p.data.ring });
      }
      if (k === 'tempo' && !p.data.dragged && performance.now() - p.t0 < 400) toggleRun();
      if (k === 'pinch' || k === 'strip' || k === 'tempo') save();
      if (gest.pointers.size < 2) pinch = null;
    },
  });
  function setStrip(i, x) {
    const v = clamp((x - 16) / (W - 32), 0, 1);
    if (i === 0) S.pull = v; else S.drift = v;
    apply();
  }

  // ---------- drawing ----------
  let flash = [], prevDisp = [], ripples = [], lastTs = 0, beatFlash = 0, prevBeat = null;
  function heardTime() {
    const ts = ctx.getOutputTimestamp ? ctx.getOutputTimestamp() : null;
    const base = ts && ts.contextTime > 0
      ? ts.contextTime + (performance.now() - ts.performanceTime) / 1000
      : ctx.currentTime - (ctx.outputLatency || 0) - (ctx.baseLatency || 0);
    return base - S.sync / 1000;
  }
  function frame(ts) {
    const dt = Math.min(0.1, Math.max(0, (ts - lastTs) / 1000)); lastTs = ts;
    const fade = Math.exp(-dt / 0.12); // strike glow decays over ~⅓ s whatever the frame rate
    g.fillStyle = '#f1e9da'; g.fillRect(0, 0, W, H);
    const n = bodies.length || 8;
    const heard = ctx && st ? heardTime() : 0;
    const mixOpen = $('#mix').classList.contains('open');

    // Centre: how locked the groove is.
    const lock = st ? st.lock : 0.5 + 0.2 * Math.sin(ts / 700);
    const grd = g.createRadialGradient(cx, cy, 0, cx, cy, rIn * 0.95);
    grd.addColorStop(0, `rgba(232,67,46,${0.08 + 0.42 * lock * lock})`); grd.addColorStop(1, 'rgba(232,67,46,0)');
    g.fillStyle = grd; g.beginPath(); g.arc(cx, cy, rIn * 0.95, 0, TAU); g.fill();
    // Master beat: a ring that pulses round the tempo on every beat.
    if (st && running) {
      const Phi = st.Phi + (S.bpm / 60) * (heard - st.time), beat = Math.floor(Phi);
      if (prevBeat != null && beat !== prevBeat) beatFlash = 1;
      prevBeat = beat;
    }
    if (beatFlash > 0.02) {
      g.strokeStyle = `rgba(27,26,23,${0.55 * beatFlash})`; g.lineWidth = 2 + 2 * beatFlash;
      g.beginPath(); g.arc(cx, cy, 46 + 6 * (1 - beatFlash), 0, TAU); g.stroke();
    }
    beatFlash *= fade;
    g.fillStyle = '#1b1a17'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.font = '600 22px "Instrument Sans", system-ui, sans-serif'; g.fillText(running ? String(Math.round(S.bpm)) : 'Stopped', cx, cy - 6);
    g.font = '13px "Instrument Sans", system-ui, sans-serif'; g.fillStyle = '#6f6555'; g.fillText(running ? 'bpm' : 'tap to play', cx, cy + 14);
    for (const dir of [-1, 1]) { // drag hint: chevrons above and below the tempo
      const y = cy + dir * 38 - 4;
      g.beginPath(); g.moveTo(cx - 7, y - dir * 4); g.lineTo(cx, y + dir * 3); g.lineTo(cx + 7, y - dir * 4);
      g.strokeStyle = 'rgba(27,26,23,0.35)'; g.lineWidth = 1.5; g.stroke();
    }

    // Noon meridian: where bodies strike.
    g.strokeStyle = 'rgba(232,67,46,0.55)'; g.lineWidth = 2;
    g.beginPath(); g.moveTo(cx, cy - rIn + 10); g.lineTo(cx, cy - rOut - 12); g.stroke();

    for (let i = 0; i < n; i++) {
      const R = bodies.length ? ringR(i) : rIn + (i * (rOut - rIn)) / 7;
      const f = flash[i] || 0;
      g.setLineDash(!audible(i) ? [3, 6] : []);
      g.strokeStyle = f > 0.02 ? `rgba(232,67,46,${0.3 + 0.7 * f})` : `rgba(27,26,23,${!audible(i) ? 0.18 : 0.22})`;
      g.lineWidth = 1 + 4 * f;
      g.beginPath(); g.arc(cx, cy, R, 0, TAU); g.stroke();
      g.setLineDash([]);

      // Body position at the time its sound is heard.
      let ph;
      const held = [...gest.pointers.values()].find((q) => q.data.kind === 'ring' && q.data.moved && q.data.ring === i);
      if (held) ph = held.data.ph;
      else if (st) { ph = st.ph[i] + st.rate[i] * (heard - st.time); ph -= Math.floor(ph); }
      else ph = (i / n + ts / 4000 * (1 + i * 0.25)) % 1;
      if (prevDisp[i] != null && !held && ph < prevDisp[i] - 0.5 && audible(i)) { flash[i] = 1; ripples.push({ y: cy - R, t: ts }); }
      prevDisp[i] = ph;
      const a = ph * TAU - Math.PI / 2, x = cx + Math.cos(a) * R, y = cy + Math.sin(a) * R;
      g.beginPath(); g.arc(x, y, 6 + 9 * f + (held ? 4 : 0), 0, TAU);
      g.fillStyle = !audible(i) ? 'rgba(27,26,23,0.3)' : f > 0.25 ? '#e8432e' : '#1b1a17';
      g.fill();
      if (mixOpen) { const el = document.getElementById('num' + i); if (el) el.classList.toggle('hit', f > 0.3); }
      flash[i] = f * fade;
    }
    // Ripples spreading from each strike point on the top line.
    ripples = ripples.filter((r) => ts - r.t < 450);
    for (const r of ripples) {
      const k = (ts - r.t) / 450;
      g.strokeStyle = `rgba(232,67,46,${0.8 * (1 - k)})`; g.lineWidth = 3 * (1 - k) + 1;
      g.beginPath(); g.arc(cx, r.y, 10 + 34 * k, 0, TAU); g.stroke();
    }

    // Strips.
    const labels = [['Pull', S.pull, 'loose', 'locked'], ['Drift', S.drift, 'exact', 'wandering']];
    labels.forEach(([name, v, lo, hi], k) => {
      const y = stripTop(k);
      g.fillStyle = '#e9dfcc'; g.fillRect(0, y, W, STRIP - 3);
      g.fillStyle = 'rgba(232,67,46,0.28)'; g.fillRect(16, y + 8, (W - 32) * v, STRIP - 19);
      g.fillStyle = '#e8432e'; g.fillRect(16 + (W - 32) * v - 1.5, y + 6, 3, STRIP - 15);
      g.textAlign = 'left'; g.fillStyle = '#1b1a17'; g.font = '600 15px "Instrument Sans", system-ui, sans-serif';
      g.fillText(`${name} ${Math.round(v * 100)}`, 24, y + STRIP / 2 - 1);
      g.textAlign = 'right'; g.fillStyle = '#6f6555'; g.font = '13px "Instrument Sans", system-ui, sans-serif';
      g.fillText(`${lo} ← → ${hi}`, W - 24, y + STRIP / 2 - 1);
    });
    drawMeter();
    if (mixOpen) drawMeters();
    fxPad.draw();
    requestAnimationFrame(frame);
  }
  let meterPeak = 0;
  function drawMeter() {
    if (!master) return;
    const { peak = 0, gr = 1 } = master.meter;
    meterPeak = Math.max(peak, meterPeak * 0.92);
    const db = (v) => 20 * Math.log10(Math.max(v, 1e-5));
    const pos = (d) => clamp((d + 48) / 48, 0, 1);
    const x = 14, y = 62, w = 120, h = 4;
    g.fillStyle = 'rgba(27,26,23,0.12)'; g.fillRect(x, y, w, h);
    g.fillStyle = master.muted ? 'rgba(27,26,23,0.25)' : '#1b1a17'; g.fillRect(x, y, w * pos(db(meterPeak)), h);
    g.fillStyle = '#e8432e'; g.fillRect(x + w * pos(-1) - 1, y - 2, 2, h + 4);
    const red = -db(gr);
    if (red > 0.1) { g.fillStyle = 'rgba(232,67,46,0.9)'; g.fillRect(x + w, y + 6, -Math.min(w, red * 10), 3); }
  }
  loadPreset();
  requestAnimationFrame(frame);
  registerOffline('../../sw.js');
}
