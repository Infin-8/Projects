// A Crowded Sky (L3): who's docked to what, and a log of arrivals and departures.
//   node scripts/sky-docking.mjs --sky sky.json --prev docking.json --out docking.json
// Docked craft fly as one, so their public orbits put them within metres of each other. At the run's time, every object is
// moved with SGP4. A station's modules belong to it by name; a named visiting vehicle (Soyuz, Progress, Crew Dragon, Cygnus,
// Shenzhou, Tianzhou...) within 5 km of a module at under 10 m/s is docked there; a servicing craft (MEV) likewise on a
// geostationary satellite. Anything else within 0.5 km and 5 m/s is a formation (one launch) or 'together', not a docking. Comparing with the previous run gives arrivals and departures; a change is only logged once two
// runs in a row agree, because the catalog can lag (a new arrival sometimes keeps its own orbit for a while).
// Dates are "first seen in the catalog", hours to a day after the event, never the exact moment.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
const arg = k => process.argv.includes(k) ? process.argv[process.argv.indexOf(k) + 1] : null;
const read = (p, dflt) => { try { return p && existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : dflt; } catch (e) { return dflt; } };
const sky = read(arg('--sky')), prev = read(arg('--prev'), null);
if (!sky) throw new Error('no --sky');
const LIB = 'https://cdnjs.cloudflare.com/ajax/libs/satellite.js/6.0.0/satellite.min.js';
const mod = { exports: {} }; new Function('module', 'exports', await (await fetch(LIB)).text())(mod, mod.exports); const sat = mod.exports;
const VISITOR = /\b(SOYUZ|PROGRESS|DRAGON|CYGNUS|SHENZHOU|TIANZHOU|HTV|KOUNOTORI|STARLINER|DREAM ?CHASER|AXIOM|MENGZHOU|HALO)\b/i;
const SERVICER = /\b(MEV-\d|MRV|MISSION EXTENSION)\b/i;
const now = new Date(), at = now.toISOString();
const objs = [];
for (const [norad, name, launch, , epoch, n, e, i, raan, argp, M, bstar, ndot, nddot] of sky.objects) {
  try {
    const pv = sat.propagate(sat.json2satrec({ NORAD_CAT_ID: norad, EPOCH: new Date(epoch * 1000).toISOString().slice(0, -1), MEAN_MOTION: n, ECCENTRICITY: e, INCLINATION: i,
      RA_OF_ASC_NODE: raan, ARG_OF_PERICENTER: argp, MEAN_ANOMALY: M, BSTAR: bstar, MEAN_MOTION_DOT: ndot, MEAN_MOTION_DDOT: nddot }), now);
    if (pv && pv.position && isFinite(pv.position.x)) objs.push({ norad, name, launch, geo: n > 0.9 && n < 1.1, p: pv.position, v: pv.velocity });
  } catch (err) { /* not propagable */ }
}
// groups: 1 km cells, pairs within 0.5 km and 5 m/s, joined with union-find
const parent = objs.map((_, k) => k), find = k => parent[k] === k ? k : (parent[k] = find(parent[k]));
const cells = new Map(), key = (x, y, z) => `${x},${y},${z}`;
objs.forEach((o, k) => { const c = key(Math.floor(o.p.x), Math.floor(o.p.y), Math.floor(o.p.z)); (cells.get(c) || cells.set(c, []).get(c)).push(k); });
for (const [c, list] of cells) {
  const [x, y, z] = c.split(',').map(Number);
  for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) for (const b of cells.get(key(x + dx, y + dy, z + dz)) || []) for (const a of list) {
    if (b <= a) continue; const A = objs[a], B = objs[b];
    if (Math.hypot(A.p.x - B.p.x, A.p.y - B.p.y, A.p.z - B.p.z) < 0.5 && Math.hypot(A.v.x - B.v.x, A.v.y - B.v.y, A.v.z - B.v.z) * 1000 < 5) parent[find(a)] = find(b);
  }
}
const byRoot = {}; objs.forEach((o, k) => (byRoot[find(k)] = byRoot[find(k)] || []).push(o));
// Stations by name: a station's modules are one station wherever their separately published orbits put them (elements from
// different days can sit half a kilometre or more apart). A named visiting vehicle within 5 km of any module, at under 10 m/s,
// is docked there; a servicing craft the same against a geostationary satellite. Both bounds are loose for the catalog's
// epoch differences and nowhere near a real fly-by, which passes at kilometres a second.
const near = (A, B) => Math.hypot(A.p.x - B.p.x, A.p.y - B.p.y, A.p.z - B.p.z) < 5 && Math.hypot(A.v.x - B.v.x, A.v.y - B.v.y, A.v.z - B.v.z) * 1000 < 10;
const side = o => ({ norad: o.norad, name: o.name, launch: o.launch });
const STATIONS = [{ name: 'ISS', host: 25544, modules: /^(ISS \(|POISK|NAUKA)/i }, { name: 'Tiangong', host: 48274, modules: /^CSS \(/i }];
const groups = [], attached = {}, taken = new Set();   // attached: visiting or servicing craft → its host's catalog number
for (const st of STATIONS) {
  const modules = objs.filter(o => st.modules.test(o.name)); if (!modules.length) continue;
  const host = modules.find(o => o.norad === st.host) || modules[0];
  const visitors = objs.filter(o => VISITOR.test(o.name) && !modules.includes(o) && modules.some(m => near(o, m)));
  groups.push({ kind: 'station', name: st.name, host: side(host), modules: modules.map(side), visitors: visitors.map(side) });
  for (const o of [...modules, ...visitors]) taken.add(o.norad);
  for (const o of visitors) attached[o.norad] = host.norad;
}
for (const sv of objs.filter(o => SERVICER.test(o.name))) {
  const host = objs.find(o => o !== sv && o.geo && !SERVICER.test(o.name) && near(sv, o)); if (!host) continue;
  groups.push({ kind: 'servicing', name: host.name, host: side(host), modules: [side(host)], visitors: [side(sv)], geo: true });
  taken.add(sv.norad); taken.add(host.norad); attached[sv.norad] = host.norad;
}
// anything else flying as one (0.5 km, 5 m/s): satellites from one launch in formation, or craft together for another reason
for (const g of Object.values(byRoot).filter(g => g.length > 1 && !g.some(o => taken.has(o.norad))))
  groups.push({ kind: new Set(g.map(o => o.launch.slice(0, 8))).size === 1 ? 'formation' : 'together', name: g[0].name, host: side(g[0]), modules: g.map(side), visitors: [] });
const order = { station: 0, servicing: 1, together: 2, formation: 3 };
groups.sort((a, b) => order[a.kind] - order[b.kind] || b.modules.length + b.visitors.length - a.modules.length - a.visitors.length);
// arrivals and departures, confirmed by two runs in a row
const names = Object.fromEntries(objs.map(o => [o.norad, o.name]));
const hostName = id => { const g = groups.find(g => g.host.norad === +id); return g ? g.name : (prev && prev.names && prev.names[id]) || names[id] || String(id); };
const before = prev ? prev.attached || {} : null, pending = prev ? prev.pending || {} : {}, events = prev ? prev.events || [] : [];
const confirmed = before ? { ...before } : { ...attached }, nextPending = {};
if (before) {
  for (const [id, host] of Object.entries(attached)) if (before[id] !== host) {   // newly docked here
    const p = pending[`a:${id}`];
    if (p && p.host === host) { confirmed[id] = host; events.push({ at: p.seen, type: 'arrived', craft: names[id] || id, host: hostName(host) }); }
    else nextPending[`a:${id}`] = { host, seen: at };
  }
  for (const [id, host] of Object.entries(before)) if (attached[id] !== host) {   // no longer docked there
    const p = pending[`d:${id}`];
    if (p && p.host === host) { delete confirmed[id]; events.push({ at: p.seen, type: 'departed', craft: (prev.names && prev.names[id]) || names[id] || id, host: hostName(host) }); }
    else nextPending[`d:${id}`] = { host, seen: at };
  }
}
const out = { v: 1, at, catalog: sky.fetched, since: prev ? prev.since : at, groups, attached: confirmed, pending: nextPending,
  names: Object.fromEntries(Object.keys({ ...confirmed, ...attached }).map(id => [id, names[id] || (prev && prev.names && prev.names[id]) || id]).concat(groups.map(g => [g.host.norad, g.name]))),
  events: events.slice(-100) };
writeFileSync(arg('--out') || 'docking.json', JSON.stringify(out));
for (const g of groups) console.log(`${g.kind.padEnd(9)} ${g.name}: ${g.modules.length} ${g.kind === 'station' ? 'modules' : 'craft'}${g.visitors.length ? ` + ${g.visitors.map(v => v.name).join(', ')}` : ''}`);
console.log(`pending ${Object.keys(nextPending).length}, events ${out.events.length}, tracking since ${out.since}`);
