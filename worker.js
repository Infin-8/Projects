// Quantum Hall at https://hall.quantumv.dev: the gallery's static files.
// Any other host (the old hall.steady-watch.com, the workers.dev address) is sent to hall.quantumv.dev
// with a permanent redirect, keeping the path and query.
const HOME = 'hall.quantumv.dev';

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.hostname !== HOME && url.hostname !== 'localhost' && url.hostname !== '127.0.0.1') {
      url.protocol = 'https:'; url.hostname = HOME; url.port = '';
      return Response.redirect(url.toString(), 301);
    }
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
  },
};
