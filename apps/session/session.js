import { createContext, createMaster, keepAwake, autoSuspend, registerOffline, loadOnce } from '../../packages/core-audio/engine.js';
import { NOTE_NAMES, SCALES } from '../../packages/core-audio/scales.js';
import { iconBtn, linkPanel } from '../../packages/core-audio/icons.js';
import { $, clamp, store } from '../../packages/ui/kit.js';

// Session: several instruments in one page, on one audio engine, one clock and one key.
// Each instrument is its own page in an iframe; through packages/core-audio/session.js it finds
// window.parent.__session below and uses its engine, a mixer channel, the clock and the key.
{
  const APPS = [
    { id: 'drift', name: 'Drift', src: '../drift/index.html', col: '255,138,107' },
    { id: 'pulse', name: 'Pulse', src: '../pulse/index.html', col: '232,67,46' },
  ];
  const S = store('session.v1', { tempo: 90, key: 2, scale: 'Pentatonic major', running: true, focus: 0, mix: {} });
  if (!SCALES[S.scale]) S.scale = 'Pentatonic major';
  for (const a of APPS) S.mix[a.id] ||= { db: 0, muted: false };
  let ctx = null, master = null;
  const frames = [];

  // ---------- the session object the instruments talk to ----------
  const listeners = { clock: new Set(), key: new Set() };
  const emit = (type) => { for (const fn of [...listeners[type]]) { try { fn(type === 'clock' ? session.clock : session.key); } catch { listeners[type].delete(fn); } } };
  const modules = new Map(), channels = {};
  const session = {
    ctx: null,
    // Clock: `beat` at context time `at`, moving at `bpm` while running. Bars are 4 beats.
    clock: { bpm: S.tempo, at: 0, beat: 0, running: S.running },
    key: { key: S.key, scale: S.scale },
    beatNow() { const c = session.clock; return c.running ? c.beat + Math.max(0, ctx.currentTime - c.at) * c.bpm / 60 : c.beat; },
    on(type, fn) { listeners[type].add(fn); try { fn(type === 'clock' ? session.clock : session.key); } catch {} return () => listeners[type].delete(fn); },
    setTempo(bpm) {
      bpm = clamp(Math.round(bpm), 40, 180); if (bpm === session.clock.bpm) return;
      const beat = session.beatNow(); session.clock = { ...session.clock, bpm, beat, at: ctx.currentTime }; S.tempo = bpm; S.save(); syncTop(); emit('clock');
    },
    setRunning(on) {
      if (on === session.clock.running) return;
      // Play starts from the top of a bar, a moment from now so everyone hears it together.
      session.clock = on ? { ...session.clock, running: true, beat: 0, at: ctx.currentTime + 0.06 } : { ...session.clock, running: false, beat: session.beatNow(), at: ctx.currentTime };
      S.running = on; S.save(); syncTop(); emit('clock');
    },
    setKey(key, scale = session.key.scale) {
      if (key === session.key.key && scale === session.key.scale) return;
      session.key = { key, scale }; S.key = key; S.scale = scale; S.save(); syncTop(); emit('key');
    },
    addWorklet: (url) => loadOnce(ctx, url, modules),
    // A mixer channel, shaped like a master stage so an instrument can use it unchanged.
    channel(id) {
      if (channels[id]) return channels[id].api;
      const input = new GainNode(ctx), fader = new GainNode(ctx), muteG = new GainNode(ctx), an = new AnalyserNode(ctx, { fftSize: 512 });
      input.connect(fader).connect(muteG).connect(master.input); muteG.connect(an);
      const buf = new Float32Array(512), m = S.mix[id] || (S.mix[id] = { db: 0, muted: false });
      const peak = () => { an.getFloatTimeDomainData(buf); let p = 0; for (const x of buf) { const a = x < 0 ? -x : x; if (a > p) p = a; } return p; };
      const ch = { fader, muteG, an, peak, own: false, api: null };
      ch.api = {
        input, ceiling: master.ceiling,
        get muted() { return ch.own; },
        get meter() { return { peak: peak(), gr: master.meter.gr }; },
        mute(on) { ch.own = on; apply(id); }, // the instrument's own mute button
      };
      channels[id] = ch; apply(id); renderMix();
      return ch.api;
    },
  };
  function apply(id) {
    const ch = channels[id]; if (!ch) return; const m = S.mix[id], t = ctx.currentTime;
    ch.fader.gain.setTargetAtTime(m.db <= -40 ? 0 : Math.pow(10, m.db / 20), t, 0.03);
    ch.muteG.gain.setTargetAtTime(m.muted || ch.own ? 0 : 1, t, m.muted || ch.own ? 0.004 : 0.06);
  }

  // ---------- top bar: play, the instruments (tap or swipe), tempo and key, mixer ----------
  $('#tabs').innerHTML = APPS.map((a, i) => `<button type="button" data-i="${i}" style="--c:rgb(${a.col})"><span class="dot"></span>${a.name}</button>`).join('');
  iconBtn($('#play'), S.running ? 'stop' : 'play', S.running ? 'Stop' : 'Play'); iconBtn($('#mixBtn'), 'mix', 'Mixer, tempo and key'); linkPanel($('#mixBtn'), $('#mix'));
  function syncTop() {
    const on = session.clock.running;
    iconBtn($('#play'), on ? 'stop' : 'play', on ? 'Stop' : 'Play'); $('#play').setAttribute('aria-pressed', String(on));
    $('#tempoOut').textContent = session.clock.bpm + ' bpm'; $('#s-tempo').value = session.clock.bpm;
    $('#keyOut').textContent = NOTE_NAMES[session.key.key] + ' ' + session.key.scale.toLowerCase();
    $('#key').value = session.key.key; $('#scale').value = session.key.scale;
  }
  $('#play').addEventListener('click', () => ready && session.setRunning(!session.clock.running));
  $('#mixBtn').addEventListener('click', () => $('#mix').classList.toggle('open'));
  $('#mixDone').addEventListener('click', () => $('#mix').classList.remove('open'));
  $('#key').innerHTML = NOTE_NAMES.map((n, i) => `<option value="${i}">${n}</option>`).join('');
  $('#scale').innerHTML = Object.keys(SCALES).map((n) => `<option>${n}</option>`).join('');
  $('#key').addEventListener('change', (e) => session.setKey(+e.target.value));
  $('#scale').addEventListener('change', (e) => session.setKey(session.key.key, e.target.value));
  $('#s-tempo').addEventListener('input', (e) => { if (ctx) session.setTempo(+e.target.value); else { session.clock.bpm = +e.target.value; S.tempo = session.clock.bpm; S.save(); syncTop(); } });
  syncTop();

  function focus(i, animate = true) {
    S.focus = clamp(i, 0, APPS.length - 1); S.save();
    const tr = $('#track'); tr.style.transition = animate ? 'transform .32s cubic-bezier(.2,.7,.2,1)' : 'none'; tr.style.transform = `translateX(${-S.focus * 100}vw)`;
    $('#tabs').querySelectorAll('button').forEach((b, k) => b.setAttribute('aria-current', String(k === S.focus)));
    frames.forEach((f, k) => { f.inert = k !== S.focus; f.setAttribute('aria-hidden', String(k !== S.focus)); });
  }
  $('#tabs').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b && !swiped) focus(+b.dataset.i); });
  // Swipe along the top bar to move between instruments (the instruments keep the rest of the screen).
  let sx = null, swiped = false;
  const bar = $('.sbar');
  bar.addEventListener('pointerdown', (e) => { if (e.target.closest('#play,#mixBtn')) return; sx = e.clientX; swiped = false; $('#track').style.transition = 'none'; });
  bar.addEventListener('pointermove', (e) => { if (sx == null) return; const dx = e.clientX - sx; if (Math.abs(dx) > 8) swiped = true; if (swiped) $('#track').style.transform = `translateX(calc(${-S.focus * 100}vw + ${dx}px))`; });
  const end = (e) => { if (sx == null) return; const dx = e.clientX - sx; sx = null; if (swiped) focus(S.focus + (dx < -50 ? 1 : dx > 50 ? -1 : 0)); setTimeout(() => { swiped = false; }, 0); };
  bar.addEventListener('pointerup', end); bar.addEventListener('pointercancel', end);

  // ---------- mixer ----------
  function renderMix() {
    $('#faders').innerHTML = APPS.map((a) => { const m = S.mix[a.id]; return `<div class="ch" style="--c:rgb(${a.col})"><span class="nm">${a.name}</span>
      <input type="range" min="-40" max="6" step="0.5" value="${m.db}" data-id="${a.id}" aria-label="${a.name} level"><output id="db-${a.id}">${fmtDb(m.db)}</output>
      <button type="button" data-mute="${a.id}" aria-pressed="${m.muted}">Mute</button><canvas class="mt" id="mt-${a.id}" width="200" height="6"></canvas></div>`; }).join('');
  }
  const fmtDb = (d) => (d <= -40 ? 'off' : (d > 0 ? '+' : '') + d.toFixed(1) + ' dB');
  $('#faders').addEventListener('input', (e) => { const id = e.target.dataset.id; if (!id) return; S.mix[id].db = +e.target.value; $('#db-' + id).textContent = fmtDb(S.mix[id].db); apply(id); S.save(); });
  $('#faders').addEventListener('click', (e) => { const id = e.target.dataset.mute; if (!id) return; S.mix[id].muted = !S.mix[id].muted; e.target.setAttribute('aria-pressed', String(S.mix[id].muted)); apply(id); S.save(); });
  $('#faders').addEventListener('dblclick', (e) => { const id = e.target.dataset?.id; if (!id) return; S.mix[id].db = 0; e.target.value = 0; $('#db-' + id).textContent = fmtDb(0); apply(id); S.save(); });
  renderMix();

  // ---------- start ----------
  let ready = false;
  async function begin() {
    try {
      ctx = await createContext(); session.ctx = ctx;
      master = await createMaster(ctx, { ceilingDb: -1, glue: { threshold: -16, knee: 12, ratio: 1.6, attack: 0.05, release: 0.6 }, makeup: 1 });
      session.clock.at = ctx.currentTime + 0.1; session.clock.beat = 0;
      window.__session = session;
      autoSuspend(ctx); keepAwake();
      $('#track').innerHTML = APPS.map((a) => `<iframe data-app="${a.id}" title="${a.name}" src="${a.src}" allow="autoplay; screen-wake-lock; accelerometer; gyroscope"></iframe>`).join('');
      frames.push(...$('#track').querySelectorAll('iframe'));
      $('#intro').remove(); ready = true; focus(S.focus, false); syncTop();
    } catch (err) { console.error(err); $('#err').textContent = 'Audio could not start: ' + (err?.message || err); }
  }
  $('#begin').addEventListener('click', begin);

  // the mixer's meters, and a pulse on each tab
  const tabDots = () => $('#tabs').querySelectorAll('.dot');
  function frame() {
    if (ready) APPS.forEach((a, i) => {
      const ch = channels[a.id]; if (!ch) return; const p = ch.peak(), lv = clamp((20 * Math.log10(Math.max(p, 1e-5)) + 48) / 48, 0, 1);
      const d = tabDots()[i]; if (d) d.style.opacity = String(0.3 + 0.7 * lv);
      const cv = $('#mt-' + a.id); if (cv && $('#mix').classList.contains('open')) { const g = cv.getContext('2d'); g.clearRect(0, 0, 200, 6); g.fillStyle = 'rgba(255,255,255,.12)'; g.fillRect(0, 0, 200, 6); g.fillStyle = `rgb(${a.col})`; g.fillRect(0, 0, 200 * lv, 6); }
    });
    // beat light: a soft flash on the play button each beat, brighter on the bar
    if (ready && session.clock.running) { const b = session.beatNow(), f = 1 - (b % 1); $('#beat').style.opacity = String(f * f * (Math.floor(b) % 4 === 0 ? 1 : 0.45)); } else $('#beat').style.opacity = '0';
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
  registerOffline('../../sw.js');
}
