/* Synthetic road builder for tests: straights and arcs in a flat metre frame, converted to lat/lon. */
'use strict';
const R_EARTH = 6371008.8, D2R = Math.PI / 180;

function Road(lat0, lon0, headingDeg) {
  this.lat0 = lat0 == null ? 53.5 : lat0; this.lon0 = lon0 == null ? -113.5 : lon0;
  this.x = 0; this.y = 0; this.h = (headingDeg || 0) * D2R; // heading: 0 = north, clockwise
  this.pts = [[0, 0]];
  this.truth = []; // {s0, s1, dir, r, angle}
  this.s = 0;
}
Road.prototype.straight = function (len, step) {
  const n = step ? Math.max(1, Math.round(len / step)) : 1;
  for (let i = 1; i <= n; i++) {
    this.pts.push([this.x + Math.sin(this.h) * len * i / n, this.y + Math.cos(this.h) * len * i / n]);
  }
  this.x += Math.sin(this.h) * len; this.y += Math.cos(this.h) * len; this.s += len;
  return this;
};
/** dir 'L' or 'R'; spacing = metres between samples, or a function returning the next spacing */
Road.prototype.arc = function (r, angleDeg, dir, spacing) {
  const sign = dir === 'L' ? -1 : 1; // left turn decreases compass heading
  const total = angleDeg * D2R, len = r * total;
  const cx = this.x + Math.sin(this.h + sign * Math.PI / 2) * r, cy = this.y + Math.cos(this.h + sign * Math.PI / 2) * r;
  let done = 0;
  const next = typeof spacing === 'function' ? spacing : () => (spacing || Math.max(2, r * 0.15));
  const h0 = this.h;
  while (done < len - 1e-9) {
    done = Math.min(len, done + next());
    if (len - done < 0.5) done = len;
    const a = h0 + sign * (done / r);
    this.pts.push([cx - Math.sin(a + sign * Math.PI / 2) * r, cy - Math.cos(a + sign * Math.PI / 2) * r]);
  }
  this.truth.push({ s0: this.s, s1: this.s + len, dir, r, angle: angleDeg });
  this.h = h0 + sign * total; this.s += len;
  const last = this.pts[this.pts.length - 1]; this.x = last[0]; this.y = last[1];
  return this;
};
/** sharp change of heading at a single vertex */
Road.prototype.kink = function (angleDeg, dir) {
  this.h += (dir === 'L' ? -1 : 1) * angleDeg * D2R;
  this.truth.push({ s0: this.s, s1: this.s, dir, r: 0, angle: angleDeg, kink: true });
  return this;
};
Road.prototype.noise = function (amp, seed) {
  let a = seed || 12345;
  const rnd = () => { a = (a * 1103515245 + 12345) & 0x7fffffff; return a / 0x7fffffff - 0.5; };
  for (let i = 1; i < this.pts.length - 1; i++) { this.pts[i][0] += rnd() * 2 * amp; this.pts[i][1] += rnd() * 2 * amp; }
  return this;
};
Road.prototype.coords = function () {
  const c = Math.cos(this.lat0 * D2R);
  return this.pts.map(p => [this.lat0 + p[1] / R_EARTH / D2R, this.lon0 + p[0] / (R_EARTH * c) / D2R]);
};
function rng(seed) { let a = seed; return () => { a = (a * 1103515245 + 12345) & 0x7fffffff; return a / 0x7fffffff; }; }

module.exports = { Road, rng };
