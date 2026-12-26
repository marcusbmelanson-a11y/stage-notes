'use strict';
/* Free roam tests on synthetic road networks. Run: node test/roam.test.js
 * No real timers: time comes from the fixes (one per second) and pending "network" answers are
 * delivered by the test between updates. */
const E = require('../src/engine.js');
const R = require('../src/js/roam.js');
const { Road } = require('./synth.js');

let pass = 0, fail = 0;
const failures = [];
function ok(cond, msg) { if (cond) pass++; else { fail++; failures.push(msg); console.log('   FAIL: ' + msg); } }
function section(name) { console.log('\n== ' + name); }

// ---------------------------------------------------------------- synthetic OpenStreetMap data
function Net() { this.ids = new Map(); this.nextNode = 100000; this.nextWay = 1; this.ways = []; this.nodes = []; }
Net.prototype.nid = function (lat, lon) {
  const k = lat.toFixed(7) + ',' + lon.toFixed(7);
  let id = this.ids.get(k);
  if (!id) { id = this.nextNode++; this.ids.set(k, id); }
  return id;
};
Net.prototype.way = function (coords, tags) {
  const el = { type: 'way', id: this.nextWay++, nodes: coords.map(c => this.nid(c[0], c[1])), geometry: coords.map(c => ({ lat: c[0], lon: c[1] })), tags: Object.assign({ highway: 'secondary' }, tags) };
  this.ways.push(el);
  return el;
};
/** One road as several ways that share their end nodes. */
Net.prototype.road = function (coords, tags, every) {
  every = every || 40;
  for (let i = 0; i < coords.length - 1; i += every) this.way(coords.slice(i, Math.min(coords.length, i + every + 1)), tags);
};
Net.prototype.node = function (lat, lon, tags) { this.nodes.push({ type: 'node', id: this.nextNode++, lat, lon, tags }); };
Net.prototype.query = function (b) {
  const inb = (la, lo) => la >= b.s && la <= b.n && lo >= b.w && lo <= b.e;
  const els = [];
  for (const w of this.ways) {
    if (!b.minor && (w.tags.highway === 'service' || w.tags.highway === 'track')) continue;
    if (w.geometry.some(p => inb(p.lat, p.lon))) els.push(w);
  }
  for (const n of this.nodes) if (inb(n.lat, n.lon)) els.push(n);
  return { version: 0.6, elements: els };
};

/** A Road that starts at a given point of the shared flat frame. */
function roadAt(x, y, headingDeg) { const r = new Road(53.5, -113.5, headingDeg); r.x = x; r.y = y; r.pts = [[x, y]]; return r; }
/** A point `side` metres to the right of the route at distance s. */
function beside(route, s, side) {
  const p = route.pointAt(s), b = (p.bearing + 90) * Math.PI / 180, k = 6371008.8 * Math.PI / 180;
  return { lat: p.lat + Math.cos(b) * side / k, lon: p.lon + Math.sin(b) * side / (k * Math.cos(p.lat * Math.PI / 180)) };
}
async function flush() { for (let i = 0; i < 12; i++) await Promise.resolve(); }
function label(note) { return E.render(note.tokens.filter(t => t.t !== 'caution'), {}).label; }

/**
 * Drive `driven` (coords) through free roam at one fix per second.
 * opts: net, delay (ms a request takes), answer(n, bbox) -> {ok: json} | {fail: true} | {junk: any}, notes, onResult(res, fix)
 */
async function drive(driven, opts) {
  const ref = E.analyzeRoute(Object.assign({ coords: driven }, opts.refInput), { notes: opts.notes });
  const sim = E.createSimulator(ref, opts.sim);
  const clock = { t: 0 };
  const log = [], pending = [];
  let inflight = 0, maxInflight = 0;
  const fetchRoads = (bbox) => {
    const n = log.length;
    log.push({ t: clock.t, bbox });
    inflight++; maxInflight = Math.max(maxInflight, inflight);
    return new Promise((resolve, reject) => pending.push({ at: clock.t + (opts.delay == null ? 1500 : opts.delay), n, bbox, resolve, reject }));
  };
  const roam = R.create({ engine: E, fetchRoads: opts.fetchRoads || fetchRoads, notes: opts.notes });
  let sched = null;
  const calls = [], results = [];
  let threw = null;
  for (let k = 0; k < 20000; k++) {
    clock.t = k * 1000;
    for (let i = pending.length - 1; i >= 0; i--) {
      const p = pending[i];
      if (p.at > clock.t) continue;
      pending.splice(i, 1); inflight--;
      const a = opts.answer ? opts.answer(p.n, p.bbox) : { ok: opts.net.query(p.bbox) };
      if (a.fail) p.reject(new Error('network down')); else p.resolve('junk' in a ? a.junk : a.ok);
    }
    await flush();
    const fix = sim.step(1);
    fix.t = clock.t; fix.acc = 5;
    if (opts.tweak) opts.tweak(fix);
    let res;
    try { res = roam.update(fix); } catch (err) { threw = err; break; }
    results.push({ t: clock.t, s: fix.s, state: res.state, changed: res.changed, horizon: res.horizon, route: res.route, roadName: res.roadName, limitKph: res.limitKph, rs: res.s, off: res.off });
    if (res.changed) { sched = res.route ? E.createScheduler(res.route) : null; if (sched) sched.reset(res.s, n => roam.wasSpoken(n)); }
    if (sched && res.state === 'ok') {
      const u = sched.update(res.s, fix.speed, fix.t);
      if (u) {
        for (const n of u.notes) roam.markSpoken(n);
        calls.push({ t: clock.t, s: fix.s, v: fix.speed, text: E.render(u.tokens, {}).text, notes: u.notes.map(n => ({ kind: n.kind, label: label(n), anchor: E.noteAnchor(res.route, n), lead: (n.s - res.s) / Math.max(fix.speed, 1.5) })) });
      }
    }
    if (opts.onResult) opts.onResult(res, fix, roam);
    if (fix.done) break;
  }
  return { ref, roam, calls, results, log, maxInflight, threw };
}

/** Match every called corner to the reference route's corners by position. */
function compareCorners(run) {
  const ref = run.ref, index = E.buildIndex(ref.path);
  const refCorners = ref.notes.filter(n => n.kind === 'corner').map(n => ({ s0: n.s, s1: n.s1, apex: n.corner.sApex, label: label(n), hits: [] }));
  const stray = [];
  for (const c of run.calls) for (const n of c.notes) {
    if (n.kind !== 'corner') continue;
    // the call belongs to the reference corner whose tightest point is nearest
    let rc = null, bd = Infinity;
    for (const hit of E.findOnPath(ref.path, index, n.anchor.lat, n.anchor.lon, 25)) for (const r of refCorners) {
      if (hit.s < r.s0 - 30 || hit.s > r.s1 + 30) continue;
      const d = Math.abs(hit.s - r.apex);
      if (d < bd) { bd = d; rc = r; }
    }
    if (rc) rc.hits.push(n); else stray.push(n);
  }
  return { refCorners, stray };
}

(async function main() {
  // -------------------------------------------------------------- 1. long winding road
  section('1. winding road cut into several ways: same calls as the planned route');
  {
    const road = new Road().straight(700);
    const corners = [[50, 90, 'L'], [24, 70, 'R'], [85, 60, 'L'], [12, 170, 'R'], [150, 50, 'L'], [50, 100, 'R'], [24, 80, 'L'], [260, 45, 'R'], [85, 75, 'L'],
      [50, 60, 'R'], [12, 175, 'L'], [150, 60, 'R'], [24, 95, 'L'], [85, 50, 'R'], [260, 50, 'L'], [50, 110, 'R'], [24, 65, 'R'], [150, 70, 'L']];
    const gaps = [120, 60, 250, 400, 30, 180, 90, 600, 45, 150, 300, 20, 500, 110, 70, 220, 350, 400];
    corners.forEach((c, i) => { road.arc(c[0], c[1], c[2], Math.max(2.5, c[0] * 0.14)); road.straight(gaps[i]); });
    const coords = road.coords();
    const net = new Net(); net.road(coords, { name: 'Ridge Road', ref: 'R 1', maxspeed: '70' }, 35);
    const run = await drive(coords, { net });
    const cmp = compareCorners(run);
    const miss = cmp.refCorners.filter(r => r.hits.length === 0), dup = cmp.refCorners.filter(r => r.hits.length > 1);
    const wrong = cmp.refCorners.filter(r => r.hits.length === 1 && r.hits[0].label !== r.label);
    console.log(`   ${cmp.refCorners.length} corners on the road, ${run.calls.length} calls, ${run.log.length} requests, ${run.roam.debug().rebuilds} rebuilds, ${run.roam.debug().ways} ways`);
    console.log('   first calls: ' + run.calls.slice(0, 6).map(c => c.text).join('  /  '));
    ok(!run.threw, 'no exception: ' + (run.threw && run.threw.stack));
    ok(cmp.refCorners.length === 18, 'reference has 18 corners, got ' + cmp.refCorners.length);
    ok(miss.length === 0, 'no corner missed: ' + miss.map(r => r.label + '@' + r.s0.toFixed(0)).join(', '));
    ok(dup.length === 0, 'no corner called twice: ' + dup.map(r => r.label + '@' + r.s0.toFixed(0) + ' -> ' + r.hits.map(h => h.label).join('+')).join(', '));
    ok(wrong.length === 0, 'same direction and grade as the planned route: ' + wrong.map(r => r.label + ' vs ' + r.hits[0].label + '@' + r.s0.toFixed(0)).join(', '));
    ok(cmp.stray.length === 0, 'no call for a corner that is not there: ' + cmp.stray.map(n => n.label).join(', '));
    const leads = []; for (const c of run.calls) for (const n of c.notes) if (n.kind === 'corner') leads.push(n.lead);
    const short = leads.filter(l => l < 2).length;
    ok(short <= 1, `corners are called ahead of time (under 2 s of warning: ${short} of ${leads.length}, shortest ${Math.min.apply(null, leads).toFixed(1)} s)`);
    ok(!run.calls.some(c => /Finish/.test(c.text)), 'no finish call in free roam');
    ok(run.results[0].state === 'loading', 'state is loading before the first data arrives, got ' + run.results[0].state);
    const firstOk = run.results.find(r => r.state === 'ok');
    ok(firstOk && firstOk.t <= 6000, 'following the road within a few seconds: ' + (firstOk && firstOk.t));
    ok(run.results.filter(r => r.t > 8000).every(r => r.state === 'ok'), 'state stays ok for the whole drive');
    const mid = run.results[Math.floor(run.results.length / 2)];
    ok(mid.roadName === 'Ridge Road' && mid.limitKph === 70, 'road name and limit come from the way tags: ' + mid.roadName + ' ' + mid.limitKph);
    ok(run.results.filter(r => r.state === 'ok' && r.s < run.ref.length - 700).every(r => r.horizon > 250), 'there is always road predicted ahead');
    ok(run.maxInflight === 1, 'never two requests in flight');
    ok(run.results.filter(r => r.changed).length === run.roam.debug().rebuilds, '`changed` is true exactly when the route object is replaced');
    ok(run.results.every((r, i) => i === 0 || r.state !== 'ok' || run.results[i - 1].state !== 'ok' || r.changed || r.rs >= run.results[i - 1].rs - 1), 'distance along the prediction never runs backwards between rebuilds');
    // reset: the position is forgotten, the loaded roads are not
    const before = run.roam.debug();
    run.roam.reset();
    const p = run.ref.pointAt(3000);
    const res = run.roam.update({ lat: p.lat, lon: p.lon, speed: 15, heading: p.bearing, acc: 5, t: 9e6 });
    ok(res.state === 'ok' && res.changed && run.roam.debug().ways === before.ways && run.roam.debug().requests === before.requests, 'after reset the car is found again from the roads already loaded, state ' + res.state);
  }

  // -------------------------------------------------------------- 2. crossroads
  section('2. crossroads: the prediction follows the through road');
  for (const variant of ['one way through the junction', 'way split at the junction']) {
    const main = roadAt(0, 0, 90).straight(600).straight(900);          // heading east, vertex at the junction (600, 0)
    const net = new Net();
    const mc = main.coords();
    if (variant === 'one way through the junction') net.way(mc, { name: 'Main Street', ref: 'A 1' });
    else { net.way(mc.slice(0, 2), { name: 'Main Street', ref: 'A 1' }); net.way(mc.slice(1), { name: 'Main Street', ref: 'A 1' }); }
    const north = roadAt(600, 0, 0).straight(500), south = roadAt(600, 0, 180).straight(500);
    net.way(north.coords(), { highway: 'residential', name: 'North Lane' });
    net.way(south.coords(), { highway: 'residential', name: 'South Lane' });
    let seen = null;
    const run = await drive(mc, { net, onResult: (res) => { if (!seen && res.state === 'ok' && res.s > 100) seen = res.route; } });
    const idx = seen && E.buildIndex(seen.path);
    const onMain = seen && E.findOnPath(seen.path, idx, mc[2][0] - 0, mc[1][1] + (mc[2][1] - mc[1][1]) * 0.5, 8).length > 0;
    const nc = north.coords(), sc = south.coords();
    const onNorth = seen && E.findOnPath(seen.path, idx, (nc[0][0] + nc[1][0]) / 2, nc[1][1], 8).length > 0;
    const onSouth = seen && E.findOnPath(seen.path, idx, (sc[0][0] + sc[1][0]) / 2, sc[1][1], 8).length > 0;
    ok(!!seen && onMain && !onNorth && !onSouth, variant + ': path goes straight on along Main Street');
    ok(seen && seen.length > 1300, variant + ': and reaches the far end, length ' + (seen && seen.length.toFixed(0)));
    ok(run.calls.length === 0, variant + ': a straight road with a crossroads gives no calls: ' + run.calls.map(c => c.text).join(' / '));
  }

  // -------------------------------------------------------------- 3. T junction
  section('3. T junction: prediction stops, then continues on the road the driver took');
  {
    const a = roadAt(0, 0, 0).straight(400).arc(50, 90, 'L', 7).straight(60).arc(50, 90, 'R', 7).straight(350);   // ends heading north at the junction
    const jx = a.x, jy = a.y;
    const bWest = roadAt(jx - 700, jy, 90).straight(700);                                                        // through road, west part
    const bEast = roadAt(jx, jy, 90).straight(300).arc(24, 80, 'R', 4).straight(250).arc(85, 70, 'L', 10).straight(400);
    const net = new Net();
    net.road(a.coords(), { name: 'Mill Road' }, 30);
    const through = bWest.coords().concat(bEast.coords().slice(1));
    net.way(through, { name: 'Valley Road', highway: 'primary' });
    const driven = a.coords().concat(bEast.coords().slice(1));
    let beforeTurn = null;
    const sJ = E.buildPath(a.coords()).length;
    const run = await drive(driven, { net, onResult: (res, fix) => { if (res.state === 'ok' && fix.s > sJ - 200 && fix.s < sJ - 20) beforeTurn = res; } });
    console.log('   calls: ' + run.calls.map(c => c.text).join('  /  '));
    ok(beforeTurn && run.roam.debug, 'had a prediction before the junction');
    ok(beforeTurn && beforeTurn.horizon < 220 && beforeTurn.route.roam.endReason === 'junction', 'prediction ends at the junction, reason ' + (beforeTurn && beforeTurn.route.roam.endReason) + ', horizon ' + (beforeTurn && beforeTurn.horizon.toFixed(0)));
    const labels = []; for (const c of run.calls) for (const n of c.notes) if (n.kind === 'corner') labels.push(n.label);
    ok(labels.join(' ') === 'L3 R3 R2 L4', 'corners before and after the junction are called, the forced turn is not: ' + labels.join(' '));
    const after = run.results.filter(r => r.s > sJ + 60);
    ok(after.length && after.every(r => r.state === 'ok'), 'following Valley Road within 60 m after the turn');
    ok(after.length && after[after.length - 1].roadName === 'Valley Road', 'road name switched to Valley Road');
    const cmp = compareCorners(run);
    ok(cmp.refCorners.every(r => r.hits.length <= 1), 'no call repeated');
  }

  // -------------------------------------------------------------- 4. fork
  section('4. fork: the driver takes the branch the predictor did not choose');
  {
    const x = roadAt(0, 0, 90).straight(600);
    const p = roadAt(x.x, x.y, 90 - 12).straight(400).arc(50, 80, 'L', 7).straight(400);       // 12 deg to the left, keeps the road name
    const q = roadAt(x.x, x.y, 90 + 28).straight(350).arc(24, 85, 'R', 4).straight(400);       // 28 deg to the right
    const net = new Net();
    net.way(x.coords(), { name: 'Old Highway' }); net.way(p.coords(), { name: 'Old Highway' }); net.way(q.coords(), { name: 'Quarry Road' });
    const driven = x.coords().concat(q.coords().slice(1));
    let predicted = null, backOn = null;
    const run = await drive(driven, { net, onResult: (res, fix) => {
      if (res.state === 'ok' && fix.s > 200 && fix.s < 500) predicted = res.route;
      if (backOn == null && fix.s > 600 && res.state === 'ok' && res.roadName === 'Quarry Road') backOn = fix.s - 600;
    } });
    const pc = p.coords(), idx = predicted && E.buildIndex(predicted.path);
    ok(predicted && E.findOnPath(predicted.path, idx, pc[1][0], pc[1][1], 8).length > 0, 'before the fork the prediction follows the straighter branch');
    console.log('   back on the driven branch ' + (backOn == null ? 'never' : backOn.toFixed(0) + ' m') + ' after the fork; calls: ' + run.calls.map(c => c.text).join('  /  '));
    ok(backOn != null && backOn < 120, 'prediction rebuilt on the driven branch within a few fixes');
    const labels = []; for (const c of run.calls) for (const n of c.notes) if (n.kind === 'corner') labels.push(n.label);
    ok(labels.join(' ') === 'R2', 'the corner on the driven branch is called and the one on the other branch is not: ' + labels.join(' '));
  }

  // -------------------------------------------------------------- 5. oneway and roundabout
  section('5. oneway streets and a four-arm roundabout');
  {
    // oneway: straight on is a oneway street against us (both ways of tagging it), so the bend to the right is taken
    for (const tag of ['yes', '-1']) {
      const x = roadAt(0, 0, 90).straight(500);
      const ahead = roadAt(x.x, x.y, 90).straight(600), right = roadAt(x.x, x.y, 125).straight(600);
      const net = new Net();
      net.way(x.coords(), { name: 'Approach' });
      const ac = ahead.coords();
      if (tag === 'yes') net.way(ac.slice().reverse(), { name: 'Wrong Way', oneway: 'yes' }); else net.way(ac, { name: 'Wrong Way', oneway: '-1' });
      net.way(right.coords(), { name: 'Right Fork' });
      let seen = null;
      await drive(x.coords(), { net, onResult: (res) => { if (!seen && res.state === 'ok' && res.s > 100) seen = res.route; } });
      const idx = seen && E.buildIndex(seen.path), rc = right.coords();
      ok(seen && E.findOnPath(seen.path, idx, rc[1][0], rc[1][1], 8).length > 0 && E.findOnPath(seen.path, idx, ac[1][0], ac[1][1], 8).length === 0, `oneway=${tag}: the wrong-way street is not predicted`);
    }
    // roundabout at (500, 0), radius 16, traffic goes anticlockwise; arms west, south, east, north
    const cx = 500, cy = 0, rr = 16;
    const ring = []; for (let k = 0; k <= 12; k++) { const a = (180 + k * 30) * Math.PI / 180; ring.push([cx + rr * Math.cos(a), cy + rr * Math.sin(a)]); }
    const toCoords = (pts) => { const r = roadAt(0, 0, 0); r.pts = pts; return r.coords(); };
    const net = new Net();
    net.way(toCoords(ring), { junction: 'roundabout', name: 'Ring' });
    const west = toCoords([[0, 0], [300, 0], [cx - rr, 0]]);
    const eastRoad = roadAt(cx + rr, 0, 90).straight(300).arc(50, 90, 'L', 7).straight(300);
    const east = eastRoad.coords();
    const north = toCoords([[cx, rr], [cx, 400]]), south = toCoords([[cx, -rr], [cx, -400]]);
    net.way(west, { name: 'West Road' }); net.way(east, { name: 'East Road' }); net.way(north, { name: 'North Road' }); net.way(south, { name: 'South Road' });
    const half = toCoords(ring.slice(0, 7));   // west node, round the south side, to the east node
    const driven = west.concat(half.slice(1), east.slice(1));
    let seen = null;
    const run = await drive(driven, { net, onResult: (res, fix) => { if (res.state === 'ok' && fix.s > 150 && fix.s < 400) seen = res.route; } });
    const idx = seen && E.buildIndex(seen.path);
    const has = (c) => seen && E.findOnPath(seen.path, idx, c[0], c[1], 6).length > 0;
    console.log('   calls: ' + run.calls.map(c => c.text).join('  /  '));
    ok(has(east[1]) && !has(north[1]) && !has(south[1]), 'path goes straight across the roundabout to the east arm');
    ok(seen && seen.rbtSpans.length === 1, 'the ring is marked as a roundabout for the engine');
    const labels = []; for (const c of run.calls) for (const n of c.notes) if (n.kind === 'corner') labels.push(n.label);
    ok(labels.join(' ') === 'L3', 'only the real corner after the roundabout is called: ' + labels.join(' '));
    ok(run.results.filter(r => r.t > 6000).every(r => r.state === 'ok'), 'stays on the predicted path through the roundabout');
  }

  // -------------------------------------------------------------- 6. request discipline
  section('6. requests: one at a time, spaced, backing off after failures');
  {
    const road = new Road().straight(9000, 60);
    const coords = road.coords();
    const net = new Net(); net.road(coords, { name: 'Long Road' }, 12);
    const states = [];
    const run = await drive(coords, { net, delay: 2500, answer: (n, bbox) => (n < 2 ? { fail: true } : n === 2 ? { junk: null } : n === 3 ? { junk: { elements: 'nope' } } : { ok: net.query(bbox) }), onResult: (res) => states.push(res.state) });
    const starts = run.log.map(l => l.t);
    const gaps = starts.slice(1).map((t, i) => t - starts[i]);
    console.log('   request starts (s): ' + starts.map(t => t / 1000).join(', '));
    ok(!run.threw, 'no exception when requests fail or return junk');
    ok(run.maxInflight === 1, 'never two requests in flight');
    ok(gaps.every(g => g >= 6000), 'never closer than 6 s: ' + gaps.join(','));
    ok(gaps[0] >= 12000 && gaps[1] >= 24000 && gaps[2] >= 48000 && gaps[3] >= 60000, 'gap doubles after each failure, up to 60 s: ' + gaps.slice(0, 4).join(','));
    ok(run.roam.debug().reqGap === 6000, 'spacing returns to 6 s after a good answer, now ' + run.roam.debug().reqGap);
    ok(states[0] === 'loading' && states[1] === 'loading', 'loading until the first answer');
    ok(states[4] === 'nodata', 'nodata after a failed request, got ' + states[4]);
    ok(states[states.length - 1] === 'ok', 'ok once data arrives, got ' + states[states.length - 1]);
    ok(states.every(s => ['loading', 'searching', 'ok', 'nodata'].includes(s)), 'only the four documented states');
    // a fetch function that throws, and none at all
    const bad = R.create({ engine: E, fetchRoads: () => { throw new Error('boom'); } });
    let threw = false, res;
    try { for (let k = 0; k < 20; k++) res = bad.update({ lat: 53.5, lon: -113.5, speed: 10, heading: 0, acc: 5, t: k * 1000 }); } catch (e) { threw = true; }
    ok(!threw && res.state === 'nodata' && res.route === null, 'a fetch function that throws is survived');
    const none = R.create({ engine: E });
    try { res = none.update({ lat: 53.5, lon: -113.5, speed: 10, heading: 0, acc: 5, t: 0 }); res = none.update({ lat: NaN, lon: 0, t: 1000 }); res = none.update(null); } catch (e) { threw = true; }
    ok(!threw && res && res.changed === false, 'missing fetch function and bad fixes are survived');
    // car in loaded area but far from any road
    const lonely = R.create({ engine: E, fetchRoads: async () => ({ elements: [] }) });
    lonely.update({ lat: 10, lon: 10, speed: 10, heading: 0, acc: 5, t: 0 }); await flush();
    res = lonely.update({ lat: 10, lon: 10, speed: 10, heading: 0, acc: 5, t: 1000 });
    ok(res.state === 'nodata', 'an empty answer gives nodata, got ' + res.state);
    const off = R.create({ engine: E, fetchRoads: async (b) => net.query(b) });
    const p0 = beside(run.ref, 4000, 120);
    off.update({ lat: p0.lat, lon: p0.lon, speed: 10, heading: 0, acc: 5, t: 0 }); await flush();
    res = off.update({ lat: p0.lat, lon: p0.lon, speed: 10, heading: 0, acc: 5, t: 1000 });
    ok(res.state === 'searching' && res.route === null, 'roads nearby but not on one gives searching, got ' + res.state);
  }

  // -------------------------------------------------------------- 7. hazards
  section('7. camera and bumps on the road are called once each');
  {
    const road = new Road().straight(900).arc(150, 40, 'L', 15).straight(2400);
    const coords = road.coords();
    const ref = E.analyzeRoute({ coords });
    const net = new Net(); net.road(coords, { name: 'Camera Road' }, 6);
    const cam = beside(ref, 800, 12), b1 = beside(ref, 1500, 0), b2 = beside(ref, 2100, 0), far = beside(ref, 1800, 150);
    net.node(cam.lat, cam.lon, { highway: 'speed_camera' });
    net.node(b1.lat, b1.lon, { traffic_calming: 'bump' });
    net.node(b2.lat, b2.lon, { traffic_calming: 'hump' });
    net.node(far.lat, far.lon, { traffic_calming: 'bump' });
    const run = await drive(coords, { net });
    const texts = []; for (const c of run.calls) for (const n of c.notes) texts.push(n.label);
    console.log('   calls: ' + run.calls.map(c => c.text).join('  /  '));
    ok(texts.filter(t => t === 'Speed camera').length === 1, 'camera called once');
    ok(texts.filter(t => t === 'Bump').length === 2, 'each bump called once, got ' + texts.filter(t => t === 'Bump').length);
    ok(run.roam.debug().nodes >= 3, 'hazard nodes are kept');
  }

  // -------------------------------------------------------------- 8. spoken memory survives a rebuild
  section('8. a call already made is not repeated when the prediction is rebuilt');
  {
    const road = new Road().straight(500).arc(50, 90, 'L', 7).straight(900);
    const coords = road.coords();
    const net = new Net(); net.road(coords, { name: 'Memory Lane' }, 8);
    let forced = 0;
    const run = await drive(coords, { net, onResult: (res, fix, roam) => {
      // force rebuilds while the corner is already announced but not yet reached
      if (fix.s > 380 && fix.s < 500 && forced < 3) { roam.setOptions({}); forced++; }
    } });
    const labels = []; for (const c of run.calls) for (const n of c.notes) if (n.kind === 'corner') labels.push(n.label);
    console.log(`   forced ${forced} rebuilds, corner calls: ${labels.join(' ')}`);
    ok(forced >= 2 && labels.join(' ') === 'L3', 'one call for the corner despite rebuilds');
  }

  // -------------------------------------------------------------- 9. speed and store size
  section('9. update stays fast with 5000 ways loaded, and the store is capped');
  {
    const mk = (nLines, pieces, pieceLen) => {
      const net = new Net();
      const toC = (pts) => { const r = roadAt(0, 0, 0); r.pts = pts; return r.coords(); };
      const span = pieces * pieceLen, half = span / 2, gap = span / nLines;
      for (let i = 0; i < nLines; i++) {
        const o = -half + i * gap;
        for (let k = 0; k < pieces; k++) {
          const a = -half + k * pieceLen;
          const h = [], v = [];
          for (let q = 0; q <= 8; q++) { h.push([a + pieceLen * q / 8, o]); v.push([o, a + pieceLen * q / 8]); }
          net.way(toC(h), { highway: 'residential', name: 'E ' + i }); net.way(toC(v), { highway: 'residential', name: 'N ' + i });
        }
      }
      return net;
    };
    const net = mk(100, 25, 400);                      // 5000 ways on a 10 km square
    const all = { elements: net.ways };
    const roam = R.create({ engine: E, fetchRoads: async () => all });
    const street = E.analyzeRoute({ coords: (() => { const r = roadAt(-3000, 0, 90).straight(6000); return r.coords(); })() });   // along the lattice line y = 0
    let t = 0, worst = 0, total = 0, n = 0, okCount = 0;
    for (let s = 0; s < 6000; s += 15) {
      const p = street.pointAt(s);
      const fix = { lat: p.lat, lon: p.lon, speed: 15, heading: 90, acc: 5, t };
      const t0 = process.hrtime.bigint();
      const res = roam.update(fix);
      const ms = Number(process.hrtime.bigint() - t0) / 1e6;
      if (t > 3000) { worst = Math.max(worst, ms); total += ms; n++; if (res.state === 'ok') okCount++; }
      t += 1000; await flush();
    }
    console.log(`   ${roam.debug().ways} ways loaded, update: mean ${(total / n).toFixed(3)} ms, worst ${worst.toFixed(2)} ms, ok on ${okCount} of ${n} fixes`);
    ok(roam.debug().ways === 5000, '5000 ways loaded');
    ok(total / n < 3 && worst < 40, 'update stays within a few milliseconds');
    ok(okCount >= n - 2, 'follows the street across the lattice');
    const big = mk(118, 30, 500);                      // about 7000 ways on a 15 km square
    const roam2 = R.create({ engine: E, fetchRoads: async () => ({ elements: big.ways }) });
    const corner = { lat: street.pointAt(0).lat, lon: street.pointAt(0).lon };
    const far = { lat: corner.lat - 7000 / 111320, lon: corner.lon - 7000 / (111320 * Math.cos(corner.lat * Math.PI / 180)) };   // near one corner of the square
    roam2.update({ lat: far.lat, lon: far.lon, speed: 10, heading: 90, acc: 5, t: 0 }); await flush();
    const before = big.ways.length;
    roam2.update({ lat: far.lat, lon: far.lon, speed: 10, heading: 90, acc: 5, t: 1000 });
    const d = roam2.debug();
    console.log(`   ${before} ways delivered, ${d.ways} kept, ${d.dropped} dropped`);
    ok(before > 6000 && d.ways < before && d.dropped > 0, 'far ways are dropped when the store grows past its cap');
  }


  // -------------------------------------------------------------- 10. service road loaded on demand
  section('10. turning onto a service road that was not loaded at speed');
  {
    const main = roadAt(0, 0, 90).straight(700).straight(800);
    const lane = roadAt(700, 0, 180).straight(250).arc(24, 80, 'L', 4).straight(300);          // service road going south from the junction
    const net = new Net();
    net.way(main.coords(), { name: 'Fast Road', highway: 'primary', maxspeed: '80' });
    net.way(lane.coords(), { name: 'Service Lane', highway: 'service' });
    const driven = main.coords().slice(0, 2).concat(lane.coords().slice(1));
    const sJ = 700;
    // the simulator pulls away from rest; report cruising speed from the start so the first load happens "at speed"
    const run = await drive(driven, { net, refInput: { edges: [{ s0: 0, s1: sJ, limit: 80 }, { s0: sJ, s1: 2000, limit: 30 }] }, tweak: (fix) => { if (fix.s < 450) fix.speed = Math.max(fix.speed, 21); } });
    const minorReq = run.log.filter(l => l.bbox.minor);
    const firstMinor = minorReq[0];
    const okOnLane = run.results.find(r => r.s > sJ && r.state === 'ok' && r.roadName === 'Service Lane');
    console.log('   requests: ' + run.log.map(l => (l.t / 1000) + 's' + (l.bbox.minor ? ' minor' : '')).join(', ') + '; on the lane at ' + (okOnLane ? (okOnLane.s - sJ).toFixed(0) + ' m' : 'never') + '; calls: ' + run.calls.map(c => c.text).join(' / '));
    ok(run.log[0] && !run.log[0].bbox.minor, 'the first request, at speed, leaves out service roads');
    ok(!!firstMinor, 'a request for minor roads follows once the car is on no known road');
    ok(okOnLane && okOnLane.s - sJ < 200, 'the service road is picked up');
    const labels = []; for (const c of run.calls) for (const n of c.notes) if (n.kind === 'corner') labels.push(n.label);
    ok(labels.join(' ') === 'L2', 'and its corner is called: ' + labels.join(' '));
  }

  // -------------------------------------------------------------- 11. dead end and missing heading
  section('11. dead end keeps its last corner; fixes without heading still work');
  {
    const road = new Road().straight(500).arc(50, 90, 'R', 7).straight(400).arc(24, 90, 'L', 4).straight(40);
    const coords = road.coords();
    const net = new Net(); net.road(coords, { name: 'Dead End Road' }, 20);
    const run = await drive(coords, { net });
    const labels = []; for (const c of run.calls) for (const n of c.notes) if (n.kind === 'corner') labels.push(n.label);
    const last = run.results[run.results.length - 3];
    ok(last && last.route && last.route.roam.endReason === 'deadend', 'prediction ends at the dead end, reason ' + (last && last.route && last.route.roam.endReason));
    ok(labels.join(' ') === 'R3 L2', 'the corner 40 m before the dead end is still called: ' + labels.join(' '));
    const run2 = await drive(coords, { net, tweak: (fix) => { fix.heading = null; } });
    const labels2 = []; for (const c of run2.calls) for (const n of c.notes) if (n.kind === 'corner') labels2.push(n.label);
    ok(labels2.join(' ') === 'R3 L2', 'same calls when the phone reports no heading: ' + labels2.join(' '));
    const run3 = await drive(coords, { net, tweak: (fix) => { fix.heading = null; fix.speed = null; } });
    const labels3 = []; for (const c of run3.calls) for (const n of c.notes) if (n.kind === 'corner') labels3.push(n.label);
    ok(labels3.join(' ') === 'R3 L2', 'same calls with neither heading nor speed: ' + labels3.join(' '));
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail) { console.log('Failures:\n - ' + failures.join('\n - ')); process.exit(1); }
})().catch((err) => { console.error(err); process.exit(1); });
