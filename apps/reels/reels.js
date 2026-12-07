import { registerOffline } from '../../packages/core-audio/engine.js';
import { Gestures } from '../../packages/gesture/gesture.js';
import { createFxPad } from '../../packages/core-audio/fxpad.js';
import { iconBtn, linkPanel } from '../../packages/core-audio/icons.js';
import { $, clamp, store, audioChain, muteButton, drawMeter } from '../../packages/ui/kit.js';
import { session } from '../../packages/core-audio/session.js';

{
  const TAU = Math.PI * 2;
  // Loops come from the player's own phone and are kept only there (IndexedDB); none ship with the app.
  // Each: { id, name, bpm, beats, gain }; the audio itself stays in the database.
  const LOOPS = [];
  const COLS = [[255, 122, 47], [63, 193, 176], [183, 156, 255]];
  const SPEEDS = [0.25, 0.5, 1, 2], SPEED_LABEL = ['¼', '½', '1', '2'];
  const DIVS = [8, 4, 2, 1, 0.5, 0.25, 0.125, 0.0625]; // catch length in 16ths: half a bar … 1/256 (a buzz)
  const DIV_LABEL = ['½ bar', '1 beat', '1/8', '1/16', '1/32', '1/64', '1/128', '1/256'];
  const S = store('reels.v2', {
    tempo: 90, fb: 0.5, space: 0.35, div: 3, sel: 0,
    rings: [
      { id: null, on: true, speed: 1, rev: false, chaos: 0.15, wear: 0, drift: 0, tone: 0, level: 0.8, send: 0.2 },
      { id: null, on: true, speed: 0.5, rev: true, chaos: 0.05, wear: 0.35, drift: 0, tone: -0.45, level: 0.45, send: 0.55 },
      { id: null, on: false, speed: 2, rev: false, chaos: 0.6, wear: 0, drift: 0.006, tone: 0.45, level: 0.45, send: 0.3 },
    ],
  });
  let chain = null, node = null, ready = false, joined = false;
  const send = (m) => node?.port.postMessage(m);
  const ringMsg = (i, extra = {}) => { const r = S.rings[i]; send({ type: 'ring', i, ...r, ...extra }); };

  // ---------- deck (the selected reel's controls) ----------
  const KNOBS = [
    { id: 'chaos', label: 'Chaos', min: 0, max: 1, fmt: (v) => Math.round(v * 100) },
    { id: 'wear', label: 'Wear', min: 0, max: 1, fmt: (v) => Math.round(v * 100) },
    { id: 'drift', label: 'Drift', min: -0.03, max: 0.03, fmt: (v) => (Math.abs(v) < 0.0004 ? 'in time' : (v > 0 ? '+' : '−') + Math.abs(v * 100).toFixed(1) + '%') },
    { id: 'tone', label: 'Tone', min: -1, max: 1, fmt: (v) => (Math.abs(v) < 0.03 ? 'open' : v < 0 ? 'low-pass ' + Math.round(-v * 100) : 'high-pass ' + Math.round(v * 100)) },
    { id: 'level', label: 'Level', min: 0, max: 1, fmt: (v) => Math.round(v * 100) },
    { id: 'send', label: 'To spiral', min: 0, max: 1, fmt: (v) => Math.round(v * 100) },
  ];
  const knob = (k, val) => `<label><span>${k.label}<output id="o-${k.id}"></output></span><input id="k-${k.id}" type="range" min="0" max="1000" value="${1000 * (val - k.min) / (k.max - k.min)}"></label>`;
  $('#knobs').innerHTML = KNOBS.map((k) => knob(k, 0)).join('');
  const GLOB = [
    { id: 'tempo', label: 'Tempo', min: 60, max: 180, fmt: (v) => Math.round(v) + ' bpm' },
    { id: 'fb', label: 'Spiral', min: 0, max: 1, fmt: (v) => Math.round(v * 100) + (v > 0.85 ? ' howl' : '') },
    { id: 'space', label: 'Space', min: 0, max: 1, fmt: (v) => Math.round(v * 100) },
  ];
  $('#glob').innerHTML = GLOB.map((k) => knob(k, S[k.id])).join('');
  $('#chips').innerHTML = S.rings.map((_, i) => `<button type="button" data-i="${i}" style="--c:rgb(${COLS[i]})"><span class="dot"></span><span class="nm"></span></button>`).join('');
  const fillLoops = () => { $('#loop').innerHTML = (LOOPS.length ? '' : '<option value="">No loop</option>') + LOOPS.map((l) => `<option value="${l.id}">${esc(l.name)} · ${l.bpm}</option>`).join('') + '<option value="__add">＋ Add loops…</option>'; };
  const esc = (t) => t.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  fillLoops();
  $('#speed').innerHTML = SPEEDS.map((s, i) => `<button type="button" data-s="${s}" aria-label="Speed ${SPEED_LABEL[i]}">${SPEED_LABEL[i]}×</button>`).join('');
  function syncDeck() {
    const i = S.sel, r = S.rings[i];
    $('#chips').querySelectorAll('button').forEach((b, k) => { b.setAttribute('aria-current', String(k === i)); b.classList.toggle('on', S.rings[k].on); b.querySelector('.nm').textContent = (LOOPS.find((l) => l.id === S.rings[k].id) || { name: 'Empty' }).name; });
    $('#power').setAttribute('aria-pressed', String(r.on)); $('#power').textContent = r.on ? 'On' : 'Off';
    $('#rev').setAttribute('aria-pressed', String(r.rev));
    $('#loop').value = LOOPS.find((l) => l.id === r.id) ? r.id : (LOOPS[0] ? '' : '');
    $('#speed').querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(+b.dataset.s === r.speed)));
    for (const k of KNOBS) { $('#k-' + k.id).value = 1000 * (r[k.id] - k.min) / (k.max - k.min); $('#o-' + k.id).textContent = k.fmt(r[k.id]); }
    for (const k of GLOB) $('#o-' + k.id).textContent = k.fmt(S[k.id]);
    document.documentElement.style.setProperty('--acc', `rgb(${COLS[i]})`);
  }
  for (const k of KNOBS) $('#k-' + k.id).addEventListener('input', (e) => {
    let v = k.min + (k.max - k.min) * e.target.value / 1000;
    if ((k.id === 'drift' || k.id === 'tone') && Math.abs(v) < (k.max - k.min) * 0.02) v = 0; // a small dead zone at the centre
    S.rings[S.sel][k.id] = v; $('#o-' + k.id).textContent = k.fmt(v); ringMsg(S.sel); S.save();
  });
  for (const k of GLOB) $('#k-' + k.id).addEventListener('input', (e) => {
    S[k.id] = k.min + (k.max - k.min) * e.target.value / 1000; $('#o-' + k.id).textContent = k.fmt(S[k.id]);
    if (k.id === 'tempo') { if (joined) session.setTempo(S.tempo); else send({ type: 'tempo', bpm: S.tempo }); } else if (k.id === 'space') chain?.setSpace(S.space); else send({ type: 'spiral', fb: S.fb });
    S.save();
  });
  $('#chips').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; S.sel = +b.dataset.i; S.save(); syncDeck(); });
  $('#power').addEventListener('click', () => { const r = S.rings[S.sel]; r.on = !r.on; ringMsg(S.sel); S.save(); syncDeck(); });
  $('#rev').addEventListener('click', () => { const r = S.rings[S.sel]; r.rev = !r.rev; ringMsg(S.sel); S.save(); syncDeck(); });
  $('#speed').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; S.rings[S.sel].speed = +b.dataset.s; ringMsg(S.sel); S.save(); syncDeck(); });
  $('#loop').addEventListener('change', (e) => {
    if (e.target.value === '__add') { syncDeck(); $('#file').click(); return; }
    S.rings[S.sel].id = e.target.value || null; ringMsg(S.sel); S.save(); syncDeck();
  });
  $('#div').value = S.div;
  $('#div').addEventListener('change', (e) => { S.div = +e.target.value; send({ type: 'spiral', div: S.div }); S.save(); });
  $('#align').addEventListener('click', () => send({ type: 'align' }));
  $('#restore').addEventListener('click', () => send({ type: 'restore', i: S.sel }));
  $('#tune').addEventListener('click', () => $('#sheet').classList.toggle('open'));
  $('#close').addEventListener('click', () => $('#sheet').classList.remove('open'));
  iconBtn($('#fxBtn'), 'fx', 'Effects pad'); iconBtn($('#tune'), 'settings', 'Settings'); linkPanel($('#tune'), $('#sheet'));
  muteButton($('#mute'), () => chain?.master, iconBtn);
  const fxPad = createFxPad({ button: $('#fxBtn'), mount: $('#fx'), storageKey: 'reels.fx', colour: [255, 122, 47], beat: () => 60 / S.tempo });
  syncDeck();

  // ---------- your loops (stored on this phone only) ----------
  const DB = new Promise((res, rej) => { const q = indexedDB.open('soundfield-reels', 1); q.onupgradeneeded = () => q.result.createObjectStore('loops', { keyPath: 'id' }); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
  const tx = async (mode, fn) => { const db = await DB; return new Promise((res, rej) => { const t = db.transaction('loops', mode), st = t.objectStore('loops'), r = fn(st); t.oncomplete = () => res(r?.result); t.onerror = () => rej(t.error); }); };
  const dbAll = () => tx('readonly', (st) => st.getAll()), dbPut = (rec) => tx('readwrite', (st) => st.put(rec)), dbDel = (id) => tx('readwrite', (st) => st.delete(id));
  async function decode(ctx, data) { const ab = await ctx.decodeAudioData(data.slice(0)); const L = ab.getChannelData(0).slice(), R = (ab.numberOfChannels > 1 ? ab.getChannelData(1) : ab.getChannelData(0)).slice(); return { L, R, dur: ab.duration }; }
  // Guess the tempo: the whole number of beats (4…64) that puts it nearest 100 bpm, within 70–180.
  const guessBeats = (dur) => { let best = 4, bb = Infinity; for (const b of [4, 8, 16, 32, 64]) { const bpm = b * 60 / dur, d = bpm >= 70 && bpm <= 180 ? Math.abs(bpm - 100) : 1000 + Math.abs(bpm - 100); if (d < bb) { bb = d; best = b; } } return best; };
  // Even out loudness: aim every loop at the same RMS.
  const gainFor = (L, R) => { let e = 0; const n = L.length; for (let i = 0; i < n; i += 4) e += L[i] * L[i] + R[i] * R[i]; return clamp(0.2 / Math.sqrt(e / (n / 2) + 1e-9), 0.1, 2.5); };
  const decoded = new Map(); // id → { L, R, dur }
  function sendLoop(l) { const d = decoded.get(l.id); if (!d) return; l.bpm = Math.round(l.beats * 600 / d.dur) / 10; send({ type: 'buffer', id: l.id, L: d.L, R: d.R, beats: l.beats, bpm: l.bpm, gain: l.gain }); }
  async function addFiles(files) {
    const added = [];
    for (const f of files) {
      try {
        const data = await f.arrayBuffer(), d = await decode(chain.ctx, data);
        if (d.dur < 0.4 || d.dur > 60) { alert(`${f.name}: loops need to be between half a second and a minute long.`); continue; }
        const l = { id: 'l' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), name: f.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').slice(0, 28), beats: guessBeats(d.dur), gain: gainFor(d.L, d.R) };
        decoded.set(l.id, d); sendLoop(l); LOOPS.push(l); added.push(l);
        await dbPut({ ...l, data });
      } catch (err) { alert(`Could not read ${f.name}: ${err?.message || err}`); }
    }
    // New loops go onto empty reels first, otherwise onto the selected one.
    for (const l of added) {
      let i = S.rings.findIndex((r) => !LOOPS.find((x) => x.id === r.id));
      if (i < 0) { if (l !== added[0]) break; i = S.sel; }
      S.rings[i].id = l.id; if (!S.rings.some((r, k) => k !== i && r.on && LOOPS.find((x) => x.id === r.id))) S.rings[i].on = true;
      ringMsg(i);
    }
    S.save(); fillLoops(); syncDeck(); listLoops(); emptyState();
  }
  async function removeLoop(id) {
    const k = LOOPS.findIndex((l) => l.id === id); if (k < 0) return;
    LOOPS.splice(k, 1); decoded.delete(id); await dbDel(id);
    S.rings.forEach((r, i) => { if (r.id === id) { r.id = null; peaks[i] = null; ringMsg(i); } });
    S.save(); fillLoops(); syncDeck(); listLoops(); emptyState();
  }
  async function setBeats(id, beats) {
    const l = LOOPS.find((x) => x.id === id); if (!l) return;
    l.beats = beats; sendLoop(l);
    const rec = (await dbAll()).find((x) => x.id === id); if (rec) await dbPut({ ...rec, beats });
    S.rings.forEach((r, i) => { if (r.id === id) { send({ type: 'ring', i, id: '' }); ringMsg(i); } });
    fillLoops(); syncDeck(); listLoops();
  }
  function listLoops() {
    $('#lib').innerHTML = LOOPS.length ? LOOPS.map((l) => `<li><span>${esc(l.name)}</span><select data-id="${l.id}" aria-label="Length of ${esc(l.name)}">${[4, 8, 16, 32, 64].map((b) => `<option value="${b}" ${b === l.beats ? 'selected' : ''}>${b / 4} bar${b === 4 ? '' : 's'} · ${Math.round(b * 60 / decoded.get(l.id).dur)} bpm</option>`).join('')}</select><button type="button" data-del="${l.id}" aria-label="Remove ${esc(l.name)}">Remove</button></li>`).join('') : '<li class="none">No loops yet.</li>';
  }
  $('#lib').addEventListener('change', (e) => { const id = e.target.dataset.id; if (id) setBeats(id, +e.target.value); });
  $('#lib').addEventListener('click', (e) => { const id = e.target.dataset.del; if (id) removeLoop(id); });
  const emptyState = () => { $('#empty').hidden = !ready || LOOPS.length > 0; };
  $('#addLoops').addEventListener('click', () => $('#file').click());
  $('#addMore').addEventListener('click', () => $('#file').click());
  $('#file').addEventListener('change', (e) => { const fs = [...e.target.files]; e.target.value = ''; if (fs.length && chain) addFiles(fs); });

  async function begin() {
    try {
      chain = await audioChain(fxPad);
      await chain.addWorklet(new URL('./reels.worklet.js', import.meta.url).href);
      node = new AudioWorkletNode(chain.ctx, 'reels', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2] });
      node.connect(chain.input);
      node.port.onmessage = (e) => onState(e.data);
      $('#intro').remove();
      let recs = []; try { recs = await dbAll(); } catch (err) { console.warn('No loop storage', err); }
      if (recs.length) $('#loading').style.display = 'grid';
      for (const rec of recs) {
        try { const d = await decode(chain.ctx, rec.data); const l = { id: rec.id, name: rec.name, beats: rec.beats, gain: rec.gain }; decoded.set(l.id, d); sendLoop(l); LOOPS.push(l); } catch (err) { console.warn('Skipped a stored loop', err); }
      }
      $('#loading').remove();
      for (const r of S.rings) if (!LOOPS.find((l) => l.id === r.id)) r.id = null;
      send({ type: 'tempo', bpm: S.tempo }); send({ type: 'spiral', fb: S.fb, div: S.div });
      S.rings.forEach((_, i) => ringMsg(i));
      chain.setSpace(S.space);
      $('#mute').disabled = false; ready = true;
      fillLoops(); syncDeck(); listLoops(); emptyState();
      if (session) { // in a Session (or following one from another window): its tempo, and its play/pause/stop
        let was = null;
        session.on('clock', (c) => {
          if (c.linked === false) { joined = false; was = null; send({ type: 'clock', clock: null }); send({ type: 'tempo', bpm: S.tempo }); return; }
          joined = true; S.tempo = c.bpm;
          const k = GLOB[0]; $('#k-tempo').value = 1000 * (clamp(c.bpm, k.min, k.max) - k.min) / (k.max - k.min); $('#o-tempo').textContent = k.fmt(c.bpm);
          send({ type: 'clock', clock: { bpm: c.bpm, beat: c.beat, at: c.at, running: c.running }, restart: c.running && was !== true }); was = c.running;
        });
      }
    } catch (err) { console.error(err); const el = $('#err') || $('#loading'); el.textContent = 'Audio could not start: ' + (err?.message || err); }
  }
  $('#begin').addEventListener('click', begin);

  // ---------- state from the engine ----------
  const peaks = [null, null, null], flashes = [];
  let st = null;
  function onState(m) {
    st = m.rings;
    for (const p of m.peaks || []) peaks[p.ring] = p.pk;
    for (const ev of m.events || []) flashes.push({ ...ev, t: performance.now() });
    if (flashes.length > 40) flashes.splice(0, flashes.length - 40);
  }

  // ---------- geometry & touch ----------
  const cv = $('#stage'), g = cv.getContext('2d');
  let W = 0, H = 0, DPR = 1, cx = 0, cy = 0, Rm = 100;
  const radius = (i) => Rm * [0.92, 0.66, 0.40][i], band = () => Rm * 0.2;
  function layout() {
    DPR = Math.min(2, devicePixelRatio || 1); W = innerWidth; H = innerHeight;
    cv.width = Math.round(W * DPR); cv.height = Math.round(H * DPR); g.setTransform(DPR, 0, 0, DPR, 0, 0);
    const deckH = $('#deck').getBoundingClientRect().height || 300, top = 76, avail = H - deckH - top;
    cx = W / 2; cy = top + avail / 2; Rm = Math.min(W * 0.43, avail * 0.46);
  }
  addEventListener('resize', layout); layout(); setTimeout(layout, 300);
  const angleOf = (x, y) => { let a = Math.atan2(x - cx, -(y - cy)); if (a < 0) a += TAU; return a / TAU; }; // 0 at the top, clockwise
  const hasLoop = (i) => !!LOOPS.find((l) => l.id === S.rings[i].id);
  const stepsOf = (i) => (LOOPS.find((l) => l.id === S.rings[i].id)?.beats || 16) * 4;
  const gest = new Gestures(cv, {
    onDown(p) {
      if (!ready) return;
      const r = Math.hypot(p.x - cx, p.y - cy);
      let best = -1, bd = Infinity;
      for (let i = 0; i < 3; i++) { const d = Math.abs(r - radius(i)); if (S.rings[i].on && hasLoop(i) && d < band() * 0.75 + 10 && d < bd) { bd = d; best = i; } }
      if (best < 0) return;
      if (S.sel !== best) { S.sel = best; syncDeck(); }
      const a = angleOf(p.x, p.y), steps = stepsOf(best), pos = Math.floor(a * steps) / steps;
      Object.assign(p.data, { ring: best, r0: r, div: 2, lastA: a, lastT: performance.now(), mode: 'catch', pos, a });
      send({ type: 'catch', i: best, pos, div: DIVS[2] });
    },
    onMove(p) {
      const d = p.data; if (d.ring == null) return;
      const r = Math.hypot(p.x - cx, p.y - cy), a = angleOf(p.x, p.y), now = performance.now();
      const div = clamp(2 + Math.round((d.r0 - r) / 24), 0, DIVS.length - 1); // inward = shorter repeats
      let da = a - d.lastA; da -= Math.round(da);
      const arc = Math.abs(da) * TAU * r, dr = Math.abs(r - (d.lastR ?? r)); d.lastR = r;
      if (d.mode === 'scrub' || arc > 1.5 * dr) d.lastA = a; // only sideways motion counts towards a scratch
      d.div = d.mode === 'scrub' ? div : d.div;
      if (arc > 4 && arc > 1.5 * dr) { // sweeping round the ring: scratch
        d.mode = 'scrub'; d.lastA = a; d.lastT = now; d.a = a;
        send({ type: 'scrub', i: d.ring, pos: a });
      } else if (d.mode === 'scrub' && now - d.lastT > 160) { // came to rest: catch here
        const steps = stepsOf(d.ring); d.pos = Math.floor(a * steps) / steps; d.mode = 'catch'; d.div = div;
        send({ type: 'catch', i: d.ring, pos: d.pos, div: DIVS[div] });
      }
      if (d.mode === 'catch' && div !== d.div) { d.div = div; send({ type: 'div', i: d.ring, div: DIVS[div] }); }
      if (d.mode === 'catch' && arc <= 1.5 * dr) d.lastA = a;
    },
    onUp(p) { if (p.data.ring != null) send({ type: 'let', i: p.data.ring }); },
  });
  // A held ring keeps catching while the finger rests after a scratch (no move events arrive then).
  setInterval(() => { for (const p of gestPointers()) { const d = p.data; if (d.ring != null && d.mode === 'scrub' && performance.now() - d.lastT > 160) { const steps = stepsOf(d.ring); d.pos = Math.floor(d.a * steps) / steps; d.mode = 'catch'; send({ type: 'catch', i: d.ring, pos: d.pos, div: DIVS[d.div] }); } } }, 60);
  const gestPointers = () => [...gest.pointers.values()];

  // ---------- drawing ----------
  const EV_LABEL = { stutter: (e) => '×' + e.n, jump: () => 'jump', reverse: () => 'rev', up: () => '↑8', down: () => '↓8', drop: () => '–', stop: () => 'stop' };
  function frame(now) {
    g.fillStyle = '#141311'; g.fillRect(0, 0, W, H);
    // The spiral in the middle: brighter and tighter with more feedback.
    const fb = S.fb;
    g.strokeStyle = `rgba(241,236,228,${0.05 + 0.25 * fb * fb})`; g.lineWidth = 1.2; g.beginPath();
    const rot = now / 1000 * (0.3 + fb);
    for (let k = 0; k <= 200; k++) { const t = k / 200, a = t * TAU * (2 + 3 * fb) + rot, rr = Rm * 0.25 * t; const x = cx + Math.sin(a) * rr, y = cy - Math.cos(a) * rr; k ? g.lineTo(x, y) : g.moveTo(x, y); }
    g.stroke();
    g.fillStyle = 'rgba(241,236,228,0.8)'; g.font = '600 15px "Instrument Sans", system-ui, sans-serif'; g.textAlign = 'center';
    g.fillText(Math.round(S.tempo), cx, cy + 5); g.font = '11px "Instrument Sans", system-ui, sans-serif'; g.fillStyle = 'rgba(163,156,144,0.9)'; g.fillText('bpm', cx, cy + 19);
    for (let i = 0; i < 3; i++) {
      const R = radius(i), h = band() / 2, col = COLS[i].join(','), on = S.rings[i].on, pk = hasLoop(i) ? peaks[i] : null;
      const sel = i === S.sel;
      g.beginPath(); g.arc(cx, cy, R, 0, TAU); g.strokeStyle = `rgba(${col},${on ? 0.18 : 0.07})`; g.lineWidth = band(); g.stroke();
      if (pk) { // the tape: its outline, as worn as it is
        g.beginPath();
        for (let b = 0; b <= pk.length; b++) { const a = (b % pk.length) / pk.length * TAU, v = R + h * Math.min(1, pk[b % pk.length] * 1.6); const x = cx + Math.sin(a) * v, y = cy - Math.cos(a) * v; b ? g.lineTo(x, y) : g.moveTo(x, y); }
        for (let b = pk.length; b >= 0; b--) { const a = (b % pk.length) / pk.length * TAU, v = R - h * Math.min(1, pk[b % pk.length] * 1.6); g.lineTo(cx + Math.sin(a) * v, cy - Math.cos(a) * v); }
        g.closePath(); g.fillStyle = `rgba(${col},${on ? 0.55 : 0.15})`; g.fill();
      }
      const beats = stepsOf(i) / 4; g.strokeStyle = `rgba(241,236,228,${on ? 0.25 : 0.08})`; g.lineWidth = 1;
      for (let b = 0; b < beats; b++) { const a = b / beats * TAU, r1 = R + h + 2, r2 = R + h + (b % 4 === 0 ? 8 : 4); g.beginPath(); g.moveTo(cx + Math.sin(a) * r1, cy - Math.cos(a) * r1); g.lineTo(cx + Math.sin(a) * r2, cy - Math.cos(a) * r2); g.stroke(); }
      if (sel) { g.beginPath(); g.arc(cx, cy, R + h + 11, 0, TAU); g.strokeStyle = `rgba(${col},0.35)`; g.lineWidth = 1; g.stroke(); }
      if (st && on && hasLoop(i)) { // playhead
        const s = st[i], a = s.p * TAU, held = s.ev === 'catch' || s.ev === 'scrub';
        g.strokeStyle = held ? '#fff' : `rgb(${col})`; g.lineWidth = held ? 4 : 2.5;
        g.beginPath(); g.moveTo(cx + Math.sin(a) * (R - h - 4), cy - Math.cos(a) * (R - h - 4)); g.lineTo(cx + Math.sin(a) * (R + h + 4), cy - Math.cos(a) * (R + h + 4)); g.stroke();
        if (s.ev && !held) { g.beginPath(); g.arc(cx + Math.sin(a) * (R + h + 4), cy - Math.cos(a) * (R + h + 4), 4, 0, TAU); g.fillStyle = '#fff'; g.fill(); }
      }
    }
    // Chaos events: a word where they happened, fading.
    g.font = '600 11px "Instrument Sans", system-ui, sans-serif';
    for (let k = flashes.length - 1; k >= 0; k--) {
      const f = flashes[k], age = (now - f.t) / 900; if (age > 1) { flashes.splice(k, 1); continue; }
      const R = radius(f.ring) + band() / 2 + 16 + age * 10, a = (f.k + 0.5) / stepsOf(f.ring) * TAU;
      g.fillStyle = `rgba(${COLS[f.ring].join(',')},${1 - age})`; g.fillText(EV_LABEL[f.type](f), cx + Math.sin(a) * R, cy - Math.cos(a) * R + 4);
    }
    // While catching: show the repeat length.
    for (const p of gestPointers()) { const d = p.data; if (d.ring == null) continue; g.fillStyle = 'rgba(255,255,255,0.9)'; g.font = '600 13px "Instrument Sans", system-ui, sans-serif'; g.fillText(d.mode === 'scrub' ? 'scratch' : DIV_LABEL[d.div], p.x, p.y - 34); g.beginPath(); g.arc(p.x, p.y, 22, 0, TAU); g.strokeStyle = 'rgba(255,255,255,0.6)'; g.lineWidth = 1.5; g.stroke(); }
    const tg = g.createLinearGradient(0, 0, 0, 96); tg.addColorStop(0, 'rgba(20,19,17,0.9)'); tg.addColorStop(1, 'rgba(20,19,17,0)'); g.fillStyle = tg; g.fillRect(0, 0, W, 96);
    drawMeter(g, chain?.master, 14, 62, '#f1ece4', 'rgb(255,122,47)');
    fxPad.draw();
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
  registerOffline('../../sw.js');
}
