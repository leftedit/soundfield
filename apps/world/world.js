import { registerOffline } from '../../packages/core-audio/engine.js';
import { NOTE_NAMES, SCALES, scaleNotes } from '../../packages/core-audio/scales.js';
import { Gestures } from '../../packages/gesture/gesture.js';
import { createFxPad } from '../../packages/core-audio/fxpad.js';
import { iconBtn, linkPanel } from '../../packages/core-audio/icons.js';
import { $, clamp, store, sliders, audioChain, muteButton, drawMeter } from '../../packages/ui/kit.js';
import { session, followTransport } from '../../packages/core-audio/session.js';

// Fractal World: a little round world drawn in green wire. Fractal mountains ring its inside and wiry
// trees grow in from them; a cloud hangs in the middle and rains grains of sand. The grains fall down the
// screen, whichever way the world is turned, and each one that lands plays the next note of an arpeggio.
// Landed sand piles up and slides like sand (a falling-sand grid in the world's own frame, with gravity
// pointing whichever way is down right now); as the world turns, the piles slump and pour over ledges,
// and every grain that drops and lands plays again. Tree trunks let sand through; their leaves catch it.
{
  const TAU = Math.PI * 2;
  const S = store('world.v2', { key: 2, scale: 'Pentatonic major', oct: 3, seed: 7, rainOn: true, voice: 'harp' });
  if (!S.v3) { S.rain = 0.8; S.v3 = 1; S.save(); } // the rain now starts slow
  const SL = [
    { id: 'rain', label: 'Rain', min: 0.2, max: 24, def: 0.8, log: true, fmt: (v) => v.toFixed(v < 1 ? 1 : 0) + '/s' },
    { id: 'turn', label: 'Turn', min: 0, max: 1, def: 0.2, fmt: (v) => (v * 2).toFixed(2) + ' rpm' },
    { id: 'storms', label: 'Storms', min: 0, max: 1, def: 0.2 },
    { id: 'sand', label: 'Sand', min: 400, max: 6000, def: 2600, log: true, fmt: (v) => Math.round(v / 100) * 100 + '' },
    { id: 'ring', label: 'Ring', min: 0, max: 1, def: 0.45 },
    { id: 'bright', label: 'Brightness', min: 0, max: 1, def: 0.4 },
    { id: 'echo', label: 'Echo', min: 0, max: 1, def: 0.35 },
    { id: 'space', label: 'Space', min: 0, max: 1, def: 0.6 },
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
  let chain = null, node = null, gate = null, playing = true, bpm = 90;
  muteButton($('#mute'), () => chain?.master, iconBtn);
  const fxPad = createFxPad({ button: $('#fxBtn'), mount: $('#fx'), storageKey: 'world.fx', colour: [77, 255, 136] });
  const syncRain = () => $('#rainBtn').setAttribute('aria-pressed', String(!!S.rainOn));
  $('#rainBtn').addEventListener('click', () => { S.rainOn = !S.rainOn; S.save(); syncRain(); }); syncRain();
  $('#boltBtn').addEventListener('click', () => lightning());
  const newWorld = () => { S.seed = (Math.random() * 1e9) | 0; S.save(); build(); };
  $('#newWorld').addEventListener('click', newWorld);
  // what the grains sound like
  const VOICES = { synth: 0, harp: 1, wood: 2, felt: 3, breath: 4 };
  if (!(S.voice in VOICES)) S.voice = 'harp';
  $('#voice').value = S.voice;
  $('#voice').addEventListener('change', (e) => { S.voice = e.target.value; S.save(); apply(); });

  // ---------- notes: an arpeggio up and down the chord of whichever part of the world is at the bottom ----------
  let notes = [], len = 5;
  function tune() { const sc = SCALES[S.scale]; len = (sc.semis || sc.ratios).length; notes = scaleNotes(S.key, S.oct - 1, S.scale, len * 5 + 1).map((n) => n.freq); }
  tune();
  function apply() { if (!node) return; node.port.postMessage({ type: 'p', p: { level: S.volume, bright: S.bright, decay: S.ring, echo: S.echo, delayT: 0.75 * 60 / bpm, voice: VOICES[S.voice] } }); chain.setSpace(S.space); }

  // ---------- the world ----------
  const rng = (seed) => () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const G = 200, CELL = 2 / G; // the grid, over [-1, 1]²: one cell is one grain
  const solid = new Uint8Array(G * G), sand = new Uint8Array(G * G);
  let shapes = null, degMap = [], terrain = null, grains = 0;
  const NB = 8; // regions round the world, each with its own chord
  const MOUNT = 512;
  // fractal mountains round the rim: periodic midpoint displacement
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
    const at = (a) => { const u = ((a / TAU) % 1 + 1) % 1 * MOUNT, i = Math.floor(u), f = u - i; return h[i] * (1 - f) + h[(i + 1) % MOUNT] * f; };
    const strata = [0.84, 0.68, 0.52, 0.37, 0.22].map((k) => { const w = ridge(rand, 16, 0.05, -0.05, 0.05); return h.map((x, i) => Math.max(0.004, x * k + w[i] * x)); });
    // wiry trees growing inward from the slopes; leaves at the tips
    const trees = [], leaves = [];
    const nt = 3 + Math.floor(rand() * 2);
    for (let t = 0; t < nt; t++) {
      const a = (t + rand() * 0.6) / nt * TAU, r0 = 1 - at(a) + 0.01;
      const grow = (x, y, ang, l, d) => {
        const x2 = x + Math.cos(ang) * l, y2 = y + Math.sin(ang) * l;
        if (Math.hypot(x2, y2) < 0.33) { leaves.push([x, y, 0.016 + rand() * 0.01]); return; }
        trees.push([x, y, x2, y2, d]);
        if (d === 0) { leaves.push([x2, y2, 0.016 + rand() * 0.012]); return; }
        const sp = 0.3 + rand() * 0.35;
        grow(x2, y2, ang - sp * (0.6 + rand() * 0.7), l * (0.68 + rand() * 0.14), d - 1);
        grow(x2, y2, ang + sp * (0.6 + rand() * 0.7), l * (0.68 + rand() * 0.14), d - 1);
      };
      grow(Math.cos(a) * r0, Math.sin(a) * r0, a + Math.PI + (rand() - 0.5) * 0.35, 0.1 + rand() * 0.04, 5);
    }
    let d = Math.floor(rand() * 3); degMap = [];
    for (let i = 0; i < NB; i++) { d = ((d + [2, 3, 4, 5][Math.floor(rand() * 4)]) % len + len) % len; degMap.push(d); }
    shapes = { h, strata, trees, leaves };
    rasterise(); paintTerrain();
    sand.fill(0); mv.fill(0); grains = 0; nf = 0; // an empty world: all the sand comes from the cloud
  }
  const contour = (g, h, fresh = true) => { if (fresh) g.beginPath(); for (let i = 0; i <= MOUNT; i++) { const a = i / MOUNT * TAU, r = 1 - h[i % MOUNT]; i ? g.lineTo(Math.cos(a) * r, Math.sin(a) * r) : g.moveTo(Math.cos(a) * r, Math.sin(a) * r); } g.closePath(); };
  function rasterise() { // what stops sand: the mountains and the leaves (not the trunks and branches)
    const oc = new OffscreenCanvas(G, G), g = oc.getContext('2d');
    g.setTransform(G / 2, 0, 0, G / 2, G / 2, G / 2);
    g.fillStyle = '#fff'; g.beginPath(); g.arc(0, 0, 1.6, 0, TAU); contour(g, shapes.h, false); g.fill('evenodd');
    for (const [x, y, r] of shapes.leaves) { g.beginPath(); g.arc(x, y, r, 0, TAU); g.fill(); }
    const d = g.getImageData(0, 0, G, G).data;
    for (let i = 0; i < G * G; i++) {
      const x = (i % G + 0.5) * CELL - 1, y = (Math.floor(i / G) + 0.5) * CELL - 1;
      solid[i] = Math.hypot(x, y) > 0.985 || d[i * 4 + 3] > 110 ? 1 : 0;
    }
  }

  // ---------- the wireframe, drawn once (it turns as a picture) ----------
  const INK = '77,255,136';
  function paintTerrain() {
    if (!shapes || !RP) return;
    const T = Math.max(64, Math.round(RP * 2 * DPR));
    terrain = new OffscreenCanvas(T, T); const g = terrain.getContext('2d');
    g.setTransform(T / 2, 0, 0, T / 2, T / 2, T / 2);
    const px = 2 / T; // one screen pixel in world units
    g.lineJoin = 'round'; g.lineCap = 'round';
    shapes.strata.forEach((s, i) => { contour(g, s); g.strokeStyle = `rgba(${INK},${0.32 - i * 0.05})`; g.lineWidth = px; g.stroke(); });
    // a few contour lines tie the strata together, like a survey drawing
    g.beginPath();
    for (let k = 0; k < 96; k++) { const i = k * MOUNT / 96, a = i / MOUNT * TAU, r1 = 1 - shapes.h[i], r0 = 0.985; g.moveTo(Math.cos(a) * r1, Math.sin(a) * r1); g.lineTo(Math.cos(a) * r0, Math.sin(a) * r0); }
    g.strokeStyle = `rgba(${INK},0.08)`; g.lineWidth = px; g.stroke();
    contour(g, shapes.h); g.strokeStyle = `rgba(${INK},0.95)`; g.lineWidth = px * 1.6; g.stroke();
    g.beginPath(); for (const [x, y, x2, y2] of shapes.trees) { g.moveTo(x, y); g.lineTo(x2, y2); }
    g.strokeStyle = `rgba(${INK},0.55)`; g.lineWidth = px; g.stroke();
    g.beginPath(); for (const [x, y, r] of shapes.leaves) { for (let k = 0; k <= 6; k++) { const a = k / 6 * TAU + x * 9, X = x + Math.cos(a) * r, Y = y + Math.sin(a) * r; k ? g.lineTo(X, Y) : g.moveTo(X, Y); } }
    g.strokeStyle = `rgba(${INK},0.85)`; g.lineWidth = px; g.stroke();
  }

  // ---------- sand ----------
  const cellAt = (x, y) => { const i = Math.floor((x + 1) / CELL), j = Math.floor((y + 1) / CELL); return i < 0 || j < 0 || i >= G || j >= G ? -1 : j * G + i; };
  const taken = (k) => k < 0 || solid[k] === 1 || sand[k] !== 0;
  // grains in the air: they fall freely until they hit something, then join the grid
  // a grain's trip, from starting to move to being still again, plays once: fRain is 1 rain, 0 a grain that
  // started to fall, 2 one that already played on this trip (it tipped off the edge where it landed)
  const MAXF = 1600, fx = new Float32Array(MAXF), fy = new Float32Array(MAXF), fvx = new Float32Array(MAXF), fvy = new Float32Array(MAXF), fRain = new Uint8Array(MAXF), fShade = new Uint8Array(MAXF);
  let nf = 0, simT = 0;
  // 0: at rest. 1+: sliding (plays when it stops), counting the steps it has been held still.
  // 128+: the same, for a grain that has just landed and already played (it settles quietly).
  const mv = new Uint8Array(G * G);
  function fly(x, y, vx, vy, rain, shade) { if (nf >= MAXF) return; fx[nf] = x; fy[nf] = y; fvx[nf] = vx; fvy[nf] = vy; fRain[nf] = rain; fShade[nf] = shade; nf++; }
  const free = (i, j, di, dj) => { const x = i + di, y = j + dj; return x >= 0 && y >= 0 && x < G && y < G && !solid[y * G + x] && !sand[y * G + x]; };
  const DIRS = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
  // One step of the falling-sand grid. Down is gravity rounded to one of eight directions; a grain moves
  // down if it can, else slides down one of the two diagonals (sometimes it sticks, so piles keep a slope).
  // Scanning from the bottom up means a grain only moves once a step. A grain with open air beneath it
  // leaves the grid and falls freely, so it gathers speed and lands, and plays.
  function sandStep() {
    const [gx, gy] = gravDir(), a = Math.atan2(gy, gx), d = ((Math.round(a / (Math.PI / 4)) % 8) + 8) % 8;
    const [dx, dy] = DIRS[d], A = DIRS[(d + 1) % 8], B = DIRS[(d + 7) % 8];
    const j0 = dy > 0 ? G - 1 : 0, js = dy > 0 ? -1 : 1, i0 = dx > 0 ? G - 1 : 0, is = dx > 0 ? -1 : 1;
    for (let jj = 0; jj < G; jj++) {
      const j = j0 + js * jj;
      for (let ii = 0; ii < G; ii++) {
        const i = i0 + is * ii, k = j * G + i, s = sand[k]; if (!s) continue;
        if (free(i, j, dx, dy)) {
          if (free(i, j, 2 * dx, 2 * dy) && free(i, j, 3 * dx, 3 * dy)) { // open air: let it fall
            fly((i + 0.5) * CELL - 1, (j + 0.5) * CELL - 1, gx * 0.25, gy * 0.25, mv[k] >= 128 ? 2 : 0, s); sand[k] = 0; mv[k] = 0; grains--; continue;
          }
          const t = k + dx + dy * G; sand[t] = s; mv[t] = mv[k] >= 128 ? 128 : 1; sand[k] = 0; mv[k] = 0; continue;
        }
        const first = Math.random() < 0.5 ? A : B, second = first === A ? B : A;
        const c1 = free(i, j, first[0], first[1]), c2 = !c1 && free(i, j, second[0], second[1]);
        if (!c1 && !c2) { // nowhere to go. If it was sliding and stays put a few steps, it has come to rest: it plays, once
          if (mv[k] && (++mv[k] & 127) > 8) { const quiet = mv[k] >= 128; mv[k] = 0; if (!quiet) land((i + 0.5) * CELL - 1, (j + 0.5) * CELL - 1, 0, 2); }
          continue;
        }
        if (Math.random() < 0.12) continue; // a little friction
        const m = c1 ? first : second, t = k + m[0] + m[1] * G;
        sand[t] = s; mv[t] = mv[k] >= 128 ? 128 : 1; sand[k] = 0; mv[k] = 0;
      }
    }
  }
  function settle(x, y, k, s) { // put a landed grain in the nearest free cell
    if (k >= 0 && !taken(k)) { sand[k] = s; mv[k] = 128; grains++; return; }
    const i = Math.floor((x + 1) / CELL), j = Math.floor((y + 1) / CELL);
    for (const [di, dj] of DIRS) { const kk = cellAt((i + di + 0.5) * CELL - 1, (j + dj + 0.5) * CELL - 1); if (!taken(kk)) { sand[kk] = s; mv[kk] = 128; grains++; return; } }
  }

  // ---------- turning ----------
  let theta = 0, omegaFree = 0, grab = null, omega = 0, alpha = 0;
  const gravDir = () => [Math.sin(theta), Math.cos(theta)]; // "down the screen", in the world's frame
  const toWorld = (sx, sy) => [Math.cos(theta) * sx + Math.sin(theta) * sy, -Math.sin(theta) * sx + Math.cos(theta) * sy];
  const toScreen = (x, y) => [Math.cos(theta) * x - Math.sin(theta) * y, Math.sin(theta) * x + Math.cos(theta) * y];

  // ---------- each grain that lands plays the next note ----------
  // Every grain plays once each time it lands or comes to rest: no thinning. kind: 1 rain from the cloud,
  // 0 a grain that fell off a ledge or was thrown, 2 a grain that slid down a slope and stopped.
  const ripples = [], pending = [];
  let landed = 0, frameNotes = 0, density = 0; // grains that have played; notes a second, smoothed
  const arpStep = () => { // in eighth notes: the session's beat, or this page's own clock at its tempo
    const b = session?.linked && session.clock?.running ? session.beatNow() : performance.now() / 1000 * bpm / 60;
    return Math.floor(b * 2);
  };
  function land(x, y, speed, kind) {
    if (!node || !playing) return;
    // the chord: of whichever part of the world is at the bottom of the screen now
    const [bx, by] = toWorld(0, 1), region = Math.floor(((Math.atan2(by, bx) / TAU) % 1 + 1) % 1 * NB), root = degMap[region] ?? 0;
    // The arpeggio moves on with the beat (eighth notes), not with each grain: every grain plays the note
    // of the moment, so a pouring dune is a soft roll on one note that steps through the chord in time.
    const ARP = [0, 2, 4, 7, 9, 11, 9, 7, 4, 2]; // scale steps: up two octaves of the chord, and back
    const st = ARP[arpStep() % ARP.length], idx = root + (st < 7 ? st : st - 7 + len);
    // the busier it is, the softer and darker each grain; slid grains softer still
    const busy = 1 / Math.sqrt(1 + density / 8), tone = 1 / (1 + density / 20) * (kind === 2 ? 0.55 : 1);
    const vel = (kind === 2 ? 0.2 + Math.random() * 0.08 : clamp(Math.pow(speed / 1.6, 0.8), 0.15, 1) * (kind ? 1 : 0.7)) * busy;
    const [sx] = toScreen(x, y);
    landed++; frameNotes++;
    pending.push(notes[clamp(idx, 0, notes.length - 1)], vel, clamp(sx * 0.8, -0.85, 0.85), tone);
    if (kind !== 2 || Math.random() < 0.2) { ripples.push({ x, y, t: 0, v: vel }); if (ripples.length > 40) ripples.shift(); }
  }

  // ---------- grains in the air ----------
  const GRAV = 1.5, VMAX = 1.8;
  function flyStep(dt) {
    const [g0, g1] = gravDir(), gx = g0 * GRAV, gy = g1 * GRAV, w = omega, w2 = w * w, al = alpha;
    for (let n = nf - 1; n >= 0; n--) {
      const x = fx[n], y = fy[n];
      // gravity, and the pull of a turning world (spun fast, it flings the sand out)
      let ux = fvx[n] + (gx + 2 * w * fvy[n] + w2 * x + al * y) * dt, uy = fvy[n] + (gy - 2 * w * fvx[n] + w2 * y - al * x) * dt;
      const sp = Math.hypot(ux, uy); if (sp > VMAX) { ux *= VMAX / sp; uy *= VMAX / sp; }
      const nx = x + ux * dt, ny = y + uy * dt, steps = Math.max(1, Math.ceil(Math.hypot(nx - x, ny - y) / (CELL * 0.5)));
      let hit = false, lx = x, ly = y;
      for (let s = 1; s <= steps; s++) {
        const qx = x + (nx - x) * s / steps, qy = y + (ny - y) * s / steps;
        if (taken(cellAt(qx, qy))) { hit = true; break; }
        lx = qx; ly = qy;
      }
      if (hit) {
        settle(lx, ly, cellAt(lx, ly), fShade[n]);
        if (fRain[n] !== 2) land(lx, ly, Math.hypot(ux, uy), fRain[n]); // 2: it already played on this trip
        nf--; fx[n] = fx[nf]; fy[n] = fy[nf]; fvx[n] = fvx[nf]; fvy[n] = fvy[nf]; fRain[n] = fRain[nf]; fShade[n] = fShade[nf];
      } else { fx[n] = nx; fy[n] = ny; fvx[n] = ux; fvy[n] = uy; }
    }
  }

  // ---------- rain, storms, lightning ----------
  let rainAcc = 0, storm = 0, charge = 0, nextBolt = 25 + Math.random() * 30, flash = 0, bolt = null, cloudPulse = 0;
  const CLOUD = 0.1;
  function rainGrain(spread = 1) {
    const sx = (Math.random() * 2 - 1) * CLOUD * 0.8 * spread, sy = CLOUD * 0.42;
    const [x, y] = toWorld(sx, sy), [ux, uy] = toWorld((Math.random() - 0.5) * 0.05, 0.2 + Math.random() * 0.1);
    fly(x, y, ux, uy, 1, 180 + Math.random() * 75);
  }
  function lightning() {
    if (!terrain) return;
    const a = Math.PI / 2 + (Math.random() - 0.5) * 1.6;
    let sx = Math.cos(a) * CLOUD * 0.6, sy = Math.sin(a) * CLOUD * 0.6, ex = sx, ey = sy;
    for (let r = CLOUD * 0.6; r < 1; r += 0.005) { ex = Math.cos(a) * r; ey = Math.sin(a) * r; const [wx, wy] = toWorld(ex, ey); if (taken(cellAt(wx, wy))) break; }
    const pts = [[sx, sy], [ex, ey]];
    for (let lvl = 0, amp = 0.09; lvl < 6; lvl++, amp *= 0.55) {
      for (let k = pts.length - 1; k > 0; k--) {
        const [x0, y0] = pts[k - 1], [x1, y1] = pts[k], dx = x1 - x0, dy = y1 - y0, o = (Math.random() * 2 - 1) * amp;
        pts.splice(k, 0, [(x0 + x1) / 2 - dy * o * 2.5, (y0 + y1) / 2 + dx * o * 2.5]);
      }
    }
    const forks = [];
    for (let f = 0; f < 2; f++) {
      const s = pts[Math.floor(pts.length * (0.25 + Math.random() * 0.4))], b = [[...s]]; let [x, y] = s;
      const dir = a + (Math.random() < 0.5 ? -1 : 1) * (0.4 + Math.random() * 0.5);
      for (let k = 0; k < 10; k++) { x += Math.cos(dir + (Math.random() - 0.5) * 1.2) * 0.025; y += Math.sin(dir + (Math.random() - 0.5) * 1.2) * 0.025; b.push([x, y]); }
      forks.push(b);
    }
    bolt = { pts, forks, t: 0 }; flash = 1; cloudPulse = 1; storm = Math.min(3, storm + 0.6);
    // the strike throws up the sand around it; it falls back and plays
    const [wx, wy] = toWorld(ex, ey), ci = Math.floor((wx + 1) / CELL), cj = Math.floor((wy + 1) / CELL), R = 14;
    let thrown = 0;
    for (let dj = -R; dj <= R && thrown < 90; dj++) for (let di = -R; di <= R && thrown < 90; di++) {
      const i = ci + di, j = cj + dj, dd = Math.hypot(di, dj); if (i < 0 || j < 0 || i >= G || j >= G || dd > R || !sand[j * G + i] || Math.random() < 0.4) continue;
      const k = j * G + i, x = (i + 0.5) * CELL - 1, y = (j + 0.5) * CELL - 1, [ux, uy] = [-wx, -wy], m = Math.hypot(ux, uy) || 1, sp = (0.5 + Math.random() * 0.7) * (1 - dd / R * 0.5);
      fly(x, y, ux / m * sp + (Math.random() - 0.5) * 0.6, uy / m * sp + (Math.random() - 0.5) * 0.6, 0, sand[k]); sand[k] = 0; mv[k] = 0; grains--; thrown++;
    }
  }
  addEventListener('keydown', (e) => {
    if (e.target.tagName === 'SELECT' || e.target.tagName === 'INPUT' || e.ctrlKey || e.metaKey) return;
    if (e.key === 'l' || e.key === 'L') lightning();
    else if (e.key === 'r' || e.key === 'R') hitCloud(null);
    else if (e.key === 'n' || e.key === 'N') newWorld();
  });
  function hitCloud(p, e) {
    storm = Math.min(3, storm + 0.7); cloudPulse = Math.max(cloudPulse, 0.5);
    for (let k = 0; k < 6; k++) rainGrain(1.1);
    // hard: a firm thumb (a big contact) or a hard pen press; or three quick taps build the charge
    const hard = (p?.size && p.size > 36) || (e?.pointerType === 'pen' && e.pressure > 0.8);
    charge += 0.42;
    if (hard || charge >= 1) { charge = 0; lightning(); }
  }

  // ---------- layout, touch ----------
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
      if (Math.hypot(dx, dy) * RP < Math.max(CLOUD * 1.5 * RP, 40)) { hitCloud(p, e); return; } // a smaller cloud, still easy to hit
      if (grab) return;
      grab = { id: p.id, a: Math.atan2(p.y - CY, p.x - CX), t: performance.now(), w: 0, pending: 0 };
      omegaFree = 0;
    },
    onMove(p) {
      if (!grab || grab.id !== p.id) return;
      const a = Math.atan2(p.y - CY, p.x - CX); let d = a - grab.a; d -= Math.round(d / TAU) * TAU;
      const now = performance.now(), dt = Math.max(1, now - grab.t) / 1000;
      d *= clamp(Math.hypot(p.x - CX, p.y - CY) / RP * 1.4, 0.3, 1); // near the middle a sideways move counts for less
      grab.pending += d; grab.w += (clamp(d / dt, -4, 4) - grab.w) * 0.4; grab.a = a; grab.t = now;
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
        session.on('clock', (c) => { if (c?.bpm && c.bpm !== bpm) { bpm = c.bpm; apply(); } }); // the echo on the session's beat
        // paused or stopped: the cloud holds its rain, the world stops turning, and it fades out
        followTransport((on) => { playing = on; gate.gain.setTargetAtTime(on ? 1 : 0, chain.ctx.currentTime, on ? 0.2 : 0.5); });
      }
      $('#mute').disabled = false; $('#intro').remove();
    } catch (err) { console.error(err); $('#err').textContent = 'Audio could not start: ' + (err?.message || err); }
  }
  $('#begin').addEventListener('click', begin);

  // ---------- run ----------
  let last = performance.now();
  function frame(now) {
    const dt = Math.min(0.05, (now - last) / 1000); last = now; simT += dt;
    let w;
    if (grab) { w = grab.pending / Math.max(dt, 1e-3); grab.pending = 0; if (performance.now() - grab.t > 120) grab.w *= 0.8; }
    else { omegaFree *= Math.exp(-dt / 2.5); w = (playing && node ? S.turn * 2 * TAU / 60 : 0) + omegaFree; }
    w = clamp(w, -4, 4);
    theta += w * dt; // the world follows the finger exactly; the sand feels a smoothed version of it
    const ws = omega + (w - omega) * Math.min(1, dt * 8);
    alpha = clamp((ws - omega) / Math.max(dt, 1e-3), -12, 12); omega = ws;
    storm *= Math.exp(-dt / 7); charge *= Math.exp(-dt / 1.2); cloudPulse *= Math.exp(-dt / 0.6);
    if (node && playing) {
      rainAcc += dt * ((S.rainOn ? S.rain : 0) + storm * 10);
      while (rainAcc >= 1) { rainAcc -= 1; rainGrain(); }
      if ((nextBolt -= dt * S.storms) <= 0) { nextBolt = 15 + Math.random() * 45; if (S.storms > 0.02) lightning(); }
    }
    flyStep(dt / 2); flyStep(dt / 2);
    sandStep(); sandStep();
    // too much sand: grains buried deep in the piles quietly go (so the surface never jumps)
    let over = grains - S.sand;
    for (let tries = 0; over > 0 && tries < 3000; tries++) {
      const k = (Math.random() * G * G) | 0; if (!sand[k]) continue;
      if (tries > 2500 || (taken(k - 1) && taken(k + 1) && taken(k - G) && taken(k + G))) { sand[k] = 0; mv[k] = 0; grains--; over--; }
    }
    density += (frameNotes / Math.max(dt, 1e-3) - density) * Math.min(1, dt * 3); frameNotes = 0;
    if (pending.length) { node?.port.postMessage({ type: 'ns', l: pending.slice(), span: dt }); pending.length = 0; }
    draw(dt);
    requestAnimationFrame(frame);
  }

  // ---------- draw ----------
  const sandCv = new OffscreenCanvas(G, G), sctx = sandCv.getContext('2d'), sImg = sctx.createImageData(G, G), sPix = new Uint32Array(sImg.data.buffer);
  const LUT = new Uint32Array(256);
  for (let i = 0; i < 256; i++) { const l = i / 255; LUT[i] = (255 << 24) | (Math.round(90 + 40 * l) << 16) | (Math.round(150 + 105 * l) << 8) | Math.round(70 + 40 * l); } // ABGR
  function draw(dt) {
    g.fillStyle = '#020604'; g.fillRect(0, 0, W, H);
    if (flash > 0.02) { g.beginPath(); g.arc(CX, CY, RP, 0, TAU); g.fillStyle = `rgba(${INK},${flash * 0.12})`; g.fill(); }
    // the grains: one pixel of the grid each
    for (let k = 0; k < G * G; k++) sPix[k] = sand[k] ? LUT[sand[k]] : 0;
    for (let n = 0; n < nf; n++) { const k = cellAt(fx[n], fy[n]); if (k >= 0) sPix[k] = 0xffa8ffa0; }
    sctx.putImageData(sImg, 0, 0);
    g.save(); g.translate(CX, CY); g.rotate(theta);
    if (terrain) g.drawImage(terrain, -RP, -RP, RP * 2, RP * 2);
    g.imageSmoothingEnabled = false; g.drawImage(sandCv, -RP, -RP, RP * 2, RP * 2); g.imageSmoothingEnabled = true;
    for (let k = ripples.length - 1; k >= 0; k--) {
      const r = ripples[k]; r.t += dt; if (r.t > 0.7) { ripples.splice(k, 1); continue; }
      const u = r.t / 0.7; g.beginPath(); g.arc(r.x * RP, r.y * RP, (0.006 + u * 0.035) * RP, 0, TAU);
      g.strokeStyle = `rgba(${INK},${(1 - u) * 0.6 * r.v})`; g.lineWidth = 1; g.stroke();
    }
    g.restore();
    if (bolt) {
      bolt.t += dt; const life = 0.45, a = Math.max(0, 1 - bolt.t / life) * (0.6 + 0.4 * Math.random());
      if (bolt.t > life) bolt = null;
      else {
        const line = (pts, w, al) => { g.beginPath(); pts.forEach(([x, y], k) => (k ? g.lineTo : g.moveTo).call(g, CX + x * RP, CY + y * RP)); g.lineWidth = w; g.strokeStyle = `rgba(${INK},${al})`; g.stroke(); };
        g.lineJoin = 'round'; line(bolt.pts, 5, a * 0.15); line(bolt.pts, 1.3, a); for (const f of bolt.forks) line(f, 1, a * 0.6);
      }
    }
    flash *= Math.exp(-dt / 0.18);
    drawCloud(performance.now() / 1000);
    g.beginPath(); g.arc(CX, CY, RP, 0, TAU); g.strokeStyle = `rgba(${INK},0.6)`; g.lineWidth = 1.2; g.stroke();
    g.beginPath(); g.arc(CX, CY, RP + 5, 0, TAU); g.strokeStyle = `rgba(${INK},0.14)`; g.lineWidth = 1; g.stroke();
    drawMeter(g, chain?.master, 14, 62, '#b8ffcc', '#4dff88');
    fxPad.draw();
  }
  // the cloud: overlapping puffs, drawn as one outline (stroke them all, then blank their insides)
  const puffs = Array.from({ length: 9 }, (_, i) => ({ x: (i / 8 - 0.5) * 1.5, y: (Math.random() - 0.5) * 0.45, r: 0.42 + Math.random() * 0.3 - Math.abs(i / 8 - 0.5) * 0.4, ph: Math.random() * TAU, sp: 0.2 + Math.random() * 0.3 }));
  function drawCloud(t) {
    const r0 = CLOUD * RP * (1 + 0.08 * cloudPulse), al = clamp(0.55 + storm * 0.15 + flash * 0.4 + charge * 0.3, 0, 1);
    const P = puffs.map((p) => [CX + (p.x + 0.06 * Math.sin(t * p.sp + p.ph)) * r0, CY + (p.y + 0.05 * Math.cos(t * p.sp * 1.3 + p.ph)) * r0, p.r * r0 * (1 + 0.05 * Math.sin(t * p.sp * 2 + p.ph))]);
    g.beginPath(); for (const [x, y, r] of P) { g.moveTo(x + r, y); g.arc(x, y, r, 0, TAU); }
    g.strokeStyle = `rgba(${INK},${al})`; g.lineWidth = 2.4; g.stroke();
    g.fillStyle = '#020604'; g.fill();
    // a few inner lines, like the cloud's own contours
    g.beginPath(); for (const [x, y, r] of P) { g.moveTo(x + r * 0.55, y + r * 0.1); g.arc(x, y + r * 0.1, r * 0.55, 0, Math.PI, true); }
    g.strokeStyle = `rgba(${INK},${al * 0.25})`; g.lineWidth = 1; g.stroke();
    if (charge > 0.05) { g.beginPath(); g.arc(CX, CY, r0 * 1.2, 0, TAU); g.strokeStyle = `rgba(${INK},${charge * 0.5})`; g.setLineDash([3, 4]); g.stroke(); g.setLineDash([]); }
  }
  window.__worldDbg = /* for tests */ () => ({ grains, flying: nf, landed, theta, ripples: ripples.length });
  window.__worldDbg.lightning = lightning; window.__worldDbg.spin = (w) => { omegaFree = w; };
  requestAnimationFrame(frame);
  registerOffline('../../sw.js');
}
