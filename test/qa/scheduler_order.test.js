'use strict';
/* QA: a speed camera is warned 1.9 x earlier than a corner (at least 250 m). When three or more uncalled notes lie
 * between the car and the camera, the scheduler starts the call two notes before the camera and leaves the nearer
 * ones for a later call, so the driver hears corners out of road order.
 * Run: node test/qa/scheduler_order.test.js
 */
const { E, Road } = require('./lib.js');
function run(label, road, camAt, v) {
  const coords = road.coords();
  const path = E.buildPath(coords);
  const cam = E.pointAt(path, camAt);
  const route = E.analyzeRoute({ coords, hazards: [{ lat: cam.lat, lon: cam.lon, type: 'camera', id: 1 }] }, {});
  console.log(`\n${label}\n  road order:`);
  for (const n of route.notes) console.log(`   ${n.s.toFixed(0).padStart(5)} m  ${E.render(n.tokens, {}).text}`);
  const sched = E.createScheduler(route, {}); sched.reset(0);
  console.log(`  what is spoken at a steady ${v} m/s (${Math.round(v * 3.6)} km/h):`);
  // A hazard (camera, bump) announced early on its own is by design. What must not happen: a corner or a turn is
  // called while a corner or turn that comes BEFORE it on the road has not been called yet.
  const called = new Set(); let bad = 0, busyUntil = 0; const pending = [];
  const isCorner = (n) => n.kind === 'corner' || (n.kind === 'nav' && n.nav !== 'finish' && n.nav !== 'checkpoint');
  for (let s = 0, t = 0; s < route.length; s += v * 0.2, t += 0.2) {
    const u = sched.update(s, v, t * 1000);
    if (u) {
      let out = false;
      for (const n of u.notes) {
        if (isCorner(n) && route.notes.some(m => isCorner(m) && m.id < n.id && !called.has(m.id) && !u.notes.includes(m) && m.s1 >= s)) out = true;
        called.add(n.id);
      }
      if (out) bad++;
      pending.push({ u, s, out });
    }
    // one voice: a call takes about 0.45 s per clip
    if (pending.length && t >= busyUntil) {
      const q = pending.shift(), w = E.render(q.u.tokens, {});
      busyUntil = t + 0.2 + 0.45 * w.clips.length;
      const d = q.u.notes[0].s - s;
      console.log(`   scheduled with the car at ${q.s.toFixed(0).padStart(4)} m, voice starts at ${s.toFixed(0).padStart(4)} m: "${w.text}"` +
        (q.u.tokens[0].t === 'd' ? `  (first note really ${d.toFixed(0)} m ahead)` : '') + (q.out ? '   <-- called before a corner that comes first on the road' : ''));
    }
  }
  return bad;
}
let bad = 0;
// three bends 30 m apart, a camera 30 m after the last one
bad += run('A. left, right, left 30 m apart, camera 30 m after them',
  new Road().straight(600).kink(40, 'L').straight(30).kink(40, 'R').straight(30).kink(40, 'L').straight(500), 690, 20);
// the same with a junction turn instead of a camera is not affected at this speed (turns are warned 1.45 x earlier)
bad += run('B. four bends 28 m apart, camera right after them, 25 m/s',
  new Road().straight(700).kink(35, 'R').straight(28).kink(35, 'L').straight(28).kink(35, 'R').straight(28).kink(35, 'L').straight(500), 800, 25);
console.log(bad ? `\nFAIL: ${bad} call(s) name a corner before a nearer corner has been called` : '\nok: corners are called in road order');
process.exit(bad ? 1 : 0);
