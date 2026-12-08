// Session bridge. An instrument page can run on its own, inside the Session host (as an iframe), or in
// its own browser tab or window while a Session is open elsewhere in the same browser.
//  · In the host's iframe: `session` is the host's object: shared audio engine, mixer channel, clock, key, transport.
//  · In its own window: `session` is a link over BroadcastChannel to whichever Session is open. It carries
//    the clock (converted to this page's audio time), key and transport; `session.linked` says whether a
//    Session is there right now. Nothing changes until one is.
// Plain ES module.

const inFrame = (() => { try { return window.parent !== window && !!window.parent.__session; } catch { return false; } })();

/** Whether this page runs inside the Session host. */
export const inSession = inFrame;

/** The session this page follows (see above), or null when the browser can't link windows. */
const isHost = !!document.querySelector('meta[name=soundfield-role][content=host]');
export const session = inFrame ? frameView(window.parent.__session) : isHost ? null : linkToSession();

// In the host's iframe, listeners are tagged with this window so the host can drop them when it closes
// the instrument; everything else reads straight through to the host's object.
function frameView(host) {
  const v = Object.create(host);
  v.on = (type, fn) => host.on(type, fn, window);
  return v;
}

/** Which instrument this page is in the session ("drift", "pulse"…). */
export const appId = inFrame ? (window.frameElement?.dataset.app || location.pathname) : null;

if (inFrame) {
  document.documentElement.classList.add('in-session');
  // Keep track of this page's sound engines, so the host can close the instrument completely:
  // removing an iframe doesn't stop audio nodes made on the host's audio engine.
  const made = [], Orig = window.AudioWorkletNode;
  window.AudioWorkletNode = class extends Orig { constructor(...a) { super(...a); made.push(this); } };
  // Off screen, an instrument keeps playing but stops painting: its canvases' drawing calls do nothing
  // until it's back (seven instruments drawing at once was a full CPU core of work nobody saw).
  const ctxs = [], getContext = HTMLCanvasElement.prototype.getContext, noop = () => {};
  const PAINT = ['fill', 'stroke', 'fillRect', 'strokeRect', 'clearRect', 'fillText', 'strokeText', 'drawImage', 'putImageData'];
  HTMLCanvasElement.prototype.getContext = function (...a) { const c = getContext.apply(this, a); if (c && a[0] === '2d' && !ctxs.includes(c)) { ctxs.push(c); if (window.__sessionHidden) for (const m of PAINT) c[m] = noop; } return c; };
  window.__sessionHidden = false;
  window.__sessionShow = (on) => { window.__sessionHidden = !on; for (const c of ctxs) for (const m of PAINT) { if (on) delete c[m]; else c[m] = noop; } };
  window.__sessionClose = () => { for (const n of made) { try { n.port.postMessage({ type: '__close' }); n.disconnect(); } catch {} } made.length = 0; };
  // The host already started audio from a tap, so skip the intro and begin straight away
  // (after the page's own module has hooked up its Begin button).
  setTimeout(() => document.getElementById('begin')?.click(), 0);
}

/** Absolute time in ms, the same in every tab and window of this browser. */
export const epochNow = () => performance.timeOrigin + performance.now();

// A page in its own window: follow the Session over a BroadcastChannel.
function linkToSession() {
  if (typeof BroadcastChannel === 'undefined') return null;
  const bc = new BroadcastChannel('soundfield-link');
  const listeners = { clock: new Set(), key: new Set(), transport: new Set() };
  let ctx = null, lastSeen = 0, epochClock = null;
  const L = {
    remote: true, linked: false, ctx: null,
    clock: { bpm: 90, at: 0, beat: 0, running: false, linked: false },
    key: null, transport: { state: 'stopped', muted: false },
    useContext(c) { ctx = c; if (epochClock) { L.clock = toLocal(epochClock); emit('clock'); } },
    beatNow() { const c = epochClock; if (!c) return 0; return c.running ? c.beat + Math.max(0, epochNow() - c.epoch) / 1000 * c.bpm / 60 : c.beat; },
    on(type, fn) { listeners[type].add(fn); if (L.linked) { try { fn(L[type]); } catch {} } return () => listeners[type].delete(fn); },
    setTempo(bpm) { if (L.linked) bc.postMessage({ type: 'req', what: 'tempo', bpm }); },
    setRunning(on) { if (L.linked) bc.postMessage({ type: 'req', what: on ? 'play' : 'stop' }); },
    toggle() { if (L.linked) bc.postMessage({ type: 'req', what: 'toggle' }); }, // play/pause
    setKey(key, scale) { if (L.linked) bc.postMessage({ type: 'req', what: 'key', key, scale }); },
  };
  const emit = (type) => { for (const fn of [...listeners[type]]) { try { fn(L[type]); } catch (e) { console.error(e); } } };
  // The host's clock is anchored in absolute time; turn that into this page's audio-context time.
  function toLocal(c) {
    let at = 0;
    if (ctx) {
      const ts = ctx.getOutputTimestamp ? ctx.getOutputTimestamp() : null;
      at = ts && ts.contextTime > 0 ? ts.contextTime + (c.epoch - (performance.timeOrigin + ts.performanceTime)) / 1000 : ctx.currentTime + (c.epoch - epochNow()) / 1000;
    }
    return { bpm: c.bpm, beat: c.beat, running: c.running, at, linked: true };
  }
  bc.onmessage = (e) => {
    const m = e.data; if (!m || m.type !== 'state') return;
    const wasLinked = L.linked; L.linked = true; lastSeen = performance.now();
    const ck = JSON.stringify(m.clock) !== JSON.stringify(epochClock);
    const kk = JSON.stringify(m.key) !== JSON.stringify(L.key);
    const tk = JSON.stringify(m.transport) !== JSON.stringify(L.transport);
    epochClock = m.clock; L.clock = toLocal(m.clock); L.key = m.key; L.transport = m.transport;
    if (ck || !wasLinked) emit('clock');
    if (kk || !wasLinked) emit('key');
    if (tk || !wasLinked) emit('transport');
  };
  setInterval(() => { // the Session closed: let go
    if (L.linked && performance.now() - lastSeen > 3500) {
      // On its own again: sequencers stop (their own play button runs them); drones and held notes play on.
      L.linked = false; epochClock = null; L.clock = { ...L.clock, running: false, linked: false }; L.transport = { state: 'playing', muted: false, free: true };
      emit('clock'); emit('transport');
    }
  }, 1000);
  bc.postMessage({ type: 'hello' });
  return L;
}

/**
 * Call fn(true) when the Session plays and fn(false) when it pauses or stops, on changes only
 * (and once on joining when it isn't playing). For drones and held notes. On its own, fn is never called
 * except fn(true) when a window lets go of a Session that had it silent.
 */
export function followTransport(fn) {
  if (!session) return;
  let was = null;
  session.on('transport', (t) => {
    const on = t.state === 'playing';
    if (was === null ? !on : on !== was) fn(on);
    was = on;
  });
}

// ---------- Reset: every instrument's settings sheet gets a button that puts it back to how it started ----------
// Settings live in this browser's localStorage under "<instrument>.…" keys (no cookies). Reels' loop library
// (IndexedDB) is kept. Two taps, so it can't happen by accident. In the Session only that instrument restarts.
const appName = (location.pathname.match(/\/apps\/([a-z]+)\//) || [])[1];
if (!isHost && appName && appName !== 'lab') {
  const add = () => {
    const sheet = document.getElementById('sheet'); if (!sheet || document.getElementById('resetApp')) return;
    const name = document.title.split(/[·|–-]/)[0].trim() || appName;
    const p = document.createElement('p'); p.className = 'hint';
    p.innerHTML = `<button id="resetApp" type="button">Reset ${name}</button> <span id="resetNote"></span>`;
    sheet.appendChild(p);
    const btn = p.firstElementChild, note = p.lastElementChild; let armed = 0;
    btn.addEventListener('click', () => {
      if (performance.now() - armed > 4000) { // first tap: ask
        armed = performance.now(); btn.textContent = `Tap again to reset ${name}`;
        note.textContent = `Every setting${appName === 'undertow' ? ', pattern' : ''} and effect goes back to the start${appName === 'reels' ? '; your loops stay' : ''}.`;
        setTimeout(() => { if (performance.now() - armed >= 4000) { btn.textContent = `Reset ${name}`; note.textContent = ''; } }, 4100);
        return;
      }
      for (const k of Object.keys(localStorage)) if (k.startsWith(appName + '.')) localStorage.removeItem(k);
      if (inFrame && window.parent.__session.reloadApp) window.parent.__session.reloadApp(appId); else location.reload();
    });
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', add); else add();
}

// ---------- The space bar: play/pause, on every page and in every state ----------
// It always drives the transport, even when a button, tick box or slider has focus (it never ticks, presses
// or opens them); only typing in a text field keeps the space. In the Session or an instrument following it,
// it plays and pauses the Session. On its own, an instrument with a play button (Pulse, Undertow) uses that;
// the others pause and resume their sound. Before Begin has been tapped, it begins.
/** The page's audio engine, set by engine.js, so the space bar can pause instruments without a transport. */
export const pageAudio = { ctx: null };
const typing = (el) => !!el && (el.isContentEditable || el.tagName === 'TEXTAREA' ||
  (el.tagName === 'INPUT' && /^(text|search|email|number|password|url|tel)$/i.test(el.type)));
function toggleTransport() {
  const host = inFrame ? window.parent.__session : isHost ? window.__session : null;
  if (host?.ctx) { host.transport.state === 'playing' ? host.pause() : host.play(); return; }
  const begin = document.getElementById('begin');
  if (begin && document.getElementById('intro')?.isConnected) { begin.click(); return; } // not started yet
  if (session?.linked) { session.toggle(); return; }
  if (window.__transportToggle) { window.__transportToggle(); return; }
  const c = pageAudio.ctx; if (!c) return;
  if (c.state === 'running') { c.suspend(); pauseNote(true); } else { c.resume(); pauseNote(false); }
}
let note = null;
function pauseNote(on) { // a quiet reminder while an instrument without a play button is paused
  if (!note) { note = document.createElement('div'); note.setAttribute('role', 'status'); note.style.cssText = 'position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);padding:10px 18px;border-radius:22px;background:rgba(0,0,0,.6);color:#fff;font:600 15px "Instrument Sans",system-ui,sans-serif;z-index:20;pointer-events:none;transition:opacity .2s'; document.body.appendChild(note); }
  note.textContent = 'Paused · space to play'; note.style.opacity = on ? '1' : '0';
}
for (const type of ['keydown', 'keypress', 'keyup']) {
  addEventListener(type, (e) => {
    if (e.key !== ' ' && e.code !== 'Space') return;
    if (typing(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
    e.preventDefault(); e.stopImmediatePropagation();
    if (type === 'keydown' && !e.repeat) toggleTransport();
  }, true);
}
