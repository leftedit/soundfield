// FX pad layer, shared by the tools: an X/Y touch pad over the instrument that plays one
// effect at a time (see fxpad.worklet.js). It engages while touched; Hold latches it.
//
//   const pad = createFxPad({ button, mount, storageKey, haptic, colour, beat });
//   const node = await pad.attach(ctx, addWorklet);   // insert node before the master
//   pad.draw();                                        // call every animation frame
//
// beat: optional () => seconds per beat. When given, Delay and Loop snap to beat fractions.

const FX = [
  ['lpf', 'Low-pass', 'Cutoff', 'Resonance'], ['hpf', 'High-pass', 'Cutoff', 'Resonance'],
  ['delay', 'Delay', 'Time', 'Feedback'], ['loop', 'Loop', 'Length', 'Speed'],
  ['pitch', 'Pitch', 'Shift (semitones)', 'Feedback'], ['flanger', 'Flanger', 'Rate', 'Depth'],
  ['crush', 'Lo-fi', 'Sample rate', 'Bits'], ['ring', 'Ring mod', 'Pitch', 'Mix'],
];
// Same lists as the worklet.
const DELAY_DIVS = [[1 / 16, '1/16'], [1 / 8, '1/8'], [3 / 16, '3/16'], [1 / 4, '1/4'], [1 / 3, '1/3'], [3 / 8, '3/8'], [1 / 2, '1/2'], [2 / 3, '2/3'], [3 / 4, '3/4'], [1, '1 beat']];
const LOOP_DIVS = [[1 / 32, '1/32'], [1 / 16, '1/16'], [1 / 8, '1/8'], [1 / 4, '1/4'], [1 / 2, '1/2'], [1, '1 beat']];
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
.fxl .axX{bottom:10px}.fxl .axY{top:10px}
.fxl .hold{position:absolute;right:10px;bottom:10px;min-height:40px;font-weight:600;background:var(--fx-chip)}
.fxl .hold[aria-pressed=true],.fxbtn[aria-pressed=true]{background:var(--acc);color:var(--on-acc);border-color:var(--acc)}
.fxbtn{min-width:52px;font-weight:600}
`;

export function createFxPad({ button, mount, storageKey, haptic = () => {}, colour = [232, 67, 46], beat = null }) {
  if (!document.getElementById('fxpad-css')) {
    const st = document.createElement('style'); st.id = 'fxpad-css'; st.textContent = CSS; document.head.appendChild(st);
  }
  let prog = 'lpf';
  try { prog = JSON.parse(localStorage.getItem(storageKey) || '{}').prog || prog; } catch {}
  if (!FX.some((f) => f[0] === prog)) prog = 'lpf';

  button.classList.add('fxbtn');
  button.setAttribute('aria-pressed', 'false');
  mount.classList.add('fxl');
  mount.setAttribute('aria-label', 'Effects pad');
  mount.innerHTML = `<div class="progs" role="group" aria-label="Effect">${FX.map(([id, name]) => `<button type="button" data-p="${id}" aria-pressed="false">${name}</button>`).join('')}</div>
    <div class="pad" role="application" aria-label="Effects pad: touch and move to play the effect"><canvas></canvas>
    <span class="ax axY"></span><span class="ax axX"></span><button class="hold" type="button" aria-pressed="false">Hold</button></div>`;
  const pad = mount.querySelector('.pad'), cv = mount.querySelector('canvas'), g = cv.getContext('2d'), holdBtn = mount.querySelector('.hold');

  let node = null, eng = 0, hold = false, ptr = null, xy = null, lastBeat = -1;
  const trail = [];
  const send = (m) => node?.port.postMessage(m);
  const [cr, cg, cb] = colour;

  function setProg(id) {
    prog = id;
    try { localStorage.setItem(storageKey, JSON.stringify({ prog })); } catch {}
    const f = FX.find((q) => q[0] === id);
    mount.querySelectorAll('.progs button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.p === id)));
    const synced = beat && (id === 'delay' || id === 'loop');
    mount.querySelector('.axX').textContent = `→ ${f[2]}${synced ? ' (in time)' : ''}`;
    mount.querySelector('.axY').textContent = `↑ ${f[3]}`;
    send({ prog: id });
  }
  mount.querySelector('.progs').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) { setProg(b.dataset.p); haptic(6); } });
  setProg(prog);

  function setHold(on) { hold = on; holdBtn.setAttribute('aria-pressed', String(on)); send({ hold: on }); }
  holdBtn.addEventListener('click', () => { setHold(!hold); haptic(8); });
  holdBtn.addEventListener('pointerdown', (e) => e.stopPropagation());

  function size() {
    const r = pad.getBoundingClientRect(), d = Math.min(2, devicePixelRatio || 1);
    cv.width = Math.round(r.width * d); cv.height = Math.round(r.height * d); g.setTransform(d, 0, 0, d, 0, 0);
  }
  addEventListener('resize', () => { if (isOpen()) size(); });
  const isOpen = () => mount.classList.contains('open');
  function setOpen(on) {
    mount.classList.toggle('open', on);
    button.setAttribute('aria-pressed', String(on));
    if (!on) { setHold(false); up(); }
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
    if (ptr != null || e.target === holdBtn) return;
    ptr = e.pointerId; try { pad.setPointerCapture(e.pointerId); } catch {}
    point(e); send({ touch: true }); pad.classList.add('live'); haptic(6);
  });
  pad.addEventListener('pointermove', (e) => { if (e.pointerId === ptr) point(e); });
  function up(e) {
    if (e && e.pointerId !== ptr) return;
    ptr = null; pad.classList.remove('live'); send({ touch: false });
  }
  pad.addEventListener('pointerup', up); pad.addEventListener('pointercancel', up);

  async function attach(ctx, addWorklet) {
    await addWorklet(ctx, new URL('./fxpad.worklet.js', import.meta.url).href);
    node = new AudioWorkletNode(ctx, 'fxpad', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2] });
    node.port.onmessage = (e) => { eng = e.data.eng; };
    send({ prog, hold, beat: beat ? beat() : 0 });
    return node;
  }

  function draw() {
    if (beat && node) { const b = beat(); if (b !== lastBeat) { lastBeat = b; send({ beat: b }); } }
    if (!isOpen()) return;
    const d = Math.min(2, devicePixelRatio || 1), w = cv.width / d, h = cv.height / d, now = performance.now();
    g.clearRect(0, 0, w, h);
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

  return { attach, draw, setOpen, isOpen };
}
