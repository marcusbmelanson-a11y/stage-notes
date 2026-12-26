'use strict';
/* QA property tests for the route matcher (engine.js createMatcher). Run: node test/qa/matcher_props.test.js
 *  1. figure of eight (the route crosses itself twice)       2. out and back along the same road
 *  3. loop that ends where it starts: where does the first fix land?   4. hairpins stacked 25 m apart
 * GPS fixes once a second with noise; the matched distance must not jump backwards and must stay near the truth.
 */
const { E, Road, rng, gauss, offset, Tally } = require('./lib.js');
const T = new Tally();
const D2R = Math.PI / 180;

function drive(route, opt) {
  const o = Object.assign({ v: 14, noise: 4, heading: true, acc: 6, seed: 1, from: 0, to: route.length, dt: 1 }, opt);
  const rnd = rng(o.seed * 7907 + 3);
  const m = E.createMatcher(route);
  let prev = null, maxBack = 0, maxErr = 0, off = 0, n = 0, t = 1000, wrongPass = 0;
  const backs = [];
  for (let s = o.from; s <= o.to; s += o.v * o.dt) {
    const p = route.pointAt(s);
    const [lat, lon] = offset(p.lat, p.lon, gauss(rnd) * o.noise, gauss(rnd) * o.noise);
    const fix = { lat, lon, speed: o.v, heading: o.heading ? (p.bearing + gauss(rnd) * 6 + 360) % 360 : null, acc: o.acc, t };
    t += o.dt * 1000;
    const r = m.update(fix);
    n++;
    if (!r.onRoute) { off++; continue; }
    const err = Math.abs(r.s - s);
    if (err > maxErr) maxErr = err;
    if (err > 60) wrongPass++;
    if (prev != null && r.s < prev) { const b = prev - r.s; if (b > maxBack) maxBack = b; if (b > 5 && backs.length < 4) backs.push(`true s ${s.toFixed(0)}: matched ${prev.toFixed(0)} -> ${r.s.toFixed(0)}`); }
    prev = r.s;
  }
  return { maxBack, maxErr, off, n, wrongPass, backs };
}

function lemniscate(a, t0, t1, step) {
  // Gerono figure of eight: x = a sin t, y = a sin t cos t, crossing itself at the origin
  const road = new Road(53.5, -113.5, 0);
  const pts = [];
  for (let t = t0; t <= t1 + 1e-9; t += step) pts.push([a * Math.sin(t), a * Math.sin(t) * Math.cos(t)]);
  const c = Math.cos(road.lat0 * D2R), R = 6371008.8;
  return pts.map(p => [road.lat0 + p[1] / R / D2R, road.lon0 + p[0] / (R * c) / D2R]);
}

// ------------------------------------------------------------------ 1
T.section('1. figure of eight (self-crossing route)');
for (const a of [80, 150, 400]) {
  const coords = lemniscate(a, Math.PI / 2 + 0.25, Math.PI / 2 + 2 * Math.PI - 0.25, 0.02);
  const route = E.analyzeRoute({ coords });
  for (const heading of [true, false]) {
    let worstBack = 0, worstErr = 0, off = 0, wrong = 0, n = 0; const ex = [];
    for (let seed = 1; seed <= 30; seed++) {
      const r = drive(route, { seed, heading, v: 8 + (seed % 4) * 4, noise: 2 + (seed % 3) * 2 });
      worstBack = Math.max(worstBack, r.maxBack); worstErr = Math.max(worstErr, r.maxErr); off += r.off; wrong += r.wrongPass; n += r.n;
      if (ex.length < 2) r.backs.forEach(b => ex.push(`seed ${seed}: ${b}`));
    }
    T.ok(worstBack <= 5, `figure of eight a=${a} heading=${heading}: backwards jump of ${worstBack.toFixed(0)} m`);
    T.ok(wrong === 0, `figure of eight a=${a} heading=${heading}: ${wrong} fixes matched more than 60 m from the truth`);
    T.note(`lobe ${a} m (${(route.length / 1000).toFixed(2)} km), heading ${heading ? 'given' : 'absent'}: ${n} fixes, largest backwards step ${worstBack.toFixed(1)} m, largest error ${worstErr.toFixed(0)} m, matched to the wrong pass ${wrong}, off route ${off}`);
    ex.forEach(x => console.log('     e.g. ' + x));
  }
}

// ------------------------------------------------------------------ 2
T.section('2. out and back along the same road (turn round at the far end)');
for (const variant of ['hairpin turnaround', 'same line both ways']) {
  // outbound: a few bends; then a tight turnaround; then the same road back
  const out = new Road().straight(300).arc(80, 40, 'L', 8).straight(250).arc(50, 60, 'R', 6).straight(300);
  const outC = out.coords();
  let coords;
  if (variant === 'hairpin turnaround') {
    const loop = new Road(outC[outC.length - 1][0], outC[outC.length - 1][1], out.h / D2R).straight(5).arc(7, 180, 'L', 2).straight(5);
    const back = outC.slice().reverse().map(p => offset(p[0], p[1], 0, 0));
    coords = outC.concat(loop.coords().slice(1), back.slice(1));   // the return leg is the outbound road itself (the 14 m jump back onto it is part of the turn)
  } else coords = outC.concat(outC.slice(0, -1).reverse());
  const route = E.analyzeRoute({ coords });
  for (const heading of [true, false]) {
    let worstBack = 0, worstErr = 0, off = 0, wrong = 0, n = 0; const ex = [];
    for (let seed = 1; seed <= 30; seed++) {
      const r = drive(route, { seed, heading, v: 8 + (seed % 4) * 4, noise: 2 + (seed % 3) * 2 });
      worstBack = Math.max(worstBack, r.maxBack); worstErr = Math.max(worstErr, r.maxErr); off += r.off; wrong += r.wrongPass; n += r.n;
      if (ex.length < 2) r.backs.forEach(b => ex.push(`seed ${seed}: ${b}`));
    }
    T.ok(worstBack <= 5, `out and back (${variant}) heading=${heading}: backwards jump of ${worstBack.toFixed(0)} m`);
    T.ok(wrong === 0, `out and back (${variant}) heading=${heading}: ${wrong} fixes matched to the other direction's pass`);
    T.note(`${variant}, heading ${heading ? 'given' : 'absent'}: ${n} fixes, largest backwards step ${worstBack.toFixed(1)} m, largest error ${worstErr.toFixed(0)} m, matched to the wrong pass ${wrong}, off route ${off}`);
    ex.forEach(x => console.log('     e.g. ' + x));
  }
  // joining the route in the middle of the return leg: with a heading the matcher should pick the return pass
  let wrongJoin = 0, joins = 0;
  for (let seed = 1; seed <= 40; seed++) {
    const rnd = rng(seed * 31 + 5);
    const s = route.length * (0.6 + rnd() * 0.3);
    const p = route.pointAt(s);
    const m = E.createMatcher(route);
    const [lat, lon] = offset(p.lat, p.lon, gauss(rnd) * 3, gauss(rnd) * 3);
    const r = m.update({ lat, lon, speed: 12, heading: p.bearing, acc: 6, t: 1000 });
    joins++; if (!r.onRoute || Math.abs(r.s - s) > 60) wrongJoin++;
  }
  T.ok(wrongJoin === 0, `out and back (${variant}): joining on the return leg with a heading lands on the outbound pass ${wrongJoin} of ${joins} times`);
  T.note(`joining on the return leg with a heading: wrong pass ${wrongJoin} of ${joins}`);
}

// ------------------------------------------------------------------ 3
T.section('3. loop route (finish = start): where does the first fix land when the car waits at the start line?');
for (const lenKm of [1.5, 4, 12]) {
  // a rounded rectangle whose last point is its first point
  const side = lenKm * 1000 / 4 - 40;
  const road = new Road().straight(side / 2).arc(25, 90, 'R', 4).straight(side).arc(25, 90, 'R', 4).straight(side).arc(25, 90, 'R', 4).straight(side).arc(25, 90, 'R', 4).straight(side / 2);
  const coords = road.coords(); coords[coords.length - 1] = coords[0].slice();
  const route = E.analyzeRoute({ coords });
  for (const scen of [{ name: 'parked on the start line, no heading', back: 0, heading: null, speed: 0 }, { name: 'parked 8 m before the start line, no heading', back: 8, heading: null, speed: 0 },
    { name: 'rolling over the start line at 5 m/s with a heading', back: 0, heading: 0, speed: 5 }]) {
    let atEnd = 0, n = 0, finishedAtOnce = 0;
    for (let seed = 1; seed <= 200; seed++) {
      const rnd = rng(seed * 1009 + 7);
      const p0 = route.pointAt(0);
      const [lat, lon] = offset(p0.lat, p0.lon, gauss(rnd) * 4, gauss(rnd) * 4 - scen.back);   // the road starts northbound: "before the line" is south of it
      const m = E.createMatcher(route);
      const r = m.update({ lat, lon, speed: scen.speed, heading: scen.heading, acc: 6, t: 1000 });
      n++;
      if (r.onRoute && r.s > route.length / 2) atEnd++;
      if (r.onRoute && r.s >= route.length - 12) finishedAtOnce++;   // app.js tick(): s >= route.length - 12 ends the drive
    }
    T.ok(finishedAtOnce === 0, `loop ${lenKm} km, ${scen.name}: first fix lands within 12 m of the FINISH in ${finishedAtOnce} of ${n} tries (the drive would end at once)`);
    T.note(`${lenKm} km loop, ${scen.name}: first fix matched to the end of the route ${atEnd} of ${n}; inside the 12 m "finished" zone ${finishedAtOnce} of ${n}`);
  }
}

// ------------------------------------------------------------------ 4
T.section('4. stacked hairpins: legs 25 m apart');
{
  const road = new Road().straight(200);
  for (let i = 0; i < 6; i++) road.arc(12.5, 180, i % 2 ? 'L' : 'R', 3).straight(180);
  const route = E.analyzeRoute({ coords: road.coords() });
  for (const heading of [true, false]) {
    let worstBack = 0, worstErr = 0, off = 0, wrong = 0, n = 0;
    for (let seed = 1; seed <= 30; seed++) {
      const r = drive(route, { seed, heading, v: 7 + (seed % 3) * 3, noise: 3 + (seed % 3) * 3, acc: 8 + (seed % 3) * 10 });
      worstBack = Math.max(worstBack, r.maxBack); worstErr = Math.max(worstErr, r.maxErr); off += r.off; wrong += r.wrongPass; n += r.n;
    }
    T.ok(worstBack <= 5, `stacked hairpins heading=${heading}: backwards jump of ${worstBack.toFixed(0)} m`);
    T.ok(wrong === 0, `stacked hairpins heading=${heading}: ${wrong} fixes matched to the wrong leg`);
    T.note(`heading ${heading ? 'given' : 'absent'}: ${n} fixes, largest backwards step ${worstBack.toFixed(1)} m, largest error ${worstErr.toFixed(0)} m, wrong leg ${wrong}, off route ${off}`);
  }
}

process.exit(T.done() ? 1 : 0);
