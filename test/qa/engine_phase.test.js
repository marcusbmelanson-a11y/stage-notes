'use strict';
/* QA: how well is a plain circular arc graded when the mapped nodes do not happen to sit on the tangent points?
 * Real OpenStreetMap ways are sampled at arbitrary places, the synthetic roads in test/synth.js always put a node exactly
 * where an arc starts and ends. Here a straight + arc + straight is traced densely and then re-sampled at a fixed spacing
 * with a random phase. Run: node test/qa/engine_phase.test.js
 */
const { E, Road, rng, describe } = require('./lib.js');
const D2R = Math.PI / 180;
function dense(r, angle, dir, lead) {
  const road = new Road().straight(lead, 0.25).arc(r, angle, dir, 0.25).straight(lead, 0.25);
  return road;
}
function resample(road, spacing, phase) {
  // cumulative length along the dense polyline in the flat frame
  const pts = road.pts, cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  const L = cum[cum.length - 1], out = [pts[0]];
  let j = 0;
  for (let s = phase; s < L - 0.5; s += spacing) {
    while (j < cum.length - 2 && cum[j + 1] < s) j++;
    const t = (s - cum[j]) / (cum[j + 1] - cum[j] || 1);
    out.push([pts[j][0] + (pts[j + 1][0] - pts[j][0]) * t, pts[j][1] + (pts[j + 1][1] - pts[j][1]) * t]);
  }
  out.push(pts[pts.length - 1]);
  const c = Math.cos(road.lat0 * D2R), R = 6371008.8;
  return out.map(p => [road.lat0 + p[1] / R / D2R, road.lon0 + p[0] / (R * c) / D2R]);
}
const P = E.DEFAULTS;
const rnd = rng(4242);
const rows = [];
let total = 0; const hist = {};
const worst = [];
for (const r of [12, 18, 30, 50, 90, 150, 260]) {
  for (const angle of [40, 60, 90, 120, 170]) {
    const truth = dense(r, angle, 'L', 300);
    const kTot = E.kinkRadius(angle * D2R, P.lat);
    const wantR = r + kTot, want = E.gradeOf(wantR, P) || 7;
    for (const frac of [0.08, 0.15, 0.25, 0.4]) {
      const spacing = Math.max(2, r * frac);
      const diffs = { n: 0 };
      for (let k = 0; k < 40; k++) {
        const coords = resample(truth, spacing, rnd() * spacing);
        const res = E.analyzeRoute({ coords });
        let got;
        if (res.corners.length === 0) got = 7;
        else if (res.corners.length === 1) got = res.corners[0].grade;
        else got = Math.min.apply(null, res.corners.map(c => c.grade)); // split into pieces: take the tightest piece
        const d = got - want;
        diffs[d] = (diffs[d] || 0) + 1; diffs.n++;
        hist[d] = (hist[d] || 0) + 1; total++;
        if (res.corners.length > 1) { diffs.split = (diffs.split || 0) + 1; }
        if (Math.abs(d) >= 2 && worst.length < 12) worst.push(`r ${r} angle ${angle} spacing ${spacing.toFixed(1)} (=${frac}r): expected grade ${want === 7 ? 'none' : want} (driven ${wantR.toFixed(0)} m), got ${got === 7 ? 'none' : got}: ${res.corners.map(describe).join(' | ')}`);
      }
      rows.push({ r, angle, frac, want, diffs });
    }
  }
}
console.log('grade error = called grade minus the grade of the true driven radius (negative = called tighter than it is)');
console.log('overall, ' + total + ' re-sampled arcs: ' + Object.keys(hist).map(Number).sort((a, b) => a - b).map(k => `${k > 0 ? '+' : ''}${k}: ${(hist[k] / total * 100).toFixed(1)}%`).join('   '));
console.log('\nby sampling spacing (fraction of the radius):');
for (const frac of [0.08, 0.15, 0.25, 0.4]) {
  const h = {}; let n = 0;
  for (const row of rows) if (row.frac === frac) for (const k in row.diffs) if (k !== 'n' && k !== 'split') { h[k] = (h[k] || 0) + row.diffs[k]; n += row.diffs[k]; }
  console.log(`  ${frac}r: ` + Object.keys(h).map(Number).sort((a, b) => a - b).map(k => `${k > 0 ? '+' : ''}${k}: ${(h[k] / n * 100).toFixed(1)}%`).join('   '));
}
console.log('\nby radius:');
for (const r of [12, 18, 30, 50, 90, 150, 260]) {
  const h = {}; let n = 0, split = 0;
  for (const row of rows) if (row.r === r) { split += row.diffs.split || 0; for (const k in row.diffs) if (k !== 'n' && k !== 'split') { h[k] = (h[k] || 0) + row.diffs[k]; n += row.diffs[k]; } }
  console.log(`  r ${r}: ` + Object.keys(h).map(Number).sort((a, b) => a - b).map(k => `${k > 0 ? '+' : ''}${k}: ${(h[k] / n * 100).toFixed(1)}%`).join('   ') + `   (arc split into several corners: ${split} of ${n})`);
}
console.log('\nexamples two or more grades out:'); worst.forEach(w => console.log('  ' + w));
