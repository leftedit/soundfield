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
export const session = inFrame ? window.parent.__session : isHost ? null : linkToSession();

/** Which instrument this page is in the session ("drift", "pulse"…). */
export const appId = inFrame ? (window.frameElement?.dataset.app || location.pathname) : null;

if (inFrame) {
  document.documentElement.classList.add('in-session');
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
      L.linked = false; epochClock = null; L.clock = { ...L.clock, running: false, linked: false }; L.transport = { state: 'stopped', muted: false };
      emit('clock'); emit('transport');
    }
  }, 1000);
  bc.postMessage({ type: 'hello' });
  return L;
}
