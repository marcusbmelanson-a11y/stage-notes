'use strict';
/* Optional free roam test on real roads.
 * Needs the local mock server (devtools/start.sh, real OpenStreetMap data for Andorra) and the
 * fixture routes in fixtures/. Skips quietly when either is missing.
 * Run: node test/roam.real.test.js [route number, default: all found]
 *
 * A fixture route is driven with one fix per second while free roam fetches real ways from the
 * mock Overpass endpoint, and the corner calls are compared with the same road analysed as a
 * planned route (geometry only, no turn instructions).
 */
const fs = require('fs');
const path = require('path');
const http = require('http');
const E = require('../src/engine.js');
const R = require('../src/js/roam.js');

const HOST = '127.0.0.1', PORT = 8787;
const FIX = path.join(__dirname, '..', 'fixtures');

function get(pathname) {
  return new Promise((resolve) => {
    const req = http.get({ host: HOST, port: PORT, path: pathname, timeout: 3000 }, (res) => { res.resume(); resolve(res.statusCode === 200); });
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
  });
}

/** The query the app sends for free roam. */
function roadsQuery(b) {
  const cls = 'motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street|motorway_link|trunk_link|primary_link|secondary_link|tertiary_link' + (b.minor ? '|service|track' : '');
  const box = `(${b.s.toFixed(6)},${b.w.toFixed(6)},${b.n.toFixed(6)},${b.e.toFixed(6)})`;
  return `[out:json][timeout:25];(way[highway~"^(${cls})$"]${box};node[highway=speed_camera]${box};node[traffic_calming]${box};node[railway=level_crossing]${box};node[barrier=cattle_grid]${box};node[ford]${box};);out body geom;`;
}

function fetchRoads(b) {
  return new Promise((resolve, reject) => {
    const body = 'data=' + encodeURIComponent(roadsQuery(b));
    const req = http.request({ host: HOST, port: PORT, path: '/overpass/api/interpreter', method: 'POST', timeout: 30000,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body) } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        if (res.statusCode !== 200) return reject(new Error('HTTP ' + res.statusCode + ' ' + Buffer.concat(chunks).toString().slice(0, 200)));
        try { resolve(JSON.parse(Buffer.concat(chunks).toString())); } catch (e) { reject(e); }
      });
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(new Error('timeout')); });
    req.end(body);
  });
}

async function flush() { for (let i = 0; i < 12; i++) await Promise.resolve(); }
function label(note) { return E.render(note.tokens.filter(t => t.t !== 'caution'), {}).label; }

async function driveRoute(num) {
  const file = path.join(FIX, `route${num}.route.json`);
  let attrs = null;
  try { attrs = JSON.parse(fs.readFileSync(path.join(FIX, `route${num}.attrs.json`), 'utf8')); } catch (e) { attrs = null; }
  const input = E.fromValhalla(JSON.parse(fs.readFileSync(file, 'utf8')), attrs && attrs.edges ? attrs : null);
  // what the road itself says: geometry plus road attributes (so roundabouts are known), no turn instructions
  const ref = E.analyzeRoute({ coords: input.coords, edges: input.edges });
  const sim = E.createSimulator(ref);
  const clock = { t: 0 };
  const pending = [];
  let requests = 0, failures = 0, bytes = 0;
  const roam = R.create({ engine: E, fetchRoads: (b) => {
    requests++;
    const p = fetchRoads(b).then((j) => { bytes += JSON.stringify(j).length; return j; }, (e) => { failures++; throw e; });
    pending.push({ p, at: clock.t });
    return p;
  } });
  let sched = null;
  const calls = [], states = {}, timeline = [];
  let changes = 0, offRoad = 0, fixes = 0;
  for (let k = 0; k < 20000; k++) {
    clock.t = k * 1000;
    // an answer takes one to two seconds of driving time
    for (let i = pending.length - 1; i >= 0; i--) {
      if (pending[i].at <= clock.t - 1000) { await pending[i].p.catch(() => {}); pending.splice(i, 1); }
    }
    await flush();
    const fix = sim.step(1);
    fix.t = clock.t; fix.acc = 5;
    const res = roam.update(fix);
    fixes++; states[res.state] = (states[res.state] || 0) + 1;
    timeline.push({ t: clock.t, s: fix.s, v: fix.speed, state: res.state, horizon: res.horizon, end: res.route && res.route.roam.endReason, changed: res.changed, name: res.roadName, off: res.off });
    if (res.changed) { changes++; sched = res.route ? E.createScheduler(res.route) : null; if (sched) sched.reset(res.s, n => roam.wasSpoken(n)); }
    if (res.state !== 'ok') offRoad++;
    if (sched && res.state === 'ok') {
      const u = sched.update(res.s, fix.speed, fix.t);
      if (u) {
        for (const n of u.notes) roam.markSpoken(n);
        calls.push({ t: clock.t, s: fix.s, text: E.render(u.tokens, {}).text, notes: u.notes.map(n => ({ kind: n.kind, label: label(n), anchor: E.noteAnchor(res.route, n), lead: (n.s - res.s) / Math.max(fix.speed, 1.5) })) });
      }
    }
    if (fix.done) break;
  }
  // compare with the planned-route analysis of the same road
  const index = E.buildIndex(ref.path);
  const refCorners = ref.notes.filter(n => n.kind === 'corner').map(n => ({ s0: n.s, s1: n.s1, apex: n.corner.sApex, label: label(n), dir: n.corner.dir, grade: n.corner.grade, hits: [] }));
  let stray = 0, hazards = 0;
  const strays = [];
  for (const c of calls) for (const n of c.notes) {
    if (n.kind !== 'corner') { if (n.kind === 'hazard') hazards++; continue; }
    // the call belongs to the reference corner that turns the same way and whose tightest point is nearest
    const dir = /left/i.test(n.label) || n.label[0] === 'L' ? 'L' : 'R';
    let rc = null, bd = Infinity;
    const hits = E.findOnPath(ref.path, index, n.anchor.lat, n.anchor.lon, 25);
    for (const hit of hits) for (const r of refCorners) {
      if (hit.s < r.s0 - 30 || hit.s > r.s1 + 30) continue;
      const d = Math.abs(hit.s - r.apex) + (r.dir === dir ? 0 : 200) + Math.abs(hit.s - c.s) * 0.01;   // prefer the pass the car is on
      if (d < bd) { bd = d; rc = r; }
    }
    if (rc && bd < 150) rc.hits.push(Object.assign({ t: c.t }, n)); else { stray++; strays.push(n.label + '@' + (hits[0] ? hits[0].s.toFixed(0) : 'off') + ' t' + (c.t / 1000)); }
  }
  const called = refCorners.filter(r => r.hits.length > 0);
  const same = called.filter(r => r.hits[0].label === r.label).length;
  const sameDir = called.filter(r => r.hits[0].label[0] === r.label[0] || /Hairpin|Square/.test(r.hits[0].label)).length;
  // a true repeat: the same call made twice for the same place
  const all = []; for (const c of calls) for (const n of c.notes) if (n.kind === 'corner') all.push(Object.assign({ t: c.t }, n));
  const twice = [];
  for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) {
    if (all[i].t !== all[j].t && all[i].label === all[j].label && E.haversine(all[i].anchor.lat, all[i].anchor.lon, all[j].anchor.lat, all[j].anchor.lon) < 30) twice.push({ label: all[i].label + ' at ' + (all[i].t / 1000) + 's and ' + (all[j].t / 1000) + 's', s0: 0, hits: [all[i], all[j]] });
  }
  const missed = refCorners.filter(r => r.hits.length === 0);
  const leads = []; for (const c of calls) for (const n of c.notes) if (n.kind === 'corner') leads.push(n.lead);
  leads.sort((a, b) => a - b);
  const d = roam.debug();
  if (process.env.DEBUG) {
    for (const m of missed) {
      const near = timeline.filter(x => x.s > m.s0 - 160 && x.s < m.s0 + 40);
      console.log(`  -- missed ${m.label}@${m.s0.toFixed(0)}: ` + near.filter((x, i) => i % 3 === 0 || x.changed).map(x => `${(x.t / 1000)}s s${x.s.toFixed(0)} ${x.state} h${x.horizon.toFixed(0)} ${x.end}${x.changed ? '*' : ''} off${x.off == null ? '-' : x.off.toFixed(0)}`).join(' | '));
    }
  }
  return { num, km: ref.length / 1000, fixes, refCorners: refCorners.length, called: called.length, same, sameDir, twice, missed, stray, strays, hazards,
    requests, failures, kb: bytes / 1024, rebuilds: d.rebuilds, ways: d.ways, changes, states, errors: d.errors, lastError: d.lastError,
    medianLead: leads.length ? leads[Math.floor(leads.length / 2)] : 0, shortLeads: leads.filter(l => l < 2).length };
}

(async function main() {
  if (!(await get('/health'))) { console.log('skip: mock server not running on ' + HOST + ':' + PORT + ' (start it with devtools/start.sh)'); return; }
  const want = process.argv[2] ? [process.argv[2]] : ['1', '2', '3', '4', '5'];
  const nums = want.filter(n => fs.existsSync(path.join(FIX, `route${n}.route.json`)));
  if (!nums.length) { console.log('skip: no fixture routes in ' + FIX); return; }
  let bad = 0;
  for (const num of nums) {
    const r = await driveRoute(num);
    const pct = r.refCorners ? (100 * r.called / r.refCorners) : 100;
    console.log(`\nroute ${r.num}: ${r.km.toFixed(1)} km, ${r.fixes} fixes`);
    console.log(`  corners on the road ${r.refCorners}; called in free roam ${r.called} (${pct.toFixed(0)}%), identical call ${r.same}, same direction ${r.sameDir}, called twice ${r.twice.length}, missed ${r.missed.length}, extra ${r.stray}, hazards ${r.hazards}`);
    console.log(`  warning time: median ${r.medianLead.toFixed(1)} s, under 2 s: ${r.shortLeads}`);
    console.log(`  requests ${r.requests} (${r.failures} failed, ${r.kb.toFixed(0)} KB), ${r.ways} ways, ${r.rebuilds} rebuilds, ${r.changes} route changes, states ${JSON.stringify(r.states)}`);
    if (r.missed.length) console.log('  missed: ' + r.missed.slice(0, 14).map(m => m.label + '@' + m.s0.toFixed(0)).join(', ') + (r.missed.length > 14 ? ' ...' : ''));
    if (r.twice.length) console.log('  twice: ' + r.twice.slice(0, 10).map(m => m.label).join(', '));
    if (r.strays.length) console.log('  extra: ' + r.strays.slice(0, 10).join(', '));
    if (r.errors) { console.log('  ERRORS inside update: ' + r.errors + ' ' + r.lastError); bad++; }
    // real roads have junctions where the planned route leaves the through road, so some corners near
    // turns are expected to be missed; a large shortfall or repeated calls point at a regression
    if (pct < 75) { console.log('  FAIL: fewer than 75% of the corners were called'); bad++; }
    if (r.twice.length > 1) { console.log('  FAIL: calls were repeated'); bad++; }
    if (r.stray > Math.max(3, r.refCorners * 0.08)) { console.log('  FAIL: too many calls for corners the planned route does not have'); bad++; }
    if (r.failures) { console.log('  FAIL: requests failed'); bad++; }
  }
  if (bad) process.exit(1);
  console.log('\nreal-road free roam check passed');
})().catch((err) => { console.error(err); process.exit(1); });
