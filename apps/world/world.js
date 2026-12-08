import { registerOffline } from '../../packages/core-audio/engine.js';
import { NOTE_NAMES, SCALES, scaleNotes } from '../../packages/core-audio/scales.js';
import { Gestures } from '../../packages/gesture/gesture.js';
import { createFxPad } from '../../packages/core-audio/fxpad.js';
import { iconBtn, linkPanel } from '../../packages/core-audio/icons.js';
import { $, clamp, store, sliders, audioChain, muteButton, drawMeter } from '../../packages/ui/kit.js';
import { session, followTransport } from '../../packages/core-audio/session.js';

// Fractal World: a little round world, like a terrarium. Fractal mountains ring its inside, with fractal
// trees and crystals growing from them; a cloud hangs in the middle and rains. Raindrops fall (down the
// screen, whichever way the world is turned) and sound what they hit: stone, wood, crystal or water.
// The world turns slowly, so the water that gathered rolls, spills off ledges and sloshes, and every
// splash plays too. Tap the cloud for more rain, hit it hard (or three quick taps) for lightning; drag the
// world round to turn it faster.
// Physics is in the world's own frame (radius 1, centre 0): the terrain stays put and gravity turns.
{
  const TAU = Math.PI * 2;
  const S = store('world.v1', { key: 2, scale: 'Pentatonic major', oct: 2, seed: 7, rainOn: true });
  const SL = [
    { id: 'rain', label: 'Rain', min: 0.2, max: 8, def: 2.2, log: true, fmt: (v) => v.toFixed(v < 1 ? 1 : 0) + '/s' },
    { id: 'turn', label: 'Turn', min: 0, max: 1, def: 0.2, fmt: (v) => (v * 2).toFixed(2) + ' rpm' },
    { id: 'storms', label: 'Storms', min: 0, max: 1, def: 0.25 },
    { id: 'water', label: 'Water', min: 60, max: 600, def: 320, fmt: (v) => Math.round(v) + '' },
    { id: 'ring', label: 'Ring', min: 0, max: 1, def: 0.5 },
    { id: 'bright', label: 'Brightness', min: 0, max: 1, def: 0.5 },
    { id: 'space', label: 'Space', min: 0, max: 1, def: 0.7 },
    { id: 'volume', label: 'Volume', min: 0, max: 1, def: 0.8 },
  ];
  sliders($('#sliders'), SL, S, () => apply());
  $('#key').innerHTML = NOTE_NAMES.map((n, i) => `<option value="${i}">${n}</option>`).join('');
  $('#scale').innerHTML = Object.keys(SCALES).map((n) => `<option>${n}</option>`).join('');
  if (!SCALES[S.scale]) S.scale = 'Pentatonic major';
  $('#key').value = S.key; $('#scale').value = S.scale; $('#oct').value = S.oct;
  for (const id of ['key', 'scale', 'oct']) $('#' + id).addEventListener('change', (e) => { S[id] = id === 'scale' ? e.target.value : +e.target.value; S.save(); tune(); if (id !== 'oct') session?.setKey(S.key, S.scale); });
  $('#tune').addEventListener('click', () => $('#sheet').classList.toggle('open'));
  $('#close').addEventListener('click', () => $('#sheet').classList.remove('open'));
  iconBtn($('#fxBtn'), 'fx', 'Effects pad'); iconBtn($('#tune'), 'settings', 'Settings'); linkPanel($('#tune'), $('#sheet'));
  let chain = null, node = null, gate = null, playing = true;
  muteButton($('#mute'), () => chain?.master, iconBtn);
  const fxPad = createFxPad({ button: $('#fxBtn'), mount: $('#fx'), storageKey: 'world.fx', colour: [127, 214, 176] });
  const syncRain = () => $('#rainBtn').setAttribute('aria-pressed', String(!!S.rainOn));
  $('#rainBtn').addEventListener('click', () => { S.rainOn = !S.rainOn; S.save(); syncRain(); }); syncRain();
  $('#boltBtn').addEventListener('click', () => lightning());
  $('#newWorld').addEventListener('click', () => { S.seed = (Math.random() * 1e9) | 0; S.save(); build(); });

  // ---------- notes ----------
  let notes = [], len = 5;
  function tune() {
    const sc = SCALES[S.scale]; len = (sc.semis || sc.ratios).length;
    notes = scaleNotes(S.key, S.oct, S.scale, len * 4 + 1).map((n) => n.freq);
    // the water bed hums the root, fifth-ish and the octave above, high up where water gurgles
    node?.port.postMessage({ type: 'chord', f: [notes[len * 2], notes[len * 2 + Math.min(len - 1, 2)], notes[len * 3]] });
  }
  tune();
  function apply() { if (!node) return; node.port.postMessage({ type: 'p', p: { level: S.volume, bright: S.bright, decay: S.ring } }); chain.setSpace(S.space); }

  // ---------- the world ----------
  const rng = (seed) => () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const G = 200, CELL = 2 / G; // collision grid over [-1, 1]²
  const solid = new Uint8Array(G * G), mat = new Uint8Array(G * G), nX = new Float32Array(G * G), nY = new Float32Array(G * G);
  let shapes = null, degMap = [], terrain = null;
  const NB = 18; // regions round the world, each with its own note
  const MOUNT = 512;
  // A ring of fractal mountains: periodic midpoint displacement round the rim.
  function ridge(rand, base, amp0, lo, hi) {
    const h = new Float32Array(MOUNT), step0 = MOUNT / base;
    for (let i = 0; i < base; i++) h[i * step0] = lo + (hi - lo) * Math.pow(rand(), 1.4);
    for (let step = step0, amp = amp0; step > 1; step /= 2, amp *= 0.56) {
      for (let i = 0; i < MOUNT; i += step) h[i + step / 2] = (h[i] + h[(i + step) % MOUNT]) / 2 + (rand() * 2 - 1) * amp;
    }
    for (let i = 0; i < MOUNT; i++) h[i] = clamp(h[i], 0.015, 0.52);
    return h;
  }
  function build() {
    const rand = rng(S.seed | 0);
    const h = ridge(rand, 8, 0.13, 0.05, 0.4);
    const at = (h, a) => { const u = ((a / TAU) % 1 + 1) % 1 * MOUNT, i = Math.floor(u), f = u - i; return h[i] * (1 - f) + h[(i + 1) % MOUNT] * f; };
    const strata = [0.78, 0.56, 0.34].map((k) => { const w = ridge(rand, 16, 0.05, -0.04, 0.04); return h.map((x, i) => Math.max(0.005, x * k + w[i] * x)); });
    // fractal trees growing inward from the slopes
    const trees = [], leaves = [];
    const nt = 3 + Math.floor(rand() * 2);
    for (let t = 0; t < nt; t++) {
      const a = (t + rand() * 0.6) / nt * TAU, r0 = 1 - at(h, a) + 0.012;
      const grow = (x, y, ang, l, w, d) => {
        const x2 = x + Math.cos(ang) * l, y2 = y + Math.sin(ang) * l;
        if (Math.hypot(x2, y2) < 0.33) { leaves.push([x, y]); return; }
        trees.push([x, y, x2, y2, w]);
        if (d === 0) { leaves.push([x2, y2]); return; }
        const sp = 0.32 + rand() * 0.3;
        grow(x2, y2, ang - sp * (0.6 + rand() * 0.7), l * (0.66 + rand() * 0.14), w * 0.7, d - 1);
        grow(x2, y2, ang + sp * (0.6 + rand() * 0.7), l * (0.66 + rand() * 0.14), w * 0.7, d - 1);
        if (rand() < 0.25) grow(x2, y2, ang + (rand() - 0.5) * 0.3, l * 0.6, w * 0.6, d - 1);
      };
      grow(Math.cos(a) * r0, Math.sin(a) * r0, a + Math.PI + (rand() - 0.5) * 0.35, 0.09 + rand() * 0.04, 0.026, 6);
    }
    // crystal clusters: spikes with spikes on them
    const crystals = [];
    const nc = 2 + Math.floor(rand() * 2);
    for (let c = 0; c < nc; c++) {
      const a = (c + 0.5 + rand() * 0.5) / nc * TAU + 0.4, r0 = 1 - at(h, a) + 0.01;
      const spike = (x, y, ang, l, d) => {
        const x2 = x + Math.cos(ang) * l, y2 = y + Math.sin(ang) * l;
        if (Math.hypot(x2, y2) < 0.3) return;
        const w = l * 0.16, px = -Math.sin(ang) * w, py = Math.cos(ang) * w;
        crystals.push([x + px, y + py, x2, y2, x - px, y - py]);
        if (d > 0) for (const u of [0.35, 0.62]) for (const s of [-1, 1]) if (rand() < 0.75) spike(x + (x2 - x) * u, y + (y2 - y) * u, ang + s * (0.5 + rand() * 0.35), l * (0.38 + rand() * 0.15), d - 1);
      };
      for (let k = 0; k < 5; k++) spike(Math.cos(a) * r0, Math.sin(a) * r0, a + Math.PI + (rand() - 0.5) * 1.3, 0.07 + rand() * 0.08, 2);
    }
    // each region round the world gets a note: a wandering walk over the scale
    let d = Math.floor(rand() * 3); degMap = [];
    for (let i = 0; i < NB; i++) { d = clamp(d + Math.round((rand() - 0.5) * 3.2), 0, 7); degMap.push(d); }
    shapes = { h, strata, trees, leaves, crystals, hue: rand() };
    rasterise(); paintTerrain();
    resetWater();
  }
  // contour of the ring at heights h → a path (outer circle, inner fractal edge)
  const ringPath = (g, h) => {
    g.beginPath(); g.arc(0, 0, 1.6, 0, TAU);
    for (let i = 0; i <= MOUNT; i++) { const a = i / MOUNT * TAU, r = 1 - h[i % MOUNT]; i ? g.lineTo(Math.cos(a) * r, Math.sin(a) * r) : g.moveTo(Math.cos(a) * r, Math.sin(a) * r); }
    g.closePath();
  };
  const drawTrees = (g, col) => { g.strokeStyle = col; g.lineCap = 'round'; for (const [x, y, x2, y2, w] of shapes.trees) { g.lineWidth = Math.max(0.011, w); g.beginPath(); g.moveTo(x, y); g.lineTo(x2, y2); g.stroke(); } };
  const drawCrystals = (g, col) => { g.fillStyle = col; for (const c of shapes.crystals) { g.beginPath(); g.moveTo(c[0], c[1]); g.lineTo(c[2], c[3]); g.lineTo(c[4], c[5]); g.closePath(); g.fill(); } };
  function rasterise() {
    const oc = new OffscreenCanvas(G, G), g = oc.getContext('2d');
    g.setTransform(G / 2, 0, 0, G / 2, G / 2, G / 2);
    g.fillStyle = '#f00'; ringPath(g, shapes.h); g.fill('evenodd');
    drawTrees(g, '#0f0'); drawCrystals(g, '#00f');
    const d = g.getImageData(0, 0, G, G).data;
    for (let i = 0; i < G * G; i++) {
      const x = (i % G + 0.5) * CELL - 1, y = (Math.floor(i / G) + 0.5) * CELL - 1;
      const out = Math.hypot(x, y) > 0.985;
      solid[i] = out || d[i * 4 + 3] > 110 ? 1 : 0;
      const r = d[i * 4], gg = d[i * 4 + 1], b = d[i * 4 + 2];
      mat[i] = out ? 0 : gg > r && gg >= b ? 1 : b > r && b > gg ? 2 : 0;
    }
    // surface normals (from solid towards open), from the shape of the neighbourhood
    for (let j = 0; j < G; j++) for (let i = 0; i < G; i++) {
      const k = j * G + i; if (!solid[k]) continue;
      let sx = 0, sy = 0;
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
        const ii = i + dx, jj = j + dy; const s = ii < 0 || jj < 0 || ii >= G || jj >= G ? 1 : solid[jj * G + ii];
        if (!s) { sx += dx; sy += dy; }
      }
      const m = Math.hypot(sx, sy);
      if (m > 0) { nX[k] = sx / m; nY[k] = sy / m; } else { const x = (i + 0.5) * CELL - 1, y = (j + 0.5) * CELL - 1, r = Math.hypot(x, y) || 1; nX[k] = -x / r; nY[k] = -y / r; }
    }
  }
  const cellAt = (x, y) => { const i = Math.floor((x + 1) / CELL), j = Math.floor((y + 1) / CELL); return i < 0 || j < 0 || i >= G || j >= G ? -1 : j * G + i; };
  const isSolid = (x, y) => { const k = cellAt(x, y); return k < 0 || solid[k] === 1; };

  // ---------- drawing the terrain once (it turns as a picture) ----------
  function paintTerrain() {
    if (!shapes || !RP) return;
    const T = Math.max(64, Math.round(RP * 2 * DPR));
    terrain = new OffscreenCanvas(T, T); const g = terrain.getContext('2d');
    g.setTransform(T / 2, 0, 0, T / 2, T / 2, T / 2);
    const hue = 140 + shapes.hue * 50;
    // strata, lit from the inner surface, darker deeper
    const cols = [`hsl(${hue},14%,24%)`, `hsl(${hue},12%,19%)`, `hsl(${hue + 10},12%,15%)`, `hsl(${hue + 20},14%,11%)`];
    g.fillStyle = cols[0]; ringPath(g, shapes.h); g.fill('evenodd');
    shapes.strata.forEach((s, i) => { g.fillStyle = cols[i + 1]; ringPath(g, s); g.fill('evenodd'); });
    // moss along the surface
    g.beginPath(); for (let i = 0; i <= MOUNT; i++) { const a = i / MOUNT * TAU, r = 1 - shapes.h[i % MOUNT]; i ? g.lineTo(Math.cos(a) * r, Math.sin(a) * r) : g.moveTo(Math.cos(a) * r, Math.sin(a) * r); }
    g.strokeStyle = `hsla(${hue},45%,52%,0.55)`; g.lineWidth = 0.012; g.lineJoin = 'round'; g.stroke();
    g.strokeStyle = `hsla(${hue},55%,70%,0.25)`; g.lineWidth = 0.004; g.stroke();
    drawTrees(g, 'hsl(28,22%,38%)');
    for (const [x, y] of shapes.leaves) { g.beginPath(); g.arc(x, y, 0.014, 0, TAU); g.fillStyle = `hsla(${hue - 10},50%,62%,0.55)`; g.fill(); }
    drawCrystals(g, 'rgba(184,170,255,0.62)');
    g.strokeStyle = 'rgba(236,230,255,0.5)'; g.lineWidth = 0.003;
    for (const c of shapes.crystals) { g.beginPath(); g.moveTo(c[0], c[1]); g.lineTo(c[2], c[3]); g.stroke(); }
  }

  // ---------- water ----------
  const MAXP = 760;
  const px = new Float32Array(MAXP), py = new Float32Array(MAXP), vx = new Float32Array(MAXP), vy = new Float32Array(MAXP);
  const ox = new Float32Array(MAXP), oy = new Float32Array(MAXP), kind = new Uint8Array(MAXP), fade = new Float32Array(MAXP), born = new Float64Array(MAXP);
  let np = 0, simT = 0, quietUntil = 0;
  const HCELL = 0.032, HG = Math.ceil(2 / HCELL), head = new Int32Array(HG * HG), next = new Int32Array(MAXP);
  function add(x, y, ux, uy, k) {
    if (np >= MAXP) return -1;
    const i = np++; px[i] = x; py[i] = y; vx[i] = ux; vy[i] = uy; kind[i] = k; fade[i] = 0; born[i] = simT; return i;
  }
  function remove(i) { np--; px[i] = px[np]; py[i] = py[np]; vx[i] = vx[np]; vy[i] = vy[np]; kind[i] = kind[np]; fade[i] = fade[np]; born[i] = born[np]; }
  function resetWater() { // a pool to start with, settling quietly at the bottom
    np = 0; quietUntil = simT + 3;
    const n = Math.round(S.water * 0.55), [gx, gy] = gravDir();
    for (let tries = 0, made = 0; made < n && tries < 20000; tries++) {
      const a = Math.atan2(gy, gx) + (Math.random() - 0.5) * 1.4, r = 0.35 + Math.random() * 0.55, x = Math.cos(a) * r, y = Math.sin(a) * r;
      if (!isSolid(x, y)) { add(x, y, 0, 0, 1); made++; }
    }
  }

  // ---------- turning ----------
  let theta = 0, omegaFree = 0, grab = null;
  const gravDir = () => [Math.sin(theta), Math.cos(theta)]; // "down the screen", in the world's frame
  const toWorld = (sx, sy) => [Math.cos(theta) * sx + Math.sin(theta) * sy, -Math.sin(theta) * sx + Math.cos(theta) * sy];
  const toScreen = (x, y) => [Math.cos(theta) * x - Math.sin(theta) * y, Math.sin(theta) * x + Math.cos(theta) * y];

  // ---------- sounds ----------
  let lastWaterNote = 0;
  const regionOf = (x, y) => Math.floor(((Math.atan2(y, x) / TAU) % 1 + 1) % 1 * NB);
  function sound(k, x, y, vel) {
    if (!node || !playing || simT < quietUntil) return;
    const deg = degMap[regionOf(x, y)] ?? 0;
    const lift = [0, len, 2 * len, len, 0][k] ?? 0;
    const idx = clamp(deg + lift + (k === 3 ? Math.floor(Math.random() * 3) : 0), 0, notes.length - 1);
    const [sx] = toScreen(x, y);
    node.port.postMessage({ type: 'n', k, f: notes[idx], vel: clamp(vel, 0.05, 1), pan: clamp(sx * 0.8, -0.9, 0.9) });
    ripples.push({ x, y, t: 0, k, v: vel });
    if (ripples.length > 60) ripples.shift();
  }
  const nearWater = (x, y, r) => { // how many water particles are close (from the last neighbour grid)
    const ci = Math.floor((x + 1) / HCELL), cj = Math.floor((y + 1) / HCELL); let c = 0;
    for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
      const ii = ci + di, jj = cj + dj; if (ii < 0 || jj < 0 || ii >= HG || jj >= HG) continue;
      for (let q = head[jj * HG + ii]; q >= 0; q = next[q]) if (kind[q] === 1 && Math.hypot(px[q] - x, py[q] - y) < r) c++;
    }
    return c;
  };
  function impact(i, speed, cell) {
    const x = px[i], y = py[i];
    if (kind[i] === 0) { // a raindrop's first landing
      kind[i] = 1;
      const v = Math.pow(clamp(speed / 1.7, 0, 1), 0.7);
      if (nearWater(x, y, 0.04) >= 2) sound(3, x, y, v * 0.9);
      else sound(cell >= 0 ? mat[cell] : 0, x, y, v);
      return;
    }
    // water falling off a ledge or sloshing into rock: a few small sounds, never a flood of them
    if (speed < 0.5 || simT - lastWaterNote < 0.12 || Math.random() > 0.3) return;
    lastWaterNote = simT;
    const v = clamp((speed - 0.4) * 0.3, 0.05, 0.3);
    if (nearWater(x, y, 0.04) >= 3) sound(3, x, y, v); else sound(cell >= 0 ? mat[cell] : 0, x, y, v * 0.8);
  }

  // ---------- one physics step ----------
  const GRAV = 1.5, VMAX = 1.7, R0 = 0.022;
  let omega = 0, alpha = 0;
  function step(dt) {
    simT += dt;
    const [gx0, gy0] = gravDir(), gx = gx0 * GRAV, gy = gy0 * GRAV, w = omega, w2 = w * w, al = alpha;
    for (let i = 0; i < np; i++) {
      const x = px[i], y = py[i];
      // gravity, and the pull of a turning world (it carries the water round, flings it out when spun fast)
      let ux = vx[i] + (gx + 2 * w * vy[i] + w2 * x + al * y) * dt, uy = vy[i] + (gy - 2 * w * vx[i] + w2 * y - al * x) * dt;
      const sp = Math.hypot(ux, uy); if (sp > VMAX) { ux *= VMAX / sp; uy *= VMAX / sp; }
      ox[i] = x; oy[i] = y;
      let nx = x + ux * dt, ny = y + uy * dt;
      let hit = cellAt(nx, ny); const mid = cellAt((x + nx) / 2, (y + ny) / 2);
      if (mid >= 0 && solid[mid]) hit = mid;
      if (hit < 0 || solid[hit]) {
        let nnx, nny;
        if (hit < 0) { const r = Math.hypot(nx, ny) || 1; nnx = -nx / r; nny = -ny / r; } else { nnx = nX[hit]; nny = nY[hit]; }
        const vn = ux * nnx + uy * nny;
        if (vn < 0) {
          impact(i, -vn, hit);
          const tx = ux - vn * nnx, ty = uy - vn * nny;
          ux = tx * 0.985 - 0.12 * vn * nnx; uy = ty * 0.985 - 0.12 * vn * nny;
        }
        nx = x + ux * dt; ny = y + uy * dt;
        if (isSolid(nx, ny)) {
          nx = x; ny = y;
          if (isSolid(x, y)) { const k = cellAt(x, y); if (k >= 0) { nx += nX[k] * CELL * 0.6; ny += nY[k] * CELL * 0.6; } else { nx *= 0.98; ny *= 0.98; } }
        }
      }
      px[i] = nx; py[i] = ny; vx[i] = ux; vy[i] = uy;
    }
    // water keeps its distance: neighbours push apart (so it pools and spills instead of piling into a point)
    head.fill(-1);
    for (let i = 0; i < np; i++) { const ci = clamp(Math.floor((px[i] + 1) / HCELL), 0, HG - 1), cj = clamp(Math.floor((py[i] + 1) / HCELL), 0, HG - 1), c = cj * HG + ci; next[i] = head[c]; head[c] = i; }
    for (let i = 0; i < np; i++) {
      const ci = clamp(Math.floor((px[i] + 1) / HCELL), 0, HG - 1), cj = clamp(Math.floor((py[i] + 1) / HCELL), 0, HG - 1);
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
        const ii = ci + di, jj = cj + dj; if (ii < 0 || jj < 0 || ii >= HG || jj >= HG) continue;
        for (let q = head[jj * HG + ii]; q >= 0; q = next[q]) {
          if (q <= i) continue;
          const dx = px[q] - px[i], dy = py[q] - py[i], d2 = dx * dx + dy * dy;
          if (d2 >= R0 * R0 || d2 < 1e-12) continue;
          const d = Math.sqrt(d2), push = (R0 - d) * 0.5 / d, ex = dx * push, ey = dy * push;
          if (kind[i] !== kind[q]) { // rain landing in a pool
            const r = kind[i] === 0 ? i : q, sp = Math.hypot(vx[r], vy[r]);
            if (sp > 0.4) { kind[r] = 1; sound(3, px[r], py[r], Math.pow(clamp(sp / 1.7, 0, 1), 0.7) * 0.9); }
          }
          if (!isSolid(px[i] - ex, py[i] - ey)) { px[i] -= ex; py[i] -= ey; }
          if (!isSolid(px[q] + ex, py[q] + ey)) { px[q] += ex; py[q] += ey; }
          // a little viscosity: neighbours share their motion
          const mx = (vx[i] - vx[q]) * 0.04, my = (vy[i] - vy[q]) * 0.04;
          vx[i] -= mx; vy[i] -= my; vx[q] += mx; vy[q] += my;
        }
      }
    }
    // velocity from where the pushing left them (only the push part; the rest was set above)
    for (let i = 0; i < np; i++) {
      const ex = px[i] - (ox[i] + vx[i] * dt), ey = py[i] - (oy[i] + vy[i] * dt);
      vx[i] += ex / dt * 0.5; vy[i] += ey / dt * 0.5;
      vx[i] *= 0.999; vy[i] *= 0.999;
    }
  }

  // ---------- rain, storms, lightning ----------
  let rainAcc = 0, storm = 0, charge = 0, nextBolt = 20 + Math.random() * 30, flash = 0, bolt = null, cloudPulse = 0;
  const CLOUD = 0.17; // cloud radius, world units (it hangs in the middle, and doesn't turn)
  function rainDrop(spread = 1) {
    const sx = (Math.random() * 2 - 1) * CLOUD * 0.85 * spread, sy = CLOUD * 0.35 + Math.random() * 0.04;
    const [x, y] = toWorld(sx, sy), [ux, uy] = toWorld((Math.random() - 0.5) * 0.06, 0.25 + Math.random() * 0.1);
    add(x, y, ux, uy, 0);
  }
  function lightning() {
    if (!terrain) return;
    // a jagged path from the cloud down to whatever it strikes
    const a = Math.PI / 2 + (Math.random() - 0.5) * 1.6;
    let sx = Math.cos(a) * CLOUD * 0.6, sy = Math.sin(a) * CLOUD * 0.6, ex = sx, ey = sy;
    for (let r = CLOUD * 0.6; r < 1; r += 0.005) { ex = Math.cos(a) * r; ey = Math.sin(a) * r; const [wx, wy] = toWorld(ex, ey); if (isSolid(wx, wy)) break; }
    const pts = [[sx, sy], [ex, ey]];
    for (let lvl = 0, amp = 0.09; lvl < 6; lvl++, amp *= 0.55) {
      for (let k = pts.length - 1; k > 0; k--) {
        const [x0, y0] = pts[k - 1], [x1, y1] = pts[k], dx = x1 - x0, dy = y1 - y0, o = (Math.random() * 2 - 1) * amp;
        pts.splice(k, 0, [(x0 + x1) / 2 - dy * o * 2.5, (y0 + y1) / 2 + dx * o * 2.5]);
      }
    }
    // a branch or two
    const forks = [];
    for (let f = 0; f < 2; f++) {
      const s = pts[Math.floor(pts.length * (0.25 + Math.random() * 0.4))], b = [[...s]]; let [x, y] = s;
      const dir = a + (Math.random() < 0.5 ? -1 : 1) * (0.4 + Math.random() * 0.5);
      for (let k = 0; k < 10; k++) { x += Math.cos(dir + (Math.random() - 0.5) * 1.2) * 0.025; y += Math.sin(dir + (Math.random() - 0.5) * 1.2) * 0.025; b.push([x, y]); }
      forks.push(b);
    }
    bolt = { pts, forks, t: 0 }; flash = 1; cloudPulse = 1; storm = Math.min(3, storm + 0.8);
    const [wx, wy] = toWorld(ex, ey);
    // splash: the water near the strike jumps
    for (let i = 0; i < np; i++) { const dx = px[i] - wx, dy = py[i] - wy, d = Math.hypot(dx, dy); if (d < 0.28 && d > 1e-4) { const k = (0.28 - d) / 0.28 * 1.4; vx[i] += dx / d * k - wy * 0.1; vy[i] += dy / d * k + wx * 0.1; } }
    if (!node || !playing) return;
    const p = (i, k, vel, pan = 0) => node.port.postMessage({ type: 'n', k, f: notes[clamp(i, 0, notes.length - 1)], vel, pan });
    p(degMap[regionOf(wx, wy)] + 2 * len, 2, 0.9, clamp(ex, -0.9, 0.9));
    for (const [d, pan] of [[0, -0.5], [Math.min(2, len - 1), 0.5], [len, 0]]) p(d, 4, 0.55, pan); // a slow chord, swelling under it
    setTimeout(() => node && playing && node.port.postMessage({ type: 'n', k: 5, f: 60, vel: 0.7 + Math.random() * 0.3, pan: 0 }), 250 + Math.random() * 900);
  }
  addEventListener('keydown', (e) => {
    if (e.target.tagName === 'SELECT' || e.target.tagName === 'INPUT' || e.ctrlKey || e.metaKey) return;
    if (e.key === 'l' || e.key === 'L') lightning();
    else if (e.key === 'r' || e.key === 'R') hitCloud(null);
  });
  function hitCloud(p, e) {
    storm = Math.min(3, storm + 0.7); cloudPulse = Math.max(cloudPulse, 0.5);
    for (let k = 0; k < 4; k++) rainDrop(1.1);
    // hard: a firm thumb (big contact), a hard pen press; or three quick taps build the charge
    const hard = (p?.size && p.size > 36) || (e?.pointerType === 'pen' && e.pressure > 0.8);
    charge += 0.42;
    if (hard || charge >= 1) { charge = 0; lightning(); }
  }

  // ---------- touch: the cloud, or turn the world ----------
  const cv = $('#stage'), g = cv.getContext('2d');
  let W = 0, H = 0, DPR = 1, CX = 0, CY = 0, RP = 0;
  function layout() {
    DPR = Math.min(2, devicePixelRatio || 1); W = innerWidth; H = innerHeight;
    cv.width = Math.round(W * DPR); cv.height = Math.round(H * DPR); g.setTransform(DPR, 0, 0, DPR, 0, 0);
    const top = 64, bottom = 74;
    RP = Math.max(60, Math.min(W - 24, H - top - bottom - 16) / 2); CX = W / 2; CY = top + (H - top - bottom) / 2;
    paintTerrain();
  }
  addEventListener('resize', layout); layout();
  build();
  new Gestures(cv, {
    onDown(p, e) {
      const dx = (p.x - CX) / RP, dy = (p.y - CY) / RP;
      if (Math.hypot(dx, dy) < CLOUD * 1.35) { hitCloud(p, e); return; }
      if (grab) return;
      grab = { id: p.id, a: Math.atan2(p.y - CY, p.x - CX), t: performance.now(), w: 0 };
      omegaFree = 0;
    },
    onMove(p) {
      if (!grab || grab.id !== p.id) return;
      const a = Math.atan2(p.y - CY, p.x - CX); let d = a - grab.a; d -= Math.round(d / TAU) * TAU;
      const now = performance.now(), dt = Math.max(1, now - grab.t) / 1000;
      // the nearer the middle, the less a finger's sideways move counts (so it can't whip round)
      const r = Math.hypot(p.x - CX, p.y - CY) / RP; d *= clamp(r * 1.4, 0.3, 1);
      grab.pending = (grab.pending || 0) + d;
      grab.w += (clamp(d / dt, -4, 4) - grab.w) * 0.4; grab.a = a; grab.t = now;
    },
    onUp(p) { if (!grab || grab.id !== p.id) return; omegaFree = performance.now() - grab.t < 120 ? grab.w : 0; grab = null; },
  });

  // ---------- audio ----------
  async function begin() {
    try {
      chain = await audioChain(fxPad);
      await chain.addWorklet(new URL('./world.worklet.js', import.meta.url).href);
      node = new AudioWorkletNode(chain.ctx, 'world', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2] });
      gate = new GainNode(chain.ctx); node.connect(gate).connect(chain.input);
      tune(); apply();
      if (session) {
        session.on('key', (k) => { if (k.key === S.key && k.scale === S.scale) return; S.key = k.key; if (SCALES[k.scale]) S.scale = k.scale; S.save(); $('#key').value = S.key; $('#scale').value = S.scale; tune(); });
        // paused or stopped: the cloud holds its rain, the world stops turning, and it fades out
        followTransport((on) => { playing = on; gate.gain.setTargetAtTime(on ? 1 : 0, chain.ctx.currentTime, on ? 0.3 : 0.5); });
      }
      $('#mute').disabled = false; $('#intro').remove();
    } catch (err) { console.error(err); $('#err').textContent = 'Audio could not start: ' + (err?.message || err); }
  }
  $('#begin').addEventListener('click', begin);

  // ---------- run ----------
  let last = performance.now(), flowSent = 0, flowLevel = 0;
  const ripples = [];
  function frame(now) {
    const dt = Math.min(0.05, (now - last) / 1000); last = now;
    // turning: by hand, or slowly on its own (and the spin you gave it, dying away)
    let w;
    if (grab) { w = (grab.pending || 0) / Math.max(dt, 1e-3); grab.pending = 0; if (performance.now() - grab.t > 120) grab.w *= 0.8; }
    else { omegaFree *= Math.exp(-dt / 2.5); w = (playing && node ? S.turn * 2 * TAU / 60 : 0) + omegaFree; }
    w = clamp(w, -4, 4);
    theta += w * dt; // the world follows the finger exactly; the water feels a smoothed version of it
    const ws = omega + (w - omega) * Math.min(1, dt * 8);
    alpha = clamp((ws - omega) / Math.max(dt, 1e-3), -12, 12); omega = ws;
    // rain, and storms that come and go
    storm *= Math.exp(-dt / 7); charge *= Math.exp(-dt / 1.2); cloudPulse *= Math.exp(-dt / 0.6);
    if (node && playing) {
      rainAcc += dt * ((S.rainOn ? S.rain : 0) + storm * 7);
      while (rainAcc >= 1) { rainAcc -= 1; rainDrop(); }
      if ((nextBolt -= dt * S.storms) <= 0) { nextBolt = 15 + Math.random() * 45; if (S.storms > 0.02) lightning(); }
    }
    // physics, in small steps (nothing falls through a thin branch)
    const sub = 3; for (let s = 0; s < sub; s++) step(dt / sub);
    // too much water: the oldest slowly evaporates
    let water = 0, sp = 0;
    for (let i = 0; i < np; i++) if (kind[i] === 1) { water++; sp += Math.hypot(vx[i], vy[i]); }
    let over = water - S.water;
    if (over > 0) { const order = []; for (let i = 0; i < np; i++) if (kind[i] === 1 && fade[i] === 0) order.push(i); order.sort((a, b) => born[a] - born[b]); for (let k = 0; k < Math.min(over, order.length); k++) fade[order[k]] = 1e-6; }
    for (let i = np - 1; i >= 0; i--) { if (fade[i] > 0) { fade[i] += dt / 2; if (fade[i] >= 1) remove(i); } else if (Math.hypot(px[i], py[i]) > 1.2) remove(i); }
    // the moving-water bed
    const mean = water ? sp / water : 0;
    flowLevel = clamp((mean - 0.03) * 3.2, 0, 1) * clamp(water / 120, 0.2, 1);
    if (node && now - flowSent > 50) { flowSent = now; node.port.postMessage({ type: 'flow', v: playing ? flowLevel : 0 }); }
    draw(dt);
    requestAnimationFrame(frame);
  }

  // ---------- draw ----------
  function draw(dt) {
    g.fillStyle = '#0c1412'; g.fillRect(0, 0, W, H);
    const sky = g.createRadialGradient(CX, CY - RP * 0.4, RP * 0.1, CX, CY, RP);
    sky.addColorStop(0, `rgba(${40 + flash * 160},${58 + flash * 150},${66 + flash * 150},1)`); sky.addColorStop(1, `rgba(${16 + flash * 60},${26 + flash * 60},${28 + flash * 60},1)`);
    g.beginPath(); g.arc(CX, CY, RP, 0, TAU); g.fillStyle = sky; g.fill();
    g.save(); g.beginPath(); g.arc(CX, CY, RP, 0, TAU); g.clip();
    g.translate(CX, CY); g.rotate(theta);
    if (terrain) g.drawImage(terrain, -RP, -RP, RP * 2, RP * 2);
    // where things were struck: rings that fade (they turn with the world)
    for (let k = ripples.length - 1; k >= 0; k--) {
      const r = ripples[k]; r.t += dt; if (r.t > 1.1) { ripples.splice(k, 1); continue; }
      const u = r.t / 1.1, col = ['233,226,206', '180,236,196', '206,196,255', '150,214,240', '255,255,255'][r.k] || '255,255,255';
      g.beginPath(); g.arc(r.x * RP, r.y * RP, (0.008 + u * 0.05 * (0.5 + r.v)) * RP, 0, TAU);
      g.strokeStyle = `rgba(${col},${(1 - u) * (0.25 + 0.6 * r.v)})`; g.lineWidth = 1.2; g.stroke();
    }
    // water: a body, and a soft edge around it
    const wr = 0.017 * RP;
    g.beginPath(); for (let i = 0; i < np; i++) if (kind[i] === 1) { const a = 1 - fade[i]; const rr = wr * 1.7 * (0.4 + 0.6 * a); g.moveTo(px[i] * RP + rr, py[i] * RP); g.arc(px[i] * RP, py[i] * RP, rr, 0, TAU); }
    g.fillStyle = 'rgba(110,190,220,0.16)'; g.fill();
    g.beginPath(); for (let i = 0; i < np; i++) if (kind[i] === 1) { const a = 1 - fade[i]; const rr = wr * (0.3 + 0.7 * a); g.moveTo(px[i] * RP + rr, py[i] * RP); g.arc(px[i] * RP, py[i] * RP, rr, 0, TAU); }
    g.fillStyle = 'rgba(126,200,228,0.78)'; g.fill();
    // rain: short streaks along their fall
    g.beginPath();
    for (let i = 0; i < np; i++) if (kind[i] === 0) { const x = px[i] * RP, y = py[i] * RP; g.moveTo(x, y); g.lineTo(x - vx[i] * RP * 0.03, y - vy[i] * RP * 0.03); }
    g.strokeStyle = 'rgba(200,232,245,0.75)'; g.lineWidth = 1.3; g.lineCap = 'round'; g.stroke();
    g.restore();
    // lightning (in the screen's frame: it falls straight from the cloud)
    if (bolt) {
      bolt.t += dt; const life = 0.45, a = Math.max(0, 1 - bolt.t / life) * (0.6 + 0.4 * Math.random());
      if (bolt.t > life) bolt = null;
      else {
        const line = (pts, w, al) => { g.beginPath(); pts.forEach(([x, y], k) => (k ? g.lineTo : g.moveTo).call(g, CX + x * RP, CY + y * RP)); g.lineWidth = w; g.strokeStyle = `rgba(236,240,255,${al})`; g.stroke(); };
        g.lineJoin = 'round'; line(bolt.pts, 7, a * 0.18); line(bolt.pts, 2, a); for (const f of bolt.forks) line(f, 1.2, a * 0.7);
      }
    }
    flash *= Math.exp(-dt / 0.18);
    drawCloud(performance.now() / 1000);
    // the glass
    g.beginPath(); g.arc(CX, CY, RP, 0, TAU); g.strokeStyle = 'rgba(220,240,232,0.28)'; g.lineWidth = 2; g.stroke();
    g.beginPath(); g.arc(CX, CY, RP - 6, Math.PI * 1.08, Math.PI * 1.42); g.strokeStyle = 'rgba(240,255,250,0.22)'; g.lineWidth = 3; g.lineCap = 'round'; g.stroke();
    drawMeter(g, chain?.master, 14, 62, '#e6f0ea', '#7fd6b0');
    fxPad.draw();
  }
  const puffs = Array.from({ length: 9 }, (_, i) => ({ x: (i / 8 - 0.5) * 1.5, y: (Math.random() - 0.5) * 0.5 - Math.abs(i / 8 - 0.5) * -0.3, r: 0.42 + Math.random() * 0.3 - Math.abs(i / 8 - 0.5) * 0.4, ph: Math.random() * TAU, sp: 0.2 + Math.random() * 0.3 }));
  function drawCloud(t) {
    const r0 = CLOUD * RP * (1 + 0.08 * cloudPulse), dark = clamp(storm / 2.5, 0, 1);
    for (const p of puffs) {
      const x = CX + (p.x + 0.06 * Math.sin(t * p.sp + p.ph)) * r0, y = CY + (p.y + 0.05 * Math.cos(t * p.sp * 1.3 + p.ph)) * r0, r = p.r * r0 * (1 + 0.05 * Math.sin(t * p.sp * 2 + p.ph));
      const gr = g.createRadialGradient(x, y - r * 0.3, r * 0.1, x, y, r);
      const l = 214 - dark * 90 + flash * 40, c2 = 150 - dark * 80;
      gr.addColorStop(0, `rgba(${l},${l + 4},${l + 10},${0.55 + 0.3 * charge})`); gr.addColorStop(1, `rgba(${c2},${c2 + 6},${c2 + 14},0)`);
      g.beginPath(); g.arc(x, y, r, 0, TAU); g.fillStyle = gr; g.fill();
    }
    if (charge > 0.05) { g.beginPath(); g.arc(CX, CY, r0 * 1.15, 0, TAU); g.strokeStyle = `rgba(214,226,255,${charge * 0.45})`; g.lineWidth = 1.5; g.stroke(); }
  }
  window.__worldDbg = /* for tests */ () => ({ np, rain: [...kind.slice(0, np)].filter((k) => k === 0).length, theta, flowLevel, ripples: ripples.length, solid: solid.reduce((a, b) => a + b, 0) });
  window.__worldDbg.lightning = lightning; window.__worldDbg.spin = (w) => { omegaFree = w; };
  requestAnimationFrame(frame);
  registerOffline('../../sw.js');
}
