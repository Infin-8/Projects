// A Crowded Sky (L3): one line of history per refresh, and how good the last catalog's predictions were.
//   node scripts/sky-history.mjs --sky NEW.json --prev OLD.json --cc close-calls.json --history history.json --out history.json
// History: objects, Starlink, passes within 5 and 1 km in the next 24 h, the closest debris pass.
// Accuracy (how good are public orbits?): every object whose orbit was updated since the previous catalog is moved
// from its old orbit to its new orbit's epoch, and compared with where the new orbit puts it then. The gap, by how long
// the old orbit had been extrapolated, says how fast public predictions drift. Satellites that manoeuvre in between
// (Starlink does, often) show up as large gaps: that is part of the answer, not an error.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
const arg = k => process.argv.includes(k) ? process.argv[process.argv.indexOf(k) + 1] : null;
const read = (p, dflt) => { try { return p && existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : dflt; } catch (e) { return dflt; } };
const sky = read(arg('--sky')), prev = read(arg('--prev'), null), cc = read(arg('--cc'), null), hist = read(arg('--history'), []);
if (!sky) throw new Error('no --sky');
const LIB = 'https://cdnjs.cloudflare.com/ajax/libs/satellite.js/6.0.0/satellite.min.js';
const mod = { exports: {} }; new Function('module', 'exports', await (await fetch(LIB)).text())(mod, mod.exports); const sat = mod.exports;
const kind = o => 'FCIK'.includes(o[3]) ? 'debris' : /^STARLINK/.test(o[1]) ? 'starlink' : 'other';
const rec = o => { const [norad, , , , epoch, n, e, i, raan, argp, M, bstar, ndot, nddot] = o;
  return sat.json2satrec({ NORAD_CAT_ID: norad, EPOCH: new Date(epoch * 1000).toISOString().slice(0, -1), MEAN_MOTION: n, ECCENTRICITY: e, INCLINATION: i,
    RA_OF_ASC_NODE: raan, ARG_OF_PERICENTER: argp, MEAN_ANOMALY: M, BSTAR: bstar, MEAN_MOTION_DOT: ndot, MEAN_MOTION_DDOT: nddot }); };

// how far the previous catalog's predictions were off, by kind and by how long they had been extrapolated
let accuracy = null;
if (prev && prev.fetched !== sky.fetched) {
  const old = new Map(prev.objects.map(o => [o[0], o])), BINS = [[0, 12], [12, 24], [24, 48], [48, 1e9]], gaps = {};
  for (const o of sky.objects) {
    const p = old.get(o[0]); if (!p || o[4] <= p[4] + 60) continue;   // not updated since the last catalog
    let a, b; try { const t = new Date(o[4] * 1000); a = sat.propagate(rec(p), t).position; b = sat.propagate(rec(o), t).position; } catch (e) { continue; }
    if (!a || !b || !isFinite(a.x) || !isFinite(b.x)) continue;
    const km = Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z), h = (o[4] - p[4]) / 3600, bin = BINS.find(([lo, hi]) => h >= lo && h < hi);
    const key = `${kind(o)}:${bin[0]}-${bin[1] > 1e8 ? '' : bin[1]}h`; (gaps[key] = gaps[key] || []).push(km);
  }
  const q = (xs, f) => { const s = xs.slice().sort((x, y) => x - y); return +s[Math.min(s.length - 1, Math.floor(f * s.length))].toFixed(2); };
  accuracy = Object.fromEntries(Object.entries(gaps).filter(([, xs]) => xs.length >= 5).map(([k, xs]) => [k, { n: xs.length, median: q(xs, 0.5), p90: q(xs, 0.9) }]));
}
const count = t => sky.objects.filter(o => kind(o) === t).length;
const row = { at: sky.fetched, objects: sky.objects.length, starlink: count('starlink'), debris: count('debris'),
  ...(cc ? { within5: cc.counts.within5, within1: cc.counts.within1, closest: cc.events[0] && { miss: cc.events[0].miss, a: cc.events[0].a.name, b: cc.events[0].b.name },
    closestDebris: cc.debris && cc.debris[0] && { miss: cc.debris[0].miss, a: cc.debris[0].a.name, b: cc.debris[0].b.name } } : {}),
  ...(accuracy ? { accuracy } : {}) };
const out = hist.filter(r => r.at !== row.at).concat(row).slice(-4000);   // about 2.7 years at four runs a day
writeFileSync(arg('--out') || 'history.json', JSON.stringify(out));
console.log(`history: ${out.length} rows; this run: ${row.objects} objects, ${row.within5 ?? '-'} within 5 km`);
if (accuracy) for (const [k, v] of Object.entries(accuracy).sort()) console.log(`  ${k.padEnd(18)} n=${String(v.n).padStart(5)}  median ${v.median} km  p90 ${v.p90} km`);
