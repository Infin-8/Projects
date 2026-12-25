// Decode a SatNOGS Morse recording outside the browser:  node scripts/cw-check.mjs <audio file> [more files]
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
const req = createRequire(import.meta.url), T = req('../assets/handheld-tuner.js'), D = req('../assets/sat-decode.js');
for (const f of process.argv.slice(2)) {
  const sr = 12000, buf = execFileSync('ffmpeg', ['-v', 'error', '-i', f, '-ac', '1', '-ar', String(sr), '-f', 'f32le', '-'], { maxBuffer: 1 << 28 });
  const x = new Float32Array(buf.buffer, buf.byteOffset, buf.length / 4), t0 = Date.now(), r = D.decodeCW(x, sr, { tuner: T });
  console.log(`${f.split('/').pop()}: ${r.ok ? 'OK' : 'no: ' + (r.reason || 'fragments only')} · tone ${r.tone} Hz (YIN ${r.yinTone}) · ${r.wpm} wpm · dot ${r.dotMs} ms · ${r.letters} letters · ${Date.now() - t0} ms`);
  if (r.text) console.log('  ' + r.text.replace(/\s+/g, ' ').slice(0, 600));
}
