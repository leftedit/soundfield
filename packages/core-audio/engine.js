// core-audio: shared audio plumbing for every instrument in the project.
// Plain ES module, no build step.

/** Create (and resume) an AudioContext tuned for interactive playing. Call from a user gesture. */
export async function createContext({ latencyHint = 'interactive', sampleRate } = {}) {
  const Ctx = window.AudioContext || window.webkitAudioContext;
  const opts = { latencyHint };
  if (sampleRate) opts.sampleRate = sampleRate;
  const ctx = new Ctx(opts);
  // iOS: let Web Audio play through the hardware silent switch.
  try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch {}
  if (ctx.state !== 'running') { try { await ctx.resume(); } catch {} }
  return ctx;
}

const loaded = new WeakMap();

/**
 * Load an AudioWorklet module. Tries the URL directly, then falls back to a
 * blob: URL (some sandboxed hosts refuse direct worklet loads).
 */
export async function addWorklet(ctx, url) {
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
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') ctx.suspend().catch(() => {});
    else ctx.resume().catch(() => {});
  });
}

/** Short haptic tick, where supported (Android Chrome yes, iOS no). */
export function haptic(ms = 6) {
  try { navigator.vibrate?.(ms); } catch {}
}

/** Register the offline service worker when the host allows it (not in sandboxed previews). */
export function registerOffline(swUrl) {
  if (!('serviceWorker' in navigator)) return;
  try { navigator.serviceWorker.register(swUrl).catch(() => {}); } catch {}
}
