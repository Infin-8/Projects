// Who reads the hall's machine-readable surface: node scripts/visits.mjs [days]   (default 7)
// Reads hall.quantumv.dev/api/stats with the key in ~/.config/quantum-hall/stats-key (never committed, never uploaded).
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
const key = readFileSync(`${homedir()}/.config/quantum-hall/stats-key`, 'utf8').trim(), days = Number(process.argv[2]) || 7;
// first: this connection is yours, so it isn't counted (re-registered on every run, so a new home IP is picked up)
const me = await fetch('https://hall.quantumv.dev/api/stats/owner', { method: 'POST', headers: { Authorization: `Bearer ${key}` } }).then(x => x.json()).catch(() => null);
if (me && me.new) console.log('(registered this connection as yours: its visits are no longer counted)');
const r = await fetch(`https://hall.quantumv.dev/api/stats?days=${days}`, { headers: { Authorization: `Bearer ${key}` } });
if (!r.ok) { console.error(`stats: HTTP ${r.status}`); process.exit(1); }
const S = await r.json();
const table = (title, rows, cols) => {
  console.log(`\n${title}`); if (!rows.length) { console.log('  (none yet)'); return; }
  const w = cols.map(c => Math.max(c.length, ...rows.map(x => String(x[c] ?? '').length)));
  console.log('  ' + cols.map((c, i) => c.padEnd(w[i])).join('  '));
  for (const x of rows) console.log('  ' + cols.map((c, i) => String(x[c] ?? '').padEnd(w[i])).join('  '));
};
console.log(`Visits to /api, /llms.txt and the raw JSON, last ${S.days} days (since ${S.since})`);
table('By day', S.by_day, ['day', 'hits', 'browser']);
table('Who', S.by_agent.map(a => ({ ...a, last_utc: String(a.last_utc).slice(0, 16).replace('T', ' ') })), ['agent', 'kind', 'hits', 'paths', 'last_utc']);
table('What', S.by_path, ['path', 'hits', 'non_browser']);
table('From (network)', S.by_network, ['network', 'hits']);
table('Country', S.by_country, ['country', 'hits']);
table('API polling (304 = ETag worked)', S.api_polling, ['agent', 'hits', 'not_modified']);
