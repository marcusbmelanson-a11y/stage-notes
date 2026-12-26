const { E, Road, describe } = require('./lib.js');
for (const [angle, frac, rs] of [[160, 0.05, [82.6, 87.5, 92.8, 98.3]], [160, 0.18, [43.5, 46.1, 48.9, 51.8]]]) {
  for (const r of rs) {
    const road = new Road().straight(400).arc(r, angle, 'L', Math.max(1.5, r * frac)).straight(400);
    const path = E.buildPath(road.coords());
    const det = E.detectCorners(path);
    const kept = det.kept;
    const res = E.analyzeRoute({ coords: road.coords() });
    console.log(`angle ${angle} frac ${frac} r ${r}: pts ${path.n}, kept ${kept.length}, corners: ${res.corners.map(c => describe(c) + ' rMin ' + c.rMin.toFixed(1) + ' n ' + c.n).join(' | ')}`);
    // kept vertex spacing
    const sp = []; for (let i = 1; i < kept.length; i++) sp.push((path.s[kept[i]] - path.s[kept[i - 1]]).toFixed(1));
    console.log('    kept spacing:', sp.join(' '));
  }
}
