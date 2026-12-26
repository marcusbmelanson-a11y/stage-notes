'use strict';
/* QA property tests for the engine on random synthetic roads. Run: node test/qa/engine_props.test.js [seeds]
 * Each section prints how often the property held and the first counter-examples.
 */
const { E, Road, rng, randomSpec, build, analyze, tag, describe, Tally } = require('./lib.js');
const T = new Tally();
const SEEDS = +process.argv[2] || 300;

function examples(list, n) { list.slice(0, n || 5).forEach(x => console.log('     e.g. ' + x)); }

// ------------------------------------------------------------------ 1. corners never overlap, numbers sane
T.section('1. corners never overlap and have sane numbers (random roads, close-packed bends included)');
{
  let roads = 0, corners = 0; const bad = [];
  for (let seed = 1; seed <= SEEDS; seed++) {
    const rnd = rng(seed * 7919 + 13);
    for (const separated of [true, false]) {
      const spec = randomSpec(rnd, { n: 14, separated, kinks: 0.2 });
      const road = build(spec);
      if (seed % 3 === 0) road.noise(0.3 + rnd() * 0.5, seed);
      let r;
      try { r = analyze(road.coords()); } catch (err) { bad.push(`seed ${seed} sep=${separated}: analyzeRoute threw ${err.message}`); continue; }
      roads++;
      let prevEnd = -Infinity;
      for (const c of r.corners) {
        corners++;
        const fine = c.s0 >= prevEnd - 1e-6 && c.s1 > c.s0 && c.s0 >= -1e-6 && c.s1 <= r.length + 1e-6 && c.grade >= 1 && c.grade <= 6 &&
          c.callGrade >= 1 && c.callGrade <= 6 && isFinite(c.angle) && c.angle >= 20 - 1e-9 && isFinite(c.rEff) && c.rEff >= 4 && c.sApex >= c.s0 - 1e-6 && c.sApex <= c.s1 + 1e-6 &&
          (c.dir === 'L' || c.dir === 'R') && Math.abs(c.len - (c.s1 - c.s0)) < 1e-6;
        if (!fine) bad.push(`seed ${seed} sep=${separated}: ${describe(c)} prevEnd ${prevEnd.toFixed(1)} apex ${c.sApex.toFixed(1)} len ${c.len.toFixed(1)}`);
        prevEnd = c.s1;
      }
      // notes are sorted and ids are their index
      for (let i = 0; i < r.notes.length; i++) {
        if (r.notes[i].id !== i || (i && r.notes[i].s < r.notes[i - 1].s)) { bad.push(`seed ${seed}: notes out of order at ${i}`); break; }
      }
    }
  }
  T.ok(bad.length === 0, `corner sanity: ${bad.length} problems in ${corners} corners on ${roads} roads`);
  T.note(`${roads} roads, ${corners} corners, problems: ${bad.length}`); examples(bad);
}

// ------------------------------------------------------------------ 2. grades monotonic in radius for equal angles
T.section('2. grade never gets tighter when the radius grows (same angle, same sampling)');
{
  const bad = []; let n = 0;
  const radii = []; for (let r = 6; r <= 420; r *= 1.06) radii.push(r);
  for (const angle of [25, 35, 45, 60, 75, 90, 110, 135, 160, 180]) {
    for (const frac of [0.05, 0.1, 0.18, 0.3]) {
      for (const dir of ['L', 'R']) {
        let prev = null;
        for (const r of radii) {
          const road = new Road().straight(400).arc(r, angle, dir, Math.max(1.5, r * frac)).straight(400);
          const res = analyze(road.coords());
          n++;
          // 0 corners = too gentle to call: treat as grade 7
          const g = res.corners.length === 0 ? 7 : res.corners.length === 1 ? res.corners[0].grade : null;
          if (g == null) { bad.push(`angle ${angle} frac ${frac} ${dir} r ${r.toFixed(1)}: ${res.corners.length} corners: ${res.corners.map(describe).join(' | ')}`); prev = null; continue; }
          if (prev && g < prev.g) bad.push(`angle ${angle} frac ${frac} ${dir}: r ${prev.r.toFixed(1)} -> grade ${prev.g === 7 ? 'none' : prev.g}, but larger r ${r.toFixed(1)} -> grade ${g}`);
          prev = { g, r };
        }
      }
    }
  }
  T.ok(bad.length === 0, `monotonic grades: ${bad.length} violations in ${n} single-arc roads`);
  T.note(`${n} single-arc roads, violations: ${bad.length}`); examples(bad, 12);
}

// ------------------------------------------------------------------ 2b. grade table in the README matches the engine
T.section('2b. README grade table: grade = table row of the driven radius (mapped radius + room to straighten the corner)');
{
  // README: "Driven radius" under 22 m is 1 (hairpin above 140 degrees), 22-40 is 2, 40-70 is 3, 70-120 is 4, 120-200 is 5, 200-350 is 6.
  const bounds = [22, 40, 70, 120, 200, 350];
  const bad = []; let n = 0;
  for (const r of [10, 15, 30, 55, 95, 160, 270]) {
    for (const angle of [30, 60, 90, 120, 150, 175]) {
      const res = analyze(new Road().straight(300).arc(r, angle, 'L', Math.max(2, r * 0.08)).straight(300).coords());
      const driven = r + E.kinkRadius(angle * Math.PI / 180, 1);
      let want = 0; for (let i = 0; i < bounds.length; i++) if (driven < bounds[i]) { want = i + 1; break; }
      n++;
      if (!want) { if (res.corners.length) bad.push(`r ${r} angle ${angle}: driven ${driven.toFixed(0)} m should be silent, got ${res.corners.map(describe).join(' | ')}`); continue; }
      const c = res.corners[0];
      if (!c || res.corners.length !== 1) { bad.push(`r ${r} angle ${angle}: ${res.corners.length} corners`); continue; }
      // allow the grade next door when the driven radius is within 8% of a table boundary
      const nearEdge = bounds.some(b => Math.abs(driven - b) / b < 0.08);
      if (c.grade !== want && !(nearEdge && Math.abs(c.grade - want) === 1)) bad.push(`r ${r} angle ${angle}: driven ${driven.toFixed(0)} m is grade ${want} in the README, engine says ${c.grade} (rEff ${c.rEff.toFixed(1)})`);
      if ((angle > 140 && want === 1) !== c.hairpin && !nearEdge) bad.push(`r ${r} angle ${angle}: hairpin flag ${c.hairpin}, README says ${angle > 140 && want === 1}`);
    }
  }
  T.ok(bad.length === 0, `README grade table: ${bad.length} mismatches in ${n} arcs`);
  T.note(`${n} arcs, mismatches: ${bad.length}`); examples(bad, 12);
}

// ------------------------------------------------------------------ 3. mirror
T.section('3. a mirrored road gives mirrored calls (L<->R) with the same grades');
{
  const bad = []; let n = 0, cn = 0;
  for (let seed = 1; seed <= SEEDS; seed++) {
    const rnd = rng(seed * 104729 + 7);
    const spec = randomSpec(rnd, { n: 12, separated: seed % 2 === 0, kinks: 0.2 });
    const a = analyze(build(spec).coords()), b = analyze(build(spec, { mirror: true }).coords());
    n++;
    if (a.corners.length !== b.corners.length) { bad.push(`seed ${seed}: ${a.corners.length} corners vs ${b.corners.length} mirrored`); continue; }
    for (let i = 0; i < a.corners.length; i++) {
      const p = a.corners[i], q = b.corners[i]; cn++;
      const same = p.dir !== q.dir && p.grade === q.grade && p.callGrade === q.callGrade && p.hairpin === q.hairpin && p.square === q.square &&
        p.mods.join() === q.mods.join() && Math.abs(p.s0 - q.s0) < 0.5 && Math.abs(p.s1 - q.s1) < 0.5 && Math.abs(p.angle - q.angle) < 0.5;
      if (!same) bad.push(`seed ${seed} #${i}: ${describe(p)}  vs mirrored  ${describe(q)}`);
    }
    // the spoken road book is the same with left and right swapped
    const ta = E.roadbook(a, {}).map(x => x.lead.text + ' ' + x.call.text).join(' / ');
    const tb = E.roadbook(b, {}).map(x => x.lead.text + ' ' + x.call.text).join(' / ').replace(/Left|Right|left|right/g, w => ({ Left: 'Right', Right: 'Left', left: 'right', right: 'left' }[w]));
    if (ta !== tb && !bad.some(x => x.startsWith('seed ' + seed))) bad.push(`seed ${seed}: road book text differs`);
  }
  T.ok(bad.length === 0, `mirror: ${bad.length} differences over ${n} roads / ${cn} corners`);
  T.note(`${n} roads, ${cn} corners, differences: ${bad.length}`); examples(bad);
}

// ------------------------------------------------------------------ 4. reverse
T.section('4. the reversed road gives the same corners in reverse order, grades within one');
{
  let n = 0, cn = 0, countDiff = 0, gradeOff1 = 0; const bad = [], cdiff = []; const packed = { n: 0, diff: 0, maxDiff: 0, hairpinDiff: 0 };
  for (let seed = 1; seed <= SEEDS; seed++) {
    const rnd = rng(seed * 15485863 + 3);
    const spec = randomSpec(rnd, { n: 12, separated: true, kinks: 0.15 });
    const coords = build(spec).coords();
    const a = analyze(coords), b = analyze(coords.slice().reverse());
    // close-packed bends: only the number of corners and no crash are compared (merging is direction dependent)
    {
      const spec2 = randomSpec(rnd, { n: 12, separated: false, kinks: 0.15 });
      const c2 = build(spec2).coords();
      const f = analyze(c2), g = analyze(c2.slice().reverse());
      packed.n++; if (f.corners.length !== g.corners.length) { packed.diff++; packed.maxDiff = Math.max(packed.maxDiff, Math.abs(f.corners.length - g.corners.length)); }
      const hf = f.corners.filter(c => c.hairpin).length, hg = g.corners.filter(c => c.hairpin).length;
      if (hf !== hg) packed.hairpinDiff++;
    }
    n++;
    if (a.corners.length !== b.corners.length) {
      countDiff++;
      if (cdiff.length < 8) cdiff.push(`seed ${seed}: ${a.corners.length} corners forward [${a.corners.map(tag).join(' ')}] vs ${b.corners.length} reversed [${b.corners.slice().reverse().map(tag).join(' ')}]`);
      continue;
    }
    const L = a.length;
    for (let i = 0; i < a.corners.length; i++) {
      const p = a.corners[i], q = b.corners[b.corners.length - 1 - i]; cn++;
      const posOk = Math.abs((L - q.s1) - p.s0) < 15 && Math.abs((L - q.s0) - p.s1) < 15;
      if (p.dir === q.dir || !posOk) { bad.push(`seed ${seed} #${i}: ${describe(p)} vs reversed ${describe(q)} (maps to ${(L - q.s1).toFixed(0)}-${(L - q.s0).toFixed(0)})`); continue; }
      const dg = Math.abs(p.grade - q.grade);
      if (dg === 1) gradeOff1++;
      if (dg > 1) bad.push(`seed ${seed} #${i}: grade ${p.grade} forward vs ${q.grade} reversed: ${describe(p)} / ${describe(q)}`);
      if (p.hairpin !== q.hairpin) bad.push(`seed ${seed} #${i}: hairpin ${p.hairpin} forward vs ${q.hairpin} reversed: ${describe(p)} / ${describe(q)}`);
    }
  }
  T.ok(bad.length === 0, `reverse: ${bad.length} corners differ by more than one grade, in direction, hairpin flag or place`);
  T.ok(countDiff === 0, `reverse: corner COUNT differs on ${countDiff} of ${n} roads`);
  T.note(`${n} roads, ${cn} corners compared; off by exactly one grade: ${gradeOff1}; worse: ${bad.length}; roads with a different corner count: ${countDiff}`);
  examples(bad); examples(cdiff, 8);
  T.note(`close-packed bends (no straights between them): corner count differs between directions on ${packed.diff} of ${packed.n} roads (by up to ${packed.maxDiff}); hairpin count differs on ${packed.hairpinDiff}`);
}

// ------------------------------------------------------------------ 5. sampling density
T.section('5. halving or doubling the sampling density moves no grade by more than one');
{
  // "fine" = node spacing never above 0.25 x radius after scaling; "coarse" = up to 0.7 x radius (a 40 degree bend with one or two nodes)
  for (const regime of [{ name: 'fine mapping (spacing 0.03 to 0.25 x radius)', lo: 0.06, hi: 0.125, dens: [0.5, 2] }, { name: 'coarse mapping (spacing up to 0.7 x radius)', lo: 0.06, hi: 0.36, dens: [0.5, 2, 4] }]) {
    let n = 0, cn = 0, off1 = 0, countDiff = 0, tighterWhenCoarser = 0, fasterWhenCoarser = 0; const bad = [], cdiff = [];
    for (let seed = 1; seed <= SEEDS; seed++) {
      const rnd = rng(seed * 32452843 + 11);
      const spec = randomSpec(rnd, { n: 10, separated: true, kinks: 0 });
      for (const st of spec) if (st[0] === 'a') st[4] = regime.lo + (st[4] - 0.06) / 0.3 * (regime.hi - regime.lo);
      const base = analyze(build(spec).coords());
      for (const density of regime.dens) {
        const other = analyze(build(spec, { density }).coords());
        n++;
        if (other.corners.length !== base.corners.length) {
          countDiff++;
          if (cdiff.length < 6) cdiff.push(`seed ${seed} x${density}: [${base.corners.map(tag).join(' ')}] vs [${other.corners.map(tag).join(' ')}]`);
          continue;
        }
        for (let i = 0; i < base.corners.length; i++) {
          const p = base.corners[i], q = other.corners[i]; cn++;
          const dg = Math.abs(p.grade - q.grade);
          if (dg === 1) off1++;
          if (dg > 1 || p.dir !== q.dir) {
            bad.push(`seed ${seed} x${density} #${i}: ${describe(p)} vs ${describe(q)}`);
            const coarse = density < 1 ? q : p, fine = density < 1 ? p : q;
            if (coarse.grade < fine.grade) tighterWhenCoarser++; else fasterWhenCoarser++;
          }
        }
      }
    }
    T.ok(bad.length === 0, `density, ${regime.name}: ${bad.length} corners moved by more than one grade (${tighterWhenCoarser} called tighter on the coarser mapping, ${fasterWhenCoarser} called faster)`);
    T.ok(countDiff === 0, `density, ${regime.name}: corner count differs in ${countDiff} of ${n} comparisons`);
    T.note(`${regime.name}: ${n} comparisons, ${cn} corners; off by one grade: ${off1}; worse: ${bad.length} (coarser mapping called tighter ${tighterWhenCoarser}, faster ${fasterWhenCoarser}); different corner count: ${countDiff}`);
    examples(bad, 4); examples(cdiff, 4);
  }
}

// ------------------------------------------------------------------ 6. truth: arcs are found, direction right
T.section('6. every separated arc of 30 degrees or more and radius under 250 m is found, with the right direction');
{
  let arcs = 0, missed = 0, wrongDir = 0, extra = 0; const bad = [];
  for (let seed = 1; seed <= SEEDS; seed++) {
    const rnd = rng(seed * 49979687 + 5);
    const spec = randomSpec(rnd, { n: 10, separated: true, kinks: 0, rMax: 240 });
    const road = build(spec);
    const res = analyze(road.coords());
    const used = new Set();
    for (const t of road.truth) {
      if (t.angle < 30) continue;
      arcs++;
      const hit = res.corners.find(c => c.s0 < t.s1 + 10 && c.s1 > t.s0 - 10);
      if (!hit) { missed++; if (bad.length < 10) bad.push(`seed ${seed}: missed ${t.dir} r ${t.r.toFixed(0)} ${t.angle.toFixed(0)}deg at ${t.s0.toFixed(0)}`); continue; }
      used.add(hit);
      if (hit.dir !== t.dir) { wrongDir++; bad.push(`seed ${seed}: wrong direction for ${t.dir} r ${t.r.toFixed(0)} ${t.angle.toFixed(0)}deg: ${describe(hit)}`); }
    }
    extra += res.corners.filter(c => !used.has(c)).length;
  }
  T.ok(wrongDir === 0, `truth: ${wrongDir} corners called the wrong way`);
  T.ok(missed === 0, `truth: ${missed} of ${arcs} arcs not found`);
  T.note(`${arcs} arcs; missed ${missed}; wrong direction ${wrongDir}; corners that match no arc ${extra}`); examples(bad, 10);
}

// ------------------------------------------------------------------ 7. degenerate inputs do not throw
T.section('7. degenerate inputs');
{
  const cases = {
    'empty': [], 'one point': [[53.5, -113.5]], 'two equal points': [[53.5, -113.5], [53.5, -113.5]], 'two points': [[53.5, -113.5], [53.501, -113.5]],
    'NaN in the middle': [[53.5, -113.5], [NaN, NaN], [53.501, -113.5], [53.502, -113.499]],
    'all equal': new Array(50).fill([53.5, -113.5]),
    'back and forth on a line': [[53.5, -113.5], [53.501, -113.5], [53.5, -113.5], [53.501, -113.5]],
    'across the date line': [[10, 179.999], [10, -179.999], [10.001, -179.998]],
    'at the pole': [[89.9999, 0], [89.9999, 90], [89.9999, 180]]
  };
  for (const name in cases) {
    let err = null, r = null;
    try {
      r = analyze(cases[name], { maneuvers: [{ idx: 1, kind: 'turn', dir: 'L' }], edges: [{ i0: 0, i1: 2, surface: 'gravel', limit: 50 }], hazards: [{ lat: 53.5005, lon: -113.5, type: 'bump' }], legEnds: [1, 3] });
      E.roadbook(r, {}); E.createScheduler(r, {}).update(0, 10, 0); E.createMatcher(r).update({ lat: 53.5, lon: -113.5, speed: 5, heading: 0, acc: 5, t: 1000 });
      const sim = E.createSimulator(r, {}); for (let i = 0; i < 5; i++) sim.step(1);
      for (const k of ['length', 'distance']) if (!isFinite(r[k])) err = new Error(k + ' is ' + r[k]);
      for (const k of ['km', 'perKm', 'degPerKm', 'unpavedPct']) if (!isFinite(r.summary[k])) err = new Error('summary.' + k + ' is ' + r.summary[k]);
    } catch (e) { err = e; }
    T.ok(!err, `degenerate "${name}": ${err && err.message}`);
    console.log(`   ${name}: ${err ? 'PROBLEM ' + err.message : 'ok, length ' + r.length.toFixed(1) + ' m, ' + r.notes.length + ' notes'}`);
  }
}

process.exit(T.done() ? 1 : 0);
