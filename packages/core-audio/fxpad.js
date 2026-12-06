// FX pad layer, shared by the tools: an X/Y touch pad over the instrument that plays one
// effect at a time (see fxpad.worklet.js). It engages while touched; Hold latches it.
//
//   const pad = createFxPad({ button, mount, storageKey, colour, beat });
//   const node = await pad.attach(ctx, addWorklet);   // insert node before the master
//   pad.draw();                                        // call every animation frame
//
// beat: optional () => seconds per beat. When given, Delay and Loop snap to beat fractions.

const FX = [
  ['lpf', 'Low-pass', 'Darker', 'Resonance'], ['hpf', 'High-pass', 'Cutoff', 'Resonance'],
  ['delay', 'Delay', 'Time', 'Feedback'], ['loop', 'Loop', 'Length', 'Speed'],
  ['pitch', 'Pitch', 'Shift (semitones)', 'Feedback'], ['flanger', 'Flanger', 'Rate', 'Depth'],
  ['crush', 'Lo-fi', 'Lower sample rate', 'Fewer bits'], ['ring', 'Ring mod', 'Pitch', 'Mix'],
];
// Same lists as the worklet.
const DELAY_DIVS = [[1 / 16, '1/16'], [1 / 8, '1/8'], [3 / 16, '3/16'], [1 / 4, '1/4'], [1 / 3, '1/3'], [3 / 8, '3/8'], [1 / 2, '1/2'], [2 / 3, '2/3'], [3 / 4, '3/4'], [1, '1 beat']];
const LOOP_DIVS = [[1 / 32, '1/32'], [1 / 16, '1/16'], [1 / 8, '1/8'], [1 / 4, '1/4'], [1 / 2, '1/2'], [1, '1 beat']];
// Scale marks for each effect: [position 0..1, label]. Positions follow the worklet's mappings.
const lg = (v, base, oct) => Math.log2(v / base) / oct;
const hz = (f) => (f >= 1000 ? `${+(f / 1000).toFixed(1)}k` : `${f}`);
const zones = (divs) => divs.map(([, l], i) => [(i + 0.5) / divs.length, l.replace(' beat', '')]);
const SCALES = {
  lpf: { x: [10000, 3000, 1000, 300, 100].map((f) => [1 - lg(f, 60, 8.3), hz(f)]), y: [[0, 'smooth'], [0.5, 'ringing'], [0.95, 'screaming']] },
  hpf: { x: [50, 200, 1000, 4000, 15000].map((f) => [lg(f, 30, 9), hz(f)]), y: [[0, 'smooth'], [0.5, 'ringing'], [0.95, 'screaming']] },
  delay: { x: [[0.05, '50ms'], [0.1, '100ms'], [0.25, '250ms'], [0.5, '500ms'], [1, '1s']].map(([t, l]) => [lg(t, 0.03, 5.3), l]), xSync: zones(DELAY_DIVS).filter((_, i) => i % 2 === 1), y: [[0.05, '1 echo'], [0.45, 'a few'], [0.8, 'many'], [0.97, 'endless']] },
  loop: { x: [[0.03, '30ms'], [0.1, '100ms'], [0.25, '250ms'], [0.5, '500ms'], [1, '1s']].map(([t, l]) => [lg(t, 0.025, 5.3), l]), xSync: zones(LOOP_DIVS), y: [[0.02, '½× down'], [0.5, '1× normal'], [0.98, '2× up']] },
  pitch: { x: [-12, -7, -5, 0, 5, 7, 12].map((st) => [(st + 12) / 24, st > 0 ? `+${st}` : st < 0 ? `−${-st}` : '0']), y: [[0.02, 'clean'], [0.5, 'echoes'], [0.98, 'cascade']] },
  flanger: { x: [0.1, 0.5, 1, 2, 5].map((f) => [lg(f, 0.05, 7.3), `${f}Hz`]), y: [[0.02, 'subtle'], [0.5, 'swirl'], [0.98, 'jet']] },
  crush: { x: [18000, 8000, 3000, 1000, 500].map((f) => [1 - lg(f, 300, 6.2), hz(f)]), y: [12, 8, 6, 4].map((b) => [1 - (b - 4) / 9, `${b}-bit`]) },
  ring: { x: [50, 150, 500, 1500].map((f) => [lg(f, 30, 6.5), `${hz(f)}Hz`]), y: [[0.02, 'light'], [0.5, 'half'], [0.98, 'full']] },
};
const pick = (divs, x) => divs[Math.min(divs.length - 1, Math.floor(x * divs.length))];
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const TAU = Math.PI * 2;

const CSS = `
.fxl{position:fixed;left:10px;right:10px;display:none;flex-direction:column;gap:8px;z-index:5}
.fxl.open{display:flex}
.fxl .progs{display:flex;gap:6px;overflow-x:auto;flex:none;padding:2px}
.fxl .progs button{flex:none;min-height:40px;padding:0 13px;font-size:14px;background:var(--fx-chip)}
.fxl .progs button[aria-pressed=true]{background:var(--ink);color:var(--bg);border-color:var(--ink);font-weight:600}
.fxl .pad{position:relative;flex:1;min-height:0;border-radius:16px;border:1px solid var(--fx-edge);touch-action:none;overflow:hidden;
  background:var(--fx-bg);background-image:linear-gradient(var(--fx-grid) 1px,transparent 1px),linear-gradient(90deg,var(--fx-grid) 1px,transparent 1px);background-size:12.5% 12.5%;background-position:-1px -1px;backdrop-filter:blur(2px)}
.fxl .pad.live{border-color:var(--acc)}
.fxl canvas{position:absolute;inset:0;width:100%;height:100%;pointer-events:none}
.fxl .ax{position:absolute;left:12px;font-size:13px;color:var(--dim);pointer-events:none}
.fxl .axX{bottom:30px}.fxl .axY{top:14px}
.fxl .tools{position:absolute;right:10px;top:10px;display:flex;gap:6px}
.fxl .tools button{min-height:40px;padding:0 13px;font-weight:600;font-size:14px;background:var(--fx-chip)}
.fxl .tools button[aria-pressed=true]{background:var(--acc);color:var(--on-acc);border-color:var(--acc)}
`;

export function createFxPad({ button, mount, storageKey, colour = [232, 67, 46], beat = null }) {
  if (!document.getElementById('fxpad-css')) {
    const st = document.createElement('style'); st.id = 'fxpad-css'; st.textContent = CSS; document.head.appendChild(st);
  }
  let prog = 'lpf', elastic = false, verb = false;
  try { const o = JSON.parse(localStorage.getItem(storageKey) || '{}'); prog = o.prog || prog; elastic = !!o.elastic; verb = !!o.verb; } catch {}
  if (!FX.some((f) => f[0] === prog)) prog = 'lpf';

  button.setAttribute('aria-pressed', 'false');
  mount.classList.add('fxl');
  mount.setAttribute('aria-label', 'Effects pad');
  mount.innerHTML = `<div class="progs" role="group" aria-label="Effect">${FX.map(([id, name]) => `<button type="button" data-p="${id}" aria-pressed="false">${name}</button>`).join('')}</div>
    <div class="pad" role="application" aria-label="Effects pad: touch and move to play the effect"><canvas></canvas>
    <span class="ax axY"></span><span class="ax axX"></span>
    <div class="tools"><button class="verb" type="button" aria-pressed="false" title="Send the effect into a reverb so it rings out when you let go">Verb</button><button class="elastic" type="button" aria-pressed="false" title="On release, glide back to the bottom-left corner">Elastic</button><button class="hold" type="button" aria-pressed="false" title="Keep the effect on after you let go">Hold</button></div></div>`;
  const pad = mount.querySelector('.pad'), cv = mount.querySelector('canvas'), g = cv.getContext('2d'), holdBtn = mount.querySelector('.hold'), elBtn = mount.querySelector('.elastic'), vbBtn = mount.querySelector('.verb');

  let node = null, eng = 0, hold = false, ptr = null, xy = null, lastBeat = -1;
  let ret = null; // elastic return in progress: { vx, vy, t }
  const store = () => { try { localStorage.setItem(storageKey, JSON.stringify({ prog, elastic, verb })); } catch {} };
  const trail = [];
  const send = (m) => node?.port.postMessage(m);
  const [cr, cg, cb] = colour;

  function setProg(id) {
    prog = id;
    store();
    const f = FX.find((q) => q[0] === id);
    mount.querySelectorAll('.progs button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.p === id)));
    const synced = beat && (id === 'delay' || id === 'loop');
    mount.querySelector('.axX').textContent = `→ ${f[2]}${synced ? ' (in time)' : ''}`;
    mount.querySelector('.axY').textContent = `↑ ${f[3]}`;
    send({ prog: id });
  }
  mount.querySelector('.progs').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) { setProg(b.dataset.p); } });
  setProg(prog);

  function setHold(on) { hold = on; holdBtn.setAttribute('aria-pressed', String(on)); if (on && ret) { ret = null; } send({ hold: on, wet: 1 }); }
  holdBtn.addEventListener('click', () => { setHold(!hold); });
  holdBtn.addEventListener('pointerdown', (e) => e.stopPropagation());
  function setElastic(on) { elastic = on; elBtn.setAttribute('aria-pressed', String(on)); store(); if (!on && ret) finishReturn(); }
  elBtn.addEventListener('click', () => { setElastic(!elastic); });
  elBtn.addEventListener('pointerdown', (e) => e.stopPropagation());
  setElastic(elastic);
  function setVerb(on) { verb = on; vbBtn.setAttribute('aria-pressed', String(on)); store(); send({ verb: on }); }
  vbBtn.addEventListener('click', () => { setVerb(!verb); });
  vbBtn.addEventListener('pointerdown', (e) => e.stopPropagation());
  setVerb(verb);

  function size() {
    const r = pad.getBoundingClientRect(), d = Math.min(2, devicePixelRatio || 1);
    cv.width = Math.round(r.width * d); cv.height = Math.round(r.height * d); g.setTransform(d, 0, 0, d, 0, 0);
  }
  addEventListener('resize', () => { if (isOpen()) size(); });
  const isOpen = () => mount.classList.contains('open');
  function setOpen(on) {
    mount.classList.toggle('open', on);
    button.setAttribute('aria-pressed', String(on));
    if (!on) { setHold(false); ret = null; ptr = null; pad.classList.remove('live'); send({ touch: false }); }
    else size();
  }
  button.addEventListener('click', () => setOpen(!isOpen()));

  function point(e) {
    const r = pad.getBoundingClientRect();
    const x = clamp((e.clientX - r.left) / r.width, 0, 1), y = clamp(1 - (e.clientY - r.top) / r.height, 0, 1);
    xy = { x, y }; trail.push({ x, y, t: performance.now() });
    send({ x, y });
  }
  pad.addEventListener('pointerdown', (e) => {
    if (ptr != null || e.target.closest('.tools')) return;
    ret = null;
    ptr = e.pointerId; try { pad.setPointerCapture(e.pointerId); } catch {}
    point(e); send({ touch: true, wet: 1 }); pad.classList.add('live');
  });
  pad.addEventListener('pointermove', (e) => { if (e.pointerId === ptr) point(e); });
  function up(e) {
    if (e && e.pointerId !== ptr) return;
    ptr = null; pad.classList.remove('live');
    // Elastic: keep the effect on and let the point glide home to the bottom-left corner.
    if (e && elastic && !hold && xy && isOpen()) { ret = { vx: 0, vy: 0, t: performance.now(), d0: Math.max(0.02, Math.hypot(xy.x, xy.y)) }; return; }
    send({ touch: false });
  }
  function finishReturn() { ret = null; if (ptr == null) send({ touch: false, wet: 1 }); }
  // Critically damped spring towards (0,0): smooth, no bounce, mostly home in about a second and a half.
  function stepReturn(now) {
    const dt = Math.min(0.05, (now - ret.t) / 1000); ret.t = now;
    const w = 4.2;
    for (const k of ['x', 'y']) {
      const v = k === 'x' ? 'vx' : 'vy';
      ret[v] += (-w * w * xy[k] - 2 * w * ret[v]) * dt;
      xy[k] = Math.max(0, xy[k] + ret[v] * dt);
    }
    trail.push({ x: xy.x, y: xy.y, t: now });
    // Cross-fade wet to dry along the way: fully wet where you let go, fully dry at the corner.
    const k = Math.min(1, Math.hypot(xy.x, xy.y) / ret.d0), wet = k * k * (3 - 2 * k);
    send({ x: xy.x, y: xy.y, wet });
    if (xy.x < 0.004 && xy.y < 0.004) { xy.x = 0; xy.y = 0; finishReturn(); }
  }
  pad.addEventListener('pointerup', up); pad.addEventListener('pointercancel', up);

  async function attach(ctx, addWorklet) {
    await addWorklet(ctx, new URL('./fxpad.worklet.js', import.meta.url).href);
    node = new AudioWorkletNode(ctx, 'fxpad', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2] });
    node.port.onmessage = (e) => { eng = e.data.eng; };
    send({ prog, hold, verb, beat: beat ? beat() : 0 });
    return node;
  }

  function draw() {
    if (beat && node) { const b = beat(); if (b !== lastBeat) { lastBeat = b; send({ beat: b }); } }
    if (!isOpen()) return;
    const d = Math.min(2, devicePixelRatio || 1), w = cv.width / d, h = cv.height / d, now = performance.now();
    g.clearRect(0, 0, w, h);
    if (ret) stepReturn(now);
    drawScales(w, h);
    while (trail.length && now - trail[0].t > 600) trail.shift();
    for (const q of trail) {
      const a = 1 - (now - q.t) / 600;
      g.fillStyle = `rgba(${cr},${cg},${cb},${0.35 * a})`; g.beginPath(); g.arc(q.x * w, (1 - q.y) * h, 4 + 10 * a, 0, TAU); g.fill();
    }
    if (xy) {
      const px = xy.x * w, py = (1 - xy.y) * h, live = ptr != null || hold;
      const a = live ? 0.9 : 0.3 + 0.6 * eng;
      g.strokeStyle = `rgba(${cr},${cg},${cb},${a * 0.5})`; g.lineWidth = 1;
      g.beginPath(); g.moveTo(px, 0); g.lineTo(px, h); g.moveTo(0, py); g.lineTo(w, py); g.stroke();
      g.fillStyle = `rgba(${cr},${cg},${cb},${a})`; g.beginPath(); g.arc(px, py, 10 + 14 * eng, 0, TAU); g.fill();
      if (beat && (prog === 'delay' || prog === 'loop')) { // show the beat fraction in use
        const label = pick(prog === 'delay' ? DELAY_DIVS : LOOP_DIVS, xy.x)[1];
        g.font = '600 14px "Instrument Sans", system-ui, sans-serif'; g.textAlign = px > w - 80 ? 'right' : 'left';
        g.fillStyle = `rgba(${cr},${cg},${cb},${Math.max(0.6, a)})`;
        g.fillText(label, px + (px > w - 80 ? -28 : 28), py - 18);
      }
    }
  }

  // Marks along the bottom (X) and left (Y) edges so you can aim before touching.
  let dimCol = null;
  function drawScales(w, h) {
    dimCol = dimCol || getComputedStyle(mount).getPropertyValue('--dim').trim() || '#888';
    const sc = SCALES[prog]; if (!sc) return;
    const synced = beat && sc.xSync;
    g.font = '12px "Instrument Sans", system-ui, sans-serif'; g.fillStyle = dimCol; g.strokeStyle = dimCol; g.lineWidth = 1;
    g.globalAlpha = 0.9;
    if (synced) { // zone dividers for the beat fractions
      const n = prog === 'delay' ? DELAY_DIVS.length : LOOP_DIVS.length;
      g.globalAlpha = 0.25;
      for (let i = 1; i < n; i++) { const x = (i / n) * w; g.beginPath(); g.moveTo(x, h - 22); g.lineTo(x, h); g.stroke(); }
      g.globalAlpha = 0.9;
    }
    g.textBaseline = 'alphabetic';
    for (const [pos, label] of synced ? sc.xSync : sc.x) {
      if (pos < 0 || pos > 1) continue;
      const x = pos * w;
      if (!synced) { g.beginPath(); g.moveTo(x, h); g.lineTo(x, h - 7); g.stroke(); }
      g.textAlign = x < 24 ? 'left' : x > w - 24 ? 'right' : 'center';
      g.fillText(label, x < 24 ? Math.max(4, x + 3) : x > w - 24 ? Math.min(w - 4, x - 3) : x, h - 10);
    }
    g.textBaseline = 'middle'; g.textAlign = 'left';
    for (const [pos, label] of sc.y) {
      const y = (1 - pos) * h;
      const yy = clamp(y, 44, h - 62); // keep clear of the axis titles and the X marks
      g.beginPath(); g.moveTo(0, yy); g.lineTo(7, yy); g.stroke();
      g.fillText(label, 11, yy);
    }
    g.globalAlpha = 1;
  }

  return { attach, draw, setOpen, isOpen };
}
