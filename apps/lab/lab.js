import { createContext, addWorklet, registerOffline, savedAudioPrefs, saveAudioPrefs, supportsRenderSize } from '../../packages/core-audio/engine.js';
import { contactSize } from '../../packages/gesture/gesture.js';

{
  const $ = (s) => document.querySelector(s);
  const esc = (v) => String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const table = (id, rows) => { $(id).innerHTML = rows.map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`).join(''); };
  const ms = (s) => (s * 1000).toFixed(1);
  const median = (a) => { const b = [...a].sort((x, y) => x - y); const m = b.length >> 1; return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2; };
  const report = { tool: 'latency-lab', version: 1, date: new Date().toString() };
  const updateReport = () => { $('#reportPre').textContent = JSON.stringify(report, null, 2); };
  const BEEP_HZ = 2500;

  let framed = false;
  try { framed = window.top !== window; } catch { framed = true; }

  // ---------------- Device ----------------
  (async () => {
    const d = {};
    const uad = navigator.userAgentData;
    if (uad?.getHighEntropyValues) {
      try {
        const h = await uad.getHighEntropyValues(['model', 'platformVersion', 'fullVersionList']);
        d.model = h.model || '(not reported)';
        d.platform = `${uad.platform} ${h.platformVersion || ''}`.trim();
        d.browser = (h.fullVersionList || []).filter((b) => !/Not/i.test(b.brand)).map((b) => `${b.brand} ${b.version}`).join(', ');
      } catch {}
    }
    d.userAgent = navigator.userAgent;
    d.cores = navigator.hardwareConcurrency ?? 'unknown';
    d.memoryGB = navigator.deviceMemory ?? 'unknown';
    d.screen = `${screen.width}×${screen.height} css px @ ${devicePixelRatio}x`;
    d.crossOriginIsolated = !!self.crossOriginIsolated;
    d.framed = framed;
    d.vibration = 'vibrate' in navigator;
    d.wakeLock = 'wakeLock' in navigator;
    d.webMIDI = !!navigator.requestMIDIAccess;
    d.webBluetooth = !!navigator.bluetooth;
    d.sensors = ['Accelerometer', 'Gyroscope', 'Magnetometer', 'AbsoluteOrientationSensor', 'AmbientLightSensor'].filter((n) => n in window).join(', ') || 'none';
    d.audioWorklet = 'AudioWorkletNode' in window;
    if (navigator.gpu) {
      try {
        const a = await navigator.gpu.requestAdapter();
        if (a) {
          const i = a.info || (a.requestAdapterInfo ? await a.requestAdapterInfo() : {});
          d.webgpu = [i.vendor, i.architecture, i.device, i.description].filter(Boolean).join(' / ') || 'available';
          d.webgpuMaxStorageMB = Math.round(a.limits.maxStorageBufferBindingSize / 1048576);
        } else d.webgpu = 'no adapter';
      } catch (e) { d.webgpu = 'error: ' + e.message; }
    } else d.webgpu = 'not supported';
    report.device = d;
    table('#devT', [
      ['Model', d.model ?? '(not reported)'], ['Platform', d.platform ?? '–'], ['Browser', d.browser ?? d.userAgent],
      ['CPU cores', d.cores], ['Memory', d.memoryGB === 'unknown' ? 'unknown' : d.memoryGB + ' GB'], ['Screen', d.screen],
      ['WebGPU', d.webgpu], ['Vibration', d.vibration ? 'yes' : 'no'], ['Sensors API', d.sensors],
      ['Wake lock', d.wakeLock ? 'yes' : 'no'], ['Web MIDI', d.webMIDI ? 'yes' : 'no'],
      ['Cross-origin isolated', d.crossOriginIsolated ? 'yes (threads OK)' : 'no'],
    ]);
    updateReport();
  })();

  // ---------------- Audio ----------------
  let ctx = null;
  async function ensureAudio() {
    if (ctx) return ctx;
    ctx = await createContext();
    return ctx;
  }
  $('#audioBtn').addEventListener('click', async () => {
    try {
      await ensureAudio();
      // A soft confirmation tone.
      const o = new OscillatorNode(ctx, { frequency: 440 }), gn = new GainNode(ctx, { gain: 0 });
      o.connect(gn).connect(ctx.destination);
      const t = ctx.currentTime;
      gn.gain.linearRampToValueAtTime(0.15, t + 0.02); gn.gain.linearRampToValueAtTime(0, t + 0.3);
      o.start(t); o.stop(t + 0.35);
      $('#audioBtn').disabled = true;
      const read = () => {
        const a = {
          sampleRate: ctx.sampleRate, baseLatencyMs: +ms(ctx.baseLatency || 0),
          outputLatencyMs: ctx.outputLatency != null ? +ms(ctx.outputLatency) : null,
          state: ctx.state, maxChannels: ctx.destination.maxChannelCount,
          renderQuantum: ctx.renderQuantumSize || 128, settings: savedAudioPrefs() || 'default (interactive)',
        };
        a.reportedTotalMs = +(a.baseLatencyMs + (a.outputLatencyMs || 0)).toFixed(1);
        report.audio = a;
        table('#audT', [
          ['Sample rate', a.sampleRate + ' Hz'], ['Base latency', a.baseLatencyMs + ' ms'],
          ['Output latency', a.outputLatencyMs == null ? 'not reported' : a.outputLatencyMs + ' ms'],
          ['Reported total', a.reportedTotalMs + ' ms'], ['Block size', a.renderQuantum + ' frames'],
          ['Settings in use', typeof a.settings === 'string' ? a.settings : describe(a.settings)], ['Output channels', a.maxChannels], ['State', a.state],
        ]);
        updateReport();
      };
      read();
      setTimeout(read, 1200); // outputLatency often settles after playback starts
    } catch (e) { table('#audT', [['Error', e.message]]); }
  });

  // ---------------- Touch ----------------
  const tp = $('#touchPad');
  const T = { rawDelays: [], events: 0, types: new Set(), pressures: new Set(), sizes: new Set(), coalesced: [], delays: [], maxTouches: 0, active: new Set(), stamps: [] };
  tp.addEventListener('pointerdown', (e) => { e.preventDefault(); try { tp.setPointerCapture(e.pointerId); } catch {} T.active.add(e.pointerId); T.maxTouches = Math.max(T.maxTouches, T.active.size); sample(e); });
  tp.addEventListener('pointermove', (e) => {
    if (!T.active.has(e.pointerId)) return;
    const list = e.getCoalescedEvents ? e.getCoalescedEvents() : [];
    T.coalesced.push(list.length || 1);
    for (const ce of (list.length ? list : [e])) { T.stamps.push(ce.timeStamp); sample(ce); }
    T.delays.push(performance.now() - e.timeStamp);
    if (T.events % 20 === 0) showTouch();
  });
  if ('onpointerrawupdate' in window) tp.addEventListener('pointerrawupdate', (e) => { if (T.active.has(e.pointerId)) T.rawDelays.push(performance.now() - e.timeStamp); });
  const end = (e) => { T.active.delete(e.pointerId); showTouch(); };
  tp.addEventListener('pointerup', end); tp.addEventListener('pointercancel', end);
  function sample(e) {
    T.events++; T.types.add(e.pointerType);
    T.pressures.add(Math.round(e.pressure * 100));
    const s = contactSize(e); if (s) T.sizes.add(Math.round(s * 2) / 2);
  }
  function showTouch() {
    const st = T.stamps.slice(-400), gaps = [];
    for (let i = 1; i < st.length; i++) { const g = st[i] - st[i - 1]; if (g > 0.5 && g < 50) gaps.push(g); }
    const rate = gaps.length ? Math.round(1000 / median(gaps)) : null;
    const sizes = [...T.sizes];
    const t = {
      pointerTypes: [...T.types].join(', '), samples: T.events, maxSimultaneous: T.maxTouches,
      sampleRateHz: rate, coalescedPerEvent: T.coalesced.length ? +(T.coalesced.reduce((a, b) => a + b, 0) / T.coalesced.length).toFixed(2) : null,
      handlerDelayMs: T.delays.length ? +median(T.delays).toFixed(1) : null,
      rawUpdateDelayMs: T.rawDelays.length ? +median(T.rawDelays).toFixed(1) : null,
      distinctPressures: T.pressures.size, pressureUsable: T.pressures.size > 6,
      distinctContactSizes: sizes.length, contactSizeRangePx: sizes.length ? `${Math.min(...sizes)}–${Math.max(...sizes)}` : null, contactSizeUsable: sizes.length > 6,
    };
    report.touch = t;
    table('#touchT', [
      ['Pointer types', t.pointerTypes], ['Samples', t.samples], ['Most fingers at once', t.maxSimultaneous],
      ['Touch sample rate', t.sampleRateHz ? t.sampleRateHz + ' Hz' : '–'], ['Coalesced per event', t.coalescedPerEvent ?? '–'],
      ['Move event delay', t.handlerDelayMs != null ? t.handlerDelayMs + ' ms' : '–'],
      ['Raw move event delay', t.rawUpdateDelayMs != null ? t.rawUpdateDelayMs + ' ms (used by the instruments)' : 'not supported'],
      ['Pressure', t.pressureUsable ? `usable (${t.distinctPressures} levels)` : `not usable (${t.distinctPressures} levels)`],
      ['Contact size', t.contactSizeUsable ? `usable, ${t.contactSizeRangePx} px` : (sizes.length ? `barely (${sizes.length} values)` : 'not reported')],
    ]);
    updateReport();
  }

  // ---------------- Microphone helpers ----------------
  let rec = null, snapId = 0, micStream = null;
  const pending = new Map();
  async function enableMic() {
    await ensureAudio();
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
    await addWorklet(ctx, new URL('./recorder.worklet.js', import.meta.url).href);
    micStream = stream;
    const src = new MediaStreamAudioSourceNode(ctx, { mediaStream: stream });
    rec = new AudioWorkletNode(ctx, 'recorder', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
    const mute = new GainNode(ctx, { gain: 0 });
    src.connect(rec).connect(mute).connect(ctx.destination);
    rec.port.onmessage = (e) => { const p = pending.get(e.data.id); if (p) { pending.delete(e.data.id); p(e.data); } };
    report.mic = { inputLatencyReportedMs: null, settings: stream.getAudioTracks()[0]?.getSettings?.() || {} };
    updateReport();
  }
  const snapshot = (seconds) => new Promise((res) => { const id = ++snapId; pending.set(id, res); rec.port.postMessage({ type: 'snap', id, seconds }); });
  function beep(at = 0, c = null) {
    const ac = c || ctx;
    const t = Math.max(at, ac.currentTime);
    const o = new OscillatorNode(ac, { frequency: BEEP_HZ }), gn = new GainNode(ac, { gain: 0 });
    o.connect(gn).connect(ac.destination);
    gn.gain.setValueAtTime(0, t); gn.gain.linearRampToValueAtTime(0.9, t + 0.002);
    gn.gain.setValueAtTime(0.9, t + 0.04); gn.gain.linearRampToValueAtTime(0, t + 0.045);
    o.start(t); o.stop(t + 0.06);
    return t;
  }

  // Band energy at f via complex demodulation + moving average. Returns envelope and its delay.
  function bandEnv(x, f, sr) {
    const n = x.length, k = (2 * Math.PI * f) / sr, Wn = Math.max(8, Math.round(sr * 0.002));
    const env = new Float32Array(n);
    let sr_ = 0, si = 0; const qr = new Float32Array(n), qi = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      qr[i] = x[i] * Math.cos(k * i); qi[i] = x[i] * Math.sin(k * i);
      sr_ += qr[i]; si += qi[i];
      if (i >= Wn) { sr_ -= qr[i - Wn]; si -= qi[i - Wn]; }
      env[i] = Math.hypot(sr_, si) / Wn;
    }
    return { env, delay: Wn >> 1 };
  }
  function findBeep(x, sr, from = 0) {
    const { env, delay } = bandEnv(x, BEEP_HZ, sr);
    let max = 0;
    for (let i = from; i < env.length; i++) if (env[i] > max) max = env[i];
    if (max < 2e-4) return -1;
    const thr = 0.3 * max, hold = Math.round(sr * 0.012);
    for (let i = from; i < env.length - hold; i++) if (env[i] > thr && env[i + hold] > thr * 0.5) return Math.max(0, i - delay);
    return -1;
  }
  function findTap(x, sr, beepIdx) {
    const Wn = Math.max(4, Math.round(sr * 0.0005)), n = x.length;
    const env = new Float32Array(n); let acc = 0; const d = new Float32Array(n);
    for (let i = 1; i < n; i++) { d[i] = Math.abs(x[i] - x[i - 1]); acc += d[i]; if (i >= Wn) acc -= d[i - Wn]; env[i] = acc / Wn; }
    const a = Math.max(1, beepIdx - Math.round(sr * 0.35)), b = beepIdx - Math.round(sr * 0.002);
    if (b <= a) return -1;
    const pre = Array.from(env.slice(Math.max(1, a - Math.round(sr * 0.3)), a)).sort((p, q) => p - q);
    const noise = pre.length ? pre[Math.floor(pre.length * 0.9)] : 0;
    let peak = 0; for (let i = a; i < b; i++) if (env[i] > peak) peak = env[i];
    if (peak < noise * 4 || peak < 1e-4) return -1;
    const thr = noise + 0.2 * (peak - noise);
    for (let i = a; i < b; i++) if (env[i] > thr) return Math.max(0, i - (Wn >> 1));
    return -1;
  }

  // ---------------- Touch to sound ----------------
  const taps = [], tapDelays = [];
  let tapBusy = false;
  $('#micBtn').addEventListener('click', async () => {
    try {
      await enableMic();
      $('#micBtn').disabled = true; $('#loopBtn').disabled = false; $('#cmpBtn').disabled = false;
      $('#cmpPad').textContent = 'Press Start comparison';
      $('#tapPad').textContent = 'Tap firmly here with a fingernail';
    } catch (e) {
      $('#tapPad').textContent = 'Microphone unavailable: ' + e.message;
    }
  });
  $('#tapPad').addEventListener('pointerdown', async (e) => {
    e.preventDefault();
    if (!rec || tapBusy) return;
    tapBusy = true;
    beep(0);
    const handlerDelay = performance.now() - e.timeStamp;
    $('#tapPad').classList.add('hit');
    await new Promise((r) => setTimeout(r, 550));
    $('#tapPad').classList.remove('hit');
    const s = await snapshot(1.3);
    const sr = ctx.sampleRate, x = s.data;
    const ib = findBeep(x, sr, Math.max(0, x.length - Math.round(sr * 0.8)));
    const it = ib > 0 ? findTap(x, sr, ib) : -1;
    if (ib < 0 || it < 0) {
      $('#tapList').textContent = (ib < 0 ? 'Beep not heard: turn the volume up. ' : 'Tap not heard: tap harder with a nail, nearer the microphone. ') + listText();
    } else {
      taps.push((ib - it) / sr * 1000); tapDelays.push(handlerDelay);
      const m = median(taps);
      $('#tapFig').innerHTML = `${Math.round(m)}<small>ms</small>`;
      $('#tapList').textContent = listText();
      report.touchToSound = { medianMs: +m.toFixed(1), minMs: +Math.min(...taps).toFixed(1), maxMs: +Math.max(...taps).toFixed(1), taps: taps.map((t) => +t.toFixed(1)), downEventDelayMs: +median(tapDelays).toFixed(1) };
      updateReport();
    }
    tapBusy = false;
  });
  const listText = () => taps.length ? `${taps.length} taps: ` + taps.map((t) => Math.round(t)).join(' ') + ' ms' : '';

  // ---------------- Compare audio settings ----------------
  const describe = (o) => [o.latencyHint === undefined ? '' : (typeof o.latencyHint === 'number' ? `buffer hint ${o.latencyHint * 1000} ms` : o.latencyHint), o.renderSizeHint ? `${o.renderSizeHint}-frame blocks` : ''].filter(Boolean).join(', ');
  const TAPS_PER = 6;
  let cmp = null; // { configs, i, rig, taps, results, busy }
  async function makeRig(opts) {
    const c = await createContext({ ...opts, ignoreSaved: true, fresh: true });
    await addWorklet(c, new URL('./recorder.worklet.js', import.meta.url).href);
    const src = new MediaStreamAudioSourceNode(c, { mediaStream: micStream });
    const r = new AudioWorkletNode(c, 'recorder', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
    src.connect(r).connect(new GainNode(c, { gain: 0 })).connect(c.destination);
    const waits = new Map(); let id = 0;
    r.port.onmessage = (e) => { const f = waits.get(e.data.id); if (f) { waits.delete(e.data.id); f(e.data); } };
    const snap = (seconds) => new Promise((res) => { const k = ++id; waits.set(k, res); r.port.postMessage({ type: 'snap', id: k, seconds }); });
    await new Promise((res) => setTimeout(res, 400)); // let latency figures settle
    return { ctx: c, snap };
  }
  function cmpRows() {
    const rows = cmp.results.map((r) => [r.name, `${r.reportedMs} ms · ${r.medianMs == null ? '–' : Math.round(r.medianMs) + ' ms'}${r.best ? '  ← fastest' : ''}`]);
    $('#cmpT').innerHTML = rows.map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`).join('');
  }
  async function nextConfig() {
    if (cmp.rig) { try { await cmp.rig.ctx.close(); } catch {} cmp.rig = null; }
    if (cmp.i >= cmp.configs.length) return finishCmp();
    const cf = cmp.configs[cmp.i];
    $('#cmpPad').textContent = `Preparing: ${cf.name}…`;
    try {
      cmp.rig = await makeRig(cf.opts);
      const c = cmp.rig.ctx;
      cf.reportedMs = +(((c.baseLatency || 0) + (c.outputLatency || 0)) * 1000).toFixed(1);
      cf.quantum = c.renderQuantumSize || 128;
      cmp.taps = [];
      $('#cmpPad').textContent = `Setting ${cmp.i + 1} of ${cmp.configs.length}: ${cf.name}. Tap firmly ${TAPS_PER} times.`;
    } catch (e) {
      cmp.results.push({ name: cf.name, opts: cf.opts, reportedMs: '–', medianMs: null, error: e.message });
      cmp.i++; cmpRows(); return nextConfig();
    }
  }
  function finishCmp() {
    const ok = cmp.results.filter((r) => r.medianMs != null);
    if (ok.length) {
      const best = ok.reduce((a, b) => (b.medianMs < a.medianMs ? b : a));
      best.best = true;
      $('#cmpFig').innerHTML = `${Math.round(best.medianMs)}<small>ms</small>`;
      $('#useBtn').hidden = false; $('#useBtn').dataset.i = String(cmp.results.indexOf(best));
    }
    cmpRows();
    $('#cmpPad').textContent = 'Done. Press Start comparison to run it again.';
    $('#cmpBtn').disabled = false;
    report.settingsComparison = cmp.results.map(({ name, opts, reportedMs, medianMs, taps, quantum, error }) => ({ name, opts, reportedMs, medianMs: medianMs == null ? null : +medianMs.toFixed(1), taps, quantum, error }));
    updateReport();
    cmp.done = true;
  }
  $('#cmpBtn').addEventListener('click', async () => {
    $('#cmpBtn').disabled = true; $('#useBtn').hidden = true;
    const configs = [
      { name: 'Interactive (default)', opts: { latencyHint: 'interactive' } },
      { name: 'Smallest buffer', opts: { latencyHint: 0 } },
      { name: '5 ms buffer hint', opts: { latencyHint: 0.005 } },
      { name: 'Balanced', opts: { latencyHint: 'balanced' } },
    ];
    if (supportsRenderSize()) {
      configs.push({ name: 'Smallest buffer, 64-frame blocks', opts: { latencyHint: 0, renderSizeHint: 64 } });
      configs.push({ name: 'Smallest buffer, 32-frame blocks', opts: { latencyHint: 0, renderSizeHint: 32 } });
    }
    cmp = { configs, i: 0, rig: null, taps: [], results: [], busy: false };
    $('#cmpT').innerHTML = ''; $('#cmpFig').innerHTML = '–<small>ms</small>';
    await nextConfig();
  });
  $('#cmpPad').addEventListener('pointerdown', async (e) => {
    e.preventDefault();
    if (!cmp || cmp.done || !cmp.rig || cmp.busy) return;
    cmp.busy = true;
    const rig = cmp.rig, c = rig.ctx, cf = cmp.configs[cmp.i];
    beep(0, c);
    $('#cmpPad').classList.add('hit');
    await new Promise((r) => setTimeout(r, 550));
    $('#cmpPad').classList.remove('hit');
    const s = await rig.snap(1.3), sr = c.sampleRate, x = s.data;
    const ib = findBeep(x, sr, Math.max(0, x.length - Math.round(sr * 0.8)));
    const it = ib > 0 ? findTap(x, sr, ib) : -1;
    if (ib >= 0 && it >= 0) {
      const v = (ib - it) / sr * 1000;
      if (v < 300) cmp.taps.push(v); // ignore mis-detections
    }
    const left = TAPS_PER - cmp.taps.length;
    $('#cmpPad').textContent = left > 0
      ? `Setting ${cmp.i + 1} of ${cmp.configs.length}: ${cf.name}. ${cmp.taps.length ? cmp.taps.map((t) => Math.round(t)).join(' ') + ' ms. ' : ''}${left} more.`
      : 'Next setting…';
    if (left <= 0) {
      cmp.results.push({ name: cf.name, opts: cf.opts, reportedMs: cf.reportedMs, quantum: cf.quantum, medianMs: median(cmp.taps), taps: cmp.taps.map((t) => +t.toFixed(1)) });
      cmpRows();
      cmp.i++;
      await nextConfig();
    }
    cmp.busy = false;
  });
  $('#useBtn').addEventListener('click', () => {
    const r = cmp.results[+$('#useBtn').dataset.i];
    saveAudioPrefs(r.opts);
    showPref();
  });
  $('#resetBtn').addEventListener('click', () => { saveAudioPrefs(null); showPref(); });
  function showPref() {
    const p = savedAudioPrefs();
    $('#prefNote').textContent = p ? `All tools on this site now use: ${describe(p)}.` : 'All tools use the default setting (interactive).';
    $('#resetBtn').hidden = !p;
  }
  showPref();

  // ---------------- Loopback ----------------
  $('#loopBtn').addEventListener('click', async () => {
    $('#loopBtn').disabled = true;
    const res = [];
    for (let k = 0; k < 8; k++) {
      const t = beep(ctx.currentTime + 0.1);
      const startFrame = Math.round(t * ctx.sampleRate);
      await new Promise((r) => setTimeout(r, 650));
      const s = await snapshot(1.0);
      const idxStart = s.data.length - (s.endFrame - startFrame);
      const ib = findBeep(s.data, ctx.sampleRate, Math.max(0, idxStart));
      if (ib >= 0) res.push((ib - idxStart) / ctx.sampleRate * 1000);
      $('#loopList').textContent = res.length ? res.map((v) => Math.round(v)).join(' ') + ' ms' : 'Listening…';
    }
    if (res.length) {
      const m = median(res);
      $('#loopFig').innerHTML = `${Math.round(m)}<small>ms</small>`;
      report.loopback = { medianMs: +m.toFixed(1), runs: res.map((v) => +v.toFixed(1)) };
    } else {
      $('#loopList').textContent = 'No beeps heard. Turn the volume up and try again.';
      report.loopback = { error: 'no beeps detected' };
    }
    updateReport();
    $('#loopBtn').disabled = false;
  });

  // ---------------- Benchmark ----------------
  $('#benchBtn').addEventListener('click', async () => {
    $('#benchBtn').disabled = true;
    table('#benchT', [['Status', 'Rendering…']]);
    try {
      const sr = 48000, secs = 3, rows = [], runs = [];
      const url = new URL('../drift/drift.worklet.js', import.meta.url).href;
      const freqs = [110, 165, 220, 277, 330, 440, 554, 660];
      for (const K of [1, 4, 12]) {
        const off = new OfflineAudioContext(2, sr * secs, sr);
        await addWorklet(off, url);
        for (let k = 0; k < K; k++) {
          const nd = new AudioWorkletNode(off, 'drift', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2], processorOptions: { voices: freqs, report: false } });
          nd.connect(off.destination);
        }
        const t0 = performance.now();
        await off.startRendering();
        const wall = (performance.now() - t0) / 1000;
        const capacity = (K * secs) / wall;
        runs.push({ engines: K, wallSeconds: +wall.toFixed(3), realtimeCapacity: +capacity.toFixed(1) });
        rows.push([`${K} engine${K > 1 ? 's' : ''}`, `${wall.toFixed(2)} s for ${secs} s of audio → room for ≈${capacity.toFixed(1)} engines`]);
        table('#benchT', rows);
      }
      const best = Math.max(...runs.map((r) => r.realtimeCapacity));
      rows.push(['Estimate', `≈${Math.floor(best * 0.5)} Drift engines safely in real time (half the offline figure)`]);
      table('#benchT', rows);
      report.benchmark = { engine: 'drift v0 (8 voices, 128 masses)', runs, safeEngines: Math.floor(best * 0.5) };
      updateReport();
    } catch (e) { table('#benchT', [['Error', e.message]]); }
    $('#benchBtn').disabled = false;
  });

  // ---------------- Report ----------------
  $('#copyBtn').addEventListener('click', async () => {
    const text = JSON.stringify(report, null, 2);
    try { await navigator.clipboard.writeText(text); $('#copyMsg').textContent = 'Copied.'; }
    catch {
      const r = document.createRange(); r.selectNodeContents($('#reportPre'));
      const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r);
      $('#copyMsg').textContent = 'Copy blocked here: the report is selected, so copy it by hand.';
    }
  });

  // Sandboxed previews block the microphone.
  (async () => {
    let blocked = !navigator.mediaDevices?.getUserMedia;
    try { const st = await navigator.permissions?.query({ name: 'microphone' }); if (st?.state === 'denied') blocked = true; } catch {}
    if (framed && !document.featurePolicy?.allowsFeature?.('microphone')) blocked = blocked || (document.featurePolicy ? true : false);
    if (blocked) { $('#sandbox').hidden = false; $('#micBtn').disabled = true; $('#tapPad').textContent = 'Microphone not available here'; }
  })();
  updateReport();
  registerOffline('../../sw.js');
}
