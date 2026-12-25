// A Crowded Sky (L3): what volunteer SatNOGS ground stations have heard, kept over time.
//   node scripts/sky-radio.mjs --prev radio.json --out radio.json
// Each run fetches the observations SatNOGS marked "good" (a person checked the signal is there) since the last run, politely
// (25 a page, a pause between pages, at most 60 pages), and keeps: for each satellite, when it was last heard, how many times on
// each of the last 14 days and by which stations this week; one history line per run; satellites heard for the first time in
// this log; and satellites that were heard on several days and then fell silent for 14 days. SatNOGS only hears what volunteers
// schedule (mostly amateur and university satellites), so silence is not proof a satellite is dead.
// SatNOGS Network data: Libre Space Foundation, CC BY-SA 4.0.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
const arg = k => process.argv.includes(k) ? process.argv[process.argv.indexOf(k) + 1] : null;
const read = (p, dflt) => { try { return p && existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : dflt; } catch (e) { return dflt; } };
const prev = read(arg('--prev'), null), now = new Date(), DAY = 864e5, day = t => new Date(t).toISOString().slice(0, 10);
// SatNOGS marks an observation good only once it's checked, sometimes hours later, so each run re-reads the last 12 hours and
// skips observations it has already counted (their ids are kept for a day). The first run reads the last 7 hours.
const since = new Date(prev && prev.lastFetch ? Math.max(Date.parse(prev.lastFetch) - 12 * 3600e3, now - 18 * 3600e3) : now - 7 * 3600e3);
const counted = new Map((prev && prev.ids || []).map(([id, t]) => [id, t]));
const sleep = ms => new Promise(r => setTimeout(r, ms));
let url = `https://network.satnogs.org/api/observations/?status=good&format=json&start=${since.toISOString().slice(0, 19)}Z&end=${now.toISOString().slice(0, 19)}Z`;
const obs = []; let pages = 0;
// Politely: a page every 1.5 s. Asked to slow down (429), wait as long as SatNOGS says and try again, up to three times; if it
// still says no, keep what was read: the next run re-reads the last 12 hours anyway.
let stopped = '';
while (url && pages < 60) {
  let r, tries = 0;
  for (;;) {
    r = await fetch(url, { headers: { 'User-Agent': 'quantum-hall-a-crowded-sky (hall.quantumv.dev)' } });
    if (r.status !== 429 || ++tries > 3) break;
    const wait = Math.min(120, Number(r.headers.get('retry-after')) || 30 * tries); console.log(`SatNOGS asks to slow down: waiting ${wait} s`); await sleep(wait * 1000);
  }
  if (!r.ok) { stopped = `stopped early: HTTP ${r.status}`; break; }
  obs.push(...(await r.json())); pages++;
  const next = /<([^>]+)>;\s*rel="next"/.exec(r.headers.get('link') || ''); url = next ? next[1] : null;
  if (url) await sleep(1500);
}
if (stopped && !obs.length && !prev) throw new Error(`SatNOGS: ${stopped}`);   // nothing at all, and nothing to keep
const sats = prev ? prev.sats || {} : {}, newly = prev ? prev.newly || [] : [], quiet = prev ? prev.quiet || [] : [];
const seen = new Set(), stationsNow = new Set();
// the ground stations, for the listening room's map: name, position, when each last recorded, and good recordings per day (14 days)
const stations = prev ? prev.stations || {} : {};
for (const o of obs) {
  if (counted.has(o.id)) continue; counted.set(o.id, Date.parse(o.end || o.start));
  const id = o.norad_cat_id; if (!id) continue;
  const t = Date.parse(o.end || o.start), name = String(o.tle0 || '').replace(/^0 /, '').trim() || `#${id}`;
  let s = sats[id];
  if (!s) { s = sats[id] = { name, first: new Date(t).toISOString(), last: new Date(t).toISOString(), days: {}, st: {} }; if (prev) newly.push({ norad: id, name, at: s.first }); }
  if (t > Date.parse(s.last)) { s.last = new Date(t).toISOString(); s.name = name; }
  s.days[day(t)] = (s.days[day(t)] || 0) + 1;
  if (o.ground_station) {
    s.st[o.ground_station] = day(t); stationsNow.add(o.ground_station);
    const g = stations[o.ground_station] || (stations[o.ground_station] = { name: '', lat: null, lng: null, last: new Date(t).toISOString(), days: {} });
    if (o.station_name) g.name = String(o.station_name).slice(0, 60);
    if (Number.isFinite(o.station_lat) && Number.isFinite(o.station_lng)) { g.lat = Math.round(o.station_lat * 100) / 100; g.lng = Math.round(o.station_lng * 100) / 100; }   // to about a kilometre
    if (t > Date.parse(g.last)) g.last = new Date(t).toISOString();
    g.days[day(t)] = (g.days[day(t)] || 0) + 1;
  }
  seen.add(id);
}
// keep 14 days of counts and a week of stations; flag satellites heard on 3+ days that then went 14 days without a word
for (const [id, s] of Object.entries(sats)) {
  for (const d of Object.keys(s.days)) if (Date.parse(d) < now - 14 * DAY) delete s.days[d];
  for (const [st, d] of Object.entries(s.st)) if (Date.parse(d) < now - 7 * DAY) delete s.st[st];
  const silent = now - Date.parse(s.last) > 14 * DAY;
  if (silent && (s.daysHeard || 0) >= 3 && !s.quiet) { s.quiet = true; quiet.push({ norad: +id, name: s.name, last: s.last }); }
  if (!silent) { s.quiet = false; s.daysHeard = Math.max(s.daysHeard || 0, Object.keys(s.days).length); }
  if (now - Date.parse(s.last) > 120 * DAY) delete sats[id];   // forget satellites silent for four months
}
for (const [id, g] of Object.entries(stations)) {
  for (const d of Object.keys(g.days)) if (Date.parse(d) < now - 14 * DAY) delete g.days[d];
  if (!Object.keys(g.days).length) delete stations[id];
}
const week = Object.values(sats).filter(s => now - Date.parse(s.last) < 7 * DAY);
const stationsWeek = new Set(week.flatMap(s => Object.keys(s.st)));
const fresh = obs.filter(o => counted.get(o.id) && !(prev && (prev.ids || []).some(([i]) => i === o.id))).length;
const history = (prev ? prev.history || [] : []).concat({ at: now.toISOString(), from: since.toISOString(), obs: fresh, sats: seen.size, stations: stationsNow.size }).slice(-2000);
const out = { v: 1, source: 'SatNOGS Network (Libre Space Foundation), CC BY-SA 4.0', since: prev ? prev.since : since.toISOString(), lastFetch: now.toISOString(),
  week: { sats: week.length, stations: stationsWeek.size, obs: week.reduce((n, s) => n + Object.entries(s.days).filter(([d]) => Date.parse(d) >= now - 7 * DAY).reduce((m, [, c]) => m + c, 0), 0) },
  history, newly: newly.slice(-100), quiet: quiet.slice(-100), sats, stations,
  ids: [...counted].filter(([, t]) => now - t < DAY + 12 * 3600e3) };
writeFileSync(arg('--out') || 'radio.json', JSON.stringify(out));
console.log(`${fresh} new good observations (${obs.length} read) from ${seen.size} satellites by ${stationsNow.size} stations (${pages} pages since ${since.toISOString().slice(0, 16)}${stopped ? ', ' + stopped : ''}); this week: ${out.week.sats} satellites, ${out.week.stations} stations; newly heard ${newly.length}, gone quiet ${quiet.length}; ${(JSON.stringify(out).length / 1024).toFixed(0)} KB`);
