'use strict';
/* QA: on the five recorded real routes, which corners are graded faster only because a long straight to a distant
 * vertex that turns the same way is read as a chord of the corner's arc (engine.js detectCorners, prevSame / nextSame)?
 * The engine source is instrumented in memory (src/ is not touched): corners keep their grouping, and a second driven
 * radius is computed in which the leg before the first node and after the last node of a corner counts as a straight
 * when it is longer than the corner's own merge distance. Run: node test/qa/engine_neighbour_real.js
 */
const fs = require('fs'), path = require('path'), Module = require('module');
const root = path.join(__dirname, '..', '..');
let src = fs.readFileSync(path.join(root, 'src', 'engine.js'), 'utf8');
function patch(find, repl) { if (!src.includes(find)) throw new Error('engine source changed, cannot instrument: ' + find); src = src.replace(find, repl); }
patch("v.rPoly = (l1e + l2e) / (2 * v.ad);", "v.rPoly = (l1e + l2e) / (2 * v.ad); v._l1e = l1e; v._l2e = l2e;");
patch("const gradeMin = gradeOf(rEff, P);",
  "let rEffQA = Infinity;\n" +
  "      for (const v of g) {\n" +
  "        let a1 = v._l1e, a2 = v._l2e; const far = Math.max(P.mergeMin, 3 * v.reach);\n" +
  "        if (v === first && v.l1 > far) a1 = Math.min(v.l1, v.l2);\n" +
  "        if (v === last && v.l2 > far) a2 = Math.min(v.l1, v.l2);\n" +
  "        const rdq = Math.max(P.rFloor, Math.min(v.rKink, (a1 + a2) / (2 * v.ad) + kTot));\n" +
  "        if (rdq < rEffQA) rEffQA = rdq;\n" +
  "      }\n" +
  "      const gradeMin = gradeOf(rEff, P);");
patch("c.len = c.s1 - c.s0;", "c.len = c.s1 - c.s0; c.rEffQA = rEffQA; c.gradeQA = gradeOf(rEffQA, P);");
const m = new Module('engine.qa.js'); m.filename = path.join(root, 'src', 'engine.js'); m.paths = Module._nodeModulePaths(path.join(root, 'src'));
m._compile(src, m.filename);
const P = m.exports;
const dir = path.join(root, 'fixtures');
const read = (f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
let total = 0, changed = 0, two = 0;
for (let n = 1; n <= 5; n++) {
  const input = P.fromValhalla(read(`route${n}.route.json`), read(`route${n}.attrs.json`));
  const r = P.analyzeRoute(input, {});
  const lines = [];
  for (const c of r.corners) {
    total++;
    if (c.gradeQA !== c.grade) {
      changed++; if (c.grade - c.gradeQA >= 2) two++;
      lines.push(`   at ${(c.s0 / 1000).toFixed(2)} km: called ${c.dir}${c.hairpin ? 'H' : c.grade} (${c.angle.toFixed(0)} deg, driven radius ${c.rEff.toFixed(0)} m, ${c.n} node${c.n === 1 ? '' : 's'}); without the distant-neighbour effect ${c.dir}${c.gradeQA} (driven ${c.rEffQA.toFixed(0)} m)`);
    }
  }
  console.log(`route ${n}: ${r.corners.length} corners, ${lines.length} graded faster because of a distant same-direction corner`);
  lines.forEach(l => console.log(l));
}
console.log(`\n${changed} of ${total} corners on the real routes are affected (${two} by two grades or more).`);
