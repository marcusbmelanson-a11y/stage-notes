'use strict';
/* QA helpers: random road specs on top of test/synth.js, a GPS simulator and small utilities. */
const path = require('path');
const E = require(path.join(__dirname, '..', '..', 'src', 'engine.js'));
const { Road, rng } = require(path.join(__dirname, '..', 'synth.js'));

/** A road spec is a list of steps: ['s', len] straight, ['a', r, angle, dir, frac] arc, ['k', angle, dir] kink. */
function randomSpec(rnd, opt) {
  const o = Object.assign({ n: 12, minStraight: 120, maxStraight: 600, rMin: 8, rMax: 320, kinks: 0.15, separated: true }, opt);
  const spec = [['s', 200 + rnd() * 300]];
  for (let i = 0; i < o.n; i++) {
    const dir = rnd() < 0.5 ? 'L' : 'R';
    if (rnd() < o.kinks) spec.push(['k', 20 + rnd() * 100, dir]);
    else {
      // log-uniform radius so tight and fast corners are both common
      const r = Math.exp(Math.log(o.rMin) + rnd() * (Math.log(o.rMax) - Math.log(o.rMin)));
      const angle = 25 + rnd() * (r < 30 ? 170 : r < 100 ? 110 : 60);
      const frac = 0.06 + rnd() * 0.3;
      spec.push(['a', r, angle, dir, frac]);
    }
    spec.push(['s', o.separated ? o.minStraight + rnd() * (o.maxStraight - o.minStraight) : rnd() * 120]);
  }
  return spec;
}

function build(spec, opt) {
  const o = Object.assign({ mirror: false, density: 1, lat0: null, lon0: null, heading: 0 }, opt);
  const road = new Road(o.lat0, o.lon0, o.heading);
  for (const st of spec) {
    if (st[0] === 's') { if (st[1] > 0.5) road.straight(st[1]); }
    else if (st[0] === 'a') {
      const dir = o.mirror ? (st[3] === 'L' ? 'R' : 'L') : st[3];
      road.arc(st[1], st[2], dir, Math.max(1.5, st[1] * st[4] / o.density));
    } else if (st[0] === 'k') road.kink(st[1], o.mirror ? (st[2] === 'L' ? 'R' : 'L') : st[2]);
  }
  return road;
}

function analyze(coords, extra, opts) { return E.analyzeRoute(Object.assign({ coords }, extra || {}), opts || {}); }

function tag(c) { return c.dir + (c.hairpin ? 'H' : c.square ? 'S' : c.callGrade) + (c.mods.length ? ':' + c.mods.join('') : ''); }
function describe(c) { return `${tag(c)} (g${c.grade} ${c.angle.toFixed(0)}deg rEff ${c.rEff.toFixed(1)} s ${c.s0.toFixed(0)}-${c.s1.toFixed(0)})`; }

/** Gaussian noise from a uniform generator. */
function gauss(rnd) { let u = 0, v = 0; while (u === 0) u = rnd(); while (v === 0) v = rnd(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); }

const D2R = Math.PI / 180, R_EARTH = 6371008.8;
function offset(lat, lon, dxEast, dyNorth) {
  return [lat + dyNorth / R_EARTH / D2R, lon + dxEast / (R_EARTH * Math.cos(lat * D2R)) / D2R];
}

class Tally {
  constructor() { this.pass = 0; this.fail = 0; this.failures = []; this.notes = []; }
  ok(cond, msg) { if (cond) this.pass++; else { this.fail++; if (this.failures.length < 400) this.failures.push(msg); } return !!cond; }
  section(name) { console.log('\n== ' + name); }
  note(msg) { this.notes.push(msg); console.log('   ' + msg); }
  done() {
    console.log(`\n${this.pass} checks passed, ${this.fail} failed`);
    if (this.fail) { console.log('FAILURES (first ' + Math.min(this.failures.length, 60) + '):'); this.failures.slice(0, 60).forEach(f => console.log('  - ' + f)); }
    return this.fail;
  }
}

module.exports = { E, Road, rng, randomSpec, build, analyze, tag, describe, gauss, offset, Tally };
