// Small shared helpers for the newer instruments: saved settings, slider rows, the audio chain.
import { createContext, addWorklet, createMaster, makeReverbIR, keepAwake, autoSuspend } from '../core-audio/engine.js';

export const $ = (s) => document.querySelector(s);
export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

/** Settings saved under `key`, starting from `defaults`. */
export function store(key, defaults) {
  const S = { ...defaults };
  try { Object.assign(S, JSON.parse(localStorage.getItem(key) || '{}')); } catch {}
  S.save = () => { try { const o = { ...S }; delete o.save; localStorage.setItem(key, JSON.stringify(o)); } catch {} };
  return S;
}

/**
 * Slider rows in `mount` for each { id, label, min, max, def, log?, fmt? }; calls onChange(id, value).
 * Returns set(id, value) for moving a slider from code.
 */
export function sliders(mount, list, S, onChange) {
  const toPos = (s, v) => s.log ? 1000 * Math.log(v / s.min) / Math.log(s.max / s.min) : 1000 * (v - s.min) / (s.max - s.min);
  const fromPos = (s, p) => s.log ? s.min * Math.pow(s.max / s.min, p / 1000) : s.min + (s.max - s.min) * p / 1000;
  const fmt = (s, v) => s.fmt ? s.fmt(v) : Math.round(((v - s.min) / (s.max - s.min)) * 100);
  mount.innerHTML = list.map((s) => `<div class="row"><label for="s-${s.id}">${s.label}</label><input id="s-${s.id}" type="range" min="0" max="1000" step="1"><output id="o-${s.id}"></output></div>`).join('');
  for (const s of list) {
    if (S[s.id] == null) S[s.id] = s.def;
    const el = mount.querySelector('#s-' + s.id), out = mount.querySelector('#o-' + s.id);
    el.value = toPos(s, S[s.id]); out.textContent = fmt(s, S[s.id]);
    el.addEventListener('input', () => { S[s.id] = fromPos(s, +el.value); out.textContent = fmt(s, S[s.id]); onChange(s.id, S[s.id]); S.save(); });
  }
  return (id, v) => { const s = list.find((x) => x.id === id); S[id] = v; mount.querySelector('#s-' + id).value = toPos(s, v); mount.querySelector('#o-' + id).textContent = fmt(s, v); };
}

/**
 * The usual chain: instrument → dry + reverb → FX pad → gentle master (glue that only eases the
 * loudest moments, then a −1 dBFS limiter). Returns { ctx, input, reverbIn, master, setSpace }.
 */
export async function audioChain(fxPad) {
  const ctx = await createContext();
  const master = await createMaster(ctx, { ceilingDb: -1, glue: { threshold: -16, knee: 12, ratio: 1.6, attack: 0.05, release: 0.6 }, makeup: 1 });
  const fx = await fxPad.attach(ctx, addWorklet);
  const input = new GainNode(ctx), reverbIn = new GainNode(ctx);
  const dry = new GainNode(ctx), wet = new GainNode(ctx), sum = new GainNode(ctx);
  // In a Session the reverb is shared: Space sets this instrument's send to it (see apps/session).
  const shared = !!master.reverbIn, conv = shared ? null : new ConvolverNode(ctx, { buffer: makeReverbIR(ctx, 6, 2.2) });
  input.connect(dry);
  if (conv) { input.connect(conv); reverbIn.connect(conv); conv.connect(wet); wet.connect(sum); } else reverbIn.connect(master.reverbIn);
  dry.connect(sum); sum.connect(fx); fx.connect(master.input);
  const setSpace = (s) => { const t = ctx.currentTime; if (conv) wet.gain.setTargetAtTime(s * 0.9, t, 0.05); else master.space(s * 0.9); dry.gain.setTargetAtTime(1 - s * 0.45, t, 0.05); };
  autoSuspend(ctx); keepAwake();
  window.__soundfield = { ctx, out: fx }; // for the loudness tests
  return { ctx, input, reverbIn, master, setSpace, addWorklet: (url) => addWorklet(ctx, url) };
}

/** Wire a mute button (and M / Escape keys) to the master. */
export function muteButton(btn, getMaster, iconBtn) {
  const set = (on) => { const m = getMaster(); if (!m) return; m.mute(on); btn.setAttribute('aria-pressed', String(on)); iconBtn(btn, on ? 'muted' : 'sound', on ? 'Unmute' : 'Mute'); };
  btn.addEventListener('pointerdown', (e) => { e.preventDefault(); set(!getMaster()?.muted); });
  btn.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); set(!getMaster()?.muted); } });
  addEventListener('keydown', (e) => { if (e.key === 'm' || e.key === 'M' || e.key === 'Escape') set(e.key === 'Escape' ? true : !getMaster()?.muted); });
  iconBtn(btn, 'sound', 'Mute');
}

/** Output meter: level, the −1 dBFS ceiling, and limiter action. Call each frame. */
export function drawMeter(g, master, x, y, ink, acc) {
  if (!master) return;
  const { peak = 0, gr = 1 } = master.meter;
  drawMeter.pk = Math.max(peak, (drawMeter.pk || 0) * 0.92);
  const db = (v) => 20 * Math.log10(Math.max(v, 1e-5)), pos = (d) => clamp((d + 48) / 48, 0, 1), w = 120, h = 4;
  g.fillStyle = 'rgba(255,255,255,0.12)'; g.fillRect(x, y, w, h);
  g.fillStyle = master.muted ? 'rgba(255,255,255,0.25)' : ink; g.fillRect(x, y, w * pos(db(drawMeter.pk)), h);
  g.fillStyle = acc; g.fillRect(x + w * pos(-1) - 1, y - 2, 2, h + 4);
  const red = -db(gr); if (red > 0.1) { g.fillRect(x + w, y + 6, -Math.min(w, red * 10), 3); }
}
