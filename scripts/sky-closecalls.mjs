// A Crowded Sky (L3): the closest approaches of the next 24 hours, screened from the catalog.
//   node scripts/sky-closecalls.mjs --in sky.json --out close-calls.json
// Every object is moved with SGP4 (satellite.js 6.0.0, the same file the exhibit loads) in 20-second steps. At each
// step, objects go into 160 km cubes (a spatial hash) and each pair in the same or a neighbouring cube gets a
// straight-line closest approach within ±10 s: t = −(r·v)/|v|², miss = |r + v t|. A cube of 160 km catches any pair
// that closes to within 5 km inside the step at up to 15 km/s. Pairs moving together (under 0.5 km/s: docked modules,
// launch-mates, formations) are left out: a close call is two objects passing. Each pair keeps its closest pass.
// Screening, not a forecast: public orbits are good to about a kilometre, and errors grow with time from each orbit's epoch.
import { readFileSync, writeFileSync } from 'node:fs';
const arg = k => process.argv.includes(k) ? process.argv[process.argv.indexOf(k) + 1] : null;
const IN = arg('--in') || new URL('../assets/sky-snapshot.json', import.meta.url), OUT = arg('--out') || new URL('../assets/close-calls-snapshot.json', import.meta.url);
const LIB = 'https://cdnjs.cloudflare.com/ajax/libs/satellite.js/6.0.0/satellite.min.js';
const HOURS = 24, DT = 20, MISS = 5, VMIN = 0.5, CELL = 160, KEEP = 60;
// craft whose every pass is kept, so "is the ISS near anything?" has an answer (the ISS, Tiangong, Hubble)
const WATCH = { 25544: 'ISS', 48274: 'Tiangong', 20580: 'Hubble' };
// the geostationary belt: neighbours there drift past at metres a second, so the speed filter would hide them; they get
// their own list (within GEO_MISS km, any speed), docked (under 0.5 km) or sharing a slot
const GEO_MISS = 10;

const mod = { exports: {} };
new Function('module', 'exports', await (await fetch(LIB)).text())(mod, mod.exports);
const sat = mod.exports;
const d = JSON.parse(readFileSync(IN, 'utf8'));
const recs = [], meta = [];
for (const [norad, name, launch, type, epoch, n, e, i, raan, argp, M, bstar, ndot, nddot] of d.objects) {
  try {
    recs.push(sat.json2satrec({ NORAD_CAT_ID: norad, EPOCH: new Date(epoch * 1000).toISOString().slice(0, -1), MEAN_MOTION: n, ECCENTRICITY: e, INCLINATION: i,
      RA_OF_ASC_NODE: raan, ARG_OF_PERICENTER: argp, MEAN_ANOMALY: M, BSTAR: bstar, MEAN_MOTION_DOT: ndot, MEAN_MOTION_DDOT: nddot }));
    meta.push({ norad, name, type: type === 'P' && /^STARLINK/.test(name) ? 'S' : type, geo: n > 0.9 && n < 1.1 && e < 0.05 });
  } catch (err) { /* an element set SGP4 can't start from */ }
}
const N = recs.length, P = new Float64Array(N * 3), V = new Float64Array(N * 3), ok = new Uint8Array(N);
const start = Math.ceil(Date.now() / 60000) * 60000, steps = HOURS * 3600 / DT;
const NB = [[0, 0, 0]];
for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) if (dx > 0 || (dx === 0 && (dy > 0 || (dy === 0 && dz > 0)))) NB.push([dx, dy, dz]);
const best = new Map(), geoBest = new Map();   // pair key → closest pass
let checked = 0;
const t0 = performance.now();
for (let s = 0; s <= steps; s++) {
  const when = new Date(start + s * DT * 1000);
  for (let i = 0; i < N; i++) {
    let pv = null; try { pv = sat.propagate(recs[i], when); } catch (e) { pv = null; }
    if (pv && pv.position && isFinite(pv.position.x)) { P[i * 3] = pv.position.x; P[i * 3 + 1] = pv.position.y; P[i * 3 + 2] = pv.position.z; V[i * 3] = pv.velocity.x; V[i * 3 + 1] = pv.velocity.y; V[i * 3 + 2] = pv.velocity.z; ok[i] = 1; } else ok[i] = 0;
  }
  const OFF = 500, W = 1000, m = new Map();
  for (let i = 0; i < N; i++) {
    if (!ok[i]) continue;
    const k = (Math.floor(P[i * 3] / CELL) + OFF) * W * W + (Math.floor(P[i * 3 + 1] / CELL) + OFF) * W + (Math.floor(P[i * 3 + 2] / CELL) + OFF);
    const l = m.get(k); if (l) l.push(i); else m.set(k, [i]);
  }
  for (const [k, list] of m) for (const [dx, dy, dz] of NB) {
    const l2 = m.get(k + dx * W * W + dy * W + dz); if (!l2) continue;
    const own = !dx && !dy && !dz;
    for (const i of list) for (const j of l2) {
      if (own && j <= i) continue; checked++;
      const rx = P[j * 3] - P[i * 3], ry = P[j * 3 + 1] - P[i * 3 + 1], rz = P[j * 3 + 2] - P[i * 3 + 2];
      const vx = V[j * 3] - V[i * 3], vy = V[j * 3 + 1] - V[i * 3 + 1], vz = V[j * 3 + 2] - V[i * 3 + 2];
      const v2 = vx * vx + vy * vy + vz * vz, vrel = Math.sqrt(v2);
      if (vrel < VMIN) {   // moving together: only kept in the geostationary belt
        if (!(meta[i].geo && meta[j].geo)) continue;
        const t = v2 ? Math.max(-DT / 2, Math.min(DT / 2, -(rx * vx + ry * vy + rz * vz) / v2)) : 0, miss = Math.hypot(rx + vx * t, ry + vy * t, rz + vz * t);
        if (miss > GEO_MISS) continue;
        const a = Math.min(meta[i].norad, meta[j].norad), b = Math.max(meta[i].norad, meta[j].norad), key = a * 1e6 + b, prev = geoBest.get(key);
        if (!prev || miss < prev.miss) geoBest.set(key, { miss, vrel, at: when.getTime() + t * 1000, i, j });
        continue;
      }
      const t = Math.max(-DT / 2, Math.min(DT / 2, -(rx * vx + ry * vy + rz * vz) / v2));
      const miss = Math.hypot(rx + vx * t, ry + vy * t, rz + vz * t);
      if (miss > MISS) continue;
      const a = Math.min(meta[i].norad, meta[j].norad), b = Math.max(meta[i].norad, meta[j].norad), key = a * 1e6 + b, prev = best.get(key);
      if (!prev || miss < prev.miss) best.set(key, { miss, vrel, at: when.getTime() + t * 1000, i, j });
    }
  }
}
const ms = performance.now() - t0;
const side = i => ({ norad: meta[i].norad, name: meta[i].name, type: meta[i].type });
const events = [...best.values()].sort((p, q) => p.miss - q.miss);
const ev = e => ({ at: new Date(e.at).toISOString(), miss: +e.miss.toFixed(2), speed: +e.vrel.toFixed(2), a: side(e.i), b: side(e.j) });
const out = { v: 1, generated: new Date().toISOString(), catalog: d.fetched, from: new Date(start).toISOString(), to: new Date(start + HOURS * 3600e3).toISOString(),
  method: `SGP4 every ${DT} s for ${HOURS} h; ${CELL} km spatial hash; straight-line closest approach within each step; relative speed at least ${VMIN} km/s; miss at most ${MISS} km`,
  objects: N, counts: { within5: events.length, within1: events.filter(e => e.miss <= 1).length },
  events: events.slice(0, KEEP).map(ev),
  debris: events.filter(e => 'FCIK'.includes(meta[e.i].type) || 'FCIK'.includes(meta[e.j].type)).slice(0, 20).map(ev),
  geo: [...geoBest.values()].sort((p, q) => p.miss - q.miss).slice(0, 30).map(e => ({ ...ev(e), speed: +e.vrel.toFixed(4), kind: e.miss < 0.5 ? 'docked' : 'slot-sharing' })),
  geoObjects: meta.filter(m => m.geo).length,
  watch: Object.fromEntries(Object.entries(WATCH).map(([id, label]) => [label, events.filter(e => meta[e.i].norad === +id || meta[e.j].norad === +id).slice(0, 20).map(ev)])) };
writeFileSync(OUT, JSON.stringify(out));
console.log(`${N} objects, ${steps + 1} steps, ${(checked / 1e6).toFixed(1)}M pair checks, ${(ms / 1000).toFixed(0)} s: ${out.counts.within5} close calls within ${MISS} km (${out.counts.within1} within 1 km)`);
for (const e of out.events.slice(0, 8)) console.log(`  ${e.at.slice(11, 16)} UTC  ${e.miss.toFixed(2)} km  ${e.speed.toFixed(1)} km/s  ${e.a.name} · ${e.b.name}`);
