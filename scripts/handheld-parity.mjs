// Does assets/handheld-tuner.js read what music-ear's Python ports of HANDHELD read?
//   node scripts/handheld-parity.mjs <audio file>      (needs ffmpeg, uv and ~/Projects/music-ear)
// YIN on every tuner frame of the audio (resampled to 22,050 Hz, HANDHELD's settings) and on synthetic tones; the
// VibratoTracker on 400 random pitch sequences (vibrato, straight notes, slides, jumps, gaps, jitter); detect() on a sweep.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
const T = createRequire(import.meta.url)('../assets/handheld-tuner.js');
const dir = mkdtempSync(join(tmpdir(), 'hh-parity-')), ME = join(homedir(), 'Projects/music-ear');
const audio = process.argv[2]; if (!audio) { console.error('usage: node scripts/handheld-parity.mjs <audio file>'); process.exit(2); }
// 1. the audio, mono at 22,050 Hz, plus synthetic tones appended (a pure 440, a 1,200 Hz tone with harmonics, a noisy 220)
execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', audio, '-t', '60', '-ac', '1', '-ar', String(T.RATE), '-f', 'f32le', join(dir, 'a.f32')]);
const buf = readFileSync(join(dir, 'a.f32')), rec = new Float32Array(buf.buffer, buf.byteOffset, buf.length / 4);
let seed = 42; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const tone = (f, secs, harm, noise) => Float32Array.from({ length: Math.round(secs * T.RATE) }, (_, i) => { let v = 0; for (let h = 1; h <= harm; h++) v += Math.sin(2 * Math.PI * f * h * i / T.RATE) / h; return 0.3 * v + noise * (rnd() * 2 - 1); });
const parts = [rec, tone(440, 2, 1, 0), tone(1200, 2, 4, 0), tone(220, 2, 3, 0.2)], x = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
let o = 0; for (const p of parts) { x.set(p, o); o += p.length; }
writeFileSync(join(dir, 'x.f32'), Buffer.from(x.buffer));
const hop = Math.round(T.RATE / T.READINGS_PER_SECOND), need = T.YIN_WINDOW + Math.floor(T.RATE / T.MIN_HZ), starts = [];
for (let i = 0; i + need <= x.length; i += hop) starts.push(i);
const js = starts.map(i => T.yin(Float64Array.from(x.subarray(i, i + need)), T.RATE));
// 2. vibrato sequences
const seqs = [];
for (let s = 0; s < 400; s++) {
  let t = 0; const out = [];
  for (let k = 0, notes = 1 + Math.floor(rnd() * 4); k < notes; k++) {
    const hz = 110 * 2 ** (Math.floor(rnd() * 36) / 12), rate = 2 + rnd() * 8, depth = rnd() < 0.5 ? 0 : 5 + rnd() * 115, slide = rnd() < 0.67 ? 0 : -200 + rnd() * 400, dur = 0.3 + rnd() * 2.7, start = t, jit = [0, 2, 8][Math.floor(rnd() * 3)];
    while (t - start < dur) { const g = (rnd() + rnd() + rnd() - 1.5) * jit; const c = depth * Math.sin(2 * Math.PI * rate * (t - start)) + slide * (t - start) + g; out.push([+t.toFixed(6), +(hz * 2 ** (c / 1200)).toFixed(5)]); t += 0.038 + rnd() * 0.01; }
    if (rnd() < 0.25) t += 0.3;
  }
  seqs.push(out);
}
writeFileSync(join(dir, 'seqs.json'), JSON.stringify(seqs));
const jsVib = seqs.map(sq => { const tr = new T.VibratoTracker(); return sq.map(([t, hz]) => { const v = tr.add(hz, t); return v ? [v.centreHz, v.depth, v.rate] : null; }); });
const sweep = Array.from({ length: 400 }, (_, i) => 15 * 1.0215 ** i), jsDet = sweep.map(f => T.detect(f));
// 3. the same through music-ear's Python
const py = `
import json, sys, numpy as np
sys.path.insert(0, ${JSON.stringify(ME)})
from music_ear.analyse import yin, RATE, YIN_WINDOW, MIN_HZ
from music_ear.vocal import VibratoTracker
from music_ear.notes import detect
x = np.fromfile(${JSON.stringify(join(dir, 'x.f32'))}, dtype=np.float32).astype(np.float64)
starts = json.loads(sys.argv[1]); need = YIN_WINDOW + int(RATE / MIN_HZ)
Y = [yin(x[i:i + need]) for i in starts]
V = []
for sq in json.load(open(${JSON.stringify(join(dir, 'seqs.json'))})):
    tr = VibratoTracker(); out = []
    for t, hz in sq:
        v = tr.add(hz, t); out.append([v.centre_hz, v.depth, v.rate] if v else None)
    V.append(out)
D = [detect(f) for f in json.loads(sys.argv[2])]
print(json.dumps({"yin": [list(map(float, r)) if r else None for r in Y], "vib": V, "det": D}))
`;
writeFileSync(join(dir, 'p.py'), py);
const P = JSON.parse(execFileSync('uv', ['run', '--directory', ME, 'python', join(dir, 'p.py'), JSON.stringify(starts), JSON.stringify(sweep)], { maxBuffer: 1 << 28 }).toString());
// 4. compare
let yAgree = 0, yBoth = 0, yHzMax = 0, yClMax = 0, yDiff = [];
js.forEach((a, k) => { const b = P.yin[k]; if (!a && !b) { yAgree++; return; } if (a && b) { yBoth++; const dh = Math.abs(1200 * Math.log2(a[0] / b[0])); yHzMax = Math.max(yHzMax, dh); yClMax = Math.max(yClMax, Math.abs(a[1] - b[1])); if (dh < 0.01) yAgree++; else yDiff.push(k); return; } yDiff.push(k); });
let vAgree = 0, vTotal = 0, vMax = 0;
jsVib.forEach((sq, s) => sq.forEach((a, i) => { const b = P.vib[s][i]; vTotal++; if (!a && !b) { vAgree++; return; } if (a && b) { const e = Math.max(Math.abs(1200 * Math.log2(a[0] / b[0])), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2])); vMax = Math.max(vMax, e); if (e < 1e-6) vAgree++; } }));
let dAgree = 0; jsDet.forEach((a, k) => { const b = P.det[k]; if ((!a && !b) || (a && b && a.name === b.name && a.midi === b.midi && Math.abs(a.cents - b.cents) <= 0.1)) dAgree++; });
const vocal = js.slice(0, Math.floor(rec.length / hop)).filter(Boolean).length;
console.log(`YIN: ${yAgree}/${js.length} frames agree (both found a pitch on ${yBoth}; the recording had a pitch on ${vocal} of its frames); largest difference ${yHzMax.toFixed(6)} cents, clarity ${yClMax.toExponential(1)}${yDiff.length ? `; differ at frames ${yDiff.slice(0, 8).join(', ')}` : ''}`);
console.log(`VibratoTracker: ${vAgree}/${vTotal} readings agree across 400 sequences; largest difference ${vMax.toExponential(1)}`);
console.log(`detect: ${dAgree}/${sweep.length} frequencies agree`);
process.exit(yDiff.length || vAgree !== vTotal || dAgree !== sweep.length ? 1 : 0);
