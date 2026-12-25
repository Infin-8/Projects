// Quantum Hall at https://hall.quantumv.dev: the gallery's static files.
// Any other host (the old hall.steady-watch.com, the workers.dev address) is sent to hall.quantumv.dev
// with a permanent redirect, keeping the path and query.
const HOME = 'hall.quantumv.dev';

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    if (url.pathname === '/api/stats' || url.pathname === '/api/stats/owner') return stats(req, url, env);
    const res = await handle(req, env, url);
    // count who reads the machine-readable surface, after responding (never slows the answer)
    if (env.VISITS && ctx && TRACKED(url.pathname) && url.hostname === HOME && (req.method === 'GET' || req.method === 'HEAD')) ctx.waitUntil(record(req, url, res.status, env).catch(() => {}));
    return res;
  },
};
async function handle(req, env, url) {
  {
    if (url.hostname !== HOME && url.hostname !== 'localhost' && url.hostname !== '127.0.0.1') {
      url.protocol = 'https:'; url.hostname = HOME; url.port = '';
      return Response.redirect(url.toString(), 301);
    }
    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) return api(req, url, env);
    // A Crowded Sky's catalog, refreshed every 6 hours by the GitHub Action (.github/workflows/sky.yml); the
    // snapshot committed in assets/ if KV is empty or unreachable. Edge-cached for 10 minutes.
    const SKY_FILES = { '/sky.json': ['sky.json', '/assets/sky-snapshot.json'], '/close-calls.json': ['close-calls.json', '/assets/close-calls-snapshot.json'], '/sky-history.json': ['sky-history.json', '/assets/sky-history-seed.json'], '/docking.json': ['docking.json', '/assets/docking-seed.json'], '/radio.json': ['radio.json', '/assets/radio-seed.json'] };
    if (SKY_FILES[url.pathname]) {
      const [key, fallback] = SKY_FILES[url.pathname];
      const live = env.HALL_SKY && await env.HALL_SKY.get(key, { type: 'stream', cacheTtl: 600 }).catch(() => null);
      const H = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=600', 'Access-Control-Allow-Origin': '*' };   // public data: quantumv.dev/sky reads these too
      if (live) return new Response(live, { headers: { ...H, 'X-Sky-Source': 'kv' } });
      const snap = await env.ASSETS.fetch(new Request(new URL(fallback, url), req));
      return new Response(snap.body, { status: snap.status, headers: { ...H, 'X-Sky-Source': 'snapshot' } });
    }
    return env.ASSETS.fetch(req);
  }
}

/* ---------- /api: read-only summaries for outside tools and bots (2026-12-25) ----------
   The same data the exhibits and Vee use, summarised with a stable schema: every response has `schema`, `generated_at`
   (when this response was built), `data_as_of` (when the underlying data was produced), `age_hours`, `source`, `license`
   and `units`. Public and open (CORS *), edge-cached 5 minutes, with ETags (If-None-Match gives 304). No auth: public data
   only; nothing private (question logs, leads, the research index) is ever served here. Docs: /api and /llms.txt. */
const API_TTL = 300, STALE_H = 12;
const UNITS = { distance: 'km', speed: 'km/s', time: 'UTC, ISO 8601', age: 'hours' };
const SKY_SRC = { source: 'CelesTrak GP data (U.S. Space Force public catalog), screened by Quantum Hall with SGP4', license: 'CelesTrak data is public; summaries by Quantum Hall' };
const RADIO_SRC = { source: 'SatNOGS Network (Libre Space Foundation): observations marked good', license: 'CC BY-SA 4.0 (SatNOGS data); share alike, credit SatNOGS' };
const ageH = iso => iso ? Math.round((Date.now() - Date.parse(iso)) / 36e5 * 10) / 10 : null;
const obj = o => o ? { norad: o.norad, name: o.name } : null;
const pass = e => e ? { at_utc: e.at, miss_km: e.miss, speed_km_s: e.speed, a: obj(e.a), b: obj(e.b), ...(e.kind ? { kind: e.kind } : {}) } : null;
const wk = days => Object.entries(days || {}).filter(([d]) => Date.parse(d) + 864e5 > Date.now() - 7 * 864e5).reduce((n, [, c]) => n + c, 0);
const ENDPOINTS = {
  '/api': 'this index',
  '/api/health': 'is the data pipeline alive: the last 6-hour run, job by job (last success, last error), and how old each dataset is',
  '/api/sky/latest': "A Crowded Sky: objects screened, passes within 5 and 1 km in the next 24 hours, the closest passes, the geostationary belt, who's docked, orbit drift",
  '/api/sky/history': 'one line per 6-hour run: objects, passes within 5 and 1 km, the closest pass, orbit drift',
  '/api/listening/latest': 'Listening In: stations and good recordings this week, most heard, newly heard, gone quiet, the last run',
  '/api/listening/history': 'one line per 6-hour run: good recordings, satellites and stations heard',
};
async function kv(env, key, fallback, origin) {
  const live = env.HALL_SKY && await env.HALL_SKY.get(key, { type: 'json', cacheTtl: 600 }).catch(() => null);
  if (live) return live;
  if (!fallback) return null;
  const r = await env.ASSETS.fetch(new Request(new URL(fallback, origin))).catch(() => null);
  return r && r.ok ? r.json().catch(() => null) : null;
}
async function api(req, url, env) {
  const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS', 'Access-Control-Allow-Headers': 'If-None-Match', 'Access-Control-Expose-Headers': 'ETag' };
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: { ...cors, 'Access-Control-Max-Age': '86400' } });
  if (req.method !== 'GET' && req.method !== 'HEAD') return new Response(JSON.stringify({ error: 'read-only: GET or HEAD' }), { status: 405, headers: { ...cors, Allow: 'GET, HEAD, OPTIONS', 'Content-Type': 'application/json' } });
  const path = url.pathname.replace(/\/+$/, '') || '/api';
  // the edge cache keeps the built body for 5 minutes, so polling costs one KV read per 5 minutes per endpoint
  const cache = caches.default, ckey = new Request(new URL(path, url.origin).toString());
  let res = await cache.match(ckey);
  if (!res) {
    const body = await build(path, url, env);
    if (!body) return new Response(JSON.stringify({ error: 'not found', endpoints: ENDPOINTS }), { status: 404, headers: { ...cors, 'Content-Type': 'application/json; charset=utf-8' } });
    const text = JSON.stringify(body, null, 1);
    const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(body, (k, v) => k === 'generated_at' || k === 'age_hours' ? undefined : v))))].slice(0, 10).map(b => b.toString(16).padStart(2, '0')).join('');
    // the ETag ignores generated_at and the ages (they tick every minute); it changes when the data or a stale flag does
    res = new Response(text, { headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': `public, max-age=${API_TTL}`, ETag: `"${hash}"` } });
    await cache.put(ckey, res.clone()).catch(() => {});
  }
  const etag = res.headers.get('ETag'), H = { ...cors, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': `public, max-age=${API_TTL}`, ETag: etag };
  const inm = req.headers.get('If-None-Match');
  if (inm && etag && inm.split(',').map(t => t.trim().replace(/^W\//, '')).includes(etag)) return new Response(null, { status: 304, headers: H });
  return new Response(req.method === 'HEAD' ? null : res.body, { headers: H });
}
async function build(path, url, env) {
  const now = new Date().toISOString(), o = url.origin;
  const base = (schema, asOf, src) => ({ schema, generated_at: now, data_as_of: asOf || null, age_hours: ageH(asOf), stale: asOf ? ageH(asOf) > STALE_H : true, ...src, units: UNITS });
  if (path === '/api') return { schema: 'quantumv.api.index/1', generated_at: now, about: 'Read-only, public JSON behind Quantum Hall (hall.quantumv.dev): the same data its exhibits and its guide Vee use. Refreshed every 6 hours. Poll politely; ETags supported.', endpoints: ENDPOINTS,
    raw_files: ['/sky.json', '/close-calls.json', '/sky-history.json', '/docking.json', '/radio.json'], also: { mcp: 'https://mcp.quantumv.dev (search the Quantum V^ library; sky_close_calls)', llms_txt: `${o}/llms.txt`, exhibits: { sky: `${o}/#sky-world`, listening: `${o}/#listen-world` } } };
  if (path === '/api/health') {
    const [st, cc, R, K] = await Promise.all([kv(env, 'status.json'), kv(env, 'close-calls.json', '/assets/close-calls-snapshot.json', o), kv(env, 'radio.json', '/assets/radio-seed.json', o), kv(env, 'docking.json', '/assets/docking-seed.json', o)]);
    const data = {
      catalog: { as_of: cc && cc.catalog, age_hours: ageH(cc && cc.catalog) },
      close_calls: { as_of: cc && cc.generated, window_utc: cc ? [cc.from, cc.to] : null, age_hours: ageH(cc && cc.generated) },
      docking: { as_of: K && K.at, catalog: K && K.catalog, age_hours: ageH(K && K.at) },
      radio: { as_of: R && R.lastFetch, age_hours: ageH(R && R.lastFetch) },
    };
    for (const d of Object.values(data)) d.stale = d.age_hours === null || d.age_hours > STALE_H;
    const ver = env.CF_VERSION_METADATA || {};
    return { schema: 'quantumv.health/1', generated_at: now, ok: !!(st && st.ok) && Object.values(data).every(d => !d.stale), stale_after_hours: STALE_H,
      worker: { name: 'quantum-hall', version_id: ver.id || null, version_tag: ver.tag || null, deployed_at: ver.timestamp || null },
      pipeline: st ? { last_run: st.generated_at, age_hours: ageH(st.generated_at), schedule: st.schedule, ok: st.ok, jobs: st.jobs } : { last_run: null, note: 'no status recorded yet (the first run with status reporting writes it)' },
      data };
  }
  if (path === '/api/sky/latest') {
    const [cc, K, H] = await Promise.all([kv(env, 'close-calls.json', '/assets/close-calls-snapshot.json', o), kv(env, 'docking.json', '/assets/docking-seed.json', o), kv(env, 'sky-history.json', '/assets/sky-history-seed.json', o)]);
    if (!cc) return null;
    const acc = (H || []).slice().reverse().find(r => r.accuracy && r.accuracy['debris:12-24h'] && r.accuracy['starlink:12-24h']);
    return { ...base('quantumv.sky.latest/1', cc.generated, SKY_SRC), catalog_epoch_utc: cc.catalog, method: cc.method || 'SGP4 every 20 s for 24 h; 5 km spatial screening',
      objects_screened: cc.objects, window_utc: { from: cc.from, to: cc.to },
      passes: { within_5km: cc.counts.within5, within_1km: cc.counts.within1 },
      closest_pass: pass(cc.events[0]), closest_passes: cc.events.slice(0, 10).map(pass), closest_with_debris: (cc.debris || []).slice(0, 5).map(pass),
      watched: Object.fromEntries(Object.entries(cc.watch || {}).map(([k, L]) => [k, { passes_within_5km: L.length, closest: pass(L.slice().sort((a, b) => a.miss - b.miss)[0]) }])),
      geostationary: { objects: cc.geoObjects ?? null, pairs_within_10km: (cc.geo || []).length, closest: (cc.geo || []).slice(0, 5).map(pass) },
      docked: K ? { as_of: K.at, catalog: K.catalog, groups: K.groups.filter(g => g.kind === 'station' || g.kind === 'servicing').map(g => ({ kind: g.kind, name: g.name, host: obj(g.host), modules: (g.modules || []).length, visitors: g.visitors.map(obj) })), events: (K.events || []).slice(-20) } : null,
      orbit_drift_km: acc ? { catalog: acc.at, note: 'how far the previous catalog\'s orbits had drifted from the new catalog\'s (median and 90th percentile); successive public catalogs, not true positions', bins: acc.accuracy } : null,
      caveat: 'Screening, not a forecast: public orbits are good to about a kilometre; real collision warnings come from operators and space agencies.',
      links: { exhibit: `${o}/#sky-world`, page: 'https://quantumv.dev/sky', raw: `${o}/close-calls.json` } };
  }
  if (path === '/api/sky/history') {
    const H = await kv(env, 'sky-history.json', '/assets/sky-history-seed.json', o); if (!H) return null;
    const last = H[H.length - 1];
    return { ...base('quantumv.sky.history/1', last && last.at, SKY_SRC), rows: H.map(r => ({ catalog_utc: r.at, objects: r.objects, starlink: r.starlink, debris: r.debris, passes_within_5km: r.within5, passes_within_1km: r.within1, closest: r.closest || null, closest_with_debris: r.closestDebris || null, orbit_drift_km: r.accuracy && Object.keys(r.accuracy).length ? r.accuracy : null })) };
  }
  if (path === '/api/listening/latest') {
    const R = await kv(env, 'radio.json', '/assets/radio-seed.json', o); if (!R) return null;
    const sats = Object.entries(R.sats).map(([id, x]) => ({ norad: +id, name: x.name, good_recordings_7d: wk(x.days), stations_7d: Object.keys(x.st).length, last_heard_utc: x.last }));
    const stations = Object.values(R.stations || {}).filter(g => wk(g.days));
    return { ...base('quantumv.listening.latest/1', R.lastFetch, RADIO_SRC), log_began_utc: R.since,
      week: { satellites: R.week.sats, stations: R.week.stations, good_recordings: R.week.obs },
      most_heard: sats.filter(x => x.good_recordings_7d).sort((a, b) => b.good_recordings_7d - a.good_recordings_7d).slice(0, 15),
      newly_heard: R.newly.slice(-20).reverse(), gone_quiet: R.quiet.slice(-20).reverse(),
      busiest_stations: stations.map(g => ({ name: g.name, good_recordings_7d: wk(g.days), last_utc: g.last })).sort((a, b) => b.good_recordings_7d - a.good_recordings_7d).slice(0, 10),
      last_run: R.history[R.history.length - 1] || null,
      caveat: 'SatNOGS hears only what volunteers schedule (mostly amateur and university satellites); not being heard is a hint, never proof a satellite is dead.',
      links: { exhibit: `${o}/#listen-world`, page: 'https://quantumv.dev/sky#listening', raw: `${o}/radio.json`, satnogs: 'https://network.satnogs.org/' } };
  }
  if (path === '/api/listening/history') {
    const R = await kv(env, 'radio.json', '/assets/radio-seed.json', o); if (!R) return null;
    return { ...base('quantumv.listening.history/1', R.lastFetch, RADIO_SRC), log_began_utc: R.since, rows: R.history.map(r => ({ run_utc: r.at, since_utc: r.from, good_recordings: r.obs, satellites: r.sats, stations: r.stations })) };
  }
  return null;
}

/* ---------- visits to the machine-readable surface (2026-12-25) ----------
   One row per day × path × agent × network × country × status, with a running count: who polls the API and llms.txt, from
   where, and whether their ETags work (304). Stored: the agent's product name (ClaudeBot, curl, a browser), Cloudflare's
   network name for where it came from (Amazon, Google, a home ISP) and the country. Never an IP address or a full user agent.
   Read with the STATS_KEY secret: GET /api/stats?days=7 with Authorization: Bearer <key> (scripts/visits.mjs does it). */
const RAW = new Set(['/sky.json', '/close-calls.json', '/sky-history.json', '/docking.json', '/radio.json']);
function TRACKED(p) { return (p === '/api' || p.startsWith('/api/')) || p === '/llms.txt' || p === '/robots.txt' || RAW.has(p); }
const BOTS = [['GPTBot', 'ai-crawler'], ['ChatGPT-User', 'ai-assistant'], ['OAI-SearchBot', 'ai-search'], ['ClaudeBot', 'ai-crawler'], ['Claude-User', 'ai-assistant'], ['Claude-SearchBot', 'ai-search'],
  ['anthropic-ai', 'ai-crawler'], ['PerplexityBot', 'ai-search'], ['Perplexity-User', 'ai-assistant'], ['Google-Extended', 'ai-crawler'], ['Googlebot', 'search'], ['bingbot', 'search'], ['Applebot', 'search'],
  ['DuckDuckBot', 'search'], ['YandexBot', 'search'], ['Amazonbot', 'ai-crawler'], ['Bytespider', 'ai-crawler'], ['CCBot', 'ai-crawler'], ['meta-externalagent', 'ai-crawler'], ['cohere-ai', 'ai-crawler'],
  ['MistralAI-User', 'ai-assistant'], ['Diffbot', 'crawler'], ['AhrefsBot', 'crawler'], ['SemrushBot', 'crawler'], ['facebookexternalhit', 'preview'], ['Slackbot', 'preview'], ['Discordbot', 'preview'], ['Twitterbot', 'preview']];
function agentOf(ua) {
  ua = String(ua || '');
  for (const [name, kind] of BOTS) if (ua.toLowerCase().includes(name.toLowerCase())) return [name, kind];
  const tool = /^(curl|Wget|python-requests|python-httpx|aiohttp|Python-urllib|node-fetch|undici|node|axios|Go-http-client|okhttp|Java|libwww-perl|Ruby|PostmanRuntime|insomnia|HTTPie|Deno|Bun)\b/i.exec(ua);
  if (tool) return [tool[1], 'tool'];
  if (/bot|crawl|spider|scrap|fetch|monitor|uptime/i.test(ua)) return [(/([A-Za-z][\w.-]*(?:bot|crawler|spider|fetcher|monitor))/i.exec(ua) || [, 'other bot'])[1].slice(0, 40), 'bot'];
  if (/^Mozilla\//.test(ua)) return ['browser', 'browser'];
  return [ua ? (ua.split(/[\s/;(]/)[0] || 'unknown').slice(0, 40) : 'none', 'other'];
}
// the owner's own connections aren't counted: scripts/visits.mjs registers the current one (POST /api/stats/owner); only a salted
// SHA-256 of the IP is kept (the last 5, in KV "owner-ips"), and each isolate caches the list for 5 minutes
let OWNERS = { at: 0, set: new Set() };
async function ipHash(env, ip) { return [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${env.STATS_KEY || ''}|${ip}`)))].map(b => b.toString(16).padStart(2, '0')).join(''); }
async function isOwner(req, env) {
  if (Date.now() - OWNERS.at > 300000) { const L = env.HALL_SKY && await env.HALL_SKY.get('owner-ips', { type: 'json' }).catch(() => null); OWNERS = { at: Date.now(), set: new Set((L || []).map(x => x.h)) }; }
  if (!OWNERS.set.size) return false;
  return OWNERS.set.has(await ipHash(env, req.headers.get('cf-connecting-ip') || ''));
}
async function record(req, url, status, env) {
  if (await isOwner(req, env)) return;
  const [agent, kind] = agentOf(req.headers.get('user-agent')), cf = req.cf || {}, now = new Date().toISOString();
  await env.VISITS.prepare(`INSERT INTO hits (day, path, agent, kind, network, country, status, n, first_utc, last_utc) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
    ON CONFLICT (day, path, agent, network, country, status) DO UPDATE SET n = n + 1, last_utc = excluded.last_utc`)
    .bind(now.slice(0, 10), url.pathname.replace(/\/+$/, '') || '/', agent, kind, String(cf.asOrganization || 'unknown').slice(0, 60), String(cf.country || '??'), status, now, now).run();
}
async function stats(req, url, env) {
  const H = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
  const key = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  const a = new TextEncoder().encode(key), b = new TextEncoder().encode(env.STATS_KEY || '');
  let same = !!env.STATS_KEY && a.length === b.length; for (let i = 0; i < Math.min(a.length, b.length); i++) same = same && a[i] === b[i];
  if (!same) return new Response(JSON.stringify({ error: 'not found' }), { status: 404, headers: H });
  if (url.pathname === '/api/stats/owner') {   // POST: this connection is the owner's; stop counting it
    if (req.method !== 'POST') return new Response(JSON.stringify({ error: 'POST' }), { status: 405, headers: H });
    const h = await ipHash(env, req.headers.get('cf-connecting-ip') || ''), L = (await env.HALL_SKY.get('owner-ips', { type: 'json' }).catch(() => null)) || [];
    const next = [{ h, added: new Date().toISOString().slice(0, 10) }, ...L.filter(x => x.h !== h)].slice(0, 5);
    await env.HALL_SKY.put('owner-ips', JSON.stringify(next)); OWNERS.at = 0;
    return new Response(JSON.stringify({ ok: true, known: next.length, new: !L.some(x => x.h === h) }), { headers: H });
  }
  if (!env.VISITS) return new Response(JSON.stringify({ error: 'no database bound' }), { status: 500, headers: H });
  const days = Math.min(90, Math.max(1, Number(url.searchParams.get('days')) || 7)), since = new Date(Date.now() - (days - 1) * 864e5).toISOString().slice(0, 10);
  const q = (sql) => env.VISITS.prepare(sql).bind(since).all().then(r => r.results);
  const [byDay, byAgent, byPath, byNetwork, byCountry, polling] = await Promise.all([
    q('SELECT day, SUM(n) AS hits, SUM(CASE WHEN kind = \'browser\' THEN n ELSE 0 END) AS browser FROM hits WHERE day >= ? GROUP BY day ORDER BY day'),
    q('SELECT agent, kind, SUM(n) AS hits, COUNT(DISTINCT path) AS paths, MIN(first_utc) AS first_utc, MAX(last_utc) AS last_utc FROM hits WHERE day >= ? GROUP BY agent, kind ORDER BY hits DESC LIMIT 50'),
    q('SELECT path, SUM(n) AS hits, SUM(CASE WHEN kind <> \'browser\' THEN n ELSE 0 END) AS non_browser FROM hits WHERE day >= ? GROUP BY path ORDER BY hits DESC'),
    q('SELECT network, SUM(n) AS hits FROM hits WHERE day >= ? GROUP BY network ORDER BY hits DESC LIMIT 25'),
    q('SELECT country, SUM(n) AS hits FROM hits WHERE day >= ? GROUP BY country ORDER BY hits DESC LIMIT 25'),
    q('SELECT agent, SUM(CASE WHEN status = 304 THEN n ELSE 0 END) AS not_modified, SUM(n) AS hits FROM hits WHERE day >= ? AND path LIKE \'/api%\' GROUP BY agent HAVING hits > 0 ORDER BY hits DESC LIMIT 20')]);
  return new Response(JSON.stringify({ schema: 'quantumv.visits/1', generated_at: new Date().toISOString(), days, since, by_day: byDay, by_agent: byAgent, by_path: byPath, by_network: byNetwork, by_country: byCountry, api_polling: polling }, null, 1), { headers: H });
}