// Writes llms.txt (served at hall.quantumv.dev/llms.txt): the hall's exhibits with deep links, read from index.html, and the
// public API. Run after adding or renaming an exhibit:  node scripts/llms.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import vm from 'node:vm';
const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8'), H = 'https://hall.quantumv.dev';
// the exhibits, read the way Vee's sync reads them: cut PROJECTS and WING_PROJECTS out of the page and run them in a sandbox
function grab(start) {
  const i = html.indexOf(start); if (i < 0) throw new Error(`not found in index.html: ${start}`);
  const open = html.indexOf('[', i + start.length - 1);
  let depth = 0, k = open, str = null;
  for (; k < html.length; k++) {
    const c = html[k];
    if (str) { if (c === '\\') { k++; continue; } if (c === str) str = null; continue; }
    if (c === '"' || c === "'" || c === '`') { str = c; continue; }
    if (c === '{' || c === '[' || c === '(') depth++;
    else if (c === '}' || c === ']' || c === ')') { depth--; if (depth === 0) break; }
  }
  return html.slice(i, k + 1) + ';';
}
const sandbox = { Math, THREE: { Vector3: class {} }, oidcArtCanvas: () => null };
vm.createContext(sandbox);
vm.runInContext(['const PROJECTS = [', 'const WING_PROJECTS = ['].map(grab).join('\n') + '\nthis.D = [...PROJECTS, ...WING_PROJECTS];', sandbox);
const items = sandbox.D.filter(p => p.id && p.name && p.floor).map(p => ({ id: p.id, name: p.name, tagline: String(p.tagline || '').replace(/<[^>]+>/g, ''), floor: p.floor.toUpperCase() }));
const floors = [...html.matchAll(/\{ id: '(b4|b3|b2|b1|l1|l2|l3|l4)',[^\n]*?\bname: (['"])((?:(?!\2).)+)\2/g)].map(m => `- [${m[1].toUpperCase()} · ${m[3]}](${H}/#${m[1]})`);
const out = `# Quantum Hall

> A walkable 3D gallery at ${H} of Quantum V^ projects: live satellites and space debris, satellite radio, quantum computing experiments, randomness and data structures, apps, and the builder's office. Its guide is Vee, an AI assistant. All data here is public; nothing requires sign-in.

Deep links: \`#<exhibit>\` stands you in front of an exhibit, \`#<exhibit>-world\` opens its world (each world has a guided tour: press T), \`#<floor>\` lands on a floor.

## Exhibits

${items.map(x => `- [${x.name}](${H}/#${x.id}-world): ${x.tagline} (floor ${x.floor}; in front of it: ${H}/#${x.id})`).join('\n')}
- [Vee's world](${H}/#vee-world): how the guide thinks: facts, the library, the model, guardrails
- [The builder's office](${H}/#about-world): career timeline, skills, notable work, contact (floor L4)

## Floors

${floors.join('\n')}

## Public API (read-only JSON, CORS open, ETags, refreshed every 6 hours)

- [Index](${H}/api): every endpoint and what it returns
- [Health](${H}/api/health): the last 6-hour run job by job (last success, last error) and how old each dataset is; use it to tell a quiet day from a broken pipeline
- [Sky, latest](${H}/api/sky/latest): objects screened, passes within 5 and 1 km in the next 24 hours, closest passes with catalog numbers, the geostationary belt, who's docked, orbit drift
- [Sky, history](${H}/api/sky/history): one line per run
- [Listening, latest](${H}/api/listening/latest): SatNOGS stations and good recordings this week, most heard, newly heard, gone quiet (CC BY-SA 4.0)
- [Listening, history](${H}/api/listening/history): one line per run

Every response carries \`schema\`, \`generated_at\`, \`data_as_of\`, \`age_hours\`, \`stale\` (older than 12 hours), \`source\`, \`license\` and \`units\`. Raw files the exhibits load: /sky.json, /close-calls.json, /sky-history.json, /docking.json, /radio.json.

## Ask

- [Vee's library over MCP](https://mcp.quantumv.dev): search the Quantum V^ research and ask for close calls in orbit (tools: search_quantumv_library, sky_close_calls); free, no sign-in
- [AI guide](https://quantumv.dev/ai-guide): how Vee works and how to build one
- [Today's close calls](https://quantumv.dev/sky): the human-readable page

## Notes

- Screening, not a forecast: public orbits are good to about a kilometre.
- SatNOGS hears only what volunteers schedule; not being heard is a hint, never proof a satellite is dead.
`;
writeFileSync(new URL('../llms.txt', import.meta.url), out);
console.log(`llms.txt: ${items.length} exhibits, ${floors.length} floors`);
