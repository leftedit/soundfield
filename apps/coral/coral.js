import { registerOffline } from '../../packages/core-audio/engine.js';
import { NOTE_NAMES, SCALES, scaleNotes } from '../../packages/core-audio/scales.js';
import { Gestures } from '../../packages/gesture/gesture.js';
import { createFxPad } from '../../packages/core-audio/fxpad.js';
import { iconBtn, linkPanel } from '../../packages/core-audio/icons.js';
import { $, clamp, store, sliders, audioChain, muteButton, drawMeter } from '../../packages/ui/kit.js';
import { Field, PATTERNS } from './rd.js';

{
  const S = store('coral.v1', { key: 9, scale: 'Pentatonic minor', oct: 1, pattern: 'coral', weather: true, tilt: false });
  const SL = [
    { id: 'scan', label: 'Scan', min: 6, max: 60, def: 20, log: true, fmt: (v) => Math.round(v) + ' s' },
    { id: 'growth', label: 'Growth', min: 1, max: 8, def: 3, fmt: (v) => Math.round(v) + '×' },
    { id: 'bright', label: 'Brightness', min: 0, max: 1, def: 0.45 },
    { id: 'space', label: 'Space', min: 0, max: 1, def: 0.6 },
    { id: 'volume', label: 'Volume', min: 0, max: 1, def: 0.8 },
  ];
  sliders($('#sliders'), SL, S, () => apply());
  $('#key').innerHTML = NOTE_NAMES.map((n, i) => `<option value="${i}">${n}</option>`).join('');
  $('#scale').innerHTML = Object.keys(SCALES).map((n) => `<option>${n}</option>`).join('');
  $('#key').value = S.key; $('#scale').value = S.scale; $('#oct').value = S.oct; $('#tilt').checked = S.tilt;
  for (const id of ['key', 'scale', 'oct']) $('#' + id).addEventListener('change', (e) => { S[id] = id === 'scale' ? e.target.value : +e.target.value; S.save(); tune(); });
  $('#tilt').addEventListener('change', (e) => { S.tilt = e.target.checked; S.save(); neutral = null; });
  $('#pattern').innerHTML = Object.entries(PATTERNS).map(([id, p]) => `<option value="${id}">${p.name}</option>`).join('');
  if (!PATTERNS[S.pattern]) S.pattern = 'coral';
  $('#pattern').value = S.pattern;
  $('#pattern').addEventListener('change', (e) => { S.pattern = e.target.value; S.save(); });
  let erase = false;
  $('#erase').addEventListener('click', () => { erase = !erase; $('#erase').setAttribute('aria-pressed', String(erase)); });
  const syncWeather = () => $('#weather').setAttribute('aria-pressed', String(!!S.weather));
  $('#weather').addEventListener('click', () => { S.weather = !S.weather; S.save(); syncWeather(); }); syncWeather();
  $('#tune').addEventListener('click', () => $('#sheet').classList.toggle('open'));
  $('#close').addEventListener('click', () => $('#sheet').classList.remove('open'));
  iconBtn($('#fxBtn'), 'fx', 'Effects pad'); iconBtn($('#tune'), 'settings', 'Settings'); linkPanel($('#tune'), $('#sheet'));
  let chain = null, node = null;
  muteButton($('#mute'), () => chain?.master, iconBtn);
  const fxPad = createFxPad({ button: $('#fxBtn'), mount: $('#fx'), storageKey: 'coral.fx', colour: [255, 111, 145] });

  // ---------- field ----------
  const cv = $('#stage'), g = cv.getContext('2d');
  let W = 0, H = 0, DPR = 1, field = null, GW = 96, GH = 150, img = null, off = null, octx = null;
  function layout() {
    DPR = Math.min(2, devicePixelRatio || 1); W = innerWidth; H = innerHeight;
    cv.width = Math.round(W * DPR); cv.height = Math.round(H * DPR); g.setTransform(DPR, 0, 0, DPR, 0, 0);
    const gh = clamp(Math.round(GW * H / W), 110, 220);
    if (!field || gh !== GH) {
      GH = gh; const old = field; field = new Field(GW, GH);
      if (old) { for (let y = 0; y < Math.min(old.h, GH); y++) for (let x = 0; x < GW; x++) { field.u[y * GW + x] = old.u[y * GW + x]; field.v[y * GW + x] = old.v[y * GW + x]; } }
      else reseed();
      off = new OffscreenCanvas(GW, GH); octx = off.getContext('2d'); img = octx.createImageData(GW, GH);
    }
  }
  function reseed() { field.clear(); for (let i = 0; i < 6; i++) field.seed(Math.random() * GW, GH * (0.15 + 0.7 * Math.random()), 3 + Math.random() * 3); }
  $('#clear').addEventListener('click', () => reseed());
  addEventListener('resize', layout); layout();

  // Colour: ocean navy → coral pink → warm cream as the growth gets denser.
  const LUT = new Uint8ClampedArray(256 * 3);
  { const st = [[0, [16, 24, 42]], [0.25, [38, 52, 92]], [0.5, [214, 86, 128]], [0.75, [255, 140, 150]], [1, [255, 236, 214]]];
    for (let i = 0; i < 256; i++) { const t = i / 255; let k = 0; while (k < st.length - 2 && t > st[k + 1][0]) k++; const [t0, c0] = st[k], [t1, c1] = st[k + 1], u = (t - t0) / (t1 - t0); for (let c = 0; c < 3; c++) LUT[i * 3 + c] = c0[c] + (c1[c] - c0[c]) * u; } }

  // ---------- notes ----------
  let freqs = [], labels = [];
  function tune() {
    const len = (SCALES[S.scale].semis || SCALES[S.scale].ratios).length;
    const notes = scaleNotes(S.key, S.oct, S.scale, Math.min(40, len * 4 + 1));
    freqs = notes.map((n) => n.freq); labels = notes.map((n) => n.label);
    node?.port.postMessage({ f: Float32Array.from(freqs) });
  }
  tune();
  function apply() { if (!node) return; node.port.postMessage({ bright: S.bright, level: S.volume }); chain.setSpace(S.space); }

  async function begin() {
    try {
      chain = await audioChain(fxPad);
      await chain.addWorklet(new URL('./coral.worklet.js', import.meta.url).href);
      node = new AudioWorkletNode(chain.ctx, 'coral', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2] });
      node.connect(chain.input);
      tune(); apply();
      $('#mute').disabled = false; $('#intro').remove();
    } catch (err) { console.error(err); $('#err').textContent = 'Audio could not start: ' + (err?.message || err); }
  }
  $('#begin').addEventListener('click', begin);

  // ---------- touch ----------
  function paint(p) {
    const cx = p.x / W * GW, cy = p.y / H * GH, r = clamp((p.size ? p.size / 2 : 12) / (W / GW), 1.5, 8);
    if (erase) {
      for (let y = Math.floor(cy - r); y <= cy + r; y++) for (let x = Math.floor(cx - r); x <= cx + r; x++) {
        if (x < 0 || y < 0 || x >= GW || y >= GH || Math.hypot(x - cx, y - cy) > r) continue;
        field.v[y * GW + x] *= 0.2; field.u[y * GW + x] = 1;
      }
    } else field.seed(cx, cy, r, 0.8);
  }
  new Gestures(cv, { onDown: paint, onMove: paint });

  // ---------- tilt ----------
  let neutral = null, tx = 0, ty = 0;
  addEventListener('devicemotion', (e) => {
    const a = e.accelerationIncludingGravity; if (!S.tilt || !a || a.x == null) return;
    const gx = -a.x / 9.81, gy = a.y / 9.81; if (!neutral) neutral = { x: gx, y: gy };
    tx += (clamp((gx - neutral.x) * 1.6, -1, 1) - tx) * 0.1; ty += (clamp((gy - neutral.y) * 1.6, -1, 1) - ty) * 0.1;
  });

  // ---------- run ----------
  let scan = 0, last = performance.now(), nextHole = 6000, nextDrop = 12000, t = 0;
  const amps = new Float32Array(48);
  function frame(now) {
    const dt = Math.min(0.1, (now - last) / 1000); last = now; t += dt;
    const P = PATTERNS[S.pattern];
    let F = P.F, k = P.k;
    if (S.weather) { // slow chemical weather: the balance drifts, and now and then a drop falls
      F += 0.0018 * Math.sin(t * TAU / 37); k += 0.0010 * Math.sin(t * TAU / 53 + 1);
      if ((nextHole -= dt * 1000) <= 0) { nextHole = 5000 + Math.random() * 8000; const x = Math.random() * GW, y = Math.random() * GH, r = 4 + Math.random() * 5;
        for (let j = Math.floor(y - r); j <= y + r; j++) for (let i = Math.floor(x - r); i <= x + r; i++) if (i >= 0 && j >= 0 && i < GW && j < GH && Math.hypot(i - x, j - y) < r) { field.v[j * GW + i] = 0; field.u[j * GW + i] = 1; } }
      if ((nextDrop -= dt * 1000) <= 0) { nextDrop = 9000 + Math.random() * 12000; field.seed(Math.random() * GW, Math.random() * GH, 2.5); }
    }
    if (S.tilt) { F += ty * 0.006; k += tx * 0.0025; }
    field.F = clamp(F, 0.005, 0.09); field.k = clamp(k, 0.04, 0.07);
    field.step(Math.round(S.growth));
    const mv = field.mean();
    if (mv < 0.002) for (let i = 0; i < 3; i++) field.seed(Math.random() * GW, Math.random() * GH, 3); // never let it die out

    // Read the field under the scan line: each band of rows is one note.
    scan = (scan + dt / S.scan) % 1;
    const col = Math.floor(scan * GW), nb = freqs.length, v = field.v;
    for (let b = 0; b < nb; b++) {
      const y0 = Math.floor(GH - (b + 1) * GH / nb), y1 = Math.floor(GH - b * GH / nb);
      let s = 0, c = 0;
      for (let y = y0; y < y1; y++) for (let dx = -1; dx <= 1; dx++) { s += v[y * GW + ((col + dx + GW) % GW)]; c++; }
      amps[b] = Math.pow(clamp((s / c - 0.06) / 0.22, 0, 1), 1.3);
    }
    node?.port.postMessage({ a: amps.slice(0, nb) });

    // Draw.
    const d = img.data;
    for (let i = 0, n = GW * GH; i < n; i++) { const q = Math.min(255, (v[i] * 560) | 0) * 3; d[i * 4] = LUT[q]; d[i * 4 + 1] = LUT[q + 1]; d[i * 4 + 2] = LUT[q + 2]; d[i * 4 + 3] = 255; }
    octx.putImageData(img, 0, 0);
    g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high';
    g.drawImage(off, 0, 0, W, H);
    const sx = (col + 0.5) / GW * W;
    const grd = g.createLinearGradient(sx - 30, 0, sx + 4, 0); grd.addColorStop(0, 'rgba(251,238,230,0)'); grd.addColorStop(1, 'rgba(251,238,230,0.14)');
    g.fillStyle = grd; g.fillRect(sx - 30, 0, 34, H);
    g.fillStyle = 'rgba(251,238,230,0.75)'; g.fillRect(sx, 0, 1.5, H);
    for (let b = 0; b < nb; b++) { // sounding notes glow along the scan line
      if (amps[b] < 0.02) continue;
      const y = H - (b + 0.5) * H / nb;
      g.beginPath(); g.arc(sx, y, 2 + amps[b] * 6, 0, TAU); g.fillStyle = `rgba(255,111,145,${0.3 + 0.7 * amps[b]})`; g.fill();
    }
    const top = g.createLinearGradient(0, 0, 0, 96); top.addColorStop(0, 'rgba(16,24,42,0.8)'); top.addColorStop(1, 'rgba(16,24,42,0)'); g.fillStyle = top; g.fillRect(0, 0, W, 96);
    drawMeter(g, chain?.master, 14, 62, '#fbeee6', '#ff6f91');
    fxPad.draw();
    requestAnimationFrame(frame);
  }
  const TAU = Math.PI * 2;
  requestAnimationFrame(frame);
  registerOffline('../../sw.js');
}
