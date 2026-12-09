import { createContext, createMaster, keepAwake, autoSuspend, registerOffline, loadOnce, makeReverbIR } from '../../packages/core-audio/engine.js';
import { NOTE_NAMES, SCALES } from '../../packages/core-audio/scales.js';
import { iconBtn, linkPanel } from '../../packages/core-audio/icons.js';
import { $, clamp, store } from '../../packages/ui/kit.js';
import { epochNow } from '../../packages/core-audio/session.js';

// Session: several instruments in one page, on one audio engine, one clock and one key.
// Each instrument is its own page in an iframe; through packages/core-audio/session.js it finds
// window.parent.__session below and uses its engine, a mixer channel, the clock and the key.
{
  const APPS = [
    { id: 'drift', name: 'Drift', src: '../drift/index.html', col: '255,138,107' },
    { id: 'pulse', name: 'Pulse', src: '../pulse/index.html', col: '232,67,46' },
    { id: 'undertow', name: 'Undertow', src: '../undertow/index.html', col: '232,116,63' },
    { id: 'reels', name: 'Reels', src: '../reels/index.html', col: '255,122,47', about: 'Loops from your phone on spinning tape rings, at the session tempo.' },
    { id: 'coral', name: 'Coral', src: '../coral/index.html', col: '255,111,145', about: 'A slow chemical drone in the session key; its scan line crosses in whole bars.' },
    { id: 'choir', name: 'Choir', src: '../choir/index.html', col: '232,196,106', about: 'A choir of voices that drift into tune on the chords of the session key.' },
    { id: 'tines', name: 'Tines', src: '../tines/index.html', col: '233,164,106', about: 'A warm, worn electric piano: chords of the session key to tap and strum, and progressions on the bar.' },
    { id: 'world', name: 'Fractal World', src: '../world/index.html', col: '77,255,136', about: 'A little round world in green wire that rains sand: each grain that lands plays the next note of an arpeggio in the session key.' },
  ];
  // Remembered in this browser's localStorage (no cookies): the session here, and each instrument's own settings.
  const hadSession = localStorage.getItem('session.v1') != null;
  const DEFAULTS = { tempo: 90, key: 2, scale: 'Pentatonic major', running: false, focus: 0, mix: {}, masterDb: 0, open: [] }; // starts with every instrument unloaded: add the ones you want
  const S = store('session.v1', structuredClone(DEFAULTS));
  S.open = (S.open || []).map((id) => (id === 'lattice' ? 'tines' : id)).filter((id, i, a) => APPS.some((x) => x.id === id) && a.indexOf(id) === i); // Lattice became Tines
  const isOpen = (id) => S.open.includes(id);
  if (!SCALES[S.scale]) S.scale = 'Pentatonic major';
  for (const a of APPS) S.mix[a.id] = { db: 0, muted: false, solo: false, pan: 0, ...(S.mix[a.id] || {}) };
  let ctx = null, master = null, masterFader = null, rvBus = null, ready = false;
  const frames = {}; // id → iframe, for the instruments that are open

  // ---------- the session object the instruments talk to ----------
  // Listeners, each with the instrument window it came from (so closing an instrument drops its listeners).
  const listeners = { clock: new Map(), key: new Map(), transport: new Map() };
  const emit = (type) => {
    for (const [fn, win] of [...listeners[type]]) { if (win && win.closed) { listeners[type].delete(fn); continue; } try { fn(session[type]); } catch (e) { console.error(e); } }
    broadcast();
  };
  const modules = new Map(), channels = {};
  const session = {
    ctx: null, linked: true,
    // Clock: `beat` at context time `at`, moving at `bpm` while running. Bars are 4 beats.
    clock: { bpm: S.tempo, at: 0, beat: 0, running: false, linked: true },
    key: { key: S.key, scale: S.scale },
    // Transport: playing, paused (holds its place) or stopped (back to bar 1); and the global mute.
    transport: { state: 'stopped', muted: false },
    beatNow() { const c = session.clock; return c.running ? c.beat + Math.max(0, ctx.currentTime - c.at) * c.bpm / 60 : c.beat; },
    on(type, fn, win = null) { listeners[type].set(fn, win); try { fn(session[type]); } catch (e) { console.error(e); } return () => listeners[type].delete(fn); },
    setTempo(bpm) {
      bpm = clamp(Math.round(bpm), 40, 180); if (bpm === session.clock.bpm) return;
      setClock({ bpm, beat: session.beatNow(), at: ctx.currentTime }); S.tempo = bpm; S.save(); syncTop(); emit('clock');
    },
    play() {
      if (session.transport.state === 'playing') return;
      // From where it paused, or the top of bar 1 after a stop; a moment from now so everyone hears it together.
      setClock({ running: true, beat: session.transport.state === 'paused' ? session.clock.beat : 0, at: ctx.currentTime + 0.06 });
      setTransport({ state: 'playing' }); S.running = true; S.save();
    },
    pause() { if (session.transport.state !== 'playing') return; setClock({ running: false, beat: session.beatNow(), at: ctx.currentTime }); setTransport({ state: 'paused' }); S.running = false; S.save(); },
    stop() { if (session.transport.state === 'stopped') return; setClock({ running: false, beat: 0, at: ctx.currentTime }); setTransport({ state: 'stopped' }); S.running = false; S.save(); },
    setRunning(on) { on ? session.play() : session.stop(); }, // an instrument's own play/stop button
    setMuted(on) { master.mute(on); setTransport({ muted: on }); },
    setKey(key, scale = session.key.scale) {
      if (key === session.key.key && scale === session.key.scale) return;
      session.key = { key, scale }; S.key = key; S.scale = scale; S.save(); syncTop(); emit('key');
    },
    addWorklet: (url) => loadOnce(ctx, url, modules),
    // A mixer channel, shaped like a master stage so an instrument can use it unchanged.
    channel(id) {
      if (channels[id]) return channels[id].api;
      const input = new GainNode(ctx), fader = new GainNode(ctx), pan = new StereoPannerNode(ctx), muteG = new GainNode(ctx), an = new AnalyserNode(ctx, { fftSize: 512 });
      input.connect(fader).connect(pan).connect(muteG).connect(masterFader); muteG.connect(an);
      // One reverb for the whole session (a reverb each was most of the work, and crackled with four or more):
      // each instrument's Space sets a send after its fader and mute; its own direct reverb feed goes the same way.
      const send = new GainNode(ctx, { gain: 0 }), rIn = new GainNode(ctx), rF = new GainNode(ctx), rM = new GainNode(ctx);
      muteG.connect(send).connect(rvBus); rIn.connect(rF).connect(rM).connect(rvBus);
      const buf = new Float32Array(512);
      const peak = () => { an.getFloatTimeDomainData(buf); let p = 0; for (const x of buf) { const a = x < 0 ? -x : x; if (a > p) p = a; } return p; };
      const ch = { fader, pan, muteG, rF, rM, an, peak, own: false, api: null };
      ch.api = {
        input, ceiling: master.ceiling,
        reverbIn: rIn, // straight into the shared reverb
        space(v) { send.gain.setTargetAtTime(v, ctx.currentTime, 0.05); }, // how much of this instrument goes to it
        get muted() { return ch.own; },
        get meter() { return { peak: peak(), gr: master.meter.gr }; },
        mute(on) { ch.own = on; apply(id); }, // the instrument's own mute button
      };
      channels[id] = ch; apply(id);
      return ch.api;
    },
  };
  // Mute, solo (any solo silences the channels that aren't soloed), pan and level.
  function apply(id) {
    const ch = channels[id]; if (!ch) return; const m = S.mix[id], t = ctx.currentTime;
    const anySolo = APPS.some((a) => S.mix[a.id].solo && isOpen(a.id)), off = m.muted || ch.own || ch.closing || (anySolo && !m.solo);
    ch.fader.gain.setTargetAtTime(dbGain(m.db), t, 0.03); ch.rF.gain.setTargetAtTime(dbGain(m.db), t, 0.03);
    ch.rM.gain.setTargetAtTime(off ? 0 : 1, t, off ? 0.004 : 0.06);
    ch.pan.pan.setTargetAtTime(m.pan, t, 0.03);
    ch.muteG.gain.setTargetAtTime(off ? 0 : 1, t, off ? 0.004 : 0.06);
  }
  function setClock(c) { session.clock = { ...session.clock, ...c }; session.clock.epoch = toEpoch(session.clock.at); syncTop(); emit('clock'); }
  function setTransport(t) { session.transport = { ...session.transport, ...t }; syncTop(); emit('transport'); }

  // ---------- other windows: instruments open in their own tabs or windows follow this transport ----------
  const bc = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('soundfield-link') : null;
  function toEpoch(at) { // context time → absolute ms, so another page can find the same moment on its own clock
    if (!ctx) return epochNow();
    const ts = ctx.getOutputTimestamp ? ctx.getOutputTimestamp() : null;
    return ts && ts.contextTime > 0 ? performance.timeOrigin + ts.performanceTime + (at - ts.contextTime) * 1000 : epochNow() + (at - ctx.currentTime) * 1000;
  }
  function broadcast() {
    if (!bc || !ready) return; const c = session.clock;
    bc.postMessage({ type: 'state', clock: { bpm: c.bpm, beat: c.beat, running: c.running, epoch: c.epoch }, key: session.key, transport: session.transport });
  }
  if (bc) bc.onmessage = (e) => {
    const m = e.data; if (!m || !ready) return;
    if (m.type === 'hello') broadcast();
    else if (m.type === 'req') {
      if (m.what === 'tempo') session.setTempo(m.bpm); else if (m.what === 'play') session.play(); else if (m.what === 'stop') session.stop();
      else if (m.what === 'toggle') session.transport.state === 'playing' ? session.pause() : session.play();
      else if (m.what === 'key') session.setKey(m.key, m.scale);
    }
  };
  setInterval(broadcast, 1000); // a heartbeat: followers let go if it stops

  const applyAll = () => { for (const a of APPS) apply(a.id); if (masterFader) masterFader.gain.setTargetAtTime(dbGain(S.masterDb), ctx.currentTime, 0.03); };

  // ---------- top bar: play, the instruments (tap or swipe), tempo and key, mixer ----------
  $('#tabs').innerHTML = APPS.map((a, i) => `<button type="button" role="tab" data-i="${i}" aria-label="${a.name}" style="--c:rgb(${a.col})"><span class="dot"></span><span class="nm">${a.name}</span></button>`).join('');
  iconBtn($('#play'), 'play', 'Play'); iconBtn($('#stop'), 'stop', 'Stop'); iconBtn($('#gmute'), 'sound', 'Mute everything');
  iconBtn($('#mixBtn'), 'mix', 'Mixer'); linkPanel($('#mixBtn'), $('#mix')); iconBtn($('#setBtn'), 'settings', 'Key and settings'); linkPanel($('#setBtn'), $('#set'));
  function syncTop() {
    const st = session.transport.state, playing = st === 'playing';
    iconBtn($('#play'), playing ? 'pause' : 'play', playing ? 'Pause' : 'Play'); $('#play').setAttribute('aria-pressed', String(playing));
    $('#stop').setAttribute('aria-pressed', 'false'); $('#stop').disabled = st === 'stopped';
    const mu = session.transport.muted; iconBtn($('#gmute'), mu ? 'muted' : 'sound', mu ? 'Unmute everything' : 'Mute everything'); $('#gmute').setAttribute('aria-pressed', String(mu));
    $('#tVal').textContent = session.clock.bpm; $('#tVal').setAttribute('aria-valuenow', String(session.clock.bpm));
    $('#tempoOut').textContent = session.clock.bpm + ' bpm'; $('#s-tempo').value = session.clock.bpm; $('#o-tempo').textContent = session.clock.bpm;
    $('#keyOut').textContent = NOTE_NAMES[session.key.key] + ' ' + session.key.scale.toLowerCase();
    $('#key').value = session.key.key; $('#scale').value = session.key.scale;
  }
  $('#play').addEventListener('click', () => { if (ready) session.transport.state === 'playing' ? session.pause() : session.play(); });
  $('#stop').addEventListener('click', () => ready && session.stop());
  $('#gmute').addEventListener('click', () => ready && session.setMuted(!session.transport.muted));
  // Master tempo: − and + step by one (hold to run); drag the number up/down or sideways for bigger moves.
  const setBpm = (v) => { if (ctx) session.setTempo(v); else { session.clock.bpm = clamp(Math.round(v), 40, 180); S.tempo = session.clock.bpm; S.save(); syncTop(); } };
  for (const [id, d] of [['tDown', -1], ['tUp', 1]]) {
    let rep = null; const el = $('#' + id);
    const go = () => setBpm(session.clock.bpm + d);
    el.addEventListener('pointerdown', (e) => { e.preventDefault(); go(); rep = setTimeout(function r() { go(); rep = setTimeout(r, 70); }, 420); });
    for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) el.addEventListener(ev, () => clearTimeout(rep));
  }
  { const el = $('#tVal'); let st = null;
    el.addEventListener('pointerdown', (e) => { e.preventDefault(); try { el.setPointerCapture(e.pointerId); } catch {} st = { x: e.clientX, y: e.clientY, v: session.clock.bpm }; });
    el.addEventListener('pointermove', (e) => { if (st) setBpm(st.v + ((st.y - e.clientY) + (e.clientX - st.x)) / 4); });
    el.addEventListener('pointerup', () => { st = null; }); el.addEventListener('pointercancel', () => { st = null; });
    el.addEventListener('keydown', (e) => { const d = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1 }[e.key]; if (d) { e.preventDefault(); setBpm(session.clock.bpm + d); } });
  }
  $('#mixBtn').addEventListener('click', () => { $('#set').classList.remove('open'); $('#mix').classList.toggle('open'); });
  $('#mixDone').addEventListener('click', () => $('#mix').classList.remove('open'));
  $('#setBtn').addEventListener('click', () => { $('#mix').classList.remove('open'); $('#set').classList.toggle('open'); });
  $('#setDone').addEventListener('click', () => $('#set').classList.remove('open'));
  $('#key').innerHTML = NOTE_NAMES.map((n, i) => `<option value="${i}">${n}</option>`).join('');
  $('#scale').innerHTML = Object.keys(SCALES).map((n) => `<option>${n}</option>`).join('');
  $('#key').addEventListener('change', (e) => session.setKey(+e.target.value));
  $('#scale').addEventListener('change', (e) => session.setKey(session.key.key, e.target.value));
  $('#s-tempo').addEventListener('input', (e) => setBpm(+e.target.value));
  syncTop();

  function focus(i, animate = true) {
    S.focus = clamp(i, 0, APPS.length - 1); S.save();
    const tr = $('#track'); tr.style.transition = animate ? 'transform .32s cubic-bezier(.2,.7,.2,1)' : 'none'; tr.style.transform = `translateX(${-S.focus * 100}vw)`;
    $('#tabs').querySelectorAll('button').forEach((b, k) => b.setAttribute('aria-current', String(k === S.focus)));
    $('#track').querySelectorAll('.pane').forEach((f, k) => { f.inert = k !== S.focus; f.setAttribute('aria-hidden', String(k !== S.focus)); });
    showFrames();
  }
  $('#tabs').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b && !swiped) focus(+b.dataset.i); });
  // Only the instrument on screen (and, mid-swipe, its neighbours) paints; the rest play on unseen.
  let swipeView = false;
  function showFrames() {
    APPS.forEach((a, k) => { const f = frames[a.id]; if (!f) return; const on = k === S.focus || (swipeView && Math.abs(k - S.focus) === 1); try { f.contentWindow?.__sessionShow?.(on); } catch {} });
  }
  // Swipe along the top bar to move between instruments (the instruments keep the rest of the screen).
  let sx = null, swiped = false;
  const bar = $('#tabs');
  bar.addEventListener('pointerdown', (e) => { sx = e.clientX; swiped = false; $('#track').style.transition = 'none'; });
  bar.addEventListener('pointermove', (e) => { if (sx == null) return; const dx = e.clientX - sx; if (Math.abs(dx) > 8 && !swiped) { swiped = true; swipeView = true; showFrames(); } if (swiped) $('#track').style.transform = `translateX(calc(${-S.focus * 100}vw + ${dx}px))`; });
  const end = (e) => { if (sx == null) return; const dx = e.clientX - sx; sx = null; swipeView = false; if (swiped) focus(S.focus + (dx < -50 ? 1 : dx > 50 ? -1 : 0)); setTimeout(() => { swiped = false; }, 0); };
  bar.addEventListener('pointerup', end); bar.addEventListener('pointercancel', end);

  // ---------- mixer: console strips like Pulse's (pan, mute, solo, fader), and a master fader ----------
  const MIN_DB = -40;
  const dbGain = (db) => (db <= MIN_DB ? 0 : Math.pow(10, db / 20));
  // Console fader law: the top three quarters cover −20…+12 dB, the bottom quarter −40…−20, the very bottom is off.
  const posToDb = (p) => (p < 0.02 ? MIN_DB : p < 0.25 ? -40 + ((p - 0.02) / 0.23) * 20 : -20 + ((p - 0.25) / 0.75) * 32);
  const dbToPos = (db) => (db <= MIN_DB ? 0 : db < -20 ? 0.02 + ((db + 40) / 20) * 0.23 : 0.25 + ((db + 20) / 32) * 0.75);
  const snapDb = (db) => { const r = Math.round(db * 2) / 2; return Math.abs(r) < 0.75 ? 0 : r; }; // a gentle detent at 0 dB
  const fmtDb = (db) => (db <= MIN_DB ? '−∞' : (db > 0 ? '+' : '') + db.toFixed(1));
  const fmtPan = (p) => (Math.abs(p) < 0.03 ? 'C' : (p < 0 ? 'L ' : 'R ') + Math.round(Math.abs(p) * 100));
  const TICKS = [[12, '+12'], [6, '+6'], [0, '0'], [-6, '−6'], [-12, '−12'], [-20, '−20'], [-30, '−30'], [MIN_DB, '−∞']];
  const scaleHtml = TICKS.map(([db, l]) => `<span style="bottom:${(dbToPos(db) * 100).toFixed(1)}%">${l}</span>`).join('');
  // Drag up or down (relative, for fine control); double-tap resets; arrow keys step.
  function dragCtl(el, { get, set, reset, span = 176, step = 0.02, both = false }) {
    let start = null, lastTap = 0;
    el.addEventListener('pointerdown', (e) => {
      e.preventDefault(); el.focus({ preventScroll: true }); try { el.setPointerCapture(e.pointerId); } catch {}
      const now = performance.now(); if (now - lastTap < 300) { reset(); lastTap = 0; start = null; return; }
      lastTap = now; start = { x: e.clientX, y: e.clientY, v: get() };
    });
    el.addEventListener('pointermove', (e) => { if (!start) return; set(clamp(start.v + ((start.y - e.clientY) + (both ? e.clientX - start.x : 0)) / span, 0, 1)); });
    const end = () => { start = null; }; el.addEventListener('pointerup', end); el.addEventListener('pointercancel', end);
    el.addEventListener('keydown', (e) => { const k = { ArrowUp: step, ArrowRight: step, ArrowDown: -step, ArrowLeft: -step }[e.key]; if (k) { e.preventDefault(); set(clamp(get() + k, 0, 1)); } });
  }
  const faderHtml = (id, label) => `<div class="fz"><div class="scale" aria-hidden="true">${scaleHtml}</div>
    <div class="fader" id="f-${id}" role="slider" tabindex="0" aria-label="${label}" aria-valuemin="-40" aria-valuemax="12"><div class="slot"></div><div class="cap" id="cap-${id}"></div></div>
    <div class="meter" aria-hidden="true"><i id="mt-${id}"></i></div></div>`;
  $('#channels').innerHTML = APPS.map((a) => `
    <div class="strip" id="ch-${a.id}" style="--c:rgb(${a.col})">
      <div class="sh"><span class="sw"></span><span class="nm">${a.name}</span></div>
      <div class="knob" id="pan-${a.id}" role="slider" tabindex="0" aria-label="${a.name} pan" aria-valuemin="-100" aria-valuemax="100"><i></i></div>
      <output class="ro" id="po-${a.id}"></output>
      <div class="ms"><button class="tog m" id="m-${a.id}" type="button" aria-label="Mute ${a.name}" aria-pressed="false">M</button><button class="tog s" id="s-${a.id}" type="button" aria-label="Solo ${a.name}" aria-pressed="false">S</button></div>
      ${faderHtml(a.id, a.name + ' level')}
      <output class="ro" id="lo-${a.id}"></output>
    </div>`).join('') + `
    <div class="strip master" id="ch-master">
      <div class="sh"><span class="nm">Master</span></div>
      ${faderHtml('master', 'Master level')}
      <output class="ro" id="lo-master"></output>
    </div>`;
  function syncMix() {
    const anySolo = APPS.some((a) => S.mix[a.id].solo && isOpen(a.id));
    for (const a of APPS) {
      const m = S.mix[a.id], own = channels[a.id]?.own;
      $('#ch-' + a.id).hidden = !isOpen(a.id);
      $('#m-' + a.id).setAttribute('aria-pressed', String(m.muted)); $('#s-' + a.id).setAttribute('aria-pressed', String(m.solo));
      $('#ch-' + a.id).classList.toggle('off', m.muted || !!own || (anySolo && !m.solo));
      $('#lo-' + a.id).textContent = fmtDb(m.db); placeFader(a.id, m.db);
      $('#po-' + a.id).textContent = fmtPan(m.pan);
      const k = $('#pan-' + a.id); k.firstElementChild.style.transform = `rotate(${m.pan * 135}deg)`; k.setAttribute('aria-valuenow', String(Math.round(m.pan * 100))); k.setAttribute('aria-valuetext', fmtPan(m.pan));
    }
    $('#lo-master').textContent = fmtDb(S.masterDb); placeFader('master', S.masterDb);
    $('#mixEmpty').hidden = APPS.some((a) => isOpen(a.id));
  }
  function placeFader(id, db) {
    $('#cap-' + id).style.top = `${(1 - dbToPos(db)) * 100}%`;
    const f = $('#f-' + id); f.setAttribute('aria-valuenow', String(db <= MIN_DB ? -40 : db)); f.setAttribute('aria-valuetext', db <= MIN_DB ? 'off' : `${fmtDb(db)} dB`);
  }
  const changed = () => { S.save(); if (ctx) applyAll(); syncMix(); };
  for (const a of APPS) {
    const m = () => S.mix[a.id]; // looked up each time: Start fresh replaces these objects
    dragCtl($('#f-' + a.id), { get: () => dbToPos(m().db), set: (v) => { m().db = snapDb(posToDb(v)); changed(); }, reset: () => { m().db = 0; changed(); } });
    dragCtl($('#pan-' + a.id), { get: () => (m().pan + 1) / 2, set: (v) => { m().pan = Math.abs(v * 2 - 1) < 0.03 ? 0 : v * 2 - 1; changed(); }, reset: () => { m().pan = 0; changed(); }, span: 120, both: true });
    $('#m-' + a.id).addEventListener('click', () => { m().muted = !m().muted; changed(); });
    $('#s-' + a.id).addEventListener('click', () => { m().solo = !m().solo; changed(); });
  }
  const MASTER_MAX = dbToPos(6);
  dragCtl($('#f-master'), { get: () => dbToPos(S.masterDb), set: (v) => { S.masterDb = snapDb(posToDb(Math.min(v, MASTER_MAX))); changed(); }, reset: () => { S.masterDb = 0; changed(); } });
  syncMix();
  // Meters: post-fader peak, −48…0 dBFS, with a falling hold.
  const hold = {};
  function drawMeters() {
    const set = (id, peak) => {
      hold[id] = Math.max(peak, (hold[id] || 0) * 0.9); const db = 20 * Math.log10(Math.max(hold[id], 1e-5)), el = $('#mt-' + id);
      el.style.height = `${clamp((db + 48) / 48, 0, 1) * 100}%`; el.style.background = db > -3 ? '#e8432e' : db > -12 ? '#d99a1e' : '#4f8a5b';
    };
    for (const a of APPS) set(a.id, channels[a.id] ? channels[a.id].peak() : 0);
    set('master', master?.meter?.peak || 0);
  }

  // ---------- start ----------
  async function begin() {
    try {
      // A slightly bigger audio buffer than a single instrument uses: a few more milliseconds of touch delay,
      // in exchange for room to run many instruments at once without crackling.
      ctx = await createContext({ latencyHint: 'balanced' }); session.ctx = ctx;
      await ctx.audioWorklet.addModule(new URL('../../packages/core-audio/session-close.worklet.js', import.meta.url).href); // before any instrument's
      master = await createMaster(ctx, { ceilingDb: -1, glue: { threshold: -16, knee: 12, ratio: 1.6, attack: 0.05, release: 0.6 }, makeup: 1 });
      masterFader = new GainNode(ctx); masterFader.connect(master.input);
      rvBus = new GainNode(ctx); rvBus.connect(new ConvolverNode(ctx, { buffer: makeReverbIR(ctx, 6, 2.2) })).connect(masterFader);
      applyAll();
      window.__session = session;
      autoSuspend(ctx); keepAwake();
      $('#intro').remove(); ready = true;
      for (const a of APPS) if (isOpen(a.id)) openApp(a.id); else showClosed(a.id);
      focus(S.focus, false);
      syncTop(); // it always opens stopped: nothing sounds until you press play (the instruments join silent)
      broadcast();
    } catch (err) { console.error(err); $('#err').textContent = 'Audio could not start: ' + (err?.message || err); }
  }
  $('#begin').addEventListener('click', begin);

  // ---------- starting: carry on from last time, or start fresh ----------
  if (hadSession) {
    const names = S.open.map((id) => APPS.find((a) => a.id === id)?.name).filter(Boolean);
    $('#last').innerHTML = `<b>Last time</b>: ${S.tempo} bpm, ${NOTE_NAMES[S.key]} ${S.scale.toLowerCase()}${names.length ? ', with ' + names.join(', ') : ''}.`;
    $('#begin').textContent = 'Continue last session'; $('#fresh').hidden = false; $('#last').hidden = false;
  }
  // Start fresh: the session and every instrument back to how they started (Reels' loop library stays).
  $('#fresh').addEventListener('click', () => {
    for (const k of Object.keys(localStorage)) if (k === 'session.v1' || APPS.some((a) => k.startsWith(a.id + '.'))) localStorage.removeItem(k);
    for (const k of Object.keys(S)) if (k !== 'save') delete S[k];
    Object.assign(S, structuredClone(DEFAULTS));
    for (const a of APPS) S.mix[a.id] = { db: 0, muted: false, solo: false, pan: 0 };
    session.clock.bpm = S.tempo; session.key = { key: S.key, scale: S.scale }; S.save();
    syncTop(); syncOpen();
    begin();
  });

  // ---------- opening and closing instruments (each open one costs battery, so only what you use) ----------
  $('#track').innerHTML = APPS.map((a) => `<div class="pane" id="pane-${a.id}" style="--c:rgb(${a.col})"></div>`).join('');
  function showClosed(id) {
    const a = APPS.find((x) => x.id === id);
    $('#pane-' + id).innerHTML = `<div class="closed"><span class="big-dot"></span><h2>${a.name}</h2><p>${a.about || ''}</p><button type="button" data-open="${id}">Add ${a.name} to the session</button></div>`;
  }
  function openApp(id) {
    const a = APPS.find((x) => x.id === id);
    $('#pane-' + id).innerHTML = `<iframe data-app="${a.id}" title="${a.name}" src="${a.src}" allow="autoplay; screen-wake-lock; accelerometer; gyroscope"></iframe>`;
    frames[id] = $('#pane-' + id).firstElementChild;
    frames[id].addEventListener('load', showFrames);
    if (!isOpen(id)) { S.open.push(id); S.save(); }
    syncOpen();
  }
  // An instrument's own Reset: close it and open it again (its settings are already cleared).
  session.reloadApp = (id) => {
    const f = frames[id], ch = channels[id]; if (!f) return;
    if (ch) { ch.closing = true; apply(id); }
    setTimeout(() => {
      const win = f.contentWindow;
      try { win?.__sessionClose?.(); } catch {}
      for (const type in listeners) for (const [fn, w] of [...listeners[type]]) if (w === win) listeners[type].delete(fn);
      for (const k of Object.keys(localStorage)) if (k.startsWith(id + '.')) localStorage.removeItem(k); // anything saved while it faded
      if (ch) { ch.closing = false; ch.own = false; apply(id); }
      openApp(id);
    }, 160);
  };
  function closeApp(id) {
    const f = frames[id], ch = channels[id];
    S.open = S.open.filter((x) => x !== id); S.save();
    if (ch) { ch.closing = true; apply(id); }
    setTimeout(() => { // after a short fade
      const win = f?.contentWindow;
      try { win?.__sessionClose?.(); } catch {}
      for (const type in listeners) for (const [fn, w] of [...listeners[type]]) if (w === win) listeners[type].delete(fn);
      delete frames[id]; showClosed(id);
      if (ch) { ch.closing = false; ch.own = false; apply(id); }
      syncOpen();
    }, 160);
    syncOpen();
  }
  $('#track').addEventListener('click', (e) => { const b = e.target.closest('[data-open]'); if (b && ready) openApp(b.dataset.open); });
  $('#apps').innerHTML = APPS.map((a) => `<label class="app" style="--c:rgb(${a.col})"><span class="sw"></span><span>${a.name}</span><input type="checkbox" data-app="${a.id}" aria-label="${a.name} open in the session"></label>`).join('');
  $('#apps').addEventListener('change', (e) => { const id = e.target.dataset.app; if (!id) return; if (!ready) { e.target.checked = isOpen(id); return; } e.target.checked ? openApp(id) : closeApp(id); });
  function syncOpen() {
    $('#apps').querySelectorAll('input').forEach((el) => { el.checked = isOpen(el.dataset.app); });
    $('#tabs').querySelectorAll('button').forEach((b, k) => b.classList.toggle('shut', !isOpen(APPS[k].id)));
    syncMix(); if (ctx) applyAll();
  }
  syncOpen();

  // the mixer's meters, and a pulse on each tab
  const tabDots = () => $('#tabs').querySelectorAll('.dot');
  function frame() {
    if (ready) APPS.forEach((a, i) => {
      const ch = channels[a.id]; if (!ch || !isOpen(a.id)) return; const lv = clamp((20 * Math.log10(Math.max(ch.peak(), 1e-5)) + 48) / 48, 0, 1);
      const d = tabDots()[i]; if (d) d.style.opacity = String(0.3 + 0.7 * lv);
    });
    if (ready && $('#mix').classList.contains('open')) { drawMeters(); if (APPS.some((a) => channels[a.id] && channels[a.id].own !== !!channels[a.id].shown)) { for (const a of APPS) if (channels[a.id]) channels[a.id].shown = channels[a.id].own; syncMix(); } }
    // beat light: a soft flash on the play button each beat, brighter on the bar
    if (ready && session.transport.state === 'playing') { const b = session.beatNow(), f = 1 - (b % 1); $('#beat').style.opacity = String(f * f * (Math.floor(b) % 4 === 0 ? 1 : 0.45)); } else $('#beat').style.opacity = '0';
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
  registerOffline('../../sw.js');
}
