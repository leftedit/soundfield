// Undertow's sounds. Each is a set of engine parameters plus where its knobs start.
// Knobs (0…1, colour −1…1): tone, bite, drive, growl, warm, colour, tex, decay.
// Plain module: used by the page and by the Node tests.
export const SOUNDS = {
  upright: {
    name: 'Upright', desc: 'Plucked wooden double bass',
    p: { saw: 0, str: 1, sub: 0.12, bright: 0.32, t60: 2.4, a: 0.002, d: 1, s: 1, r: 0.12, cut: 1500, env: 1.2, fd: 0.25, res: 0.08, kt: 0.5, body: 0.9, bodyF: 1, gain: 0.202 },
    k: { tone: 0.5, bite: 0.4, drive: 0.12, growl: 0, warm: 0.75, colour: -0.3, tex: 0.3, decay: 0.55 },
  },
  finger: {
    name: 'Finger', desc: 'Electric bass played with the fingers',
    p: { saw: 0, str: 1, sub: 0.1, bright: 0.55, t60: 3.5, a: 0.002, d: 1, s: 1, r: 0.1, cut: 2400, env: 1, fd: 0.3, res: 0.1, kt: 0.5, body: 0.3, bodyF: 1.5, gain: 0.317 },
    k: { tone: 0.5, bite: 0.45, drive: 0.25, growl: 0, warm: 0.5, colour: 0, tex: 0.15, decay: 0.5 },
  },
  cello: {
    name: 'Cello', desc: 'Bowed, with a slow swell and late vibrato', oct: 1,
    p: { saw: 0, bow: 1, a: 0.07, d: 0.4, s: 0.85, r: 0.3, cut: 2600, env: 0.7, fd: 0.5, res: 0.05, kt: 0.6, body: 1, bodyF: 1.9, vib: 0.14, scoop: 0.3, gain: 0.112 },
    k: { tone: 0.5, bite: 0.35, drive: 0.1, growl: 0, warm: 0.6, colour: 0.1, tex: 0.4, decay: 0.75 },
  },
  moog: {
    name: 'Ladder', desc: 'Warm classic mono synth: saw, square and sub through a ladder filter',
    p: { saw: 0.7, pulse: 0.45, sub: 0.45, pw: 0.5, a: 0.003, d: 0.45, s: 0.55, r: 0.1, cut: 240, env: 3.2, fd: 0.26, res: 0.3, kt: 0.45, gain: 0.216 },
    k: { tone: 0.5, bite: 0.5, drive: 0.3, growl: 0, warm: 0.6, colour: -0.1, tex: 0.12, decay: 0.5 },
  },
  acid: {
    name: 'Acid', desc: 'A squelchy resonant line: accents and slides do the talking',
    p: { saw: 1, a: 0.002, d: 0.35, s: 0.35, r: 0.05, cut: 300, env: 3.8, fd: 0.18, res: 0.82, kt: 0.3, accent: 1.4, gain: 0.238 },
    k: { tone: 0.45, bite: 0.6, drive: 0.4, growl: 0, warm: 0.3, colour: 0.2, tex: 0.05, decay: 0.45 },
  },
  reese: {
    name: 'Reese', desc: 'Two detuned saws that churn against each other',
    p: { saw: 0.75, reese: 0.75, sub: 0.5, det: 14, a: 0.01, d: 1, s: 0.85, r: 0.18, cut: 650, env: 1.2, fd: 0.6, res: 0.2, kt: 0.3, gain: 0.176 },
    k: { tone: 0.5, bite: 0.4, drive: 0.4, growl: 0.3, warm: 0.5, colour: 0, tex: 0.2, decay: 0.7 },
  },
  growl: {
    name: 'Growl', desc: 'Vowel filter and fuzz: it talks back',
    p: { saw: 0.5, pulse: 0.8, sub: 0.35, pw: 0.3, pwm: 0.3, a: 0.004, d: 0.6, s: 0.7, r: 0.1, cut: 480, env: 2.4, fd: 0.3, res: 0.45, kt: 0.3, gain: 0.259 },
    k: { tone: 0.5, bite: 0.5, drive: 0.7, growl: 0.8, warm: 0.3, colour: 0.2, tex: 0.25, decay: 0.55 },
  },
  sub: {
    name: 'Sub', desc: 'Deep sine with a kick of pitch at the start',
    p: { saw: 0.06, sine: 1, pitchEnv: 14, pitchDec: 0.035, a: 0.002, d: 1.2, s: 0.6, r: 0.22, cut: 420, env: 1, fd: 0.1, res: 0, kt: 0.2, gain: 0.13 },
    k: { tone: 0.5, bite: 0.3, drive: 0.35, growl: 0, warm: 0.8, colour: -0.4, tex: 0.05, decay: 0.55 },
  },
};
const ZERO = { saw: 0, pulse: 0, reese: 0, sine: 0, sub: 0, str: 0, bow: 0, pwm: 0, body: 0, vib: 0, scoop: 0, pitchEnv: 0, accent: 1, bodyF: 1 };

/** Engine parameters for a sound with its knobs turned. */
export function params(id, k, extra = {}) {
  const S = SOUNDS[id], p = { ...ZERO, ...S.p };
  const dm = Math.pow(2, (k.decay - 0.5) * 3.5);
  return {
    ...p,
    cut: p.cut * Math.pow(2, (k.tone - 0.5) * 5),
    bright: Math.min(0.95, (p.bright ?? 0.4) * Math.pow(2, (k.tone - 0.5) * 2)),
    env: p.env * (0.3 + 1.4 * k.bite),
    res: Math.min(0.95, Math.max(0, p.res + (k.bite - 0.5) * 0.45)),
    drive: k.drive, growl: k.growl, warm: k.warm, colour: k.colour, tex: k.tex,
    d: p.d * dm, r: p.r * Math.sqrt(dm), t60: (p.t60 ?? 2) * dm, fd: p.fd * Math.sqrt(dm),
    gate: 0.2 + 0.75 * k.decay,
    ...extra,
  };
}
