'use strict';
/* QA: the grade of a corner must not depend on which way the previous and the next corner turn when they are
 * hundreds of metres away. Run: node test/qa/engine_neighbour.test.js
 * A bend mapped with two nodes (very common in OpenStreetMap) is built as kink + short straight + kink.
 */
const { E, Road, describe } = require('./lib.js');
let fail = 0;
function twoNode(total, chord, dirPrev, dirNext, gap) {
  const road = new Road().straight(300).arc(60, 70, dirPrev, 6).straight(gap)
    .kink(total / 2, 'R').straight(chord).kink(total / 2, 'R')
    .straight(gap).arc(60, 70, dirNext, 6).straight(300);
  const res = E.analyzeRoute({ coords: road.coords() });
  const s = 300 + 60 * 70 * Math.PI / 180 + gap;
  return res.corners.find(c => c.s0 < s + chord + 5 && c.s1 > s - 5);
}
console.log('two-node right-hand bend between two other corners that are `gap` metres away on each side');
console.log('total  chord  gap   neighbours L..L          neighbours R..R          neighbours L..R');
for (const [total, chord] of [[30, 5], [45, 7], [60, 10], [75, 10], [90, 12]]) {
  for (const gap of [150, 400]) {
    const a = twoNode(total, chord, 'L', 'L', gap), b = twoNode(total, chord, 'R', 'R', gap), c = twoNode(total, chord, 'L', 'R', gap);
    const f = (x) => (x ? `R${x.grade} rEff ${x.rEff.toFixed(0).padStart(3)} m` : 'none          ').padEnd(24);
    const diff = !a || !b || a.grade !== b.grade;
    if (diff) fail++;
    console.log(`${String(total).padStart(4)}°  ${String(chord).padStart(3)} m  ${String(gap).padStart(3)}   ${f(a)} ${f(b)} ${f(c)} ${diff ? '<-- grade depends on distant neighbours' : ''}`);
  }
}
// the same bend drawn as a true arc sampled finely, for reference
for (const [total, chord] of [[45, 7], [60, 10]]) {
  const r = chord / (2 * Math.sin(total / 4 * Math.PI / 180)) ; // radius of the circle through the two nodes with tangents at the nodes (approx.)
  const ref = E.analyzeRoute({ coords: new Road().straight(300).arc(r, total, 'R', 1.5).straight(300).coords() }).corners[0];
  console.log(`reference: a finely mapped ${total}° arc of radius ${r.toFixed(1)} m is ${ref ? describe(ref) : 'none'}`);
}
console.log(fail ? `\nFAIL: ${fail} cases where the grade changes with the direction of corners that are 150 m or 400 m away` : '\nok');
process.exit(fail ? 1 : 0);
