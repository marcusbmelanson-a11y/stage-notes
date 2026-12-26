'use strict';
/* Engine on real roads: recorded Valhalla responses for five routes in Andorra (fixtures/). Run: node test/fixtures.test.js */
const fs = require('fs'), path = require('path');
const E = require('../src/engine.js');
const dir = path.join(__dirname, '..', 'fixtures');
let pass = 0, fail = 0;
function ok(c, msg) { if (c) pass++; else { fail++; console.log('   FAIL: ' + msg); } }
const read = (f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
if (!fs.existsSync(path.join(dir, 'route1.route.json'))) { console.log('fixtures missing, skipped'); process.exit(0); }

for (let n = 1; n <= 5; n++) {
  const routeJson = read(`route${n}.route.json`);
  const attrs = read(`route${n}.attrs.json`);
  const input = E.fromValhalla(routeJson, attrs);
  if (fs.existsSync(path.join(dir, `route${n}.hazards.json`))) input.hazards = E.hazardsFromOverpass(read(`route${n}.hazards.json`));
  const t0 = Date.now();
  const r = E.analyzeRoute(input, {});
  const ms = Date.now() - t0;
  const sm = r.summary;
  console.log(`\n== route ${n}: ${(r.length / 1000).toFixed(1)} km, ${input.coords.length} points, ${input.edges.length} edges, ${sm.corners} corners ${JSON.stringify(sm.byGrade)}, hairpins ${sm.hairpins}, rbt ${sm.roundabouts}, tunnels ${sm.tunnels}, bridges ${sm.bridges}, hazards ${r.hazards.length}, ${sm.degPerKm.toFixed(0)} deg/km, analysed in ${ms} ms`);
  ok(r.length > 1000 && Math.abs(r.length - input.distance) / input.distance < 0.02, 'length matches the router within 2%: ' + r.length.toFixed(0) + ' vs ' + input.distance);
  ok(input.edges.length > 0 && r.surfaceRuns.length > 0, 'edges mapped onto the route');
  const lastEdge = input.edges[input.edges.length - 1];
  ok(Math.abs(lastEdge.s1 - r.length) < 25, 'edges cover the whole route: last edge ends at ' + lastEdge.s1.toFixed(0) + ' of ' + r.length.toFixed(0));
  ok(ms < 400, 'analysis is fast');
  // corners are ordered, inside the route, never overlapping, with sane numbers
  let sane = true, prevEnd = -1;
  for (const c of r.corners) { if (!(c.s0 >= prevEnd - 0.01 && c.s1 > c.s0 && c.s1 <= r.length + 0.01 && c.grade >= 1 && c.grade <= 6 && c.angle >= 20 && c.rEff >= 4)) { sane = false; console.log('   bad corner', JSON.stringify(c)); break; } prevEnd = c.s1; }
  ok(sane, 'corners ordered and sane');
  let ordered = true; for (let i = 1; i < r.notes.length; i++) if (r.notes[i].s < r.notes[i - 1].s) ordered = false;
  ok(ordered && r.notes[r.notes.length - 1].nav === 'finish', 'notes ordered, ending with the finish');
  // every clip that could be spoken exists
  const V = require('../src/vocab.js').VOCAB; const missing = new Set();
  for (const style of ['numbers', 'words']) for (const b of E.roadbook(r, { style })) for (const k of b.call.clips.concat(b.lead.clips)) if (!V[k]) missing.add(k);
  ok(missing.size === 0, 'all clips exist: ' + [...missing].join(','));
  // simulated drive: everything is called once, in time
  const sim = E.createSimulator(r, {}), sch = E.createScheduler(r, {}); sch.reset(0);
  const spoken = new Map(); let t = 0, busyUntil = 0, late = 0, minLead = Infinity; const q = [];
  for (let guard = 0; guard < 400000; guard++) {
    const f = sim.step(0.5); t += 0.5;
    const u = sch.update(f.s, f.speed, t * 1000);
    if (u) q.push(u);
    if (q.length && t >= busyUntil) {
      const call = q.shift(); const words = E.render(call.tokens, {});
      busyUntil = t + 0.45 * words.clips.length + 0.2;
      for (const note of call.notes) { if (spoken.has(note.id)) ok(false, 'note spoken twice'); spoken.set(note.id, t); if (note.kind === 'corner') { const lead = (note.s - f.s) / Math.max(f.speed, 1.5); minLead = Math.min(minLead, lead); if (lead < 2) late++; } }
    }
    if (f.done) break;
  }
  const missed = r.notes.filter(x => !spoken.has(x.id)).length;
  console.log(`   drive: ${r.notes.length} notes, missed ${missed}, corners with under 2 s warning ${late}, shortest ${minLead.toFixed(1)} s, sim time ${(t / 60).toFixed(1)} min`);
  ok(missed === 0, 'no note missed on the drive');
  ok(late <= Math.ceil(r.corners.length * 0.06), 'at most 6% of corners with under 2 s of warning: ' + late);
  if (n === 1) for (const b of E.roadbook(r, {}).slice(0, 0)) console.log(b.call.text);
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
