import { registerOffline } from '../../packages/core-audio/engine.js';
import { NOTE_NAMES, SCALES as ALL_SCALES, scaleSemis } from '../../packages/core-audio/scales.js';
import { session } from '../../packages/core-audio/session.js';
import { Gestures } from '../../packages/gesture/gesture.js';
import { createFxPad } from '../../packages/core-audio/fxpad.js';
import { iconBtn, linkPanel } from '../../packages/core-audio/icons.js';
import { $, clamp, store, sliders, audioChain, muteButton, drawMeter } from '../../packages/ui/kit.js';
import { SOUNDS, params } from './sounds.js';

{
  const TAU = Math.PI * 2, ROWS = 10, MAXS = 32, LENS = [4, 8, 16, 32];
  let vo = 0; // first step on screen (32-step loops show 16 at a time on a phone)
  // Every scale in the project (shared with the other instruments, so a Session can set one key for all).
  const SCALES = Object.fromEntries(Object.keys(ALL_SCALES).map((n) => [n, scaleSemis(n)]));
  const OLD = { 'Minor pentatonic': 'Pentatonic minor', 'Major pentatonic': 'Pentatonic major' }; // names before v1.1
  const blank = () => ({ len: 16, steps: Array.from({ length: MAXS }, () => ({ r: -1, a: 0, s: 0 })) });
  const fromList = (list) => { const p = blank(); for (const [i, r, a = 0, s = 0] of list) p.steps[i] = { r, a, s }; return p; };
  const DEFAULT_PATS = [
    fromList([[0, 0, 1], [2, 0], [3, 5], [5, 4], [6, 3, 0, 1], [7, 2], [8, 0, 1], [10, 0], [12, 3, 1], [13, 4, 0, 1], [14, 5], [15, 3]]),
    fromList([[0, 0, 1, 1], [1, 0, 0, 1], [2, 0], [6, 3], [8, 2, 1, 1], [9, 2, 0, 1], [10, 2], [12, 4], [14, 1, 0, 1], [15, 0]]),
    blank(), blank(),
  ];
  const S = store('undertow.v1', {
    sound: 'moog', key: 9, scale: 'Pentatonic minor', oct: 1, tempo: 94, swing: 0.1, glide: 0, space: 0.25, volume: 0.8,
    slot: 0, chain: false, knobs: {}, pats: DEFAULT_PATS,
  });
  if (!SOUNDS[S.sound]) S.sound = 'moog';
  if (OLD[S.scale]) S.scale = OLD[S.scale];
  for (const p of S.pats) { while (p.steps.length < MAXS) p.steps.push({ r: -1, a: 0, s: 0 }); if (!LENS.includes(p.len)) p.len = LENS.reduce((a, b) => (Math.abs(b - p.len) < Math.abs(a - p.len) ? b : a)); } // up to 32 steps now
  if (!SCALES[S.scale]) S.scale = 'Pentatonic minor';
  let chain = null, node = null, ready = false, playing = false, playingSlot = S.slot, pendingSlot = null;
  const send = (m) => node?.port.postMessage(m);
  const pat = () => S.pats[S.slot];
  const sc = () => SCALES[S.scale];
  const midiOf = (r) => { const s = sc(), n = s.length; return 12 * (S.oct + 1) + S.key + 12 * Math.floor(r / n) + s[r % n] + 12 * (SOUNDS[S.sound].oct || 0); };
  const nameOf = (r) => { const s = sc(); return NOTE_NAMES[(S.key + s[r % s.length]) % 12]; };
  const knobs = () => (S.knobs[S.sound] ||= { ...SOUNDS[S.sound].k });

  // ---------- engine messages ----------
  const patMsg = (i, queued = false) => { const p = S.pats[i]; return { type: 'pat', queued, len: p.len, steps: p.steps.slice(0, p.len).map((s) => ({ m: s.r >= 0 ? midiOf(s.r) : null, a: s.a, s: s.s })) }; };
  function pushPat() { // an edit to the pattern on screen
    S.save(); syncSlots();
    if (!node) return;
    if (!playing || S.slot === playingSlot) { send(patMsg(S.slot)); playingSlot = S.slot; }
    else if (pendingSlot === S.slot) send(patMsg(S.slot, true));
  }
  const pushParams = () => send({ type: 'p', ...params(S.sound, knobs(), { glide: S.glide, level: S.volume }) });
  let joined = false; // in a Session, once following its clock
  const pushTempo = () => { send({ type: 'tempo', bpm: S.tempo, swing: S.swing }); if (joined) session.setTempo(S.tempo); };

  // ---------- deck ----------
  $('#sounds').innerHTML = Object.entries(SOUNDS).map(([id, s]) => `<button type="button" data-id="${id}" title="${s.desc}">${s.name}</button>`).join('');
  const syncSounds = () => $('#sounds').querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.id === S.sound)));
  $('#sounds').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; S.sound = b.dataset.id; S.save(); syncSounds(); syncKnobs(); pushParams(); if (S.oct != null) pushPat(); });
  const pct = (v) => Math.round(v * 100);
  const KN = [
    { id: 'tone', label: 'Tone', min: 0, max: 1, fmt: pct }, { id: 'bite', label: 'Bite', min: 0, max: 1, fmt: pct },
    { id: 'drive', label: 'Drive', min: 0, max: 1, fmt: pct }, { id: 'growl', label: 'Growl', min: 0, max: 1, fmt: pct },
    { id: 'warm', label: 'Warmth', min: 0, max: 1, fmt: pct }, { id: 'colour', label: 'Colour', min: -1, max: 1, fmt: (v) => (Math.abs(v) < 0.04 ? 'even' : v < 0 ? 'dark ' + pct(-v) : 'bright ' + pct(v)) },
    { id: 'tex', label: 'Texture', min: 0, max: 1, fmt: pct }, { id: 'decay', label: 'Decay', min: 0, max: 1, fmt: pct },
  ];
  $('#knobs').innerHTML = KN.map((k) => `<label><span>${k.label}<output id="o-${k.id}"></output></span><input id="k-${k.id}" type="range" min="0" max="1000"></label>`).join('');
  function syncKnobs() { const K = knobs(); for (const k of KN) { $('#k-' + k.id).value = 1000 * (K[k.id] - k.min) / (k.max - k.min); $('#o-' + k.id).textContent = k.fmt(K[k.id]); } }
  for (const k of KN) $('#k-' + k.id).addEventListener('input', (e) => { const K = knobs(); K[k.id] = k.min + (k.max - k.min) * e.target.value / 1000; $('#o-' + k.id).textContent = k.fmt(K[k.id]); pushParams(); S.save(); });
  // double-tap a knob's name to reset it to the sound's own setting
  $('#knobs').addEventListener('dblclick', (e) => { const inp = e.target.closest('label')?.querySelector('input'); if (!inp) return; const id = inp.id.slice(2); knobs()[id] = SOUNDS[S.sound].k[id]; syncKnobs(); pushParams(); S.save(); });

  $('#slots').innerHTML = 'ABCD'.split('').map((l, i) => `<button type="button" data-i="${i}" aria-label="Pattern ${l}">${l}</button>`).join('');
  const isEmpty = (p) => !p.steps.some((s, i) => i < p.len && s.r >= 0);
  function syncSlots() { $('#slots').querySelectorAll('button').forEach((b, i) => { b.setAttribute('aria-pressed', String(i === S.slot)); b.classList.toggle('has', !isEmpty(S.pats[i])); }); }
  $('#slots').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return; const i = +b.dataset.i; if (i === S.slot && (!playing || i === playingSlot)) return;
    S.slot = i; S.save(); syncSlots(); syncLen();
    if (!node) return;
    if (playing) { send(patMsg(i, true)); pendingSlot = i === playingSlot ? null : i; } else { send(patMsg(i)); playingSlot = i; }
  });
  iconBtn($('#play'), 'play', 'Play');
  window.__transportToggle = () => $('#play').click(); // the space bar (packages/core-audio/session.js)
  function showPlaying() { iconBtn($('#play'), playing ? 'stop' : 'play', playing ? 'Stop' : 'Play'); $('#play').setAttribute('aria-pressed', String(playing)); }
  $('#play').addEventListener('click', () => {
    if (!ready) return;
    if (joined && session.linked) { session.setRunning(!playing); return; } // in a Session, play and stop are shared
    playing = !playing;
    if (playing) { send(patMsg(S.slot)); playingSlot = S.slot; pendingSlot = null; }
    send({ type: 'play', on: playing }); iconBtn($('#play'), playing ? 'stop' : 'play', playing ? 'Stop' : 'Play'); $('#play').setAttribute('aria-pressed', String(playing));
    if (playing && S.chain) queueChain();
  });
  const recBtn = $('#rec'); let rec = false;
  recBtn.addEventListener('click', () => { rec = !rec; recBtn.setAttribute('aria-pressed', String(rec)); });

  // ---------- grooves: dice and vary ----------
  function degreeOf(semi) { const s = sc(); let best = 0; for (let i = 0; i < s.length; i++) if (Math.abs(s[i] - semi) < Math.abs(s[best] - semi)) best = i; return best; }
  function dice() {
    const p = pat(), n = sc().length, len = p.len, fifth = degreeOf(7), dens = 0.35 + Math.random() * 0.3;
    const pick = (prev) => { const u = Math.random(); if (u < 0.38) return 0; if (u < 0.52) return n; if (u < 0.7) return fifth; if (u < 0.8) return n - 1; return clamp(prev + (Math.random() < 0.5 ? -1 : 1) * (1 + (Math.random() * 2 | 0)), 0, ROWS - 1); };
    let prev = 0;
    for (let i = 0; i < MAXS; i++) p.steps[i] = { r: -1, a: 0, s: 0 };
    for (let i = 0; i < len; i++) {
      const w = i === 0 ? 1 : i % 4 === 0 ? 0.8 : i % 2 === 0 ? 0.45 + dens * 0.3 : dens * 0.8;
      if (Math.random() < w) { prev = i === 0 ? 0 : pick(prev); p.steps[i] = { r: prev, a: Math.random() < (i % 4 === 0 ? 0.4 : 0.15) ? 1 : 0, s: 0 }; }
    }
    for (let i = 0; i < len - 1; i++) { const a = p.steps[i], b = p.steps[i + 1]; if (a.r < 0) continue; if (b.r >= 0 && Math.random() < 0.16) a.s = 1; else if (b.r < 0 && Math.random() < 0.12) { b.r = a.r; a.s = 1; } }
    pushPat();
  }
  function vary() {
    const p = pat(), n = sc().length, len = p.len, notes = () => p.steps.map((s, i) => i).filter((i) => i < len && p.steps[i].r >= 0);
    for (let k = 0, m = 1 + (Math.random() * 3 | 0); k < m; k++) {
      const ns = notes(); if (!ns.length) { dice(); return; }
      const i = ns[(Math.random() * ns.length) | 0], s = p.steps[i], u = Math.random();
      if (u < 0.3 && i) s.r = clamp(s.r + (Math.random() < 0.5 ? -1 : 1), 0, ROWS - 1);
      else if (u < 0.42) s.r = s.r >= n ? s.r - n : Math.min(ROWS - 1, s.r + n);
      else if (u < 0.58) s.a ^= 1;
      else if (u < 0.72) s.s ^= 1;
      else if (u < 0.86) { const j = i + (Math.random() < 0.5 ? -1 : 1); if (j > 0 && j < len && p.steps[j].r < 0) { p.steps[j] = { ...s }; if (i) p.steps[i] = { r: -1, a: 0, s: 0 }; } }
      else { const j = (Math.random() * len) | 0; if (p.steps[j].r < 0) p.steps[j] = { r: Math.random() < 0.5 ? s.r : 0, a: 0, s: 0 }; }
    }
    pushPat();
  }
  $('#dice').addEventListener('click', dice);
  $('#mutate').addEventListener('click', vary);

  // ---------- settings ----------
  $('#key').innerHTML = NOTE_NAMES.map((nm, i) => `<option value="${i}">${nm}</option>`).join('');
  $('#scale').innerHTML = Object.keys(SCALES).map((nm) => `<option>${nm}</option>`).join('');
  $('#key').value = S.key; $('#scale').value = S.scale; $('#oct').value = S.oct; syncLen(); $('#chain').checked = S.chain;
  for (const id of ['key', 'scale', 'oct']) $('#' + id).addEventListener('change', (e) => { S[id] = id === 'scale' ? e.target.value : +e.target.value; S.save(); pushPat(); if (id !== 'oct' && joined) session.setKey(S.key, S.scale); });
  // Loop length: 4, 8, 16 or 32 steps. Growing it repeats what's there, so the groove carries on.
  $('#steps').addEventListener('input', (e) => {
    const p = pat(), old = p.len, len = LENS[+e.target.value]; if (len === old) return;
    if (len > old && !p.steps.slice(old, len).some((x) => x.r >= 0)) for (let i = old; i < len; i++) p.steps[i] = { ...p.steps[i % old] };
    p.len = len; if (vo >= len) vo = 0; syncLen(); pushPat();
  });
  $('#chain').addEventListener('change', (e) => { S.chain = e.target.checked; S.save(); if (playing && S.chain) queueChain(); });
  $('#clear').addEventListener('click', () => { const p = pat(); for (let i = 0; i < MAXS; i++) p.steps[i] = { r: -1, a: 0, s: 0 }; pushPat(); });
  $('#copy').addEventListener('click', () => { const j = (S.slot + 1) % 4; S.pats[j] = JSON.parse(JSON.stringify(pat())); S.save(); syncSlots(); });
  const SL = [
    { id: 'tempo', label: 'Tempo', min: 60, max: 180, def: 94, fmt: (v) => Math.round(v) + ' bpm' },
    { id: 'swing', label: 'Swing', min: 0, max: 0.4, def: 0.1, fmt: (v) => Math.round(v * 250) + '%' },
    { id: 'glide', label: 'Glide', min: 0, max: 0.3, def: 0, fmt: (v) => (v < 0.005 ? 'off' : Math.round(v * 1000) + ' ms') },
    { id: 'space', label: 'Space', min: 0, max: 1, def: 0.25 },
    { id: 'volume', label: 'Volume', min: 0, max: 1, def: 0.8 },
  ];
  const setSlider = sliders($('#sliders'), SL, S, (id) => { if (id === 'tempo' || id === 'swing') { S.tempo = Math.round(S.tempo); pushTempo(); } else if (id === 'space') chain?.setSpace(S.space); else pushParams(); });
  $('#tune').addEventListener('click', () => $('#sheet').classList.toggle('open'));
  $('#close').addEventListener('click', () => $('#sheet').classList.remove('open'));
  iconBtn($('#fxBtn'), 'fx', 'Effects pad'); iconBtn($('#tune'), 'settings', 'Settings'); linkPanel($('#tune'), $('#sheet'));
  muteButton($('#mute'), () => chain?.master, iconBtn);
  const fxPad = createFxPad({ button: $('#fxBtn'), mount: $('#fx'), storageKey: 'undertow.fx', colour: [232, 116, 63], beat: () => 60 / S.tempo });
  syncSounds(); syncKnobs(); syncSlots();

  // ---------- chain ----------
  function queueChain() {
    for (let k = 1; k <= 4; k++) { const j = (playingSlot + k) % 4; if (!isEmpty(S.pats[j])) { if (j !== playingSlot) { send(patMsg(j, true)); pendingSlot = j; } return; } }
  }
  // ---------- state from the engine ----------
  let st = { step: -1, amp: 0, f: 55, t: 0 }, stAt = 0;
  function onState(m) {
    st = m; stAt = performance.now();
    if (m.wrap) {
      if (pendingSlot != null) { playingSlot = pendingSlot; pendingSlot = null; if (S.chain) { S.slot = playingSlot; syncLen(); syncSlots(); } }
      if (S.chain && playing) queueChain();
    }
  }

  async function begin() {
    try {
      chain = await audioChain(fxPad);
      await chain.addWorklet(new URL('./undertow.worklet.js', import.meta.url).href);
      node = new AudioWorkletNode(chain.ctx, 'undertow', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2] });
      node.connect(chain.input); node.port.onmessage = (e) => onState(e.data);
      pushParams(); pushTempo(); send(patMsg(S.slot)); playingSlot = S.slot;
      chain.setSpace(S.space);
      $('#intro').remove(); $('#mute').disabled = false; ready = true; layout();
      if (session) { // join the session: its clock (tempo, bars, play/stop) and its key
        session.on('clock', (c) => {
          if (c.linked === false) { send({ type: 'clock', clock: null }); playing = false; showPlaying(); return; } // the Session closed
          S.tempo = c.bpm; setSlider('tempo', c.bpm);
          if (c.running && !playing) { send(patMsg(S.slot)); playingSlot = S.slot; pendingSlot = null; }
          send({ type: 'tempo', bpm: S.tempo, swing: S.swing }); send({ type: 'clock', clock: { ...c } });
          if (c.running !== playing) { playing = c.running; showPlaying(); if (playing && S.chain) queueChain(); }
        });
        session.on('key', (k) => { if (k.key === S.key && k.scale === S.scale) return; S.key = k.key; if (SCALES[k.scale]) S.scale = k.scale; $('#key').value = S.key; $('#scale').value = S.scale; S.save(); pushPat(); });
        joined = true;
      }
    } catch (err) { console.error(err); $('#err').textContent = 'Audio could not start: ' + (err?.message || err); }
  }
  $('#begin').addEventListener('click', begin);

  // ---------- geometry ----------
  const cv = $('#stage'), g = cv.getContext('2d');
  function syncLen() { const k = LENS.indexOf(pat().len); $('#steps').value = k < 0 ? 2 : k; $('#steps').nextElementSibling.textContent = pat().len; if (vo >= pat().len) vo = 0; }
  let W = 0, H = 0, DPR = 1, gx0 = 34, gx1 = 0, gy0 = 92, gy1 = 0, ky0 = 0, ky1 = 0;
  function layout() {
    DPR = Math.min(2, devicePixelRatio || 1); W = innerWidth; H = innerHeight;
    cv.width = Math.round(W * DPR); cv.height = Math.round(H * DPR); g.setTransform(DPR, 0, 0, DPR, 0, 0);
    const deckTop = $('#deck').getBoundingClientRect().top || H - 300;
    ky1 = deckTop - 6; ky0 = ky1 - 50; gy1 = ky0 - 16; gy0 = 92; gx0 = 34; gx1 = W - 12;
  }
  addEventListener('resize', layout); layout(); setTimeout(layout, 300);
  // 32 steps don't fit a phone: show 16 at a time, with page tabs (wide screens show them all).
  const len = () => pat().len, vc = () => (len() > 16 && W < 640 ? 16 : len()), paged = () => vc() < len();
  const cw = () => (gx1 - gx0) / vc(), rh = () => (gy1 - gy0) / ROWS;
  const colX = (c) => gx0 + (c - vo + 0.5) * cw(), rowY = (r) => gy1 - (r + 0.5) * rh();
  const cellAt = (x, y) => ({ c: vo + clamp(Math.floor((x - gx0) / cw()), 0, vc() - 1), r: clamp(Math.floor((gy1 - y) / rh()), 0, ROWS - 1) });
  const pageTab = (k) => ({ x: W - 12 - (2 - k) * 62, y: 60, w: 58, h: 26 });
  const pageAt = (x, y) => { if (!paged()) return -1; for (let k = 0; k < 2; k++) { const t = pageTab(k); if (x >= t.x && x <= t.x + t.w && y >= t.y - 6 && y <= t.y + t.h + 6) return k; } return -1; };
  const keyAt = (x) => clamp(Math.floor((x - 10) / ((W - 20) / ROWS)), 0, ROWS - 1);
  const inGrid = (x, y) => y >= gy0 - 6 && y <= gy1 + 6 && x >= gx0 - 10, inKeys = (y) => y >= ky0 - 4 && y <= ky1 + 6;

  // ---------- touch ----------
  const preview = (r, on) => { if (!playing) send({ type: 'live', m: midiOf(r), on, vel: 0.8 }); };
  const liveKeys = new Map(); // pointer id → row
  function recWrite(r, data) { // write a live note at the nearest step
    if (!rec || !playing || st.step < 0) return;
    const p = pat(), stepDur = 60 / S.tempo / 4, pos = st.step + (performance.now() - stAt) / 1000 / stepDur, i = Math.round(pos) % p.len;
    if (data.recStep != null && data.recStep !== i && (data.recStep + 1) % p.len === i) p.steps[data.recStep].s = 1; // sliding along the keys: glide
    p.steps[i] = { r, a: 0, s: 0 }; data.recStep = i; data.recAt = pos; pushPat();
  }
  function recRelease(data) {
    if (!rec || !playing || data.recStep == null) return;
    const p = pat(), stepDur = 60 / S.tempo / 4, pos = st.step + (performance.now() - stAt) / 1000 / stepDur;
    const held = Math.round(pos - data.recAt); // held for several steps: hold the note across them
    for (let k = 1; k < Math.min(held, p.len); k++) { const a = (data.recStep + k - 1) % p.len, b = (data.recStep + k) % p.len; p.steps[a].s = 1; p.steps[b] = { r: p.steps[data.recStep].r, a: 0, s: 0 }; }
    pushPat();
  }
  const gest = new Gestures(cv, {
    onDown(p) {
      if (!ready) return;
      if (inKeys(p.y)) { const r = keyAt(p.x); liveKeys.set(p.id, r); p.data = { key: r }; send({ type: 'live', m: midiOf(r), on: true, vel: 0.85 }); recWrite(r, p.data); return; }
      const pg = pageAt(p.x, p.y); if (pg >= 0) { vo = pg * 16; return; }
      if (!inGrid(p.x, p.y)) return;
      const { c, r } = cellAt(p.x, p.y), s = pat().steps[c];
      const existing = s.r === r;
      if (!existing) { pat().steps[c] = { r, a: 0, s: s.s }; pushPat(); }
      Object.assign(p.data, { grid: true, c, r, existing, moved: false, t0: performance.now() });
      preview(r, true);
      p.data.timer = setTimeout(() => { if (!p.data.moved && gest.pointers.has(p.id)) { pat().steps[p.data.c].a ^= 1; p.data.accented = true; pushPat(); } }, 380);
    },
    onMove(p) {
      const d = p.data;
      if (d.key != null) { const r = keyAt(p.x); if (r !== d.key) { d.key = r; send({ type: 'live', m: midiOf(r), on: true, vel: 0.85 }); recWrite(r, d); } return; }
      if (!d.grid) return;
      const { c, r } = cellAt(p.x, p.y), P = pat();
      if (c === d.c && r !== d.r) { // drag up or down: move the note to another string
        P.steps[c].r = r; d.r = r; d.moved = true; d.existing = false; preview(r, true); pushPat();
      } else if (c > d.c) { // draw right: join to the next steps (same string holds, another slides)
        for (let k = d.c; k < c; k++) { P.steps[k].s = 1; const keep = P.steps[k + 1]; P.steps[k + 1] = { r: k + 1 === c ? r : d.r, a: keep.r >= 0 ? keep.a : 0, s: k + 1 < c ? 1 : keep.s }; }
        d.c = c; if (r !== d.r) preview(r, true); d.r = r; d.moved = true; d.existing = false; pushPat();
      }
    },
    onUp(p) {
      const d = p.data;
      if (d.key != null) { send({ type: 'live', m: midiOf(d.key), on: false }); recRelease(d); liveKeys.delete(p.id); return; }
      if (!d.grid) return;
      clearTimeout(d.timer); preview(d.r, false);
      if (d.existing && !d.moved && !d.accented) { const P = pat(); P.steps[d.c] = { r: -1, a: 0, s: 0 }; pushPat(); } // tap a note again to remove it
    },
  });

  // ---------- drawing ----------
  let wob = 0;
  function frame(now) {
    g.fillStyle = '#16110f'; g.fillRect(0, 0, W, H);
    const P = pat(), L = P.len, CW = cw(), RH = rh(), showing = !playing || S.slot === playingSlot, V0 = vo, V1 = Math.min(L, vo + vc());
    // beats and the playhead
    for (let c = V0; c < V1; c++) if (c % 4 === 0) { g.fillStyle = 'rgba(244,233,223,0.035)'; g.fillRect(gx0 + (c - V0) * CW, gy0, CW, gy1 - gy0); }
    if (paged()) for (let k = 0; k < 2; k++) { // page tabs; a dot shows where the playhead is
      const t = pageTab(k), on = vo === k * 16, here = showing && st.step >= 0 && Math.floor(st.step / 16) === k;
      g.fillStyle = on ? 'rgba(232,116,63,0.85)' : 'rgba(244,233,223,0.07)'; g.beginPath(); g.roundRect(t.x, t.y, t.w, t.h, 13); g.fill();
      g.fillStyle = on ? '#2a0f02' : 'rgba(244,233,223,0.75)'; g.font = '600 12px "Instrument Sans", system-ui, sans-serif'; g.textAlign = 'center'; g.fillText(k ? '17–32' : '1–16', t.x + t.w / 2 - (here ? 4 : 0), t.y + 17);
      if (here) { g.beginPath(); g.arc(t.x + t.w - 9, t.y + t.h / 2, 3, 0, TAU); g.fill(); }
    }
    if (st.step >= V0 && st.step < V1 && showing) { const x = gx0 + (st.step - V0) * CW; const gr = g.createLinearGradient(x, 0, x + CW, 0); gr.addColorStop(0, 'rgba(232,116,63,0.06)'); gr.addColorStop(0.5, 'rgba(232,116,63,0.2)'); gr.addColorStop(1, 'rgba(232,116,63,0.06)'); g.fillStyle = gr; g.fillRect(x, gy0, CW, gy1 - gy0); }
    // strings: thick at the bottom; the sounding one vibrates
    wob += 0.9;
    const midiNow = 12 * Math.log2(st.f / 440) + 69;
    let soundingRow = -1; if (st.amp > 0.01) { let bd = 0.6; for (let r = 0; r < ROWS; r++) { const dd = Math.abs(midiOf(r) - midiNow); if (dd < bd) { bd = dd; soundingRow = r; } } }
    g.font = '11px "Instrument Sans", system-ui, sans-serif'; g.textAlign = 'center';
    for (let r = 0; r < ROWS; r++) {
      const y = rowY(r), th = 3.4 - r * 0.25, isRoot = r % sc().length === 0;
      g.fillStyle = isRoot ? 'rgba(232,116,63,0.85)' : 'rgba(171,154,140,0.75)'; g.fillText(nameOf(r), 16, y + 4);
      g.lineWidth = th; g.strokeStyle = r === soundingRow ? 'rgba(255,196,150,0.75)' : `rgba(214,170,130,${isRoot ? 0.32 : 0.2})`;
      g.beginPath();
      if (r === soundingRow) { const A = Math.min(RH * 0.35, st.amp * RH * 0.5); for (let x = gx0; x <= gx1; x += 3) { const u = (x - gx0) / (gx1 - gx0); const yy = y + A * Math.sin(Math.PI * u) * Math.sin(wob + u * 9) ; x === gx0 ? g.moveTo(x, yy) : g.lineTo(x, yy); } }
      else { g.moveTo(gx0, y); g.lineTo(gx1, y); }
      g.stroke();
    }
    // joins: holds and slides
    const rad = Math.min(CW, RH) * 0.3;
    for (let c = V0; c < V1 - 1; c++) {
      const a = P.steps[c], b = P.steps[c + 1]; if (a.r < 0 || !a.s || b.r < 0) continue;
      const x0 = colX(c), y0 = rowY(a.r), x1 = colX(c + 1), y1 = rowY(b.r);
      g.strokeStyle = 'rgba(232,116,63,0.75)'; g.lineWidth = a.r === b.r ? rad * 1.3 : 3; g.lineCap = 'round';
      g.beginPath(); g.moveTo(x0, y0); if (a.r === b.r) g.lineTo(x1, y1); else g.bezierCurveTo((x0 + x1) / 2, y0, (x0 + x1) / 2, y1, x1, y1); g.stroke();
    }
    // notes
    for (let c = V0; c < V1; c++) {
      const s = P.steps[c]; if (s.r < 0) continue;
      const x = colX(c), y = rowY(s.r), hot = showing && c === st.step && playing;
      g.beginPath(); g.arc(x, y, rad * (s.a ? 1.15 : 0.9) * (hot ? 1.15 : 1), 0, TAU);
      g.fillStyle = s.a ? (hot ? '#ffd2a8' : '#f08a4f') : (hot ? '#f4b086' : 'rgba(232,116,63,0.6)'); g.fill();
      if (s.a) { g.beginPath(); g.arc(x, y, rad * 1.5, 0, TAU); g.strokeStyle = 'rgba(240,138,79,0.5)'; g.lineWidth = 1.2; g.stroke(); }
    }
    // keys
    const KW = (W - 20) / ROWS, held = new Set(liveKeys.values());
    for (let k = 0; k < ROWS; k++) {
      const x = 10 + k * KW, on = held.has(k), isRoot = k % sc().length === 0;
      g.fillStyle = on ? 'rgba(232,116,63,0.85)' : isRoot ? 'rgba(232,116,63,0.16)' : 'rgba(244,233,223,0.06)';
      g.beginPath(); g.roundRect(x + 2, ky0, KW - 4, ky1 - ky0, 9); g.fill();
      g.fillStyle = on ? '#2a0f02' : 'rgba(244,233,223,0.7)'; g.fillText(nameOf(k), x + KW / 2, ky1 - 10);
    }
    if (rec && playing) { g.fillStyle = '#d8402f'; g.beginPath(); g.arc(gx1 - 6, gy0 - 12, 4, 0, TAU); g.fill(); }
    const tg = g.createLinearGradient(0, 0, 0, 90); tg.addColorStop(0, 'rgba(22,17,15,0.95)'); tg.addColorStop(1, 'rgba(22,17,15,0)'); g.fillStyle = tg; g.fillRect(0, 0, W, 90);
    drawMeter(g, chain?.master, 14, 62, '#f4e9df', 'rgb(232,116,63)');
    fxPad.draw();
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
  registerOffline('../../sw.js');
}
