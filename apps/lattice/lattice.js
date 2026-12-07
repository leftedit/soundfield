import { registerOffline } from '../../packages/core-audio/engine.js';
import { NOTE_NAMES, midiToHz } from '../../packages/core-audio/scales.js';
import { Gestures } from '../../packages/gesture/gesture.js';
import { createFxPad } from '../../packages/core-audio/fxpad.js';
import { iconBtn, linkPanel } from '../../packages/core-audio/icons.js';
import { $, clamp, store, sliders, audioChain, muteButton, drawMeter } from '../../packages/ui/kit.js';
import { session, followTransport } from '../../packages/core-audio/session.js';

{
  const TAU = Math.PI * 2;
  const S = store('lattice.v1', { key: 0, oct: 3, sound: 'glass', latch: false, bass: true, cents: false });
  const SL = [
    { id: 'zoom', label: 'Size', min: 0, max: 1, def: 0.45 },
    { id: 'bright', label: 'Brightness', min: 0, max: 1, def: 0.55 },
    { id: 'space', label: 'Space', min: 0, max: 1, def: 0.6 },
    { id: 'volume', label: 'Volume', min: 0, max: 1, def: 0.8 },
  ];
  sliders($('#sliders'), SL, S, (id) => { apply(); if (id === 'zoom') layout(); });
  $('#key').innerHTML = NOTE_NAMES.map((n, i) => `<option value="${i}">${n}</option>`).join('');
  $('#key').value = S.key; $('#oct').value = S.oct; $('#sound').value = S.sound; $('#cents').checked = S.cents;
  for (const id of ['key', 'oct']) $('#' + id).addEventListener('change', (e) => { S[id] = +e.target.value; S.save(); releaseAll(); if (id === 'key') session?.setKey(S.key); });
  $('#sound').addEventListener('change', (e) => { S.sound = e.target.value; S.save(); apply(); });
  $('#cents').addEventListener('change', (e) => { S.cents = e.target.checked; S.save(); });
  const tog = (id) => { const b = $('#' + id); const sync = () => b.setAttribute('aria-pressed', String(!!S[id])); b.addEventListener('click', () => { S[id] = !S[id]; S.save(); sync(); if (id === 'latch' && !S.latch) releaseLatched(); }); sync(); };
  tog('latch'); tog('bass');
  $('#tune').addEventListener('click', () => $('#sheet').classList.toggle('open'));
  $('#close').addEventListener('click', () => $('#sheet').classList.remove('open'));
  iconBtn($('#fxBtn'), 'fx', 'Effects pad'); iconBtn($('#tune'), 'settings', 'Settings'); linkPanel($('#tune'), $('#sheet'));
  let chain = null, node = null;
  muteButton($('#mute'), () => chain?.master, iconBtn);
  const fxPad = createFxPad({ button: $('#fxBtn'), mount: $('#fx'), storageKey: 'lattice.fx', colour: [242, 193, 78] });
  function apply() { if (!node) return; node.port.postMessage({ sound: S.sound, level: S.volume, bright: S.bright }); chain.setSpace(S.space); }

  // ---------- the lattice: i steps are pure fifths (3/2), j steps pure major thirds (5/4) ----------
  const ratioOf = (i, j) => { let r = Math.pow(3, i) * Math.pow(5, j); r /= Math.pow(2, Math.floor(Math.log2(r))); return r; }; // folded into one octave
  const semisOf = (i, j) => (((7 * i + 4 * j) % 12) + 12) % 12;
  const nameOf = (i, j) => NOTE_NAMES[(S.key + semisOf(i, j)) % 12];
  const centsOf = (i, j) => { const c = 1200 * Math.log2(ratioOf(i, j)); return Math.round(c - 100 * Math.round(c / 100)); };
  const base = () => midiToHz(12 * (S.oct + 1) + S.key);

  const cv = $('#stage'), g = cv.getContext('2d');
  let W = 0, H = 0, DPR = 1, cx = 0, cy = 0, dx = 80, dy = 69;
  function layout() {
    DPR = Math.min(2, devicePixelRatio || 1); W = innerWidth; H = innerHeight;
    cv.width = Math.round(W * DPR); cv.height = Math.round(H * DPR); g.setTransform(DPR, 0, 0, DPR, 0, 0);
    dx = Math.min(W, 700) / (3.4 + (1 - S.zoom) * 4.5); dy = dx * Math.sqrt(3) / 2;
    cx = W / 2; cy = 80 + (H - 150) / 2;
  }
  addEventListener('resize', layout); layout();
  const pos = (i, j) => [cx + (i + j / 2) * dx, cy - j * dy];

  // What's under a finger: a node (one note) or a triangle (three).
  function under(x, y) {
    const v = (cy - y) / dy, u = (x - cx) / dx - v / 2;
    for (let j = Math.floor(v) - 1; j <= Math.floor(v) + 2; j++) for (let i = Math.floor(u) - 1; i <= Math.floor(u) + 2; i++) {
      const [px, py] = pos(i, j); if (Math.hypot(px - x, py - y) < dx * 0.24) return { key: `n${i},${j}`, nodes: [[i, j]], root: [i, j] };
    }
    const a = Math.floor(u), b = Math.floor(v), fu = u - a, fv = v - b;
    if (fu + fv < 1) return { key: `u${a},${b}`, nodes: [[a, b], [a + 1, b], [a, b + 1]], root: [a, b], up: true };       // major: root, fifth, third
    return { key: `d${a},${b}`, nodes: [[a, b + 1], [a + 1, b], [a + 1, b + 1]], root: [a, b + 1], up: false };            // minor: root, third, fifth
  }
  // Notes of a shape, as { id, f }: each folded into one octave above the key note, plus the bass.
  function notesOf(sh) {
    const out = sh.nodes.map(([i, j]) => ({ id: `${i},${j}`, f: base() * ratioOf(i, j) }));
    if (S.bass && sh.nodes.length === 3) { const [i, j] = sh.root; out.push({ id: `b${i},${j}`, f: base() * ratioOf(i, j) / 2 }); }
    return out;
  }

  // ---------- voices: each sounding note is counted, so shared notes ring on between chords ----------
  const count = new Map(), shapes = new Map(); let latched = [];
  const lit = new Map(); // id → time it last sounded, for drawing
  function hold(notes, vel) { for (const n of notes) { const c = count.get(n.id) || 0; if (!c) node?.port.postMessage({ type: 'on', id: n.id, f: n.f, vel, pan: clamp(Math.log2(n.f / base()) - 0.5, -0.6, 0.6) }); count.set(n.id, c + 1); } }
  function letGo(notes) { for (const n of notes) { const c = (count.get(n.id) || 0) - 1; if (c <= 0) { count.delete(n.id); node?.port.postMessage({ type: 'off', id: n.id }); lit.set(n.id, performance.now()); } else count.set(n.id, c); } }
  function releaseLatched() { for (const l of latched) letGo(l); latched = []; }
  function releaseAll() { releaseLatched(); for (const [, s] of shapes) letGo(s.notes); shapes.clear(); count.clear(); node?.port.postMessage({ type: 'allOff' }); }
  const velOf = (p) => p.size ? clamp(0.45 + p.size / 90, 0.45, 1) : 0.8;
  new Gestures(cv, {
    onDown(p) {
      if (!node) return;
      if (S.latch && !shapes.size) releaseLatched();
      const sh = under(p.x, p.y), notes = notesOf(sh); hold(notes, velOf(p)); shapes.set(p.id, { sh, notes });
    },
    onMove(p) {
      const cur = shapes.get(p.id); if (!cur) return;
      const sh = under(p.x, p.y); if (sh.key === cur.sh.key) return;
      const notes = notesOf(sh); hold(notes, velOf(p)); letGo(cur.notes); // new first, so shared notes never stop
      shapes.set(p.id, { sh, notes });
    },
    onUp(p) {
      const cur = shapes.get(p.id); if (!cur) return; shapes.delete(p.id);
      if (S.latch) latched.push(cur.notes); else letGo(cur.notes);
    },
  });

  async function begin() {
    try {
      chain = await audioChain(fxPad);
      await chain.addWorklet(new URL('./lattice.worklet.js', import.meta.url).href);
      node = new AudioWorkletNode(chain.ctx, 'lattice', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2] });
      node.connect(chain.input); apply();
      if (session) {
        session.on('key', (k) => { if (k.key === S.key) return; S.key = k.key; S.save(); $('#key').value = S.key; releaseAll(); });
        followTransport((on) => { if (!on) releaseLatched(); }); // pause and stop let latched chords go
      }
      $('#mute').disabled = false; $('#intro').remove();
    } catch (err) { console.error(err); $('#err').textContent = 'Audio could not start: ' + (err?.message || err); }
  }
  $('#begin').addEventListener('click', begin);

  // ---------- drawing ----------
  function frame(now) {
    g.fillStyle = '#1b1914'; g.fillRect(0, 0, W, H);
    const jr = Math.ceil(H / dy / 2) + 1, ir = Math.ceil(W / dx / 2) + jr + 1;
    const sounding = new Set(count.keys());
    const activeShapes = [...shapes.values()].map((s) => s.sh).concat(latched.length ? [] : []);
    const latchedKeys = new Set(latched.flat().map((n) => n.id));
    // Triangles: faint edges; touched ones filled.
    for (let j = -jr; j <= jr; j++) for (let i = -ir; i <= ir; i++) {
      const [x0, y0] = pos(i, j), [x1, y1] = pos(i + 1, j), [x2, y2] = pos(i, j + 1);
      if (x0 < -dx * 2 || x0 > W + dx * 2 || y0 < -dy * 2 || y0 > H + dy * 2) continue;
      g.strokeStyle = 'rgba(243,234,216,0.09)'; g.lineWidth = 1;
      g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.lineTo(x2, y2); g.closePath(); g.stroke();
    }
    for (const sh of activeShapes) {
      if (sh.nodes.length !== 3) continue;
      const pts = sh.nodes.map(([i, j]) => pos(i, j));
      g.beginPath(); g.moveTo(...pts[0]); g.lineTo(...pts[1]); g.lineTo(...pts[2]); g.closePath();
      g.fillStyle = sh.up ? 'rgba(242,193,78,0.28)' : 'rgba(242,150,78,0.24)'; g.fill();
      g.strokeStyle = 'rgba(242,193,78,0.8)'; g.lineWidth = 2; g.stroke();
    }
    // Notes: brighter near the key note (calm), fainter further out (tension).
    g.textAlign = 'center'; g.textBaseline = 'middle';
    const r0 = Math.max(13, dx * 0.2);
    for (let j = -jr; j <= jr; j++) for (let i = -ir; i <= ir; i++) {
      const [x, y] = pos(i, j); if (x < -r0 || x > W + r0 || y < -r0 || y > H + r0) continue;
      const dist = (Math.abs(i) + Math.abs(j) + Math.abs(i + j)) / 2, calm = Math.max(0.25, 1 - dist * 0.16);
      const id = `${i},${j}`, on = sounding.has(id) || sounding.has('b' + id), fade = lit.has(id) ? Math.max(0, 1 - (now - lit.get(id)) / 1500) : 0;
      const heat = on ? 1 : fade;
      g.beginPath(); g.arc(x, y, r0 * (1 + 0.15 * heat), 0, TAU);
      g.fillStyle = heat > 0 ? `rgba(242,193,78,${0.25 + 0.7 * heat})` : (i === 0 && j === 0 ? 'rgba(243,234,216,0.16)' : `rgba(243,234,216,${0.05 * calm})`);
      g.fill();
      g.strokeStyle = `rgba(243,234,216,${(i === 0 && j === 0 ? 0.8 : 0.35) * calm})`; g.lineWidth = i === 0 && j === 0 ? 2 : 1; g.stroke();
      g.fillStyle = heat > 0.3 ? '#2a1f00' : `rgba(243,234,216,${0.4 + 0.6 * calm})`;
      g.font = `600 ${Math.round(r0 * 0.8)}px "Instrument Sans", system-ui, sans-serif`;
      g.fillText(nameOf(i, j), x, y + (S.cents ? -r0 * 0.18 : 1));
      if (S.cents) { const c = centsOf(i, j); g.font = `${Math.round(r0 * 0.5)}px "Instrument Sans", system-ui, sans-serif`; g.fillText((c > 0 ? '+' : c < 0 ? '−' : '') + Math.abs(c), x, y + r0 * 0.5); }
      if (latchedKeys.has(id) && !shapes.size) { g.beginPath(); g.arc(x, y, r0 + 4, 0, TAU); g.strokeStyle = 'rgba(242,193,78,0.5)'; g.stroke(); }
    }
    g.textBaseline = 'alphabetic';
    const tg = g.createLinearGradient(0, 0, 0, 96); tg.addColorStop(0, 'rgba(27,25,20,0.9)'); tg.addColorStop(1, 'rgba(27,25,20,0)'); g.fillStyle = tg; g.fillRect(0, 0, W, 96);
    drawMeter(g, chain?.master, 14, 62, '#f3ead8', '#f2c14e');
    fxPad.draw();
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
  registerOffline('../../sw.js');
}
