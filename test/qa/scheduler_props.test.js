'use strict';
/* QA property tests for the call scheduler. Run: node test/qa/scheduler_props.test.js [seeds]
 *  A. random roads, random driving (speed, update interval, stops): no note twice, nothing behind the car, road order.
 *  B. the five recorded real routes with a model of the voice queue (js/voice.js: one call at a time, at most 3 waiting,
 *     the oldest waiting call is dropped when a fourth arrives): how stale is the spoken distance, what is dropped.
 */
const fs = require('fs'), path = require('path');
const { E, rng, randomSpec, build, Tally } = require('./lib.js');
const V = require(path.join(__dirname, '..', '..', 'src', 'vocab.js'));
const T = new Tally();
const SEEDS = +process.argv[2] || 200;

function withExtras(road, rnd) {
  // sprinkle hazards, a few turns and road attributes along a synthetic road so that every kind of note occurs
  const coords = road.coords();
  const p = E.buildPath(coords);
  const hazards = [], maneuvers = [], edges = [];
  const types = ['bump', 'bump', 'camera', 'dip', 'rail', 'grid', 'ford', 'chicane', 'narrows', 'rumble'];
  const nh = 3 + Math.floor(rnd() * 8);
  for (let i = 0; i < nh; i++) { const q = E.pointAt(p, rnd() * p.length); hazards.push({ lat: q.lat, lon: q.lon, type: types[Math.floor(rnd() * types.length)], id: i + 1 }); }
  const nm = Math.floor(rnd() * 4);
  for (let i = 0; i < nm; i++) { const s = rnd() * p.length; maneuvers.push({ s, sEnd: s + (rnd() < 0.3 ? 30 : 0), kind: ['turn', 'bear', 'keep', 'rbt', 'exit'][Math.floor(rnd() * 5)], dir: rnd() < 0.5 ? 'L' : 'R', exit: 1 + Math.floor(rnd() * 4) }); }
  let s = 0; const cats = ['paved', 'paved', 'gravel', 'dirt', 'paved_rough'];
  while (s < p.length) { const len = 150 + rnd() * 900; edges.push({ s0: s, s1: Math.min(p.length, s + len), surface: cats[Math.floor(rnd() * cats.length)], limit: [30, 50, 60, 80, 90, null][Math.floor(rnd() * 6)], tunnel: rnd() < 0.1, bridge: rnd() < 0.1 }); s += len; }
  return { coords, hazards, maneuvers, edges, legEnds: [Math.floor(coords.length / 2), coords.length - 1] };
}

// ------------------------------------------------------------------ A
T.section('A. random roads and random driving');
{
  const isCorner = (n) => n.kind === 'corner' || (n.kind === 'nav' && n.nav !== 'finish' && n.nav !== 'checkpoint');
  let cornerOrder = 0;
  let drives = 0, calls = 0, notesTotal = 0, twice = 0, behindStart = 0, behindAll = 0, worstBehind = 0, outOfOrder = 0, missed = 0, late = 0, badDistance = 0;
  const ex = { twice: [], behind: [], order: [], missed: [], dist: [] };
  for (let seed = 1; seed <= SEEDS; seed++) {
    const rnd = rng(seed * 2654435 + 17);
    const road = build(randomSpec(rnd, { n: 14, separated: seed % 2 === 0, kinks: 0.2 }));
    const input = withExtras(road, rnd);
    const detail = ['all', 'smart', 'tight'][seed % 3];
    const route = E.analyzeRoute(input, { notes: { detail, limits: seed % 4 === 0, bridges: seed % 5 === 0 } });
    const lead = [5, 6.5, 8.5][seed % 3];
    const sched = E.createScheduler(route, { lead });
    sched.reset(0);
    const prof = E.speedProfile(route, { pace: 0.6 + rnd() * 1.0 });
    const spoken = new Map();
    let s = 0, t = 0, lastId = -1, stopFor = 0;
    drives++; notesTotal += route.notes.length;
    for (let guard = 0; guard < 200000 && s < route.length; guard++) {
      const dt = 0.1 + rnd() * (seed % 7 === 0 ? 1.4 : 0.5);
      let v = Math.max(1.5, prof.at(s));
      if (stopFor > 0) { v = 0; stopFor -= dt; } else if (rnd() < 0.002) stopFor = 5 + rnd() * 20;   // traffic light
      s = Math.min(route.length, s + v * dt); t += dt;
      const u = sched.update(s, v, t * 1000);
      if (!u) continue;
      calls++;
      // the spoken distance belongs to the first note
      const dTok = u.tokens[0].t === 'd' ? u.tokens[0] : null;
      if (dTok && Math.abs(dTok.m - (u.notes[0].s - s)) > 0.01) { badDistance++; if (ex.dist.length < 3) ex.dist.push(`seed ${seed}: distance token ${dTok.m.toFixed(0)} but first note is ${(u.notes[0].s - s).toFixed(0)} m ahead`); }
      let prev = -1;
      for (const n of u.notes) {
        if (spoken.has(n.id)) { twice++; if (ex.twice.length < 3) ex.twice.push(`seed ${seed}: note ${n.id} (${E.render(n.tokens, {}).text}) spoken at ${spoken.get(n.id).toFixed(0)} and again at ${s.toFixed(0)}`); }
        spoken.set(n.id, s);
        if (n.s < s) { behindStart++; worstBehind = Math.max(worstBehind, s - n.s); }
        if (n.s1 < s - 0.01 && n.s < s - 8.01) { behindAll++; if (ex.behind.length < 3) ex.behind.push(`seed ${seed}: note at ${n.s.toFixed(0)}-${n.s1.toFixed(0)} spoken with the car at ${s.toFixed(0)}`); }
        if (n.id <= prev) { outOfOrder++; if (ex.order.length < 3) ex.order.push(`seed ${seed}: inside one call, note ${n.id} after ${prev}`); }
        prev = n.id;
        if ((n.s - s) / Math.max(v, 1.5) < 2 && n.kind === 'corner') late++;
      }
      if (u.notes[0].id <= lastId) outOfOrder++;
      // corners and turns must come in road order (a camera or bump announced early on its own is by design)
      for (const n of u.notes) {
        if (!isCorner(n)) continue;
        const skipped = route.notes.find(m => isCorner(m) && m.id < n.id && !spoken.has(m.id) && m.s1 >= s);
        if (skipped) { cornerOrder++; if (ex.order.length < 6) ex.order.push(`seed ${seed}: "${E.render(u.tokens, {}).text}" is called with the car at ${s.toFixed(0)} m (${v.toFixed(0)} m/s) while "${E.render(skipped.tokens, {}).text}" at ${skipped.s.toFixed(0)} m, which comes first, is still uncalled`); break; }
      }
      lastId = Math.max(lastId, u.notes[u.notes.length - 1].id);
    }
    const miss = route.notes.filter(n => !spoken.has(n.id));
    missed += miss.length;
    if (miss.length && ex.missed.length < 4) ex.missed.push(`seed ${seed}: never spoken: ${miss.slice(0, 3).map(n => E.render(n.tokens, {}).text + ' at ' + n.s.toFixed(0)).join('; ')}`);
  }
  T.ok(twice === 0, `a note was spoken twice ${twice} times`);
  T.ok(behindAll === 0, `${behindAll} notes spoken when already more than 8 m behind the car`);
  T.ok(badDistance === 0, `${badDistance} calls whose distance does not belong to their first note`);
  T.ok(missed === 0, `${missed} of ${notesTotal} notes never spoken on a full drive`);
  T.note(`${drives} drives, ${notesTotal} notes, ${calls} calls`);
  T.note(`spoken twice: ${twice}; spoken when wholly behind the car: ${behindAll}; spoken after their start was passed (up to ${worstBehind.toFixed(1)} m): ${behindStart}; never spoken: ${missed}`);
  T.ok(cornerOrder === 0, `${cornerOrder} calls name a corner or turn before a nearer corner or turn has been called`);
  T.note(`calls that start with a note nearer than one already called (includes hazards announced early, by design): ${outOfOrder}; calls that name a corner before a nearer, uncalled corner: ${cornerOrder}; corner calls with under 2 s of warning: ${late}`);
  for (const k in ex) ex[k].forEach(x => console.log('     e.g. ' + x));
}

// ------------------------------------------------------------------ A2. resets
T.section('A2. reset(s) in the middle of a road (rejoining the route, new settings): nothing behind is spoken, nothing ahead is lost');
{
  let bad = 0, n = 0; const ex = [];
  for (let seed = 1; seed <= Math.min(SEEDS, 100); seed++) {
    const rnd = rng(seed * 99991 + 1);
    const route = E.analyzeRoute(withExtras(build(randomSpec(rnd, { n: 12 })), rnd), {});
    const s0 = route.length * (0.2 + rnd() * 0.6);
    const sched = E.createScheduler(route, {}); sched.reset(s0);
    const prof = E.speedProfile(route, {});
    const spoken = new Set(); let s = s0, t = 0;
    while (s < route.length) { const v = Math.max(1.5, prof.at(s)); s += v * 0.25; t += 0.25; const u = sched.update(s, v, t * 1000); if (u) for (const x of u.notes) spoken.add(x.id); }
    for (const note of route.notes) {
      n++;
      if (note.s < s0 - 8 && spoken.has(note.id)) { bad++; if (ex.length < 3) ex.push(`seed ${seed}: note at ${note.s.toFixed(0)} spoken after a reset at ${s0.toFixed(0)}`); }
      if (note.s > s0 + 5 && !spoken.has(note.id)) { bad++; if (ex.length < 3) ex.push(`seed ${seed}: note at ${note.s.toFixed(0)} lost after a reset at ${s0.toFixed(0)}`); }
    }
  }
  T.ok(bad === 0, `reset: ${bad} problems`); T.note(`${n} notes checked, problems: ${bad}`); ex.forEach(x => console.log('     e.g. ' + x));
}

// ------------------------------------------------------------------ B. real routes through a model of the voice queue
T.section('B. real routes, voice queue as in js/voice.js (max 3 waiting, oldest dropped), speech takes real time');
{
  const dir = path.join(__dirname, '..', '..', 'fixtures');
  const read = (f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
  // duration model: recorded clips are about 0.45 s each plus gaps; the phone voice is slower (about 0.4 s per word + 0.4 s)
  const durations = { 'voice pack (0.45 s per clip)': (w) => 0.2 + 0.45 * w.clips.length, 'phone voice (0.38 s per word)': (w) => 0.4 + 0.38 * w.text.split(/\s+/).length };
  // driver models: the app's own preview profile, and a keener driver (0.5 g in corners, firmer braking, 90 km/h where no limit is known)
  const drivers = { 'preview profile': {}, 'keen driver (0.5 g)': { aLat: 5.0, acc: 3.0, dec: 5.0, defaultKph: 90 } };
  for (const model in durations) {
    for (const drv in drivers) {
      let calls = 0, said = 0, droppedOverflow = 0, droppedStale = 0, droppedNotes = 0, stale30 = 0, stale60 = 0, worstStale = 0, afterStart = 0, withDist = 0, worstWait = 0, order = 0, mins = 0, lateCorner = 0, corners = 0;
      const ex = [];
      for (let n = 1; n <= 5; n++) {
        const input = E.fromValhalla(read(`route${n}.route.json`), read(`route${n}.attrs.json`));
        input.hazards = E.hazardsFromOverpass(read(`route${n}.hazards.json`));
        const route = E.analyzeRoute(input, {});
        const sim = E.createSimulator(route, drivers[drv]), sched = E.createScheduler(route, {}); sched.reset(0);
        const queue = []; let busyUntil = 0, t = 0; const calledB = new Set(); const isCornerB = (x) => x.kind === 'corner' || (x.kind === 'nav' && x.nav !== 'finish' && x.nav !== 'checkpoint');
        for (let guard = 0; guard < 500000; guard++) {
          const f = sim.step(0.2); t += 0.2;          // the app ticks every 200 ms
          const u = sched.update(f.s, f.speed, t * 1000);
          if (u) {
            calls++;
            for (const x of u.notes) {
              if (isCornerB(x) && route.notes.some(m => isCornerB(m) && m.id < x.id && !calledB.has(m.id) && !u.notes.includes(m) && m.s1 >= f.s)) { order++; if (ex.length < 3) ex.push(`route ${n}: "${E.render(u.tokens, {}).text}" names a corner before a nearer one was called`); break; }
            }
            for (const x of u.notes) calledB.add(x.id);
            queue.push({ u, sAt: f.s, tAt: t });
            while (queue.length > 3) { const d = queue.shift(); droppedOverflow++; droppedNotes += d.u.notes.length; if (ex.length < 6) ex.push(`route ${n}: dropped by overflow: "${E.render(d.u.tokens, {}).text}" (queued ${(t - d.tAt).toFixed(1)} s earlier, its first note is ${(d.u.s - f.s).toFixed(0)} m ahead)`); }
          }
          while (queue.length && t >= busyUntil) {
            const q = queue.shift();
            if (!(f.s < q.u.sEnd + 25)) { droppedStale++; droppedNotes += q.u.notes.length; continue; }   // "relevant" check of app.js
            const words = E.render(q.u.tokens, {});
            busyUntil = t + durations[model](words);
            said++;
            worstWait = Math.max(worstWait, t - q.tAt);
            const first = q.u.tokens[0];
            const actual = q.u.s - f.s;                 // distance to the first note when the voice starts the call
            if (actual < 0) afterStart++;
            for (const note of q.u.notes) if (note.kind === 'corner') { corners++; if ((note.s - f.s) / Math.max(f.speed, 1.5) < 2) lateCorner++; }
            if (first.t === 'd') {
              withDist++;
              const saidM = V.snapDistance(first.m), err = saidM - actual;
              if (err > 30) stale30++;
              if (err > 60) stale60++;
              if (err > worstStale) { worstStale = err; if (err > 60 && ex.length < 9) ex.push(`route ${n}: says "${words.text}" when the first note is ${actual.toFixed(0)} m ahead (the call waited ${(t - q.tAt).toFixed(1)} s for the voice)`); }
            }
            break;
          }
          if (f.done) break;
        }
        mins += t / 60;
      }
      T.note(`${model}, ${drv}: ${mins.toFixed(0)} min, ${calls} calls, ${said} spoken; dropped by queue overflow ${droppedOverflow}, dropped as passed ${droppedStale} (${droppedNotes} notes lost); ` +
        `spoken distance too long by over 30 m: ${stale30} of ${withDist}, by over 60 m: ${stale60}, worst ${worstStale.toFixed(0)} m; started after the first note was reached: ${afterStart}; corners with under 2 s left when the voice starts: ${lateCorner} of ${corners}; longest wait ${worstWait.toFixed(1)} s; calls out of road order: ${order}`);
      ex.forEach(x => console.log('     e.g. ' + x));
      T.ok(droppedOverflow === 0, `${model}, ${drv}: ${droppedOverflow} calls dropped by queue overflow`);
      T.ok(stale60 === 0, `${model}, ${drv}: ${stale60} calls speak a distance that is more than 60 m too long`);
      T.ok(order === 0, `${model}, ${drv}: ${order} calls out of road order`);
    }
  }
}

process.exit(T.done() ? 1 : 0);
