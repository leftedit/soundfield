// Run: node tests/fx-bench.mjs   (checks every FX pad effect for clicks, level and stability)
// FX bench: runs the worklet directly in Node.
const file = process.argv[2] || '/home/user/soundfield/packages/core-audio/fxpad.worklet.js';
globalThis.sampleRate = 48000; let C;
globalThis.AudioWorkletProcessor = class { constructor() { this.port = { postMessage() {} }; } };
globalThis.registerProcessor = (n, c) => { C = c; };
await import(file + '?' + Date.now());
const PROGS = ['lpf', 'hpf', 'delay', 'loop', 'pitch', 'flanger', 'crush', 'ring'];
const sr = 48000, B = 128;
const sine = (n) => 0.5 * Math.sin(n * 2 * Math.PI * 223.7 / sr);
let seed = 1; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
let pk = [0, 0, 0, 0, 0, 0, 0]; const pink = () => { const w = rnd(); pk[0] = 0.99886 * pk[0] + w * 0.0555179; pk[1] = 0.99332 * pk[1] + w * 0.0750759; pk[2] = 0.969 * pk[2] + w * 0.153852; pk[3] = 0.8665 * pk[3] + w * 0.3104856; pk[4] = 0.55 * pk[4] + w * 0.5329522; pk[5] = -0.7616 * pk[5] - w * 0.016898; const o = pk[0] + pk[1] + pk[2] + pk[3] + pk[4] + pk[5] + pk[6] + w * 0.5362; pk[6] = w * 0.115926; return o * 0.11; };

function run(prog, blocks, plan, src = sine, opts = {}) {
  const f = new C(); f.onMsg({ prog, x: 0.5, y: 0.5, beat: opts.beat || 0 });
  const iL = new Float32Array(B), oL = new Float32Array(B), oR = new Float32Array(B);
  let n = 0, prev = null, maxStep = 0, bad = false, peak = 0, sIn = 0, sOut = 0, t0 = 0, tSum = 0;
  for (let b = 0; b < blocks; b++) {
    plan(f, b);
    for (let i = 0; i < B; i++, n++) iL[i] = src(n);
    t0 = process.hrtime.bigint(); f.process([[iL, iL]], [[oL, oR]]); tSum += Number(process.hrtime.bigint() - t0);
    for (let i = 0; i < B; i++) {
      const v = oL[i]; if (!Number.isFinite(v)) bad = true;
      if (prev !== null && b > (opts.skip ?? 40)) maxStep = Math.max(maxStep, Math.abs(v - prev));
      prev = v; peak = Math.max(peak, Math.abs(v));
      if (b > (opts.lvlFrom ?? 200)) { sIn += iL[i] ** 2; sOut += v * v; }
    }
  }
  return { maxStep, bad, peak, gainDb: 10 * Math.log10(sOut / sIn), usPerBlock: tSum / blocks / 1000 };
}
const ref = 0.5 * 2 * Math.PI * 223.7 / sr; // steepest step of the clean input
const fmt = (r) => r.bad ? 'NaN!' : (r.maxStep / ref).toFixed(1) + '×';
console.log('Clicks: biggest sample step as a multiple of the clean input\'s steepest step (≈1–3× smooth; >10× is a click)');
console.log('prog'.padEnd(8), 'on/off'.padEnd(8), 'sweepX'.padEnd(8), 'sweepY'.padEnd(8), 'jumpX'.padEnd(8), 'switch'.padEnd(8), 'syncX'.padEnd(8));
for (const prog of PROGS) {
  const onoff = run(prog, 1500, (f, b) => { if (b % 100 === 50) f.onMsg({ touch: (b / 100 | 0) % 2 === 0 }); });
  const sx = run(prog, 1500, (f, b) => { if (b === 45) f.onMsg({ touch: true }); f.onMsg({ x: 0.5 + 0.48 * Math.sin(b / 50) }); });
  const sy = run(prog, 1500, (f, b) => { if (b === 45) f.onMsg({ touch: true }); f.onMsg({ y: 0.5 + 0.48 * Math.sin(b / 50) }); });
  const jx = run(prog, 1500, (f, b) => { if (b === 45) f.onMsg({ touch: true }); if (b % 120 === 0) f.onMsg({ x: (b / 120) % 2 ? 0.9 : 0.1, y: (b / 120) % 2 ? 0.2 : 0.8 }); });
  const sw = run(prog, 1500, (f, b) => { if (b === 45) f.onMsg({ hold: true }); if (b > 100 && b % 150 === 0) f.onMsg({ prog: (b / 150) % 2 ? prog : (prog === 'lpf' ? 'hpf' : 'lpf') }); });
  const syn = run(prog, 1500, (f, b) => { if (b === 45) f.onMsg({ touch: true }); f.onMsg({ x: (b / 400) % 1 }); }, sine, { beat: 0.5 });
  console.log(prog.padEnd(8), fmt(onoff).padEnd(8), fmt(sx).padEnd(8), fmt(sy).padEnd(8), fmt(jx).padEnd(8), fmt(sw).padEnd(8), fmt(syn).padEnd(8));
}
console.log('\nLevel vs dry (pink noise, engaged), dB at pad corners/centre; peak; stability after 12 s at the most extreme corner');
for (const prog of PROGS) {
  const pts = [[0, 0], [1, 0], [0.5, 0.5], [0, 1], [1, 1]];
  const lv = pts.map(([x, y]) => run(prog, 900, (f, b) => { if (b === 300) f.onMsg({ x, y, touch: true }); }, pink, { lvlFrom: 340 }).gainDb);
  let worst = { peak: 0 };
  for (const [x, y] of pts) { const r = run(prog, 4500, (f, b) => { if (b === 1) f.onMsg({ x, y, touch: true }); }, pink); if (r.bad || r.peak > worst.peak) worst = { ...r, x, y }; }
  const cpu = run(prog, 2000, (f, b) => { if (b === 1) f.onMsg({ touch: true }); }, pink).usPerBlock;
  console.log(prog.padEnd(8), pts.map((p, i) => `${p.join(',')}:${lv[i] >= 0 ? '+' : ''}${lv[i].toFixed(1)}`).join('  ').padEnd(78), `peak ${worst.bad ? 'NaN' : worst.peak.toFixed(2)}@${worst.x},${worst.y}`, ` ${cpu.toFixed(1)}µs/block`);
}

// Verb: a 300 ms strike then release. Measure how long the sound keeps ringing (RMS per 250 ms after
// release), the worst click, and whether the reverb stays stable when held at the most extreme corner.
console.log('\nVerb tail after a 300 ms strike (dB below input, per 250 ms after release); click; peak over 20 s held at 1,1');
const burst = (n) => (n < sr * 2.5 ? pink() : 0); // input stops 2.5 s in, so the tail is the reverb alone
for (const prog of PROGS) {
  const f = new C(); f.onMsg({ prog, x: 0.7, y: 0.6, verb: true });
  const iL = new Float32Array(B), oL = new Float32Array(B), oR = new Float32Array(B);
  const rel = Math.round(sr * 2.2 / B), on = rel - Math.round(sr * 0.3 / B);
  const bins = new Array(12).fill(0); let prev = null, maxStep = 0, bad = false, n = 0;
  for (let b = 0; b < rel + Math.round(sr * 3 / B); b++) {
    if (b === on) f.onMsg({ touch: true }); if (b === rel) f.onMsg({ touch: false });
    for (let i = 0; i < B; i++, n++) iL[i] = burst(n);
    f.process([[iL, iL]], [[oL, oR]]);
    for (let i = 0; i < B; i++) {
      const v = oL[i]; if (!Number.isFinite(v)) bad = true;
      if (prev !== null && b > 40) maxStep = Math.max(maxStep, Math.abs(v - prev)); prev = v;
      const k = Math.floor((n - sr * 2.5) / (sr * 0.25)); if (k >= 0 && k < 12) bins[k] += v * v;
    }
  }
  const db = bins.map((e) => (10 * Math.log10(e / (sr * 0.25) / 0.0121 + 1e-12)).toFixed(0));
  const g = new C(); g.onMsg({ prog, x: 1, y: 1, verb: true, touch: true }); let peak = 0;
  for (let b = 0; b < sr * 20 / B; b++) { for (let i = 0; i < B; i++) iL[i] = pink(); g.process([[iL, iL]], [[oL, oR]]); for (let i = 0; i < B; i++) { if (!Number.isFinite(oL[i])) bad = true; peak = Math.max(peak, Math.abs(oL[i])); } }
  console.log(prog.padEnd(8), db.join(' ').padEnd(52), bad ? 'NaN!' : `step ${maxStep.toFixed(3)}  peak ${peak.toFixed(2)}`);
}
