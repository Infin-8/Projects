// A Crowded Sky (L3): one snapshot of the public satellite catalog, for the exhibit's globe.
// Fetches CelesTrak's GP data (from the U.S. Space Force catalog) for every active satellite and the four
// big debris clouds, and keeps only what SGP4 needs to compute positions, plus name, launch and type:
//   node scripts/sky-snapshot.mjs              → assets/sky-snapshot.json
//   node scripts/sky-snapshot.mjs --from DIR   the same from saved downloads (DIR/g.<group>.json)
//   node scripts/sky-snapshot.mjs --out FILE   write somewhere else (the GitHub Action writes a temp file and uploads it to KV)
// CelesTrak asks for gentle use: this makes five requests. It refuses a group it already served you in the
// last 2 hours (the data only updates every 2 hours), so save the downloads if you need to run it twice.
import { writeFileSync, readFileSync } from 'node:fs';
const from = process.argv.includes('--from') ? process.argv[process.argv.indexOf('--from') + 1] : null;

const GROUPS = [['active', 'P'], ['fengyun-1c-debris', 'F'], ['cosmos-2251-debris', 'C'], ['iridium-33-debris', 'I'], ['cosmos-1408-debris', 'K']];
const OUT = process.argv.includes('--out') ? process.argv[process.argv.indexOf('--out') + 1] : new URL('../assets/sky-snapshot.json', import.meta.url);
const round = (x, d) => Number(Number(x).toFixed(d));

const objects = [], counts = {}, seen = new Set();
for (const [group, type] of GROUPS) {
  let list;
  if (from) list = JSON.parse(readFileSync(`${from}/g.${group}.json`, 'utf8'));
  else {
    const r = await fetch(`https://celestrak.org/NORAD/elements/gp.php?GROUP=${group}&FORMAT=json`, { headers: { 'User-Agent': 'quantum-hall-sky-snapshot' } });
    const text = await r.text();
    if (!r.ok || !text.startsWith('[')) throw new Error(`${group}: HTTP ${r.status}: ${text.slice(0, 160)}`);
    list = JSON.parse(text);
  }
  counts[group] = list.length;
  for (const o of list) {
    if (seen.has(o.NORAD_CAT_ID)) continue; seen.add(o.NORAD_CAT_ID);
    // [norad, name, launch id, type, epoch (unix seconds), mean motion, eccentricity, inclination, RAAN, arg of perigee, mean anomaly, B*, ndot, nddot]
    objects.push([o.NORAD_CAT_ID, o.OBJECT_NAME, o.OBJECT_ID, type, round(Date.parse(o.EPOCH + 'Z') / 1000, 3),
      round(o.MEAN_MOTION, 8), round(o.ECCENTRICITY, 7), round(o.INCLINATION, 4), round(o.RA_OF_ASC_NODE, 4), round(o.ARG_OF_PERICENTER, 4),
      round(o.MEAN_ANOMALY, 4), Number(Number(o.BSTAR).toPrecision(5)), Number(Number(o.MEAN_MOTION_DOT).toPrecision(5)), Number(Number(o.MEAN_MOTION_DDOT).toPrecision(5))]);
  }
}
// refuse to publish something broken: a short catalog, or one whose orbits are too old to mean much
const newest = Math.max(...objects.map(o => o[4])) * 1000;
if (objects.length < 15000) throw new Error(`only ${objects.length} objects: not publishing`);
if (Date.now() - newest > 3 * 86400e3) throw new Error(`newest orbit is from ${new Date(newest).toISOString()}: not publishing`);
const out = { v: 1, fetched: new Date().toISOString(), source: 'CelesTrak GP data (celestrak.org), from the U.S. Space Force public catalog',
  groups: counts, fields: ['norad', 'name', 'launch', 'type', 'epoch', 'n', 'e', 'i', 'raan', 'argp', 'M', 'bstar', 'ndot', 'nddot'],
  types: { P: 'active satellite', F: 'Fengyun-1C debris (2007 anti-satellite test)', C: 'Cosmos 2251 debris (2009 collision)', I: 'Iridium 33 debris (2009 collision)', K: 'Cosmos 1408 debris (2021 anti-satellite test)' },
  objects };
writeFileSync(OUT, JSON.stringify(out));
console.log(`${objects.length} objects`, counts, `${(JSON.stringify(out).length / 1e6).toFixed(2)} MB`);
