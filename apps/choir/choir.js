import { registerOffline } from '../../packages/core-audio/engine.js';
import { NOTE_NAMES, SCALES, midiToHz } from '../../packages/core-audio/scales.js';
import { Gestures } from '../../packages/gesture/gesture.js';
import { createFxPad } from '../../packages/core-audio/fxpad.js';
import { iconBtn, linkPanel } from '../../packages/core-audio/icons.js';
import { $, clamp, store, sliders, audioChain, muteButton, drawMeter } from '../../packages/ui/kit.js';
import { session, followTransport } from '../../packages/core-audio/session.js';

{
  const TAU = Math.PI * 2;
  const S = store('choir.v1', { key: 2, scale: 'Lydian', oct: 3, chord: 0, coup: 0.35, spread: 25, tide: false });
  const SL = [
    { id: 'vowel', label: 'Vowel', min: 0, max: 1, def: 0.45, fmt: (v) => ['oo', 'oh', 'ah', 'eh', 'ee'][Math.min(4, Math.round(v * 4))] },
    { id: 'space', label: 'Space', min: 0, max: 1, def: 0.65 },
    { id: 'volume', label: 'Volume', min: 0, max: 1, def: 0.8 },
  ];
  sliders($('#sliders'), SL, S, () => apply());
  // Scales with no plain semitones (harmonic series) fall back to Lydian here: chords need steps.
  const scaleList = Object.keys(SCALES).filter((k) => SCALES[k].semis);
  if (!scaleList.includes(S.scale)) S.scale = 'Lydian';
  $('#key').innerHTML = NOTE_NAMES.map((n, i) => `<option value="${i}">${n}</option>`).join('');
  $('#scale').innerHTML = scaleList.map((n) => `<option>${n}</option>`).join('');
  $('#key').value = S.key; $('#scale').value = S.scale; $('#oct').value = S.oct;
  for (const id of ['key', 'scale', 'oct']) $('#' + id).addEventListener('change', (e) => { S[id] = id === 'scale' ? e.target.value : +e.target.value; S.chord = Math.min(S.chord, SCALES[S.scale].semis.length - 1); S.save(); buildChords(); sendChord(); if (id !== 'oct') session?.setKey(S.key, S.scale); });
  $('#tune').addEventListener('click', () => $('#sheet').classList.toggle('open'));
  $('#close').addEventListener('click', () => $('#sheet').classList.remove('open'));
  iconBtn($('#fxBtn'), 'fx', 'Effects pad'); iconBtn($('#tune'), 'settings', 'Settings'); linkPanel($('#tune'), $('#sheet'));
  let chain = null, node = null, gate = null;
  muteButton($('#mute'), () => chain?.master, iconBtn);
  const fxPad = createFxPad({ button: $('#fxBtn'), mount: $('#fx'), storageKey: 'choir.fx', colour: [232, 196, 106] });
  const syncTide = () => $('#tide').setAttribute('aria-pressed', String(!!S.tide));
  $('#tide').addEventListener('click', () => { S.tide = !S.tide; S.save(); syncTide(); node?.port.postMessage({ tide: S.tide ? 1 : 0 }); }); syncTide();

  // ---------- chords: stacked thirds of the scale (every other note), root doubled at the top ----------
  const JI = [1, 16 / 15, 9 / 8, 6 / 5, 5 / 4, 4 / 3, 45 / 32, 3 / 2, 8 / 5, 5 / 3, 9 / 5, 15 / 8];
  const ratio = (s) => JI[((s % 12) + 12) % 12] * Math.pow(2, Math.floor(s / 12));
  function chordAt(d) {
    const sc = SCALES[S.scale].semis, n = sc.length, at = (k) => sc[(d + k) % n] + 12 * Math.floor((d + k) / n);
    const base = at(0), semis = [0, at(2) - base, at(4) - base, 12];
    const q = semis[1] === 3 ? 'm' : semis[1] === 4 ? '' : semis[1] === 2 ? 'sus2' : semis[1] === 5 ? 'sus4' : '';
    return { base, semis, name: NOTE_NAMES[(S.key + base) % 12] + (semis[2] === 6 ? 'dim' : q) };
  }
  function buildChords() {
    const n = SCALES[S.scale].semis.length;
    $('#chords').innerHTML = Array.from({ length: n }, (_, d) => `<button type="button" data-d="${d}" aria-pressed="${d === S.chord}">${chordAt(d).name}</button>`).join('');
  }
  $('#chords').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; S.chord = +b.dataset.d; S.save(); $('#chords').querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', String(x === b))); sendChord(); });
  buildChords();
  let names = [];
  function sendChord(snap) {
    const c = chordAt(S.chord), root = midiToHz(12 * (S.oct + 1) + S.key + c.base);
    names = c.semis.map((s) => NOTE_NAMES[(S.key + c.base + s) % 12]);
    node?.port.postMessage({ chord: { root, tones: c.semis.map((s) => ({ semis: s, ratio: ratio(s) })) }, snap: !!snap });
  }
  function apply() { if (!node) return; node.port.postMessage({ coup: S.coup, spread: S.spread, vowel: S.vowel, level: S.volume, tide: S.tide ? 1 : 0 }); chain.setSpace(S.space); }

  async function begin() {
    try {
      chain = await audioChain(fxPad);
      await chain.addWorklet(new URL('./choir.worklet.js', import.meta.url).href);
      node = new AudioWorkletNode(chain.ctx, 'choir', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2] });
      gate = new GainNode(chain.ctx); node.connect(gate).connect(chain.input);
      node.port.onmessage = (e) => { st = e.data; };
      sendChord(true); apply();
      if (session) {
        // In a Session: the shared key (its scale too, when it has the steps chords need), and its transport.
        session.on('key', (k) => {
          const sc = SCALES[k.scale]?.semis ? k.scale : S.scale; if (k.key === S.key && sc === S.scale) return;
          S.key = k.key; S.scale = sc; S.chord = Math.min(S.chord, SCALES[S.scale].semis.length - 1); S.save();
          $('#key').value = S.key; $('#scale').value = S.scale; buildChords(); sendChord();
        });
        followTransport((on) => gate.gain.setTargetAtTime(on ? 1 : 0, chain.ctx.currentTime, on ? 0.6 : 0.5)); // fade out on pause and stop
      }
      $('#mute').disabled = false; $('#intro').remove();
    } catch (err) { console.error(err); $('#err').textContent = 'Audio could not start: ' + (err?.message || err); }
  }
  $('#begin').addEventListener('click', begin);

  // ---------- the pull pad: the whole screen. Up = more pull, right = wider spread ----------
  const cv = $('#stage'), g = cv.getContext('2d');
  let W = 0, H = 0, DPR = 1, top = 80, bot = 80;
  function layout() { DPR = Math.min(2, devicePixelRatio || 1); W = innerWidth; H = innerHeight; cv.width = Math.round(W * DPR); cv.height = Math.round(H * DPR); g.setTransform(DPR, 0, 0, DPR, 0, 0); }
  addEventListener('resize', layout); layout();
  const SPMIN = 3, SPMAX = 80, spX = (s) => Math.log(s / SPMIN) / Math.log(SPMAX / SPMIN);
  let drag = null;
  const set = (p) => {
    const y = clamp((H - bot - p.y) / (H - top - bot), 0, 1), x = clamp(p.x / W, 0, 1);
    if (drag) { S.coup = clamp(drag.c + (p.y0 - p.y) / (H - top - bot), 0, 1); S.spread = clamp(drag.s * Math.pow(SPMAX / SPMIN, (p.x - p.x0) / W), SPMIN, SPMAX); }
    node?.port.postMessage({ coup: S.coup, spread: S.spread });
  };
  new Gestures(cv, {
    onDown(p) { drag = { c: S.coup, s: S.spread }; set(p); },   // relative drag: touching doesn't jump
    onMove(p) { set(p); },
    onUp() { drag = null; S.save(); },
  });

  // ---------- drawing ----------
  let st = null;
  const gold = [232, 196, 106], lav = [241, 236, 255];
  const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t)).join(',');
  function frame() {
    g.fillStyle = '#17122b'; g.fillRect(0, 0, W, H);
    const cx = W / 2, cy = top + (H - top - bot) * 0.46, Rm = Math.min(W * 0.44, (H - top - bot) * 0.4);
    // Pad guides: the critical line (where locking begins) and the current setting.
    const yOf = (c) => H - bot - c * (H - top - bot);
    const kc = 0.64;
    g.setLineDash([6, 6]); g.strokeStyle = 'rgba(232,196,106,0.35)'; g.lineWidth = 1;
    g.beginPath(); g.moveTo(0, yOf(kc)); g.lineTo(W, yOf(kc)); g.stroke(); g.setLineDash([]);
    g.font = '12px "Instrument Sans", system-ui, sans-serif'; g.fillStyle = 'rgba(232,196,106,0.7)'; g.textAlign = 'right';
    g.fillText('lock threshold', W - 12, yOf(kc) - 6);
    g.fillStyle = 'rgba(170,162,200,0.8)'; g.textAlign = 'left';
    g.fillText('↑ locked', 12, top + 14); g.fillText('↓ free', 12, H - bot - 8);
    g.textAlign = 'right'; g.fillText('wide →', W - 12, H - bot - 8);
    const c = st ? st.c : S.coup;
    const px = spX(S.spread) * W, py = yOf(c);
    g.strokeStyle = 'rgba(241,236,255,0.25)'; g.beginPath(); g.moveTo(px, top); g.lineTo(px, H - bot); g.moveTo(0, py); g.lineTo(W, py); g.stroke();
    g.beginPath(); g.arc(px, py, 7, 0, TAU); g.fillStyle = c > kc ? '#e8c46a' : '#f1ecff'; g.fill();
    // Rings: one per chord tone, inner = root. Each dot is a voice, placed by its phase against the pure
    // target: scattered and spinning when free, a still bright knot when locked.
    if (st) {
      for (let k = 0; k < 4; k++) {
        const rr = Rm * (0.38 + k * 0.2), r = st.r[k], on = st.on[k];
        g.beginPath(); g.arc(cx, cy, rr, 0, TAU); g.strokeStyle = `rgba(${mix(lav, gold, r * r)},${0.06 + 0.25 * r * r * on})`; g.lineWidth = 1 + 3 * r * r; g.stroke();
        g.fillStyle = `rgba(${mix(lav, gold, r * r)},${0.35 + 0.6 * on})`;
        for (let i = k * 24; i < k * 24 + 24; i++) { const a = st.rel[i] * TAU - Math.PI / 2; g.beginPath(); g.arc(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr, 2.2 + 1.8 * r, 0, TAU); g.fill(); }
        g.fillStyle = 'rgba(170,162,200,0.9)'; g.textAlign = 'center';
        if (names[k]) g.fillText(names[k], cx, cy - rr - 6 + (k === 0 ? 0 : 0));
      }
      const mean = (st.r[0] + st.r[1] + st.r[2] + st.r[3]) / 4;
      g.fillStyle = 'rgba(241,236,255,0.85)'; g.font = '600 15px "Instrument Sans", system-ui, sans-serif'; g.textAlign = 'center';
      g.fillText(mean > 0.9 ? 'in tune' : mean > 0.6 ? 'gathering' : 'free', cx, cy + 5);
    }
    const tg = g.createLinearGradient(0, 0, 0, 96); tg.addColorStop(0, 'rgba(23,18,43,0.85)'); tg.addColorStop(1, 'rgba(23,18,43,0)'); g.fillStyle = tg; g.fillRect(0, 0, W, 96);
    drawMeter(g, chain?.master, 14, 62, '#f1ecff', '#e8c46a');
    fxPad.draw();
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
  registerOffline('../../sw.js');
}
