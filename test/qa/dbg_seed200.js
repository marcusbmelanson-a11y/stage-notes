const { E, Road, rng, randomSpec, build, analyze, tag, describe } = require('./lib.js');
const seed = 200, regime = { lo: 0.06, hi: 0.125 };
const rnd = rng(seed * 32452843 + 11);
const spec = randomSpec(rnd, { n: 10, separated: true, kinks: 0 });
for (const st of spec) if (st[0] === 'a') st[4] = regime.lo + (st[4] - 0.06) / 0.3 * (regime.hi - regime.lo);
for (const density of [1, 2]) {
  const road = build(spec, { density });
  const path = E.buildPath(road.coords());
  const det = E.detectCorners(path);
  const t = road.truth[2];
  console.log(`density ${density}: truth arc ${t.dir} r ${t.r.toFixed(2)} ${t.angle.toFixed(1)}deg s ${t.s0.toFixed(1)}-${t.s1.toFixed(1)}`);
  const near = det.kept.filter(i => path.s[i] > t.s0 - 80 && path.s[i] < t.s1 + 80);
  console.log('   kept vertices near it (s, x, y):', near.map(i => `${path.s[i].toFixed(1)}`).join('  '));
  console.log('   all path points near it:', Array.from({ length: path.n }, (_, i) => i).filter(i => path.s[i] > t.s0 - 5 && path.s[i] < t.s1 + 5).map(i => path.s[i].toFixed(2)).join(' '));
  console.log('   corner:', det.corners.filter(c => c.s0 < t.s1 + 10 && c.s1 > t.s0 - 10).map(c => describe(c) + ' rMin ' + c.rMin.toFixed(1) + ' n ' + c.n).join(' | '));
  // headings of the kept polyline around the arc
  let prev = null;
  for (let k = 1; k < near.length; k++) {
    const a = near[k - 1], b = near[k];
    const h = Math.atan2(path.x[b] - path.x[a], path.y[b] - path.y[a]) * 180 / Math.PI;
    console.log(`      seg ${path.s[a].toFixed(1)} -> ${path.s[b].toFixed(1)} len ${(path.s[b] - path.s[a]).toFixed(1)} heading ${h.toFixed(2)}${prev != null ? '  turn ' + (((h - prev + 540) % 360) - 180).toFixed(2) : ''}`);
    prev = h;
  }
}
