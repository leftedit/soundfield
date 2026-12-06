// Run: node tests/drift-sounds.mjs   (renders every Drift sound: loudness, peak, tail, CPU, stability)
globalThis.sampleRate = 48000; let C;
globalThis.AudioWorkletProcessor = class { constructor() { this.port = { postMessage() {} }; } };
globalThis.registerProcessor = (n, c) => { C = c; };
await import('../apps/drift/drift.worklet.js?' + Date.now());
const { SOUNDS } = await import('../apps/drift/sounds.js');
const sr = 48000, B = 128, hz = (m) => 440 * 2 ** ((m - 69) / 12);
const only = process.argv[2];
const res = {};
for (const S of SOUNDS) {
  if (only && S.id !== only) continue;
  const ph = S.phys;
  const f = new C({ processorOptions: { report: false, params: { tension: ph.tension, hold: ph.hold, damp: 4 * 0.02 ** ph.sustain, wind: ph.wind, level: 0.6, attack: ph.attack, release: ph.release } } });
  f.onMsg({ type: 'sound', sound: S.sound }); Object.assign(f.snd, f.sndT);
  [50, 57, 62].forEach((m, i) => f.onMsg({ type: 'voice', i, on: true, freq: hz(m) }));
  const L = new Float32Array(B), R = new Float32Array(B);
  const secs = 22, offAt = 10; let t = 0, ns = 0, bad = false, peak = 0; const rms = []; let acc = 0, cnt = 0;
  for (let b = 0; b < secs * sr / B; b++) {
    if (b === Math.round(offAt * sr / B)) for (let i = 0; i < 3; i++) f.onMsg({ type: 'voice', i, on: false });
    const t0 = process.hrtime.bigint(); f.process([], [[L, R]]); ns += Number(process.hrtime.bigint() - t0);
    for (let i = 0; i < B; i++) { const v = L[i]; if (!Number.isFinite(v)) bad = true; peak = Math.max(peak, Math.abs(v), Math.abs(R[i])); acc += v * v + R[i] * R[i]; cnt += 2; }
    if (cnt >= sr) { rms.push(10 * Math.log10(acc / cnt + 1e-20)); acc = 0; cnt = 0; }
  }
  const db = (x) => x.toFixed(0).padStart(4);
  const held = 10 * Math.log10(rms.slice(8, 20).reduce((a, b) => a + 10 ** (b / 10), 0) / 12);
  res[S.id] = held;
  console.log(S.name.padEnd(12), 'held', held.toFixed(1), 'dB  peak', peak.toFixed(2), bad ? 'NaN!' : '', ' per-second:', rms.map(db).join(''), ` ${(ns / (secs * sr / B) / 1000).toFixed(1)}µs/blk`);
}
