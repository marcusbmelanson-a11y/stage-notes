const E = require('../../src/engine.js'); const { getRoute } = require('../real.js');
(async () => {
  for (const [name, pts] of [['Ordino-Arcalis', [[42.5556, 1.5332], [42.6230, 1.4990]]], ['SantJulia-track', [[42.46666, 1.49206], [42.45774, 1.44804]]], ['town', [[42.4984, 1.5060], [42.5090, 1.5404]]]]) {
    const { input, route } = await getRoute(pts);
    const r = E.analyzeRoute(input, {});
    console.log(`\n${name}: length ${r.length.toFixed(0)} m; rbtSpans ${JSON.stringify(r.rbtSpans.map(s => s.map(x => +x.toFixed(0))))}`);
    console.log('  valhalla maneuvers:', route.trip.legs.map(l => l.maneuvers.map(m => `${m.type}@${m.begin_shape_index}-${m.end_shape_index}`).join(' ')).join(' | '));
    console.log('  engine maneuvers:', r.maneuvers.map(m => `${m.kind}${m.dir || ''}@${m.s.toFixed(0)}`).join(' '));
    console.log('  rbt edges:', input.edges.filter(e => e.rbt).map(e => `${e.s0.toFixed(0)}-${e.s1.toFixed(0)}`).join(' '));
    for (const sp of r.rbtSpans) {
      const cs = r.corners.filter(c => c.s0 < sp[1] + 10 && c.s1 > sp[0] - 10);
      const ns = r.notes.filter(n => n.s < sp[1] + 30 && n.s1 > sp[0] - 30);
      console.log(`  span ${sp[0].toFixed(0)}-${sp[1].toFixed(0)}: corners hidden inside: ${cs.map(c => c.dir + c.grade + '(' + c.angle.toFixed(0) + 'deg)@' + c.s0.toFixed(0)).join(' ') || 'none'}; notes around: ${ns.map(n => E.render(n.tokens, {}).text + '@' + n.s.toFixed(0)).join(' ') || 'NONE'}`);
    }
  }
})();
