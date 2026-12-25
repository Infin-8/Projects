/* Listening In: what a satellite's Morse beacon says (2026-12-25).
   decodeCW(samples, sampleRate) reads a whole SatNOGS recording and returns the beacon's tone, its speed and the letters it sent,
   each with the time it ended, so the hall can type them out in step with the sound.
     1. The tone: the frequency that most often stands out between 400 and 1,600 Hz, measured with STEADYWATCH™ HANDHELD's
        YIN pitch finder (assets/handheld-tuner.js) on the frames where it is clear; then followed second by second, since a
        small leftover Doppler shift moves it.
     2. On and off: the tone's strength every 5 ms (Goertzel), against a threshold halfway between the noise and the tone,
        both measured over the last few seconds.
     3. Dots and dashes: the dot length is learned from the beeps themselves (the shorter of two clusters), so any speed works.
     4. Letters: International Morse; gaps of about 3 dots end a letter, about 7 a word.
   Speeds outside 4–40 wpm are noise, not keying. Weak passes give fragments or nothing, and the hall says so: decoding never invents letters it didn't hear.
   Runs in a Web Worker for the hall (assets/sat-decode-worker.js) and in Node (scripts/cw-check.mjs). */
(function (root) {
  const MORSE = { '.-': 'A', '-...': 'B', '-.-.': 'C', '-..': 'D', '.': 'E', '..-.': 'F', '--.': 'G', '....': 'H', '..': 'I', '.---': 'J', '-.-': 'K', '.-..': 'L', '--': 'M',
    '-.': 'N', '---': 'O', '.--.': 'P', '--.-': 'Q', '.-.': 'R', '...': 'S', '-': 'T', '..-': 'U', '...-': 'V', '.--': 'W', '-..-': 'X', '-.--': 'Y', '--..': 'Z',
    '-----': '0', '.----': '1', '..---': '2', '...--': '3', '....-': '4', '.....': '5', '-....': '6', '--...': '7', '---..': '8', '----.': '9',
    '.-.-.-': '.', '--..--': ',', '..--..': '?', '-..-.': '/', '-...-': '=', '.-.-.': '+', '-....-': '-', '.--.-.': '@', '---...': ':', '-.--.': '(', '-.--.-': ')' };

  function goertzel(x, s, e, f, sr) { const w = 2 * Math.PI * f / sr, c = 2 * Math.cos(w); let a = 0, b = 0; for (let i = s; i < e; i++) { const t = x[i] + c * a - b; b = a; a = t; } return Math.max(0, a * a + b * b - c * a * b); }
  function percentile(arr, p) { const a = Array.from(arr).sort((u, v) => u - v); return a.length ? a[Math.min(a.length - 1, Math.floor(p * a.length))] : 0; }

  function decodeCW(x, sr, opt = {}) {
    const T = opt.tuner || root.HandheldTuner;
    const HOP = Math.round(sr * 0.005), WIN = Math.round(sr * 0.03), frames = Math.floor((x.length - WIN) / HOP);
    if (frames < 400) return { ok: false, reason: 'too short' };
    // 1. the tone: which 10 Hz step most often dominates a 20 ms frame (coarse), then HANDHELD's YIN on those frames
    const steps = []; for (let f = 400; f <= 1600; f += 10) steps.push(f);
    const blk = Math.round(sr * 0.02), nb = Math.floor(x.length / blk), wins = new Float64Array(steps.length), every = Math.max(1, Math.floor(nb / 3000));
    for (let k = 0; k < nb; k += every) {
      let best = -1, bp = 0, tot = 0;
      for (let j = 0; j < steps.length; j++) { const p = goertzel(x, k * blk, k * blk + blk, steps[j], sr); tot += p; if (p > bp) { bp = p; best = j; } }
      if (best >= 0 && bp > 4 * tot / steps.length) wins[best]++;
    }
    let jb = 0; for (let j = 1; j < steps.length; j++) if (wins[j] + (wins[j - 1] || 0) + (wins[j + 1] || 0) > wins[jb] + (wins[jb - 1] || 0) + (wins[jb + 1] || 0)) jb = j;
    if (wins[jb] < 15) return { ok: false, reason: 'no steady tone' };
    let tone = steps[jb], yinTone = null;
    if (T) {   // HANDHELD's YIN on the frames where that tone stands out: the tone's pitch, to a fraction of a hertz
      const W = Math.round(T.YIN_WINDOW * sr / T.RATE), need = W + Math.floor(sr / 300), got = [];
      for (let k = 0; k < nb && got.length < 200; k += every) {
        const s = k * blk; if (s + need > x.length) break;
        if (goertzel(x, s, s + blk, tone, sr) < 4 * goertzel(x, s, s + blk, tone + 150, sr)) continue;
        const r = T.yin(x.subarray(s, s + need), sr, { window: W, minHz: 300, maxHz: 2000 });
        if (r && r[1] > 0.7 && Math.abs(r[0] - tone) < 40) got.push(r[0]);
      }
      if (got.length >= 5) { got.sort((a, b) => a - b); yinTone = got[got.length >> 1]; tone = yinTone; }
    }
    // the tone, followed second by second (leftover Doppler moves it a little)
    const secs = Math.ceil(x.length / sr), track = new Float64Array(secs);
    let cur = tone;
    for (let s = 0; s < secs; s++) {
      let bf = cur, bp = 0;
      for (let f = cur - 30; f <= cur + 30; f += 5) { const p = goertzel(x, s * sr, Math.min(x.length, (s + 1) * sr), f, sr); if (p > bp) { bp = p; bf = f; } }
      const ref = goertzel(x, s * sr, Math.min(x.length, (s + 1) * sr), cur + 200, sr);
      if (bp > 3 * ref) cur = Math.max(tone - 80, Math.min(tone + 80, bf));
      track[s] = cur;
    }
    // 2. on and off: tone strength every 5 ms against the noise just beside it
    const env = new Float64Array(frames);
    for (let k = 0; k < frames; k++) { const s = k * HOP, f = track[Math.min(secs - 1, Math.floor(s / sr))]; env[k] = Math.sqrt(goertzel(x, s, s + WIN, f, sr)); }
    for (let k = frames - 1; k >= 2; k--) env[k] = (env[k] + env[k - 1] + env[k - 2]) / 3;   /* a 15 ms running mean steadies the flutter */
    const on = new Uint8Array(frames), snr = new Float32Array(frames), span = Math.round(4 / 0.005);
    let state = 0;
    for (let k = 0; k < frames; k += 50) {
      const a = Math.max(0, k - span), b = Math.min(frames, k + span), seg = env.subarray(a, b);
      const lo = percentile(seg, 0.2), hi = percentile(seg, 0.95);
      const usable = hi > 6 * lo && hi > 0;   /* noise alone reaches about 3.7 */
      for (let i = k; i < Math.min(frames, k + 50); i++) {
        snr[i] = lo > 0 ? hi / lo : 0;
        if (!usable) { on[i] = 0; state = 0; continue; }
        const up = lo + 0.55 * (hi - lo), down = lo + 0.35 * (hi - lo);
        state = state ? (env[i] > down ? 1 : 0) : (env[i] > up ? 1 : 0); on[i] = state;
      }
    }
    // runs of on and off, in frames; the dot length from the marks (the shorter of two clusters, by 1-D k-means on log length)
    const runs = []; let k0 = 0;
    for (let k = 1; k <= frames; k++) if (k === frames || on[k] !== on[k0]) { runs.push([on[k0], k - k0, k0]); k0 = k; }
    /* under 20 ms is flutter, not a dot; learn the speed from the clearest stretches, where the tone stands well above the noise */
    const beeps = runs.filter(r => r[0] && r[1] >= 4 && r[1] < 120), clear = beeps.filter(r => snr[r[2]] > 12);
    const marks = (clear.length >= 20 ? clear : beeps).map(r => Math.log(r[1]));
    if (marks.length < 8) return { ok: false, reason: 'too few beeps', tone: Math.round(tone * 10) / 10, yinTone: yinTone && Math.round(yinTone * 10) / 10 };
    let c1 = Math.min(...marks), c2 = Math.max(...marks);
    for (let it = 0; it < 20; it++) { const A = [], B = []; for (const m of marks) (Math.abs(m - c1) <= Math.abs(m - c2) ? A : B).push(m); if (A.length) c1 = A.reduce((s, v) => s + v, 0) / A.length; if (B.length) c2 = B.reduce((s, v) => s + v, 0) / B.length; }
    let dot = Math.exp(c1); const dash = Math.exp(c2);
    if (dash / dot < 2 || dash / dot > 5) dot = Math.min(dot, dash / 3);   // one cluster only (all dots or all dashes): assume the usual 1:3
    const wpm = 1.2 / (dot * 0.005);
    if (wpm > 40 || wpm < 4) return { ok: false, reason: 'no clear keying', tone: Math.round(tone * 10) / 10, yinTone: yinTone && Math.round(yinTone * 10) / 10, wpm: Math.round(wpm) };   /* satellite beacons key at about 5 to 30 wpm */
    // 3–4. symbols, letters, words, each letter stamped with the time it ended
    const out = []; let sym = '';
    const flush = (endFrame, word) => { if (sym) { const ch = MORSE[sym]; out.push({ t: endFrame * HOP / sr, c: ch || '·', code: sym }); sym = ''; } if (word && out.length && out[out.length - 1].c !== ' ') out.push({ t: endFrame * HOP / sr, c: ' ' }); };
    for (const [isOn, len, at] of runs) {
      if (isOn) { if (len < Math.max(2, dot * 0.3)) continue; sym += len < dot * 2 ? '.' : '-'; if (sym.length > 7) sym = sym.slice(-7); }
      else if (len > dot * 5) flush(at, true);
      else if (len > dot * 2) flush(at, false);
    }
    flush(frames, false);
    const letters = out.filter(e => e.c !== ' ' && e.c !== '·').length;
    return { ok: letters >= 3, tone: Math.round(tone * 10) / 10, yinTone: yinTone && Math.round(yinTone * 10) / 10, wpm: Math.round(wpm), dotMs: Math.round(dot * 5), letters, text: out.map(e => e.c).join(''), chars: out };
  }

  const api = { decodeCW, MORSE };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.SatDecode = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
