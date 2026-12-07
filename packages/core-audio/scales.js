// Scales as semitone offsets (or ratios for just/harmonic sets).

export const NOTE_NAMES = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];

export const SCALES = {
  'Pentatonic major': { semis: [0, 2, 4, 7, 9] },
  'Pentatonic minor': { semis: [0, 3, 5, 7, 10] },
  'Dorian':           { semis: [0, 2, 3, 5, 7, 9, 10] },
  'Lydian':           { semis: [0, 2, 4, 6, 7, 9, 11] },
  'Hirajoshi':        { semis: [0, 2, 3, 7, 8] },
  'Minor':            { semis: [0, 2, 3, 5, 7, 8, 10] },
  'Major':            { semis: [0, 2, 4, 5, 7, 9, 11] },
  'Blues':            { semis: [0, 3, 5, 6, 7, 10] },
  'Phrygian':         { semis: [0, 1, 3, 5, 7, 8, 10] },
  'Mixolydian':       { semis: [0, 2, 4, 5, 7, 9, 10] },
  // Pure overtone ratios: no equal temperament, beatless drones.
  'Harmonic series':  { ratios: [1, 9 / 8, 5 / 4, 3 / 2, 7 / 4, 2, 9 / 4, 5 / 2, 3, 7 / 2] },
};

/** A scale as semitones in one octave (ratio scales rounded to the nearest semitone). */
export function scaleSemis(name) {
  const sc = SCALES[name]; if (!sc) return null; if (sc.semis) return sc.semis;
  return [...new Set(sc.ratios.filter((r) => r < 2).map((r) => Math.round(12 * Math.log2(r))))];
}

export function midiToHz(m) { return 440 * Math.pow(2, (m - 69) / 12); }

/**
 * The first `count` notes of a scale from a root.
 * @returns {{freq:number,label:string,semis:number}[]}
 */
export function scaleNotes(rootIndex, octave, scaleName, count) {
  const sc = SCALES[scaleName] || SCALES['Pentatonic major'];
  const rootMidi = 12 * (octave + 1) + rootIndex;
  const rootHz = midiToHz(rootMidi);
  const out = [];
  if (sc.ratios) {
    for (let i = 0; i < count; i++) {
      const r = sc.ratios[i % sc.ratios.length] * Math.pow(2, Math.floor(i / sc.ratios.length) * 2);
      const semis = 12 * Math.log2(r);
      out.push({ freq: rootHz * r, semis, label: ratioLabel(r) });
    }
    return out;
  }
  const s = sc.semis;
  for (let i = 0; i < count; i++) {
    const semis = s[i % s.length] + 12 * Math.floor(i / s.length);
    out.push({ freq: midiToHz(rootMidi + semis), semis, label: NOTE_NAMES[(rootIndex + semis) % 12] });
  }
  return out;
}

function ratioLabel(r) {
  const known = { 1: '1', 1.125: '9/8', 1.25: '5/4', 1.5: '3/2', 1.75: '7/4', 2: '2', 2.25: '9/4', 2.5: '5/2', 3: '3', 3.5: '7/2' };
  return known[r] || r.toFixed(2);
}
