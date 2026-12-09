import { registerOffline } from '../../packages/core-audio/engine.js';
import { NOTE_NAMES, SCALES, midiToHz } from '../../packages/core-audio/scales.js';
import { createFxPad } from '../../packages/core-audio/fxpad.js';
import { iconBtn, linkPanel } from '../../packages/core-audio/icons.js';
import { $, clamp, store, sliders, audioChain, muteButton, drawMeter } from '../../packages/ui/kit.js';
import { session, followTransport } from '../../packages/core-audio/session.js';

// Tines: lo-fi electric piano. Chord pads in the key, strings to strum the held chord, and
// progressions that play themselves on the bar (in a Session, on the session's clock).
{
  const TAU = Math.PI * 2;
  const S = store('tines.v1', { key: 5, scale: 'Major', oct: 3, colour: 4, prog: 'off', rhythm: 'comp', hold: false, tempo: 78 });
  const SL = [
    { id: 'tone', label: 'Tone', min: 0, max: 1, def: 0.45 },
    { id: 'decay', label: 'Decay', min: 0, max: 1, def: 0.55 },
    { id: 'bark', label: 'Drive', min: 0, max: 1, def: 0.35 },
    { id: 'trem', label: 'Tremolo', min: 0, max: 1, def: 0.3 },
    { id: 'wow', label: 'Wow', min: 0, max: 1, def: 0.4 },
    { id: 'dust', label: 'Dust', min: 0, max: 1, def: 0.3 },
    { id: 'space', label: 'Space', min: 0, max: 1, def: 0.35 },
    { id: 'volume', label: 'Volume', min: 0, max: 1, def: 0.8 },
    { id: 'tempo', label: 'Tempo', min: 50, max: 140, def: 78, fmt: (v) => Math.round(v) + ' bpm' },
  ];
  const setSlider = sliders($('#sliders'), SL, S, (id, v) => {
    if (id === 'tempo') { S.tempo = Math.round(v); if (joined) session.setTempo(S.tempo); else if (own) restartOwn(); }
    else apply();
  });
  const scaleList = Object.keys(SCALES).filter((k) => SCALES[k].semis);
  if (!scaleList.includes(S.scale)) S.scale = 'Major';
  $('#key').innerHTML = NOTE_NAMES.map((n, i) => `<option value="${i}">${n}</option>`).join('');
  $('#scale').innerHTML = scaleList.map((n) => `<option>${n}</option>`).join('');
  const syncSelects = () => { $('#key').value = S.key; $('#scale').value = S.scale; $('#oct').value = S.oct; $('#colour').value = S.colour; $('#rhythm').value = S.rhythm; $('#prog').value = S.prog; };
  for (const id of ['key', 'scale', 'oct']) $('#' + id).addEventListener('change', (e) => {
    S[id] = id === 'scale' ? e.target.value : +e.target.value; S.save(); rebuild();
    if (id !== 'oct') session?.setKey(S.key, S.scale);
  });
  $('#colour').addEventListener('change', (e) => { S.colour = +e.target.value; S.save(); rebuild(); });
  $('#rhythm').addEventListener('change', (e) => { S.rhythm = e.target.value; S.save(); reschedule(); });
  $('#tune').addEventListener('click', () => $('#sheet').classList.toggle('open'));
  $('#close').addEventListener('click', () => $('#sheet').classList.remove('open'));
  iconBtn($('#fxBtn'), 'fx', 'Effects pad'); iconBtn($('#tune'), 'settings', 'Settings'); linkPanel($('#tune'), $('#sheet'));
  let chain = null, node = null, gate = null, joined = false;
  muteButton($('#mute'), () => chain?.master, iconBtn);
  const bpmNow = () => (joined ? session.clock.bpm : S.tempo);
  const fxPad = createFxPad({ button: $('#fxBtn'), mount: $('#fx'), storageKey: 'tines.fx', colour: [233, 164, 106], beat: () => 60 / bpmNow() });
  const send = (m) => node?.port.postMessage(m);
  function apply() { if (!node) return; send({ type: 'params', p: { tone: S.tone, decay: S.decay, bark: S.bark, trem: S.trem, wow: S.wow, dust: S.dust, level: S.volume } }); chain.setSpace(S.space); }

  // ---------- chords: stacked thirds of the scale (every other note), root doubled an octave down ----------
  const sc = () => SCALES[S.scale].semis;
  const base = () => 12 * (S.oct + 1) + S.key; // the key note in the chosen octave
  function chord(d) {
    const s = sc(), n = s.length, at = (k) => s[(d + k) % n] + 12 * Math.floor((d + k) / n);
    const root = at(0), tones = []; for (let k = 0; k < S.colour; k++) tones.push(at(2 * k) - root);
    const midi = [base() + root - 12, ...tones.map((t) => base() + root + t)]; // bass, then the chord
    return { d, root, tones, midi, name: nameOf(root, tones), roman: romanOf(d, n, tones) };
  }
  function nameOf(root, tones) {
    const has = (x) => tones.some((t) => ((t % 12) + 12) % 12 === x), r = NOTE_NAMES[(S.key + root) % 12];
    const min = has(3) && !has(4), maj = has(4), dim5 = has(6) && !has(7), aug5 = has(8) && !has(7) && maj;
    let q = maj ? (aug5 ? '+' : '') : min ? (dim5 ? 'dim' : 'm') : has(5) ? 'sus4' : has(2) ? 'sus2' : '';
    if (tones.length >= 4) {
      const s7 = has(11) ? 'maj7' : has(10) ? '7' : has(9) ? '6' : '';
      if (q === 'dim' && has(10)) q = 'm7♭5'; else if (q === 'dim' && has(9)) q = 'dim7';
      else if (s7) q = q === '+' ? '+' + s7 : q === 'm' ? (s7 === 'maj7' ? 'm(maj7)' : 'm' + s7) : q.startsWith('sus') ? s7 + q : s7;
    }
    if (tones.length >= 5) { const ninth = tones[4] % 12; const nine = ninth === 2 ? '9' : ninth === 1 ? '♭9' : ninth === 3 ? '♯9' : ''; if (nine) q = /7|6/.test(q) ? q.replace(/maj7|7|6/, (m) => (m === '6' ? '6/9' : nine === '9' ? m.replace('7', '9') : m + nine)) : q + 'add' + nine; }
    return r + q;
  }
  function romanOf(d, n, tones) {
    if (n !== 7) return String(d + 1);
    const R = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII'][d], third = ((tones[1] % 12) + 12) % 12;
    return third === 3 ? R.toLowerCase() + (((tones[2] % 12) + 12) % 12 === 6 ? '°' : '') : R;
  }
  // Progressions as scale degrees (0 = the key chord); for scales with other than 7 notes they wrap.
  const PROGS = [
    ['off', 'No progression', null],
    ['251', 'ii · V · I', [1, 4, 0, 0]],
    ['4321', 'IV · iii · ii · I', [3, 2, 1, 0]],
    ['6415', 'vi · IV · I · V', [5, 3, 0, 4]],
    ['1625', 'I · vi · ii · V', [0, 5, 1, 4]],
    ['2536', 'ii · V · iii · vi', [1, 4, 2, 5]],
    ['1436', 'I · IV · iii · vi', [0, 3, 2, 5]],
    ['14', 'I · IV, slowly', [0, 0, 3, 3]],
  ];
  $('#prog').innerHTML = PROGS.map(([id, label]) => `<option value="${id}">${label}</option>`).join('');
  if (!PROGS.some(([id]) => id === S.prog)) S.prog = 'off';
  const progList = () => PROGS.find(([id]) => id === S.prog)[2];

  // ---------- pads ----------
  let chords = [], cur = 0, strings = [];
  function rebuild() {
    const n = sc().length; chords = Array.from({ length: n }, (_, d) => chord(d));
    cur = Math.min(cur, n - 1);
    $('#pads').style.setProperty('--cols', n > 5 ? Math.ceil(n / 2) : n);
    $('#pads').innerHTML = chords.map((c, d) => `<button type="button" data-d="${d}" aria-label="${c.name}">${d < 9 ? `<i aria-hidden="true">${d + 1}</i>` : ''}<b>${c.name}</b><small>${c.roman}</small></button>`).join('');
    syncPads(); layoutStrings(); syncSelects(); reschedule();
  }
  function syncPads() { $('#pads').querySelectorAll('button').forEach((b, d) => { b.classList.toggle('on', padNotes.size > 0 && d === cur); b.classList.toggle('next', d === progAt); }); }
  const padNotes = new Map(); // id → midi of the pad chord sounding now
  const pan = (m, lo, hi) => clamp(((m - lo) / Math.max(1, hi - lo) - 0.5) * 0.7, -0.4, 0.4);
  function playChord(d, vel, at = null) {
    const c = chords[d]; if (!c) return; cur = d;
    const ids = new Map(c.midi.map((m) => ['c' + m, m]));
    for (const [id] of padNotes) if (!ids.has(id)) send({ type: 'off', id });
    const lo = c.midi[0], hi = c.midi[c.midi.length - 1];
    c.midi.forEach((m, k) => send({ type: 'on', id: 'c' + m, f: midiToHz(m), vel: vel * (k === 0 ? 0.85 : 1 - k * 0.04), pan: pan(m, lo, hi), ...(at != null ? { at: at + k * 0.011 } : {}) }));
    padNotes.clear(); for (const [id, m] of ids) padNotes.set(id, m);
    releaseStringsNotIn(c); layoutStrings(); syncPads();
  }
  function releaseChord() { for (const [id] of padNotes) send({ type: 'off', id }); padNotes.clear(); syncPads(); }
  let downPad = null;
  $('#pads').addEventListener('pointerdown', (e) => {
    const b = e.target.closest('button'); if (!b || !node) return; e.preventDefault();
    const d = +b.dataset.d, r = b.getBoundingClientRect(), vel = clamp(0.5 + 0.45 * (1 - (e.clientY - r.top) / r.height), 0.45, 0.95);
    if (S.hold && padNotes.size && cur === d && downPad == null) { releaseChord(); return; } // tap a held chord again to let it go
    downPad = { d, id: e.pointerId }; playChord(d, vel);
  });
  const padUp = (e) => { if (!downPad || downPad.id !== e.pointerId) return; const d = downPad.d; downPad = null; if (!S.hold && cur === d) releaseChord(); };
  addEventListener('pointerup', padUp); addEventListener('pointercancel', padUp);
  const syncHold = () => $('#hold').setAttribute('aria-pressed', String(!!S.hold));
  $('#hold').addEventListener('click', () => { S.hold = !S.hold; S.save(); syncHold(); if (!S.hold && downPad == null) releaseChord(); }); syncHold();

  // ---------- strings: the notes of the current chord across three octaves; swipe to strum ----------
  const cv = $('#stage'), g = cv.getContext('2d');
  let W = 0, H = 0, DPR = 1, top = 90, bot = 220;
  function layout() {
    DPR = Math.min(2, devicePixelRatio || 1); W = innerWidth; H = innerHeight;
    cv.width = Math.round(W * DPR); cv.height = Math.round(H * DPR); g.setTransform(DPR, 0, 0, DPR, 0, 0);
    const pads = $('#pads').getBoundingClientRect(); bot = pads.height ? H - pads.top + 14 : 220;
    layoutStrings();
  }
  function layoutStrings() {
    const c = chords[cur]; if (!c) return;
    const pcs = new Set(c.midi.map((m) => m % 12)), lo = base() + c.root - 12, list = [];
    for (let m = lo; m <= lo + 36; m++) if (pcs.has(m % 12)) list.push(m);
    const old = new Map(strings.map((s) => [s.m, s]));
    const pad = Math.max(18, W * 0.06), span = W - pad * 2;
    strings = list.map((m, i) => ({ m, x: pad + span * (list.length === 1 ? 0.5 : i / (list.length - 1)), hit: old.get(m)?.hit || 0, amp: old.get(m)?.amp || 0 }));
  }
  const stringIds = new Set();
  function releaseStringsNotIn(c) { const pcs = new Set(c.midi.map((m) => m % 12)); for (const id of [...stringIds]) { const m = +id.slice(1); if (!pcs.has(m % 12)) { send({ type: 'off', id }); stringIds.delete(id); } } }
  function pluck(s, vel) {
    if (!node) return; const id = 's' + s.m; stringIds.add(id);
    send({ type: 'on', id, f: midiToHz(s.m), vel, pan: clamp((s.x / W - 0.5) * 0.8, -0.4, 0.4) }); s.hit = performance.now(); s.amp = vel;
  }
  addEventListener('resize', layout);

  // ---------- computer keyboard: 1–9 play the pads, two letter rows are the strings, arrows strum ----------
  // Keys by position (e.code), so they sit in the same place on any layout. M is left out: it mutes.
  const STRING_KEYS = ['KeyZ', 'KeyX', 'KeyC', 'KeyV', 'KeyB', 'KeyN', 'Comma', 'Period', 'Slash', 'KeyQ', 'KeyW', 'KeyE', 'KeyR', 'KeyT', 'KeyY', 'KeyU', 'KeyI', 'KeyO', 'KeyP', 'BracketLeft', 'BracketRight'];
  const typingIn = (t) => t && (t.isContentEditable || /^(INPUT|SELECT|TEXTAREA)$/.test(t.tagName));
  let keyPad = null; // the digit holding a chord down
  addEventListener('keydown', (e) => {
    if (!node || e.ctrlKey || e.metaKey || e.altKey || typingIn(e.target)) return;
    const vel = e.shiftKey ? 0.95 : 0.72; // Shift plays harder
    const dm = /^(?:Digit|Numpad)([1-9])$/.exec(e.code);
    if (dm) {
      e.preventDefault(); if (e.repeat) return; const d = +dm[1] - 1; if (!chords[d]) return;
      if (S.hold && padNotes.size && cur === d && keyPad == null && downPad == null) { releaseChord(); return; }
      keyPad = d; playChord(d, vel); return;
    }
    const si = STRING_KEYS.indexOf(e.code);
    if (si >= 0) { e.preventDefault(); if (!e.repeat && strings[si]) pluck(strings[si], vel - 0.05); return; }
    if (e.code === 'ArrowUp' || e.code === 'ArrowDown') { // strum the strings, low to high or high to low
      e.preventDefault(); if (e.repeat) return;
      const list = e.code === 'ArrowUp' ? strings : [...strings].reverse();
      list.forEach((st, k) => setTimeout(() => pluck(st, vel - 0.12), k * 18));
      return;
    }
    if (e.code === 'KeyH' && !e.repeat) { e.preventDefault(); $('#hold').click(); }
  });
  addEventListener('keyup', (e) => {
    const dm = /^(?:Digit|Numpad)([1-9])$/.exec(e.code); if (!dm || keyPad !== +dm[1] - 1) return;
    keyPad = null; if (!S.hold && downPad == null && cur === +dm[1] - 1) releaseChord();
  });
  addEventListener('blur', () => { if (keyPad != null) { keyPad = null; if (!S.hold && downPad == null) releaseChord(); } });
  const fingers = new Map();
  cv.addEventListener('pointerdown', (e) => {
    if (!node || e.clientY < top - 20 || e.clientY > H - bot) return;
    try { cv.setPointerCapture(e.pointerId); } catch {}
    fingers.set(e.pointerId, { x: e.clientX, t: performance.now() });
    let best = null, bd = 26; for (const s of strings) { const dd = Math.abs(s.x - e.clientX); if (dd < bd) { bd = dd; best = s; } }
    if (best) pluck(best, 0.7);
  });
  cv.addEventListener('pointermove', (e) => {
    const f = fingers.get(e.pointerId); if (!f) return;
    const now = performance.now(), x0 = f.x, x1 = e.clientX, sp = Math.abs(x1 - x0) / Math.max(1, now - f.t); // px per ms
    const vel = clamp(0.4 + sp * 0.35, 0.4, 1);
    for (const s of strings) if ((s.x > Math.min(x0, x1) && s.x <= Math.max(x0, x1))) pluck(s, vel);
    f.x = x1; f.t = now;
  });
  const fingerUp = (e) => fingers.delete(e.pointerId);
  cv.addEventListener('pointerup', fingerUp); cv.addEventListener('pointercancel', fingerUp);

  // ---------- progressions on the bar line ----------
  // The clock: the Session's when there is one; otherwise our own, started by choosing a progression (or space).
  let own = null, progAt = -1, upTo = -1, timer = null;
  const clockNow = () => (joined ? (session.clock.running ? session.clock : null) : own);
  const beatToTime = (c, b) => c.at + (b - c.beat) * 60 / c.bpm;
  const beatOf = (c) => c.beat + (chain.ctx.currentTime - c.at) * c.bpm / 60;
  function restartOwn() { own = S.prog !== 'off' && ownRun ? { bpm: S.tempo, beat: 0, at: chain.ctx.currentTime + 0.08 } : null; reschedule(); }
  let ownRun = true; // on its own, a progression runs until the space bar stops it
  function reschedule() { if (!node) return; send({ type: 'clearQueue' }); const c = clockNow(); upTo = c ? Math.max(c.beat, beatOf(c)) : -1; progAt = -1; syncPads(); }
  function template() { // beats within a chord's span: [beat, 'on'|'off', vel]
    const two = S.rhythm.endsWith('2'), comp = S.rhythm.startsWith('comp'), len = two ? 8 : 4, ev = [];
    if (comp) for (let b = 0; b < len; b += 4) ev.push([b, 'on', 0.72], [b + 1.25, 'off'], [b + 1.5, 'on', 0.55], [b + 3.6, 'off']);
    else ev.push([0, 'on', 0.62], [len - 0.08, 'off']);
    return { len, ev };
  }
  function tick() {
    const c = node && S.prog !== 'off' ? clockNow() : null; if (!c) { if (progAt !== -1) { progAt = -1; syncPads(); } return; }
    const list = progList(), T = template(), now = beatOf(c), horizon = now + 0.25 * c.bpm / 60;
    if (upTo < 0) upTo = now;
    const k0 = Math.floor(upTo / T.len), k1 = Math.floor(horizon / T.len);
    for (let k = k0; k <= k1; k++) {
      const d = list[((k % list.length) + list.length) % list.length] % chords.length;
      for (const [b, type, vel] of T.ev) {
        const beat = k * T.len + b; if (beat < upTo || beat >= horizon) continue;
        const at = beatToTime(c, beat);
        if (type === 'on') playChordAt(d, vel, at); else for (const m of chords[d].midi) send({ type: 'off', id: 'q' + m, at });
      }
    }
    upTo = horizon;
    const pd = list[((Math.floor(now / T.len) % list.length) + list.length) % list.length] % chords.length;
    if (pd !== progAt) { progAt = pd; syncPads(); }
  }
  function playChordAt(d, vel, at) {
    const c = chords[d], lo = c.midi[0], hi = c.midi[c.midi.length - 1];
    c.midi.forEach((m, k) => send({ type: 'on', id: 'q' + m, f: midiToHz(m), vel: vel * (k === 0 ? 0.85 : 1 - k * 0.04), pan: pan(m, lo, hi), at: at + k * 0.014 }));
    setTimeout(() => { if (cur !== d && !padNotes.size) { cur = d; layoutStrings(); syncPads(); } }, Math.max(0, (at - chain.ctx.currentTime) * 1000));
  }
  function stopProg() { send({ type: 'clearQueue' }); for (const c of chords) for (const m of c.midi) send({ type: 'off', id: 'q' + m }); upTo = -1; }
  $('#prog').addEventListener('change', (e) => {
    S.prog = e.target.value; S.save(); stopProg();
    ownRun = true; if (!joined) restartOwn(); else reschedule();
    window.__transportToggle = !joined && S.prog !== 'off' ? toggleOwn : undefined;
  });
  function toggleOwn() { ownRun = !ownRun; if (!ownRun) stopProg(); restartOwn(); }

  // ---------- start ----------
  async function begin() {
    try {
      chain = await audioChain(fxPad);
      await chain.addWorklet(new URL('./tines.worklet.js', import.meta.url).href);
      node = new AudioWorkletNode(chain.ctx, 'tines', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2] });
      gate = new GainNode(chain.ctx); node.connect(gate).connect(chain.input);
      apply(); rebuild(); layout();
      if (session) {
        session.on('key', (k) => {
          const scl = SCALES[k.scale]?.semis ? k.scale : S.scale; if (k.key === S.key && scl === S.scale) return;
          S.key = k.key; S.scale = scl; S.save(); rebuild();
        });
        session.on('clock', (c) => {
          const was = joined; joined = c.linked !== false;
          if (joined) setSlider('tempo', c.bpm); else if (was) { setSlider('tempo', S.tempo); restartOwn(); }
          window.__transportToggle = !joined && S.prog !== 'off' ? toggleOwn : undefined;
          reschedule();
        });
        followTransport((on) => { // pause and stop: dampers down, the dust settles; play brings the dust back
          if (!on) { stopProg(); releaseChord(); for (const id of stringIds) send({ type: 'off', id }); stringIds.clear(); }
          send({ type: 'dust', on });
        });
      }
      if (!joined) restartOwn();
      window.__transportToggle = !joined && S.prog !== 'off' ? toggleOwn : undefined;
      timer = setInterval(tick, 25);
      $('#mute').disabled = false; $('#intro').remove();
    } catch (err) { console.error(err); $('#err').textContent = 'Audio could not start: ' + (err?.message || err); }
  }
  $('#begin').addEventListener('click', begin);
  rebuild(); layout();

  // ---------- drawing: strings that shimmer when struck, the chord's name, dust in the air ----------
  const motes = Array.from({ length: 40 }, () => ({ x: Math.random(), y: Math.random(), v: 0.004 + Math.random() * 0.01, r: 0.5 + Math.random() * 1.4 }));
  let wob = 0;
  function frame(now) {
    g.fillStyle = '#1a1620'; g.fillRect(0, 0, W, H);
    wob += 0.016;
    const y0 = top, y1 = H - bot, c = chords[cur];
    // the chord's name, large and faint
    if (c) { g.fillStyle = 'rgba(242,230,218,0.06)'; g.font = `600 ${Math.round(Math.min(W * 0.28, 140))}px "Instrument Sans", system-ui, sans-serif`; g.textAlign = 'center'; g.fillText(c.name, W / 2, (y0 + y1) / 2 + 40); }
    // dust motes drifting
    for (const m of motes) { m.y -= m.v * 0.016 * (S.dust + 0.2); if (m.y < 0) { m.y = 1; m.x = Math.random(); } g.fillStyle = `rgba(242,230,218,${0.08 + 0.25 * S.dust})`; g.beginPath(); g.arc(m.x * W, y0 + m.y * (y1 - y0), m.r, 0, TAU); g.fill(); }
    // strings: low (left) to high (right); thicker low; they shimmer when plucked and sway with the tape's wow
    for (const s of strings) {
      const age = (now - s.hit) / 1000, e = s.hit ? Math.max(0, Math.exp(-age * 1.6)) * s.amp : 0;
      const isRoot = c && s.m % 12 === (base() + c.root) % 12, w = 1 + 2.2 * (1 - (s.m - strings[0].m) / 40);
      g.strokeStyle = e > 0.02 ? `rgba(233,164,106,${0.35 + 0.65 * e})` : `rgba(242,230,218,${isRoot ? 0.5 : 0.26})`;
      g.lineWidth = w + e * 2; g.beginPath();
      const amp = e * 7, sway = S.wow * 1.5 * Math.sin(wob * 0.9 + s.x * 0.01);
      for (let k = 0; k <= 24; k++) { const t = k / 24, y = y0 + (y1 - y0) * t, x = s.x + sway + amp * Math.sin(t * Math.PI) * Math.sin(now * 0.06 + s.m); k ? g.lineTo(x, y) : g.moveTo(x, y); }
      g.stroke();
      g.fillStyle = 'rgba(169,154,166,0.75)'; g.font = '11px "Instrument Sans", system-ui, sans-serif'; g.textAlign = 'center';
      g.fillText(NOTE_NAMES[s.m % 12], s.x, y1 + 14);
    }
    const tg = g.createLinearGradient(0, 0, 0, 96); tg.addColorStop(0, 'rgba(26,22,32,0.9)'); tg.addColorStop(1, 'rgba(26,22,32,0)'); g.fillStyle = tg; g.fillRect(0, 0, W, 96);
    drawMeter(g, chain?.master, 14, 62, '#f2e6da', '#e9a46a');
    fxPad.draw();
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
  registerOffline('../../sw.js');
}
