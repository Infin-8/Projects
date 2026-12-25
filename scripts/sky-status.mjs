// A Crowded Sky / Listening In: what the 6-hour run did, for hall.quantumv.dev/api/health.
//   node scripts/sky-status.mjs --prev status-prev.json --out status.json   (step outcomes in env: OUT_CATALOG, OUT_CLOSE_CALLS, ...)
// Each job keeps its outcome this run, when it last succeeded and its last error, carried over from the previous status, so an
// outside monitor can tell a quiet day from a broken pipeline. Outcomes are GitHub's: success, failure, cancelled or skipped.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
const arg = k => process.argv.includes(k) ? process.argv[process.argv.indexOf(k) + 1] : null;
let prev = {}; try { if (arg('--prev') && existsSync(arg('--prev'))) prev = JSON.parse(readFileSync(arg('--prev'), 'utf8')); } catch (e) { prev = {}; }
const now = new Date().toISOString();
const JOBS = { catalog: 'every 6 hours: CelesTrak GP data to /sky.json', close_calls: "every 6 hours: the next 24 hours' close calls", history: 'every 6 hours: one history line and orbit drift',
  docking: "every 6 hours: who's docked to what", radio: 'every 6 hours: what SatNOGS ground stations heard' };
const jobs = {};
for (const [k, what] of Object.entries(JOBS)) {
  const outcome = process.env['OUT_' + k.toUpperCase()] || 'unknown', p = (prev.jobs || {})[k] || {};
  jobs[k] = { what, outcome, last_run: now, last_success: outcome === 'success' ? now : p.last_success || null,
    last_error: outcome === 'failure' ? { at: now, outcome } : p.last_error || null };
}
const out = { v: 1, generated_at: now, schedule: 'cron 17 */6 * * * (00:17, 06:17, 12:17, 18:17 UTC)', ok: Object.values(jobs).every(j => j.outcome === 'success'), jobs };
writeFileSync(arg('--out') || 'status.json', JSON.stringify(out, null, 1));
console.log(Object.entries(jobs).map(([k, j]) => `${k}: ${j.outcome}`).join(' · '));
