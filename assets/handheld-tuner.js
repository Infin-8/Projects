/* STEADYWATCH™ HANDHELD's tuner, in the browser (2026-12-25).
   A line-by-line JavaScript port of music-ear's Python ports (~/Projects/music-ear), which are themselves ported from HANDHELD:
     yin()            music_ear/analyse.py  ← LiveTunerEngine.swift (the YIN pitch finder)
     detect()         music_ear/notes.py    ← NoteDetectionService.swift (the nearest note and cents)
     VibratoTracker   music_ear/vocal.py    ← VibratoTracker.swift (checked against the Swift by parity/vibrato.py)
   scripts/handheld-parity.mjs checks this file against the Python on the same audio and the same pitch sequences.
   HANDHELD's settings are the defaults (a 1,024-sample window at 22,050 Hz, 40 to 1,500 Hz, threshold 0.15); callers at another
   sample rate scale the window to keep its length in time, and may widen the range (Listening In does, to 3 kHz, for satellite
   tones). Loaded by index.html as a classic script; also runs in Node. */
(function (root) {
  const RATE = 22050, YIN_WINDOW = 1024, MIN_HZ = 40.0, MAX_HZ = 1500.0, THRESHOLD = 0.15;
  const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

  // (Hz, clarity 0…1) of the start of x, or null. x needs W + sr/minHz samples.
  function yin(x, sr = RATE, opt = {}) {
    const W = opt.window || YIN_WINDOW, minHz = opt.minHz || MIN_HZ, maxHz = opt.maxHz || MAX_HZ;
    const maxTau = Math.min(Math.floor(sr / minHz), x.length - W), minTau = Math.max(2, Math.floor(sr / maxHz));
    if (maxTau <= minTau + 2) return null;
    const r = new Float64Array(maxTau + 1);
    for (let t = 0; t <= maxTau; t++) { let s = 0; for (let i = 0; i < W; i++) s += x[i] * x[t + i]; r[t] = s; }
    const cum = new Float64Array(W + maxTau + 2);
    for (let i = 0; i < W + maxTau + 1; i++) cum[i + 1] = cum[i] + x[i] * x[i];
    const e0 = cum[W], d = new Float64Array(maxTau + 1).fill(1);
    let running = 0;
    for (let tau = 1; tau <= maxTau; tau++) {
      const diff = Math.max(0, e0 + (cum[tau + W] - cum[tau]) - 2 * r[tau]);
      running += diff;
      d[tau] = running > 0 ? diff * tau / running : 1;
    }
    let tau = minTau;
    while (tau < maxTau && d[tau] >= THRESHOLD) tau++;
    if (tau >= maxTau) {
      let m = minTau; for (let k = minTau + 1; k < maxTau; k++) if (d[k] < d[m]) m = k;
      if (d[m] >= 0.3) return null;
      tau = m;
    }
    while (tau + 1 < maxTau && d[tau + 1] < d[tau]) tau++;
    let t = tau;
    if (tau > 1 && tau + 1 <= maxTau) {
      const a = d[tau - 1], b = d[tau], c = d[tau + 1], den = a - 2 * b + c;
      if (den !== 0) t += 0.5 * (a - c) / den;
    }
    const hz = sr / t;
    if (!(minHz <= hz && hz <= maxHz)) return null;
    return [hz, 1 - d[tau]];
  }

  // the nearest note to a frequency and how far off it is, in cents; null outside 20 Hz to 8 kHz
  function detect(hz, reference = 440.0) {
    if (!(hz >= 20 && hz <= 8000)) return null;
    const m = 69 + 12 * Math.log2(hz / reference), nearest = Math.round(m);
    return { midi: nearest, name: NOTE_NAMES[((nearest % 12) + 12) % 12] + (Math.floor(nearest / 12) - 1), cents: Math.round(1000 * (m - nearest)) / 10, hz: Math.round(hz * 100) / 100 };
  }

  // Calls it vibrato when the pitch crosses its own trend regularly at 3.5–8.5 Hz with a depth of at least ±15 cents (then
  // holds on down to ±10 cents and 3–9 Hz). Centre: the mean pitch over whole cycles; depth: √2 × RMS swing around the trend;
  // rate: cycles per second. Last 1.2 s of readings. Fed raw pitch readings at the tuner's rate, about 23 a second.
  class VibratoTracker {
    constructor() { this.SPAN = 1.2; this.history = []; this.on = false; }
    reset() { this.history = []; this.on = false; }
    add(hz, t) {
      const c = 1200 * Math.log2(hz);
      if (this.history.length) {   // a new note (well beyond any vibrato from the recent mean) starts over
        const mean = this.history.reduce((s, h) => s + h[1], 0) / this.history.length;
        if (Math.abs(c - mean) > 150 || t - this.history[this.history.length - 1][0] > 0.25) this.reset();
      }
      this.history.push([t, c]);
      this.history = this.history.filter(h => t - h[0] <= this.SPAN);
      const h = this.history;
      if (h.length < 12 || t - h[0][0] < 0.7) { this.on = false; return null; }
      // the swing around the note's straight-line trend, so a slow slide isn't taken for vibrato
      const n = h.length, ts = h.map(p => p[0] - h[0][0]), cs = h.map(p => p[1]);
      const mt = ts.reduce((a, b) => a + b, 0) / n, mc = cs.reduce((a, b) => a + b, 0) / n;
      const vt = ts.reduce((s, x) => s + (x - mt) ** 2, 0);
      const slope = vt > 0 ? ts.reduce((s, x, i) => s + (x - mt) * (cs[i] - mc), 0) / vt : 0;
      const swing = ts.map((x, i) => cs[i] - (mc + slope * (x - mt)));
      const depth = Math.SQRT2 * Math.sqrt(swing.reduce((s, v) => s + v * v, 0) / n);
      const crossings = [];
      for (let i = 1; i < n; i++) if ((swing[i - 1] < 0) !== (swing[i] < 0)) crossings.push([i, swing[i] >= 0]);
      if (crossings.length < 3) { this.on = false; return null; }
      const first = crossings[0], same = crossings.filter(x => x[1] === first[1]), last = same[same.length - 1];
      const span = h[last[0]][0] - h[first[0]][0];
      if (span <= 0) { this.on = false; return null; }
      const rate = (same.length - 1) / span;
      // regular, not drifting: the half-cycles mustn't vary wildly
      const halves = []; for (let k = 1; k < crossings.length; k++) halves.push(h[crossings[k][0]][0] - h[crossings[k - 1][0]][0]);
      const avg = halves.reduce((a, b) => a + b, 0) / halves.length;
      const regular = halves.every(x => avg * 0.4 < x && x < avg * 1.8);
      const [minDepth, lo, hi] = this.on ? [10, 3, 9] : [15, 3.5, 8.5];
      this.on = regular && depth >= minDepth && lo <= rate && rate <= hi;
      if (!this.on) return null;
      const whole = h.slice(first[0], last[0]);
      const centre = whole.reduce((s, p) => s + p[1], 0) / whole.length;
      return { centreHz: 2 ** (centre / 1200), depth, rate };
    }
  }

  const api = { RATE, YIN_WINDOW, MIN_HZ, MAX_HZ, THRESHOLD, READINGS_PER_SECOND: 23.4, yin, detect, VibratoTracker };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.HandheldTuner = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
