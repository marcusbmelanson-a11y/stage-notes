'use strict';
/* Engine tests on synthetic roads with known geometry. Run: node test/engine.test.js */
const E = require('../src/engine.js');
const { Road, rng } = require('./synth.js');

let pass = 0, fail = 0;
const failures = [];
function ok(cond, msg) { if (cond) pass++; else { fail++; failures.push(msg); console.log('   FAIL: ' + msg); } }
function section(name) { console.log('\n== ' + name); }
function describe(c) {
  return `${c.dir}${c.hairpin ? 'H' : c.square ? 'S' : c.callGrade}${c.mods.length ? ':' + c.mods.join('') : ''} (grade ${c.grade}, ${c.angle.toFixed(0)}deg, rMin ${c.rMin.toFixed(0)}, rEff ${c.rEff.toFixed(0)}, s ${c.s0.toFixed(0)}-${c.s1.toFixed(0)})`;
}
function analyze(road, extra) { return E.analyzeRoute(Object.assign({ coords: road.coords() }, extra || {})); }
function show(route) { route.corners.forEach(c => console.log('   ' + describe(c))); }

// ---------------------------------------------------------------- codec
section('polyline codec');
{
  const pts = [[53.5, -113.5], [53.50123, -113.49876], [42.506312, 1.521835], [-33.865143, 151.2099]];
  const enc = E.encodePolyline(pts, 6), dec = E.decodePolyline(enc, 6);
  ok(dec.length === pts.length && dec.every((p, i) => Math.abs(p[0] - pts[i][0]) < 1e-6 && Math.abs(p[1] - pts[i][1]) < 1e-6), 'round trip precision 6');
  const d5 = E.decodePolyline('_p~iF~ps|U_ulLnnqC_mqNvxq`@', 5);
  ok(Math.abs(d5[0][0] - 38.5) < 1e-5 && Math.abs(d5[2][1] + 126.453) < 1e-5, 'known precision 5 string');
}

// ---------------------------------------------------------------- basic corners
section('three clean corners: L R50/90, R R20/60, hairpin L R10/180');
{
  const road = new Road().straight(500).arc(50, 90, 'L', 6).straight(300).arc(20, 60, 'R', 4).straight(200).arc(10, 180, 'L', 3).straight(300);
  const r = analyze(road); show(r);
  ok(r.corners.length === 3, 'finds exactly 3 corners, got ' + r.corners.length);
  const [a, b, c] = r.corners;
  ok(a && a.dir === 'L' && a.grade === 3, 'first is L3');
  ok(a && Math.abs(a.angle - 90) < 6, 'first turns about 90 deg: ' + (a && a.angle.toFixed(1)));
  ok(a && Math.abs(a.s0 - 500) < 12 && Math.abs(a.s1 - (500 + 78.5)) < 12, 'first corner placed correctly');
  ok(b && b.dir === 'R' && b.grade === 2, 'second is R2');
  ok(c && c.dir === 'L' && c.hairpin, 'third is a hairpin left');
  ok(Math.abs(r.length - road.s) < road.s * 0.01, 'route length close to truth');
}

section('same corners at different sampling densities give the same grades');
{
  for (const frac of [0.05, 0.12, 0.25, 0.45]) {
    const road = new Road().straight(400).arc(60, 90, 'R', 60 * frac).straight(250).arc(120, 60, 'L', 120 * frac).straight(250).arc(30, 100, 'R', 30 * frac).straight(200);
    const r = analyze(road);
    const got = r.corners.map(c => c.dir + c.grade).join(' ');
    console.log(`   chord = ${frac} x radius: ${got}   [${r.corners.map(c => c.rEff.toFixed(0)).join(', ')}]`);
    // Very coarse mapping (chords that miss the true curve by about 3 m) cannot be told from sharp kinks,
    // so the engine may grade one step tighter there. Finer mapping must agree exactly.
    const want = frac >= 0.4 ? /^R3 L[45] R2$/ : /^R3 L5 R2$/;
    ok(want.test(got), `density ${frac}: expected "R3 L5 R2", got "${got}"`);
  }
}

section('irregular sampling on a circle does not change the grade');
{
  for (let seed = 1; seed <= 6; seed++) {
    const rnd = rng(seed * 977);
    const road = new Road().straight(300).arc(60, 120, 'L', () => 3 + rnd() * 22).straight(300);
    const r = analyze(road);
    ok(r.corners.length === 1 && r.corners[0].grade === 3, `seed ${seed}: one L3, got ${r.corners.map(describe).join(' | ')}`);
    if (r.corners[0]) ok(Math.abs(r.corners[0].angle - 120) < 8, `seed ${seed}: angle ${r.corners[0].angle.toFixed(1)}`);
  }
}

section('gentle highway curves stay quiet; a real sweeper is a 6');
{
  let road = new Road().straight(800).arc(600, 30, 'R', 80).straight(800).arc(900, 20, 'L', 60).straight(500);
  let r = analyze(road); show(r);
  ok(r.corners.length === 0, 'R600 and R900 curves are not corners');
  road = new Road().straight(800).arc(300, 45, 'R', 40).straight(800);
  r = analyze(road); show(r);
  ok(r.corners.length === 1 && r.corners[0].grade === 6, 'R300 over 45 deg is a 6');
  road = new Road().straight(800).arc(600, 30, 'R', 8).straight(800); // finely mapped gentle curve
  r = analyze(road);
  ok(r.corners.length === 0, 'finely mapped R600 stays quiet');
}

section('straight road with mapping jitter has no corners');
{
  const road = new Road().straight(3000, 7).noise(0.45, 99);
  const r = analyze(road); show(r);
  ok(r.corners.length === 0, 'jitter of +-0.45 m gives no corners, got ' + r.corners.length);
  const road2 = new Road().straight(600, 9).arc(45, 80, 'L', 7).straight(600, 9).noise(0.4, 7);
  const r2 = analyze(road2); show(r2);
  ok(r2.corners.length === 1 && r2.corners[0].dir === 'L' && Math.abs(r2.corners[0].grade - 3) <= 0, 'noisy L R45/80 is still one L3');
}

section('lane-shift jog is not a corner');
{
  const road = new Road().straight(400);
  // shift 3 m to the left over 25 m
  const a = Math.atan2(3, 25) * 180 / Math.PI;
  road.kink(a, 'L').straight(Math.hypot(3, 25)).kink(a, 'R').straight(400);
  const r = analyze(road); show(r);
  ok(r.corners.length === 0, 'jog of 3 m over 25 m ignored');
}

section('sharp kinks and grid corners');
{
  const road = new Road().straight(600).kink(90, 'R').straight(600).kink(90, 'L').straight(600).kink(30, 'L').straight(500).kink(12, 'R').straight(400);
  const r = analyze(road); show(r);
  ok(r.corners.length === 3, '90, 90 and 30 deg kinks are corners, 12 deg is not: got ' + r.corners.length);
  ok(r.corners[0] && r.corners[0].square && r.corners[0].dir === 'R', 'first is square right');
  ok(r.corners[1] && r.corners[1].square && r.corners[1].dir === 'L', 'second is square left');
  ok(r.corners[2] && r.corners[2].grade === 3, '30 deg kink is a 3');
}

section('two 30 deg kinks 20 m apart read as one corner of about 50 m driven radius');
{
  const road = new Road().straight(300).kink(30, 'L').straight(20).kink(30, 'L').straight(300);
  const r = analyze(road); show(r);
  ok(r.corners.length === 1 && Math.abs(r.corners[0].rEff - 51) < 6 && Math.abs(r.corners[0].angle - 60) < 2, 'one 60 deg corner, rEff near 51');
}

section('tightening and opening corners');
{
  let road = new Road().straight(400).arc(80, 50, 'L', 9).arc(35, 70, 'L', 6).straight(300);
  let r = analyze(road); show(r);
  ok(r.corners.length === 1 && r.corners[0].mods.includes('t'), 'R80 into R35 same way: one corner that tightens');
  ok(r.corners[0] && r.corners[0].grade === 2 && r.corners[0].callGrade === 3, 'graded 2 at its tightest, called as a 3 that tightens');
  road = new Road().straight(400).arc(35, 70, 'R', 6).arc(80, 50, 'R', 9).straight(300);
  r = analyze(road); show(r);
  ok(r.corners.length === 1 && r.corners[0].mods.includes('o') && r.corners[0].callGrade === 2, 'R35 into R80: one corner that opens, called 2');
  road = new Road().straight(400).arc(50, 90, 'R', 6).straight(300);
  r = analyze(road);
  ok(r.corners.length === 1 && r.corners[0].mods.length === 0, 'constant radius has no tightens/opens');
}

section('gentle lead-in is split from the tight part');
{
  const road = new Road().straight(400).arc(150, 40, 'L', 14).arc(30, 90, 'L', 5).straight(300);
  const r = analyze(road); show(r);
  ok(r.corners.length === 2 && r.corners[0].grade === 5 && r.corners[1].grade === 2, 'L5 then L2');
}

section('S-bend and long corners');
{
  let road = new Road().straight(300).arc(40, 70, 'L', 6).arc(40, 70, 'R', 6).straight(300);
  let r = analyze(road); show(r);
  ok(r.corners.length === 2 && r.corners[0].dir === 'L' && r.corners[1].dir === 'R', 'S-bend is two corners');
  ok(r.corners.length === 2 && r.corners[1].s0 - r.corners[0].s1 < 25, 'linked closely');
  road = new Road().straight(300).arc(60, 130, 'R', 8).straight(300).arc(45, 200, 'L', 7).straight(300);
  r = analyze(road); show(r);
  ok(r.corners[0] && r.corners[0].mods.includes('l'), '130 deg corner is long');
  ok(r.corners[1] && r.corners[1].mods.includes('v') && !r.corners[1].hairpin, '200 deg R45 corner is very long, not a hairpin');
}

section('two corners 160 m apart are not bridged by a slight bend between them');
{
  const road = new Road().straight(300).arc(40, 80, 'L', 6).straight(80).kink(3, 'L').straight(80).arc(40, 80, 'L', 6).straight(300);
  const r = analyze(road); show(r);
  ok(r.corners.length === 2, 'still two corners, got ' + r.corners.length);
}

// ---------------------------------------------------------------- notes and wording
section('notes, links and wording');
{
  const road = new Road().straight(450).arc(55, 85, 'L', 6).straight(15).arc(110, 50, 'R', 10).straight(100).arc(10, 175, 'L', 3).straight(600).arc(28, 95, 'R', 4).straight(200);
  const r = analyze(road);
  const book = E.roadbook(r, { style: 'numbers', unit: 'm' });
  book.forEach(b => console.log(`   ${b.lead.text.padEnd(8)} ${b.call.text}   [${b.call.clips.join(' ')}]`));
  const calls = book.map(b => b.call.text);
  ok(calls[0] === 'Left 3.', 'first call "Left 3."');
  ok(book[1].lead.text === 'into.' && /^Right [45]\.$/.test(calls[1]), 'second is linked with "into"');
  ok(/Hairpin left/.test(calls[2]) && /^(90|100)\.$/.test(book[2].lead.text), 'hairpin after about 100: ' + book[2].lead.text);
  ok(/^Caution, Right 2\.$/.test(calls[3]), 'tight corner after a long straight gets a caution: ' + calls[3]);
  ok(calls[calls.length - 1] === 'Finish.', 'ends with Finish');
  const w = E.render(r.notes[0].tokens, { style: 'words' });
  ok(w.text === 'Medium left.' && w.clips[0] === 's:L:med', 'plain-words style');
  const V = require('../src/vocab.js').VOCAB;
  const missing = [];
  for (const b of book) for (const k of b.call.clips.concat(b.lead.clips)) if (!V[k]) missing.push(k);
  ok(missing.length === 0, 'every clip key exists in the vocabulary: ' + missing.join(','));
}

section('every possible token renders to existing clips');
{
  const V = require('../src/vocab.js');
  const missing = new Set();
  const check = (tokens, opt) => { for (const k of E.render(tokens, opt).clips) if (!V.VOCAB[k]) missing.add(k); };
  for (const style of ['numbers', 'words']) for (const dir of ['L', 'R']) {
    for (let g = 1; g <= 6; g++) for (const mods of [[], ['t'], ['o'], ['l'], ['v'], ['l', 't'], ['v', 'o']]) check([{ t: 'c', dir, g, mods }], { style });
    check([{ t: 'c', dir, g: 1, sp: 'H', mods: [] }], { style }); check([{ t: 'c', dir, g: 1, sp: 'S', mods: [] }], { style });
  }
  for (let m = 0; m <= 1500; m += 7) { check([{ t: 'd', m }], { unit: 'm' }); check([{ t: 'd', m }], { unit: 'yd' }); }
  for (const k of ['bump', 'bumps', 'dip', 'rumble', 'chicane', 'narrows', 'camera', 'bridge', 'tunnel', 'rail', 'grid', 'ford', 'gravel', 'dirt', 'asphalt', 'rough']) check([{ t: 'h', k }]);
  for (const k of ['turnL', 'turnR', 'bearL', 'bearR', 'keepL', 'keepR', 'exitL', 'exitR', 'uturn', 'rbt', 'exit1', 'exit6', 'checkpoint', 'finish']) check([{ t: 'n', k }]);
  for (const k of ['ready', 'gpsLost', 'gpsWeak', 'gpsBack', 'offRoute', 'onRoute', 'reroute', 'roam']) check([{ t: 'y', k }]);
  for (const v of [30, 50, 80, 100, 110]) check([{ t: 'l', v }]);
  check([{ t: 'caution' }, { t: 'k', w: 'into' }, { t: 'k', w: 'and' }]);
  ok(missing.size === 0, 'no missing clips: ' + [...missing].join(','));
}

// ---------------------------------------------------------------- hazards, edges, maneuvers
section('hazards, surface, limits and junction turns');
{
  const road = new Road().straight(500).arc(50, 90, 'L', 6).straight(400).kink(90, 'R').straight(500).arc(40, 60, 'R', 5).straight(600);
  const coords = road.coords();
  const path = E.buildPath(coords);
  const at = (s, side) => { const p = E.pointAt(path, s); const b = (p.bearing + 90) * Math.PI / 180; const k = 6371008.8 * Math.PI / 180; return { lat: p.lat + Math.cos(b) * side / k, lon: p.lon + Math.sin(b) * side / (k * Math.cos(p.lat * Math.PI / 180)) }; };
  const turnS = 500 + 78.54 + 400;
  let turnIdx = 0; for (let i = 0; i < path.n; i++) if (Math.abs(path.s[i] - turnS) < Math.abs(path.s[turnIdx] - turnS)) turnIdx = i;
  const hazards = [
    Object.assign({ type: 'bump' }, at(200, 0)), Object.assign({ type: 'bump' }, at(260, 0)), Object.assign({ type: 'bump' }, at(900, 1)),
    Object.assign({ type: 'camera' }, at(1300, 14)), Object.assign({ type: 'camera' }, at(1300, 200)), Object.assign({ type: 'rail' }, at(1700, 0)),
    Object.assign({ type: 'bump' }, at(1500, 30))
  ];
  const edges = [
    { s0: 0, s1: 700, surface: 'paved', limit: 80 }, { s0: 700, s1: 740, surface: 'gravel', limit: 80 }, { s0: 740, s1: 1200, surface: 'paved_smooth', limit: 50 },
    { s0: 1200, s1: 1900, surface: 'gravel', limit: 50, bridge: false }, { s0: 1900, s1: 1960, surface: 'gravel', tunnel: true }, { s0: 1960, s1: path.length, surface: 'dirt' }
  ];
  const r = E.analyzeRoute({ coords, hazards, edges, maneuvers: [{ idx: turnIdx, kind: 'turn', dir: 'R' }], legEnds: [coords.length - 1] }, { notes: { limits: true } });
  const book = E.roadbook(r, {});
  book.forEach(b => console.log(`   @${b.note.s.toFixed(0).padStart(5)}  ${b.lead.text.padEnd(8)} ${b.call.text}`));
  const kinds = r.notes.map(n => E.render(n.tokens, {}).text);
  ok(r.hazards.filter(h => h.type === 'bump').length === 3, 'three bumps on the road, the one 30 m off is ignored');
  ok(r.hazards.filter(h => h.type === 'camera').length === 1, 'camera 14 m beside the road counts, 200 m away does not');
  ok(kinds.filter(k => k === 'Bumps.').length === 1 && kinds.filter(k => k === 'Bump.').length === 1, 'two close bumps are one "Bumps" call, the single one is "Bump"');
  ok(kinds.includes('Turn right.'), 'junction turn is called as a turn');
  ok(!kinds.some(k => /Square right/.test(k)), 'and not also as a square corner');
  ok(kinds.includes('Onto gravel.') && kinds.includes('Onto dirt.') && kinds.includes('Tunnel.'), 'surface changes and tunnel');
  ok(kinds.filter(k => k === 'Onto gravel.').length === 1, 'the 40 m gravel patch is ignored');
  ok(kinds.includes('Limit 50.'), 'limit change announced when enabled');
  ok(r.limitAt(100) === 80 && r.limitAt(1000) === 50 && r.limitAt(2100) === null, 'limitAt');
  ok(r.summary.bumps === 3 && r.summary.cameras === 1 && r.summary.tunnels === 1 && r.summary.unpavedPct > 30, 'summary counts');
  const r2 = E.analyzeRoute({ coords, hazards, edges, maneuvers: [{ idx: turnIdx, kind: 'turn', dir: 'R' }] }, { notes: { turns: false, bumps: false, surface: false } });
  const k2 = r2.notes.map(n => E.render(n.tokens, {}).text);
  ok(k2.some(k => /Square right/.test(k)) && !k2.includes('Bump.') && !k2.includes('Onto gravel.'), 'options switch calls off');
}

section('roundabout: corners inside are replaced by one call');
{
  const road = new Road().straight(400).arc(15, 40, 'R', 4).arc(14, 150, 'L', 4).arc(15, 40, 'R', 4).straight(400);
  const coords = road.coords(); const path = E.buildPath(coords);
  let i0 = 0, i1 = 0; for (let i = 0; i < path.n; i++) { if (Math.abs(path.s[i] - 395) < Math.abs(path.s[i0] - 395)) i0 = i; if (Math.abs(path.s[i] - 460) < Math.abs(path.s[i1] - 460)) i1 = i; }
  const r = E.analyzeRoute({ coords, maneuvers: [{ idx: i0, endIdx: i1, kind: 'rbt', exit: 2 }] });
  const k = r.notes.map(n => E.render(n.tokens, {}).text);
  console.log('   ' + k.join(' | '));
  ok(k[0] === 'Roundabout, Second exit.' && k.length === 2, 'roundabout call only');
}

// ---------------------------------------------------------------- matcher
section('route following');
{
  const road = new Road().straight(500).arc(50, 90, 'L', 6).straight(300).arc(20, 60, 'R', 4).straight(200).arc(10, 180, 'L', 3).straight(300);
  const r = analyze(road);
  const m = E.createMatcher(r);
  const rnd = rng(42);
  let maxErr = 0, lost = 0;
  for (let s = 0; s <= r.length; s += 9) {
    const p = r.pointAt(s);
    const k = 6371008.8 * Math.PI / 180;
    const fix = { lat: p.lat + (rnd() - 0.5) * 8 / k, lon: p.lon + (rnd() - 0.5) * 8 / (k * Math.cos(p.lat * Math.PI / 180)), speed: 12, heading: p.bearing, acc: 6, t: s * 80 };
    const res = m.update(fix);
    if (!res.onRoute) lost++;
    maxErr = Math.max(maxErr, Math.abs(res.s - s));
  }
  console.log(`   max error along route ${maxErr.toFixed(1)} m, lost ${lost}`);
  ok(maxErr < 12 && lost === 0, 'follows the route within GPS noise');
  const p = r.pointAt(600); const k = 6371008.8 * Math.PI / 180;
  const off = m.update({ lat: p.lat + 300 / k, lon: p.lon, speed: 10, heading: 0, acc: 5, t: 1e6 });
  ok(!off.onRoute, 'reports off route 300 m away');
  // out and back on the same road: heading decides which pass we are on
  const fwd = new Road().straight(400).arc(40, 90, 'R', 6).straight(400).coords();
  const back = fwd.slice().reverse();
  const r2 = E.analyzeRoute({ coords: fwd.concat(back.slice(1)) });
  const m2 = E.createMatcher(r2);
  let good = true;
  for (let s = 0; s <= r2.length; s += 10) {
    const q = r2.pointAt(s);
    const res = m2.update({ lat: q.lat, lon: q.lon, speed: 12, heading: q.bearing, acc: 5, t: s * 80 });
    if (Math.abs(res.s - s) > 15) { good = false; console.log('   lost at ' + s + ' got ' + res.s.toFixed(0)); break; }
  }
  ok(good, 'out-and-back route is followed through the turnaround');
  const m3 = E.createMatcher(r2);
  const q = r2.pointAt(r2.length - 100);
  const first = m3.update({ lat: q.lat, lon: q.lon, speed: 12, heading: q.bearing, acc: 5, t: 1 });
  ok(Math.abs(first.s - (r2.length - 100)) < 15, 'first fix on the return leg uses heading to pick the right pass');
}

// ---------------------------------------------------------------- scheduler on a simulated drive
section('simulated drive: every note is called in time, once, in order');
function drive(route, opt) {
  const sim = E.createSimulator(route, opt && opt.sim);
  const sch = E.createScheduler(route, opt && opt.sched);
  sch.reset(0);
  const dt = (opt && opt.dt) || 1;
  const log = []; let t = 0, guard = 0;
  let busyUntil = 0; const queue = [];
  for (;;) {
    const fix = sim.step(dt); t += dt;
    const u = sch.update(fix.s, fix.speed, t * 1000);
    if (u) queue.push({ u, tQueued: t, sQueued: fix.s, v: fix.speed });
    // speech takes time: about 0.55 s per spoken item
    if (queue.length && t >= busyUntil) {
      const q = queue.shift();
      const words = E.render(q.u.tokens, {});
      const dur = 0.45 * words.clips.length + 0.2;
      busyUntil = Math.max(t, busyUntil) + dur;
      log.push({ t, s: fix.s, v: fix.speed, text: words.text, notes: q.u.notes, dur });
    }
    if (fix.done || ++guard > 200000) break;
  }
  return log;
}
{
  const rnd = rng(2024);
  const road = new Road().straight(300);
  for (let i = 0; i < 40; i++) {
    const r = [12, 18, 25, 35, 50, 70, 100, 150, 250][Math.floor(rnd() * 9)];
    const ang = 30 + rnd() * 130;
    road.arc(r, ang, rnd() < 0.5 ? 'L' : 'R', Math.max(2.5, r * 0.14));
    road.straight([5, 15, 40, 80, 150, 300, 600][Math.floor(rnd() * 7)]);
  }
  const r = analyze(road);
  for (const lead of [4.5, 6.5, 8]) {
    const log = drive(r, { sched: { lead } });
    const spoken = new Map();
    let late = 0, minLead = Infinity, dup = 0, order = true, lastId = -1;
    for (const e of log) for (const n of e.notes) {
      if (spoken.has(n.id)) dup++;
      spoken.set(n.id, e);
      if (n.id < lastId) order = false; lastId = n.id;
      const leadS = (n.s - e.s) / Math.max(e.v, 1.5);
      if (n.kind === 'corner') { minLead = Math.min(minLead, leadS); if (leadS < 2.0) late++; }
    }
    const missed = r.notes.filter(n => !spoken.has(n.id)).length;
    console.log(`   lead ${lead}s: ${r.notes.length} notes, ${log.length} calls, missed ${missed}, late(<2s) ${late}, shortest warning ${minLead.toFixed(1)} s`);
    ok(missed === 0, `lead ${lead}: no note missed`);
    ok(dup === 0 && order, `lead ${lead}: no repeats, road order kept`);
    ok(late <= Math.ceil(r.notes.length * 0.05), `lead ${lead}: at most 5% of corners get under 2 s of warning (got ${late})`);
  }
  const log = drive(r, {});
  console.log('   sample calls: ' + log.slice(0, 8).map(e => e.text).join('  /  '));
  ok(log.every(e => e.notes.length <= 3), 'never more than 3 notes in one breath');
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) { console.log('Failures:\n - ' + failures.join('\n - ')); process.exit(1); }
