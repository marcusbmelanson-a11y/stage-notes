const E = require('../../src/engine.js'); const { getRoute } = require('../real.js');
(async () => {
  const { input } = await getRoute([[42.4984, 1.5060], [42.5090, 1.5404]]);
  const r = E.analyzeRoute(input, {});
  const c = r.corners.find(c => c.dir === 'L' && Math.abs(c.s0 - 1439) < 3);
  console.log('corner', c.dir + c.grade, 'angle', c.angle.toFixed(0), 's', c.s0.toFixed(0), '-', c.s1.toFixed(0), 'apex', c.sApex.toFixed(0), 'rMin', c.rMin.toFixed(1), 'rEff', c.rEff.toFixed(1), 'n', c.n);
  const p = r.path;
  for (let i = 1; i < p.n - 1; i++) {
    if (p.s[i] < 1400 || p.s[i] > 1580) continue;
    const ax = p.x[i] - p.x[i - 1], ay = p.y[i] - p.y[i - 1], bx = p.x[i + 1] - p.x[i], by = p.y[i + 1] - p.y[i];
    const d = Math.atan2(ax * by - ay * bx, ax * bx + ay * by) * 180 / Math.PI;
    console.log(`  s ${p.s[i].toFixed(1)}  turn ${d.toFixed(1)} deg (${d > 0 ? 'L' : 'R'})  leg in ${Math.hypot(ax, ay).toFixed(1)} out ${Math.hypot(bx, by).toFixed(1)}`);
  }
  console.log('notes 1380-1600:', r.notes.filter(n => n.s > 1380 && n.s < 1600).map(n => E.render(n.tokens, {}).text + '@' + n.s.toFixed(0)).join(' | '));
})();
