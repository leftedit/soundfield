// core-audio: shared audio plumbing for every instrument in the project.
// Plain ES module, no build step.
import { session, appId, inSession, pageAudio } from './session.js';

const PREFS_KEY = 'soundfield.audio';

/** Audio settings chosen in the latency lab (shared by every tool on this site), or null. */
export function savedAudioPrefs() {
  try { return JSON.parse(localStorage.getItem(PREFS_KEY) || 'null'); } catch { return null; }
}
export function saveAudioPrefs(prefs) {
  try { prefs ? localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)) : localStorage.removeItem(PREFS_KEY); } catch {}
}

/**
 * Create (and resume) an AudioContext tuned for interactive playing. Call from a user gesture.
 * Uses the lab's saved settings unless `ignoreSaved` is set; explicit options win over both.
 */
let shared = null;
export async function createContext(opts = {}) {
  const { ignoreSaved, fresh, ...explicit } = opts;
  if (inSession && !fresh) { const c = session.ctx; if (c.state !== 'running') { try { await c.resume(); } catch {} } return c; } // one engine for the whole session
  // One audio engine per page: Android can drop a page off its fast audio path when
  // contexts are created and closed repeatedly. `fresh` is for the lab's comparisons only.
  if (!fresh && shared && shared.state !== 'closed') {
    if (shared.state !== 'running') { try { await shared.resume(); } catch {} }
    return shared;
  }
  const o = { latencyHint: 'interactive', ...(ignoreSaved ? {} : savedAudioPrefs() || {}), ...explicit };
  const Ctx = window.AudioContext || window.webkitAudioContext;
  let ctx;
  try { ctx = new Ctx(o); } catch { ctx = new Ctx({ latencyHint: 'interactive' }); }
  // iOS: let Web Audio play through the hardware silent switch.
  try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch {}
  if (ctx.state !== 'running') { try { await ctx.resume(); } catch {} }
  if (!fresh) { shared = ctx; pageAudio.ctx = ctx; session?.remote && session.useContext(ctx); } // a page in its own window can follow a Session
  return ctx;
}

/** Whether this browser supports choosing a smaller processing block (render quantum). */
export function supportsRenderSize() {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    const c = new Ctx({ renderSizeHint: 64 });
    const ok = c.renderQuantumSize === 64;
    c.close();
    return ok;
  } catch { return false; }
}

const loaded = new WeakMap();
/** Load a worklet module once per engine (the Session host uses this for every instrument). */
export const loadOnce = (ctx, url, cache) => { if (!cache.has(url)) cache.set(url, ctx.audioWorklet.addModule(url).catch(async () => { const src = await (await fetch(url)).text(); return ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([src], { type: 'text/javascript' }))); })); return cache.get(url); };

/**
 * Load an AudioWorklet module. Tries the URL directly, then falls back to a
 * blob: URL (some sandboxed hosts refuse direct worklet loads).
 */
export async function addWorklet(ctx, url) {
  if (inSession && ctx === session.ctx) return session.addWorklet(url); // shared engine: each module once, across instruments
  let set = loaded.get(ctx);
  if (!set) { set = new Set(); loaded.set(ctx, set); }
  if (set.has(url)) return;
  try {
    await ctx.audioWorklet.addModule(url);
  } catch (err) {
    const src = await (await fetch(url)).text();
    const blobUrl = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
    await ctx.audioWorklet.addModule(blobUrl);
  }
  set.add(url);
}

/** Synthetic stereo reverb impulse: decaying noise that darkens as it fades. */
export function makeReverbIR(ctx, seconds = 6, decay = 2.2) {
  const sr = ctx.sampleRate, n = Math.floor(sr * seconds);
  const ir = ctx.createBuffer(2, n, sr);
  for (let ch = 0; ch < 2; ch++) {
    const d = ir.getChannelData(ch);
    let lp = 0;
    for (let i = 0; i < n; i++) {
      const t = i / n;
      const a = 0.5 - 0.45 * t;            // low-pass amount rises over time
      lp += (Math.random() * 2 - 1 - lp) * a;
      const pre = i < sr * 0.012 ? i / (sr * 0.012) : 1; // soft onset
      d[i] = lp * Math.pow(1 - t, decay) * pre;
    }
  }
  return ir;
}

/** Keep the screen on while playing. Returns a release function. */
export function keepAwake() {
  if (inSession) return () => {}; // the host keeps the screen on
  let lock = null, wanted = true;
  const req = async () => {
    try { if (wanted && 'wakeLock' in navigator && document.visibilityState === 'visible') lock = await navigator.wakeLock.request('screen'); } catch {}
  };
  const onVis = () => { if (document.visibilityState === 'visible') req(); };
  document.addEventListener('visibilitychange', onVis);
  req();
  return () => { wanted = false; document.removeEventListener('visibilitychange', onVis); try { lock?.release(); } catch {} };
}

/** Suspend audio when the page is hidden (saves battery on Android), resume on return. */
export function autoSuspend(ctx) {
  if (inSession) return; // the host suspends and resumes the shared engine
  document.addEventListener('visibilitychange', () => {
    // A window following a Session keeps playing when it's covered or in the background.
    if (document.visibilityState === 'hidden') { if (!session?.linked) ctx.suspend().catch(() => {}); }
    else ctx.resume().catch(() => {});
  });
}

/** Register the offline service worker when the host allows it (not in sandboxed previews). */
export function registerOffline(swUrl) {
  if (!('serviceWorker' in navigator)) return;
  try { navigator.serviceWorker.register(swUrl).catch(() => {}); } catch {}
}

/**
 * Master output stage shared by every instrument:
 *   input → glue compressor → look-ahead limiter (−1 dBFS ceiling) → mute → destination
 * Returns { input, mute(on), muted, onMeter }.
 */
export async function createMaster(ctx, { ceilingDb = -1, glue: G = {}, makeup: mk = 1.5 } = {}) {
  if (inSession && ctx === session.ctx) return session.channel(appId); // a channel on the session's mixer instead
  await addWorklet(ctx, new URL('./limiter.worklet.js', import.meta.url).href);
  const input = new GainNode(ctx);
  const glue = new DynamicsCompressorNode(ctx, { threshold: -28, knee: 10, ratio: 3, attack: 0.02, release: 0.3, ...G });
  const makeup = new GainNode(ctx, { gain: mk });
  const limiter = new AudioWorkletNode(ctx, 'limiter', {
    numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2],
    processorOptions: { ceilingDb, lookahead: 0.003, release: 0.15 },
  });
  const muteGain = new GainNode(ctx), linkMute = new GainNode(ctx);
  input.connect(glue).connect(makeup).connect(limiter).connect(muteGain).connect(linkMute).connect(ctx.destination);
  // In its own window while a Session is open: the Session's global mute silences this page too.
  session?.remote && session.on('transport', (t) => linkMute.gain.setTargetAtTime(t.muted ? 0 : 1, ctx.currentTime, t.muted ? 0.003 : 0.08));
  const m = {
    input, muted: false, meter: { peak: 0, gr: 1 }, ceiling: Math.pow(10, ceilingDb / 20),
    /** Kill switch: down to silence in ~10 ms (no click); back up over ~250 ms. */
    mute(on) {
      m.muted = on;
      const g = muteGain.gain, t = ctx.currentTime;
      g.cancelScheduledValues(t);
      g.setValueAtTime(g.value, t);
      g.setTargetAtTime(on ? 0 : 1, t, on ? 0.003 : 0.08);
    },
  };
  limiter.port.onmessage = (e) => { m.meter = e.data; };
  return m;
}
