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
    if (url.pathname === '/sky.json') {
      const live = env.HALL_SKY && await env.HALL_SKY.get('sky.json', { type: 'stream', cacheTtl: 600 }).catch(() => null);
      if (live) return new Response(live, { headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=600', 'X-Sky-Source': 'kv' } });
      const snap = await env.ASSETS.fetch(new Request(new URL('/assets/sky-snapshot.json', url), req));
      return new Response(snap.body, { status: snap.status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=600', 'X-Sky-Source': 'snapshot' } });
    }
    return env.ASSETS.fetch(req);
  },
};
