const { E, Road, rng, randomSpec, build, analyze, tag, describe } = require('./lib.js');
const D2R = Math.PI / 180;
// reproduce the comparisons of section 5 and print the truth for every corner that moved two grades or more
for (const regime of [{ name: 'fine', lo: 0.06, hi: 0.125, dens: [0.5, 2] }, { name: 'coarse', lo: 0.06, hi: 0.36, dens: [0.5, 2, 4] }]) {
  let shown = 0;
  for (let seed = 1; seed <= 300; seed++) {
    const rnd = rng(seed * 32452843 + 11);
    const spec = randomSpec(rnd, { n: 10, separated: true, kinks: 0 });
    for (const st of spec) if (st[0] === 'a') st[4] = regime.lo + (st[4] - 0.06) / 0.3 * (regime.hi - regime.lo);
    const roadB = build(spec), base = analyze(roadB.coords());
    for (const density of regime.dens) {
      const roadO = build(spec, { density }), other = analyze(roadO.coords());
      if (other.corners.length !== base.corners.length) continue;
      for (let i = 0; i < base.corners.length; i++) {
        const p = base.corners[i], q = other.corners[i];
        if (Math.abs(p.grade - q.grade) < 2) continue;
        const coarse = density < 1 ? q : p, fine = density < 1 ? p : q;
        if (!(coarse.grade > fine.grade)) continue;   // only the unsafe direction: the coarser mapping is called faster
        const t = roadB.truth.find(t => t.s0 < p.s1 + 10 && t.s1 > p.s0 - 10);
        const driven = t.r + E.kinkRadius(t.angle * D2R, 1), want = E.gradeOf(driven, E.DEFAULTS) || 7;
        const arcSpec = spec.filter(s => s[0] === 'a')[roadB.truth.indexOf(t)];
        if (shown++ < 14) console.log(`${regime.name} seed ${seed} x${density}: truth ${t.dir} r ${t.r.toFixed(1)} ${t.angle.toFixed(0)}deg (driven ${driven.toFixed(0)} m = grade ${want}); spacing base ${(Math.max(1.5, arcSpec[1] * arcSpec[4])).toFixed(1)} m, other ${(Math.max(1.5, arcSpec[1] * arcSpec[4] / density)).toFixed(1)} m\n      base  ${describe(p)} n=${p.n}\n      other ${describe(q)} n=${q.n}`);
      }
    }
  }
  console.log(regime.name, 'unsafe-direction cases:', shown);
}
