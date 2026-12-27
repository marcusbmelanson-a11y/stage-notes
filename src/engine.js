/* Stage Notes engine.
 *
 * Pure logic, no DOM: turns a route polyline plus road attributes into graded corners,
 * hazards and spoken "pace notes", follows a GPS position along the route and decides
 * what to say and when. Runs in the browser (window.SNEngine) and in Node (tests).
 *
 * Conventions: distances in metres, speeds in m/s unless a name says kph, angles in
 * degrees in public objects and radians inside the geometry code. Coordinates are
 * [lat, lon] pairs. Corner grades run from 1 (tightest) to 6 (fastest).
 */
(function (root, factory) {
  const vocab = (typeof module === 'object' && module.exports) ? require('./vocab.js') : root.SNVocab;
  const api = factory(vocab);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SNEngine = api;
})(typeof self !== 'undefined' ? self : this, function (V) {
  'use strict';

  const R_EARTH = 6371008.8;
  const D2R = Math.PI / 180;
  const R2D = 180 / Math.PI;

  /* Geometry model parameters. See detectCorners() for what each one does. */
  const DEFAULTS = {
    tol: 1.0,            // m  simplification tolerance: mapped wiggles smaller than this are noise
    lat: 1.0,            // m  how far the driven line may sit either side of the mapped line
    rFloor: 4,           // m  smallest radius reported
    rIgnore: 500,        // m  bends gentler than this never start or join a corner
    minTurn: 0.5,        // deg vertices that turn less than this are treated as straight
    sigTurn: 2.0,        // deg vertices that turn less than this cannot anchor a corner
    mergeMin: 12,        // m  same-direction bends closer than this are always one corner
    mergeK: 2.0,         //    ... or closer than mergeK x the sum of their reach
    chordSag: 2.5,       // m  a leg is a chord of a vertex's arc only if it stays this close to that arc
    coreRatio: 3.2,      //    a gentle lead-in is split off when its radius exceeds this x the tightest
    splitAngle: 20,      // deg ... and it turns at least this much on its own
    splitLen: 40,        // m   ... over at least this distance
    touch: 8,            // m   same-direction corners closer than this, end to start, are merged
    minAngle: 20,        // deg smallest heading change that counts as a corner
    gradeR: [22, 40, 70, 120, 200, 350], // upper bound of driven radius for grades 1..6
    hairpinAngle: 140,   // deg
    squareMin: 70, squareMax: 115, squareR: 14, squareLen: 35,
    longAngle: 110, veryLongAngle: 170,
    shapeRatio: 0.6      // exit/entry radius ratio below which a corner "tightens" (inverse: "opens")
  };

  const NOTE_DEFAULTS = {
    detail: 'all',       // 'all' every corner, 'smart' skip corners that need no slowing at the limit, 'tight' grades 1 to 4
    turns: true, bumps: true, cameras: true, surface: true, tunnels: true, bridges: false,
    rail: true, grid: true, ford: true, limits: false, caution: true, misc: true
  };

  function clamp(x, a, b) { return x < a ? a : x > b ? b : x; }

  // ------------------------------------------------------------------ polyline codec
  function decodePolyline(str, precision) {
    const factor = Math.pow(10, precision == null ? 6 : precision);
    const out = [];
    let index = 0, lat = 0, lon = 0;
    const len = str.length;
    while (index < len) {
      let result = 0, shift = 0, b;
      do { b = str.charCodeAt(index++) - 63; result |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20 && index < len);
      lat += (result & 1) ? ~(result >> 1) : (result >> 1);
      result = 0; shift = 0;
      do { b = str.charCodeAt(index++) - 63; result |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20 && index < len);
      lon += (result & 1) ? ~(result >> 1) : (result >> 1);
      out.push([lat / factor, lon / factor]);
    }
    return out;
  }

  function encodePolyline(coords, precision) {
    const factor = Math.pow(10, precision == null ? 6 : precision);
    let out = '', plat = 0, plon = 0;
    const enc = (v) => {
      v = v < 0 ? ~(v << 1) : (v << 1);
      let s = '';
      while (v >= 0x20) { s += String.fromCharCode((0x20 | (v & 0x1f)) + 63); v >>>= 5; }
      return s + String.fromCharCode(v + 63);
    };
    for (const c of coords) {
      const la = Math.round(c[0] * factor), lo = Math.round(c[1] * factor);
      out += enc(la - plat) + enc(lo - plon);
      plat = la; plon = lo;
    }
    return out;
  }

  // ------------------------------------------------------------------ basic geodesy
  function haversine(lat1, lon1, lat2, lon2) {
    const dLat = (lat2 - lat1) * D2R, dLon = (lon2 - lon1) * D2R;
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * D2R) * Math.cos(lat2 * D2R) * Math.sin(dLon / 2) ** 2;
    return 2 * R_EARTH * Math.asin(Math.min(1, Math.sqrt(a)));
  }

  function bearingDeg(lat1, lon1, lat2, lon2) {
    const dx = (lon2 - lon1) * Math.cos((lat1 + lat2) * 0.5 * D2R);
    const dy = lat2 - lat1;
    if (dx === 0 && dy === 0) return 0;
    const b = Math.atan2(dx, dy) * R2D;
    return b < 0 ? b + 360 : b;
  }

  function angleDiffDeg(a, b) {
    let d = (b - a) % 360;
    if (d > 180) d -= 360; else if (d < -180) d += 360;
    return d;
  }

  // ------------------------------------------------------------------ path
  /** Build a path with running distance and a locally flat x/y frame (metres, x east, y north). */
  function buildPath(coords) {
    const lat = [], lon = [];
    const map = new Int32Array(coords.length);
    for (let k = 0; k < coords.length; k++) {
      const la = +coords[k][0], lo = +coords[k][1];
      const n = lat.length;
      if (!isFinite(la) || !isFinite(lo)) { map[k] = Math.max(0, n - 1); continue; }
      if (n && Math.abs(la - lat[n - 1]) < 2e-6 && Math.abs(lo - lon[n - 1]) < 2e-6) { map[k] = n - 1; continue; }
      map[k] = n; lat.push(la); lon.push(lo);
    }
    const n = lat.length;
    const x = new Float64Array(n), y = new Float64Array(n), s = new Float64Array(n);
    for (let i = 1; i < n; i++) {
      const latm = (lat[i] + lat[i - 1]) * 0.5 * D2R;
      const dx = (lon[i] - lon[i - 1]) * D2R * Math.cos(latm) * R_EARTH;
      const dy = (lat[i] - lat[i - 1]) * D2R * R_EARTH;
      x[i] = x[i - 1] + dx; y[i] = y[i - 1] + dy;
      s[i] = s[i - 1] + Math.hypot(dx, dy);
    }
    return { lat, lon, x, y, s, n, map, length: n ? s[n - 1] : 0 };
  }

  /** Segment index and fraction for a distance along the path. */
  function locate(path, s) {
    const S = path.s;
    let lo = 0, hi = path.n - 1;
    if (hi <= 0) return { i: 0, t: 0 };
    if (s <= 0) return { i: 0, t: 0 };
    if (s >= S[hi]) return { i: hi - 1, t: 1 };
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (S[mid] <= s) lo = mid; else hi = mid; }
    const d = S[lo + 1] - S[lo];
    return { i: lo, t: d > 0 ? (s - S[lo]) / d : 0 };
  }

  function pointAt(path, s) {
    if (path.n === 0) return { lat: 0, lon: 0, bearing: 0, i: 0 };
    if (path.n === 1) return { lat: path.lat[0], lon: path.lon[0], bearing: 0, i: 0 };
    const { i, t } = locate(path, s);
    const j = i + 1;
    return {
      lat: path.lat[i] + (path.lat[j] - path.lat[i]) * t,
      lon: path.lon[i] + (path.lon[j] - path.lon[i]) * t,
      bearing: bearingDeg(path.lat[i], path.lon[i], path.lat[j], path.lon[j]),
      i
    };
  }

  /** Coordinates ([lon, lat], GeoJSON order) of the path between two distances. */
  function slice(path, s0, s1) {
    const out = [];
    if (path.n < 2) return out;
    s0 = clamp(s0, 0, path.length); s1 = clamp(s1, 0, path.length);
    if (s1 < s0) { const t = s0; s0 = s1; s1 = t; }
    const a = pointAt(path, s0), b = pointAt(path, s1);
    out.push([a.lon, a.lat]);
    for (let i = a.i + 1; i <= b.i; i++) { if (path.s[i] > s0 && path.s[i] < s1) out.push([path.lon[i], path.lat[i]]); }
    out.push([b.lon, b.lat]);
    return out;
  }

  // ------------------------------------------------------------------ simplification
  /** Douglas-Peucker on the flat frame. Returns the kept indices. */
  function simplify(path, tol) {
    const n = path.n, x = path.x, y = path.y;
    const keep = new Uint8Array(n);
    if (n === 0) return [];
    keep[0] = 1; keep[n - 1] = 1;
    const CH = 1500; // bounded work per window keeps pathological inputs fast
    for (let k = CH; k < n - 1; k += CH) keep[k] = 1;
    const tol2 = tol * tol;
    const stack = [];
    let prev = 0;
    for (let k = 1; k < n; k++) { if (keep[k]) { stack.push(prev, k); prev = k; } }
    while (stack.length) {
      const b = stack.pop(), a = stack.pop();
      if (b - a < 2) continue;
      const ax = x[a], ay = y[a], dx = x[b] - ax, dy = y[b] - ay, L2 = dx * dx + dy * dy;
      let maxD = -1, idx = -1;
      for (let i = a + 1; i < b; i++) {
        let ex = x[i] - ax, ey = y[i] - ay;
        if (L2 > 0) {
          let t = (ex * dx + ey * dy) / L2;
          t = t < 0 ? 0 : t > 1 ? 1 : t;
          ex -= t * dx; ey -= t * dy;
        }
        const d2 = ex * ex + ey * ey;
        if (d2 > maxD) { maxD = d2; idx = i; }
      }
      if (maxD > tol2) { keep[idx] = 1; stack.push(a, idx, idx, b); }
    }
    const out = [];
    for (let i = 0; i < n; i++) if (keep[i]) out.push(i);
    return out;
  }

  // ------------------------------------------------------------------ corner detection
  /** Largest radius that rounds a sharp kink of angle theta (rad) while staying within +-e of the mapped line. */
  function kinkRadius(theta, e) {
    const c = Math.cos(Math.min(theta, Math.PI) / 2);
    if (c > 0.99999999) return 1e9;
    return e * (1 + c) / (1 - c);
  }

  function gradeOf(r, P) {
    const g = P.gradeR;
    for (let i = 0; i < g.length; i++) if (r < g[i]) return i + 1;
    return 0;
  }

  /*
   * How corners are found.
   *
   * 1. The mapped line is simplified with tolerance `tol`, so sub-metre mapping wiggles vanish
   *    while real curves keep vertices that sit on the curve.
   * 2. Each remaining vertex turns the heading by some angle. Two readings of a vertex compete:
   *      polygon reading: the vertex is one sample of a smooth arc, radius = (leg1 + leg2) / (2 x angle)
   *      kink reading:    the vertex is a sharp kink that a car rounds off within +-lat metres
   *    The smaller radius is the right reading, which also tells the two cases apart.
   * 3. Neighbouring same-direction vertices join into one corner when there is no real straight
   *    between them. Gentle lead-ins much wider than the tightest part are split off.
   * 4. The driven radius of a corner adds the room a driver has to straighten a short corner
   *    (the same +-lat freedom, as a function of the total heading change). The grade comes
   *    from that driven radius, so a 25 degree kink is graded faster than a 120 degree bend of
   *    the same mapped radius.
   */
  function detectCorners(path, params) {
    const P = Object.assign({}, DEFAULTS, params);
    const kept = simplify(path, P.tol);
    const x = path.x, y = path.y, S = path.s;
    const m = kept.length;
    if (m < 3) return { corners: [], kept };

    // turning nodes: route ends plus every kept vertex that turns at least minTurn
    const minTurn = P.minTurn * D2R;
    const idx = [kept[0]];
    for (let j = 1; j < m - 1; j++) {
      const a = idx[idx.length - 1], b = kept[j], c = kept[j + 1];
      const ax = x[b] - x[a], ay = y[b] - y[a], bx = x[c] - x[b], by = y[c] - y[b];
      if ((ax === 0 && ay === 0) || (bx === 0 && by === 0)) continue;
      const d = Math.atan2(ax * by - ay * bx, ax * bx + ay * by);
      if (Math.abs(d) >= minTurn) idx.push(b);
    }
    idx.push(kept[m - 1]);

    // vertex records
    const vs = [];
    for (let j = 1; j < idx.length - 1; j++) {
      const a = idx[j - 1], b = idx[j], c = idx[j + 1];
      const ax = x[b] - x[a], ay = y[b] - y[a], bx = x[c] - x[b], by = y[c] - y[b];
      const l1 = Math.hypot(ax, ay), l2 = Math.hypot(bx, by);
      if (l1 < 1e-6 || l2 < 1e-6) continue;
      const d = Math.atan2(ax * by - ay * bx, ax * bx + ay * by);
      const ad = Math.abs(d);
      if (ad < 1e-5) continue;
      vs.push({ s: S[b], d, ad, sign: d > 0 ? 1 : -1, l1, l2, sPrev: S[a], sNext: S[c] });
    }
    const sigTurn = P.sigTurn * D2R;
    // A leg is a chord of this vertex's arc only when the neighbour turns the same way and the leg stays within
    // chordSag of the arc it would be a chord of. A long straight to a same-direction corner further up the road
    // fails that test, so a distant corner cannot change how this one is read.
    for (let j = 0; j < vs.length; j++) {
      const v = vs[j];
      const rRaw = (v.l1 + v.l2) / (2 * v.ad);
      const chord = (l) => l * l <= 8 * P.chordSag * rRaw;
      const prevSame = j > 0 && vs[j - 1].sign === v.sign && chord(v.l1);
      const nextSame = j < vs.length - 1 && vs[j + 1].sign === v.sign && chord(v.l2);
      // A leg that does not lead to more turning the same way is a straight, not a chord of this arc.
      const l1e = prevSame ? v.l1 : Math.min(v.l1, v.l2);
      const l2e = nextSame ? v.l2 : Math.min(v.l2, v.l1);
      v.rKink = kinkRadius(v.ad, P.lat);
      v.rPolyRaw = (v.l1 + v.l2) / (2 * v.ad);
      v.rPoly = (l1e + l2e) / (2 * v.ad);
      v.rPre = Math.min(v.rKink, v.rPolyRaw);
      v.r = Math.max(P.rFloor, Math.min(v.rKink, v.rPoly));
      v.sig = v.ad >= sigTurn && v.rPre <= P.rIgnore;
      // how far along the road this vertex's turning reaches, each way
      v.reach = Math.min(v.r * Math.tan(Math.min(v.ad / 2, 1.4)), 60);
    }

    // group significant vertices into corners
    const groups = [];
    let cur = null;
    for (let j = 0; j < vs.length; j++) {
      const v = vs[j];
      if (!v.sig) continue;
      if (cur) {
        const last = cur[cur.length - 1];
        const leg = v.s - last.s;
        if (v.sign === last.sign && leg <= Math.max(P.mergeMin, P.mergeK * (last.reach + v.reach))) { cur.push(v); continue; }
        groups.push(cur);
      }
      cur = [v];
    }
    if (cur) groups.push(cur);

    // split off gentle lead-ins and lead-outs
    const pieces = [];
    const splitAngle = P.splitAngle * D2R;
    const splitFn = function split(g) {
      let mi = 0;
      for (let k = 1; k < g.length; k++) if (g[k].r < g[mi].r) mi = k;
      const lim = g[mi].r * P.coreRatio;
      let a = mi, b = mi;
      while (a > 0 && g[a - 1].r <= lim) a--;
      while (b < g.length - 1 && g[b + 1].r <= lim) b++;
      const sum = (i0, i1) => { let t = 0; for (let k = i0; k <= i1; k++) t += g[k].ad; return t; };
      let lo = 0, hi = g.length - 1;
      if (a > 0 && sum(0, a - 1) >= splitAngle && g[a].s - g[0].s >= P.splitLen) { split(g.slice(0, a)); lo = a; }
      const tail = (b < g.length - 1 && sum(b + 1, g.length - 1) >= splitAngle && g[g.length - 1].s - g[b].s >= P.splitLen) ? g.slice(b + 1) : null;
      if (tail) hi = b;
      pieces.push(g.slice(lo, hi + 1));
      if (tail) split(tail);
    };
    groups.forEach((g, gi) => { const from = pieces.length; splitFn(g); for (let k = from; k < pieces.length; k++) pieces[k].gid = gi; });

    // measure a piece: returns a corner, or null when it is not worth calling
    const minAngle = P.minAngle * D2R;
    const measure = (g) => {
      const first = g[0], last = g[g.length - 1];
      const sign = first.sign;
      // extents: reach of the end vertices, never past the neighbouring vertex
      let s0 = first.s - Math.min(first.reach, (first.s - first.sPrev) * 0.5);
      let s1 = last.s + Math.min(last.reach, (last.sNext - last.s) * 0.5);
      // total heading change: every vertex inside the extents counts, small ones included
      let total = 0;
      for (const v of vs) { if (v.s < s0 - 0.01) continue; if (v.s > s1 + 0.01) break; total += v.d; }
      // absorb the tangent vertices of a sampled arc that sit just outside
      const vi0 = vs.indexOf(first), vi1 = vs.indexOf(last);
      const pv = vs[vi0 - 1], nv = vs[vi1 + 1];
      if (pv && !pv.sig && pv.sign === sign && pv.s < s0 - 0.01 && first.s - pv.s <= Math.max(P.mergeMin, 3 * first.reach)) {
        total += pv.d; s0 = Math.min(s0, pv.s - Math.min((pv.s - pv.sPrev) * 0.5, first.reach));
      }
      if (nv && !nv.sig && nv.sign === sign && nv.s > s1 + 0.01 && nv.s - last.s <= Math.max(P.mergeMin, 3 * last.reach)) {
        total += nv.d; s1 = Math.max(s1, nv.s + Math.min((nv.sNext - nv.s) * 0.5, last.reach));
      }
      const angle = Math.abs(total);
      if (angle < minAngle || Math.sign(total) !== sign) return null;
      const kTot = kinkRadius(angle, P.lat);
      let rMin = Infinity, rEff = Infinity, apex = first;
      for (const v of g) {
        if (v.r < rMin) { rMin = v.r; apex = v; }
        const rd = Math.max(P.rFloor, Math.min(v.rKink, v.rPoly + kTot));
        if (rd < rEff) rEff = rd;
      }
      const gradeMin = gradeOf(rEff, P);
      if (!gradeMin) return null;
      const angleDeg = angle * R2D;
      const c = {
        dir: sign > 0 ? 'L' : 'R', s0: Math.max(0, s0), s1: Math.min(path.length, s1), sApex: apex.s,
        angle: angleDeg, rMin, rEff, len: 0, grade: gradeMin, callGrade: gradeMin,
        hairpin: false, square: false, mods: [], n: g.length
      };
      c.len = c.s1 - c.s0;
      if (angleDeg >= P.hairpinAngle && gradeMin === 1) c.hairpin = true;
      else if (angleDeg >= P.squareMin && angleDeg <= P.squareMax && rEff < P.squareR && c.len <= P.squareLen) c.square = true;
      else {
        if (angleDeg >= P.veryLongAngle) c.mods.push('v');
        else if (angleDeg >= P.longAngle) c.mods.push('l');
        // tightens / opens: compare the interior of the entry with the interior of the exit
        if (g.length >= 4 && angleDeg >= 45) {
          const inner = g.slice(1, -1);
          let tot = 0; for (const v of inner) tot += v.ad;
          let acc = 0, wi = 0, ki = 0, wo = 0, ko = 0;
          for (const v of inner) {
            const mid = (acc + v.ad / 2) / tot; acc += v.ad;
            if (mid < 0.4) { wi += v.ad; ki += v.ad / v.r; }
            else if (mid > 0.6) { wo += v.ad; ko += v.ad / v.r; }
          }
          if (wi > 0 && wo > 0) {
            const rIn = wi / ki, rOut = wo / ko;
            const gIn = gradeOf(rIn + kTot, P) || 7, gOut = gradeOf(rOut + kTot, P) || 7;
            if (rOut < P.shapeRatio * rIn && gOut < gIn) {
              c.mods.push('t');
              c.callGrade = Math.min(gIn > 6 ? 6 : gIn, gradeMin + 1); // called by its entry, as a co-driver would
            } else if (rIn < P.shapeRatio * rOut && gIn < gOut) {
              c.mods.push('o');
            }
          }
        }
      }
      return c;
    };
    let list = [];
    for (const g of pieces) { const c = measure(g); if (c) list.push({ g, c }); }
    // Two same-direction corners whose ground touches are one corner, unless one is a clearly gentler
    // lead-in or lead-out of the other (two grades apart or more): that pair is called as "5 into 2".
    for (let i = 0; i + 1 < list.length;) {
      const a = list[i], b = list[i + 1];
      if (a.c.dir === b.c.dir && b.c.s0 - a.c.s1 < P.touch && (a.g.gid !== b.g.gid || Math.abs(a.c.grade - b.c.grade) < 2)) {
        const g = a.g.concat(b.g); g.gid = b.g.gid;
        const c = measure(g);
        if (c) { list.splice(i, 2, { g, c }); continue; }
      }
      i++;
    }
    const corners = list.map(x => x.c);
    corners.sort((a, b) => a.s0 - b.s0);
    // corners never overlap: trim shared ground between neighbours
    for (let i = 1; i < corners.length; i++) {
      const a = corners[i - 1], b = corners[i];
      if (b.s0 < a.s1) { const mid = (a.s1 + b.s0) / 2; a.s1 = mid; b.s0 = mid; a.len = a.s1 - a.s0; b.len = b.s1 - b.s0; }
    }
    corners.forEach((c, i) => { c.id = i; });
    return { corners, kept };
  }

  // ------------------------------------------------------------------ spatial index over a path
  function buildIndex(path) {
    const cell = 0.002; // degrees of latitude, about 220 m
    let latSum = 0;
    for (let i = 0; i < path.n; i++) latSum += path.lat[i];
    const cosLat = Math.max(0.2, Math.cos((path.n ? latSum / path.n : 0) * D2R));
    const cellLon = cell / cosLat;
    const cells = new Map();
    const put = (la, lo, i) => {
      const k = Math.floor(la / cell) + ':' + Math.floor(lo / cellLon);
      let arr = cells.get(k);
      if (!arr) { arr = []; cells.set(k, arr); }
      if (arr[arr.length - 1] !== i) arr.push(i);
    };
    for (let i = 0; i < path.n - 1; i++) {
      const la0 = path.lat[i], lo0 = path.lon[i], la1 = path.lat[i + 1], lo1 = path.lon[i + 1];
      const steps = Math.max(1, Math.ceil(Math.max(Math.abs(la1 - la0) / cell, Math.abs(lo1 - lo0) / cellLon) * 2));
      for (let k = 0; k <= steps; k++) put(la0 + (la1 - la0) * k / steps, lo0 + (lo1 - lo0) * k / steps, i);
    }
    return { cell, cellLon, cells };
  }

  /** Distance from a point to segment i of the path, in a flat frame centred on the point. */
  function segDist(path, i, lat, lon, cosLat) {
    const k = D2R * R_EARTH;
    const ax = (path.lon[i] - lon) * cosLat * k, ay = (path.lat[i] - lat) * k;
    const bx = (path.lon[i + 1] - lon) * cosLat * k, by = (path.lat[i + 1] - lat) * k;
    const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
    let t = L2 > 0 ? -(ax * dx + ay * dy) / L2 : 0;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const px = ax + t * dx, py = ay + t * dy;
    return { d: Math.hypot(px, py), t, side: (dx * (-ay) - dy * (-ax)) >= 0 ? 1 : -1 };
  }

  /** Every place where the path passes within maxDist of a point (one result per pass). */
  function findOnPath(path, index, lat, lon, maxDist) {
    const { cell, cellLon, cells } = index;
    const ci = Math.floor(lat / cell), cj = Math.floor(lon / cellLon);
    const reach = Math.max(1, Math.ceil(maxDist / 200));
    const cand = [];
    for (let a = -reach; a <= reach; a++) for (let b = -reach; b <= reach; b++) {
      const arr = cells.get((ci + a) + ':' + (cj + b));
      if (arr) for (const i of arr) cand.push(i);
    }
    if (!cand.length) return [];
    cand.sort((p, q) => p - q);
    const cosLat = Math.cos(lat * D2R);
    const out = [];
    let best = null, lastI = -10;
    for (let k = 0; k < cand.length; k++) {
      const i = cand[k];
      if (i === lastI) continue;
      const r = segDist(path, i, lat, lon, cosLat);
      if (r.d <= maxDist) {
        const s = path.s[i] + r.t * (path.s[i + 1] - path.s[i]);
        if (best && s - best.sLast > 60) { out.push(best); best = null; }
        if (!best || r.d < best.d) best = { s, d: r.d, i, sLast: s };
        else best.sLast = s;
      }
      lastI = i;
    }
    if (best) out.push(best);
    return out;
  }

  // ------------------------------------------------------------------ route analysis
  const SURFACE_CAT = {
    paved_smooth: 'asphalt', paved: 'asphalt', paved_rough: 'rough', compacted: 'gravel', gravel: 'gravel',
    dirt: 'dirt', path: 'dirt', impassable: 'dirt',
    asphalt: 'asphalt', rough: 'rough'
  };
  const HAZARD_TOL = { camera: 45, bump: 10, dip: 10, chicane: 12, narrows: 12, rumble: 10, rail: 12, grid: 10, ford: 12,
    pothole: 14, animals: 30, rocks: 30, slippery: 25, redlight: 32, roadwork: 60, closed: 60, incident: 60 };
  const angDiff = (a, b) => Math.abs(((a - b) % 360 + 540) % 360 - 180);

  function mergeRuns(items, sameKey, minLen) {
    // items: [{s0, s1, key}] in road order. Short runs are folded into their neighbours.
    const runs = [];
    for (const it of items) {
      const last = runs[runs.length - 1];
      if (last && sameKey(last.key, it.key) && it.s0 - last.s1 < 1) last.s1 = Math.max(last.s1, it.s1);
      else runs.push({ s0: it.s0, s1: it.s1, key: it.key });
    }
    if (minLen > 0) {
      let changed = true;
      while (changed && runs.length > 1) {
        changed = false;
        for (let i = 0; i < runs.length; i++) {
          if (runs[i].s1 - runs[i].s0 >= minLen) continue;
          const prev = runs[i - 1], next = runs[i + 1];
          if (prev) { prev.s1 = runs[i].s1; runs.splice(i, 1); }
          else if (next) { next.s0 = runs[i].s0; runs.splice(i, 1); }
          else break;
          changed = true;
          // re-merge equal neighbours
          for (let k = runs.length - 1; k > 0; k--) {
            if (sameKey(runs[k].key, runs[k - 1].key)) { runs[k - 1].s1 = runs[k].s1; runs.splice(k, 1); }
          }
          break;
        }
      }
    }
    return runs;
  }

  /**
   * input: { coords: [[lat,lon]...],
   *          maneuvers: [{idx | s, endIdx | sEnd, kind, dir, exit}],
   *          edges: [{i0, i1 | s0, s1, surface, limit, bridge, tunnel, rbt, name}],
   *          hazards: [{lat, lon, type}],
   *          legEnds: [idx...]  (index of the last point of every leg) }
   */
  function analyzeRoute(input, opts) {
    opts = opts || {};
    const path = buildPath(input.coords || []);
    const P = Object.assign({}, DEFAULTS, opts.params);
    const det = detectCorners(path, P);
    const route = {
      path, length: path.length, params: P, corners: det.corners,
      maneuvers: [], edges: [], hazards: [], notes: [], rbtSpans: [],
      surfaceRuns: [], limitRuns: [], bridges: [], tunnels: [], checkpoints: [],
      distance: input.distance || path.length, duration: input.duration || null, source: input.source || null
    };
    const sOf = (idx) => path.n ? path.s[path.map[clamp(idx | 0, 0, path.map.length - 1)]] : 0;

    // edges
    for (const e of input.edges || []) {
      const s0 = e.s0 != null ? e.s0 : sOf(e.i0), s1 = e.s1 != null ? e.s1 : sOf(e.i1);
      if (!(s1 > s0)) continue;
      route.edges.push({
        s0, s1, surface: SURFACE_CAT[e.surface] || (e.surface ? 'asphalt' : null),
        limit: e.limit > 0 && e.limit < 200 ? e.limit : null,
        bridge: !!e.bridge, tunnel: !!e.tunnel, rbt: !!e.rbt, name: e.name || null
      });
    }
    route.edges.sort((a, b) => a.s0 - b.s0);
    const E = route.edges;
    route.surfaceRuns = mergeRuns(E.filter(e => e.surface).map(e => ({ s0: e.s0, s1: e.s1, key: e.surface })), (a, b) => a === b, 80)
      .map(r => ({ s0: r.s0, s1: r.s1, cat: r.key }));
    route.limitRuns = mergeRuns(E.map(e => ({ s0: e.s0, s1: e.s1, key: e.limit })), (a, b) => a === b, 60)
      .map(r => ({ s0: r.s0, s1: r.s1, kph: r.key }));
    const flagRuns = (flag) => mergeRuns(E.map(e => ({ s0: e.s0, s1: e.s1, key: !!e[flag] })), (a, b) => a === b, 0)
      .filter(r => r.key).map(r => ({ s0: r.s0, s1: r.s1 }));
    route.bridges = flagRuns('bridge').filter(r => r.s1 - r.s0 >= 15);
    route.tunnels = flagRuns('tunnel').filter(r => r.s1 - r.s0 >= 15);
    const rbtEdges = flagRuns('rbt');

    // maneuvers
    for (const m of input.maneuvers || []) {
      const s = m.s != null ? m.s : sOf(m.idx);
      const sEnd = m.sEnd != null ? m.sEnd : (m.endIdx != null ? sOf(m.endIdx) : s);
      route.maneuvers.push({ s, sEnd, kind: m.kind, dir: m.dir || null, exit: m.exit || null, street: m.street || null, last: !!m.last });
    }
    route.maneuvers.sort((a, b) => a.s - b.s);
    for (const m of route.maneuvers) if (m.kind === 'rbt') route.rbtSpans.push([m.s, Math.max(m.sEnd, m.s + 10)]);
    for (const r of rbtEdges) {
      if (!route.rbtSpans.some(sp => r.s0 < sp[1] + 15 && r.s1 > sp[0] - 15)) route.rbtSpans.push([r.s0, r.s1]);
    }
    for (const idx of input.legEnds || []) route.checkpoints.push(sOf(idx));

    // hazards
    if (input.hazards && input.hazards.length && path.n > 1) {
      const index = buildIndex(path);
      route.index = index;
      for (const h of input.hazards) {
        const tol = HAZARD_TOL[h.type];
        if (!tol) continue;
        for (const hit of findOnPath(path, index, h.lat, h.lon, tol)) {
          // a device that watches one approach only counts when the road is driven that way
          if (h.dir != null && angDiff(pointAt(path, hit.s).bearing, h.dir) > 65) continue;
          route.hazards.push({ type: h.type, s: hit.s, off: hit.d, lat: h.lat, lon: h.lon, id: h.id, label: h.label || null });
        }
      }
      route.hazards.sort((a, b) => a.s - b.s);
      // a camera on the map at a place the road authority lists as a red light camera is the same device: its own
      // record is the newer one
      const official = route.hazards.filter(h => h.type === 'redlight');
      if (official.length) route.hazards = route.hazards.filter(h => h.type !== 'camera' || !official.some(o => Math.abs(o.s - h.s) < 80));
      // the same thing mapped twice, or two cameras for the two directions
      route.hazards = route.hazards.filter((h, i, arr) => !arr.slice(Math.max(0, i - 4), i).some(p => p.type === h.type && h.s - p.s < (h.type === 'camera' || h.type === 'redlight' ? 60 : h.type === 'roadwork' || h.type === 'closed' || h.type === 'incident' ? 400 : 8)));
    }

    route.limitAt = (s) => { for (const r of route.limitRuns) { if (s >= r.s0 && s < r.s1) return r.kph; } return null; };
    route.surfaceAt = (s) => { for (const r of route.surfaceRuns) { if (s >= r.s0 && s < r.s1) return r.cat; } return null; };
    route.pointAt = (s) => pointAt(path, s);
    route.slice = (s0, s1) => slice(path, s0, s1);

    cornerSpeeds(route, opts.speeds);
    buildNotes(route, opts.notes);
    route.summary = summarize(route);
    return route;
  }

  // ------------------------------------------------------------------ corner entry speeds
  /**
   * An entry speed for every corner: the speed at which the driven radius asks for the sideways pull the driver
   * has chosen (p.aLat, m/s2), never above the posted limit. Without p the corners carry no speed.
   * p: { aLat, aLoose (on gravel or dirt), capKph (when no limit is known) }
   * Sets on each corner: vEntry (m/s), limited (true when the limit, not the corner, sets the speed), vCap (the
   * limit or cap applied, m/s) and vFree (m/s): what the bend alone asks for at that same pull, no limit applied.
   * vFree is a reference figure for the screen only: nothing is spoken from it and no call is timed by it.
   */
  function cornerSpeeds(route, p) {
    route.speedOpt = p || null;
    for (const c of route.corners) {
      if (!p || !(p.aLat > 0)) { delete c.vEntry; delete c.vFree; delete c.vCap; delete c.limited; continue; }
      const cat = route.surfaceAt ? route.surfaceAt((c.s0 + c.s1) / 2) : null;
      const a = (cat === 'gravel' || cat === 'dirt') && p.aLoose > 0 ? Math.min(p.aLat, p.aLoose) : cat === 'rough' ? p.aLat * 0.9 : p.aLat;
      const lim = route.limitAt ? (route.limitAt(c.sApex != null ? c.sApex : c.s0) || route.limitAt(c.s0)) : null;
      const cap = (lim || p.capKph || 80) / 3.6;
      const v = Math.sqrt(a * Math.max(4, c.rEff));
      c.limited = v >= cap; c.limitKnown = !!lim;
      c.vFree = v; c.vCap = cap;
      c.vEntry = Math.min(v, cap);
    }
  }

  // ------------------------------------------------------------------ notes
  function cornerToken(c) {
    return { t: 'c', dir: c.dir, g: c.callGrade, sp: c.hairpin ? 'H' : c.square ? 'S' : null, mods: c.mods.slice() };
  }

  function buildNotes(route, opt) {
    const o = Object.assign({}, NOTE_DEFAULTS, opt);
    route.noteOptions = o;
    const notes = [];
    const spans = route.rbtSpans;
    const inRbt = (a, b) => spans.some(sp => a < sp[1] + 10 && b > sp[0] - 10);
    for (const c of route.corners) { c.nav = null; c.called = false; }

    // junction turns take over the corner they coincide with
    if (o.turns) {
      for (const m of route.maneuvers) {
        m.corner = null; m.silent = false;
        if (m.kind !== 'turn' && m.kind !== 'bear' && m.kind !== 'uturn') continue;
        let best = null, bd = Infinity;
        for (const c of route.corners) {
          if (c.s1 < m.s - 40) continue;
          if (c.s0 > m.s + 40) break;
          if (m.kind !== 'uturn' && m.dir && c.dir !== m.dir) continue;
          const d = m.s < c.s0 ? c.s0 - m.s : m.s > c.s1 ? m.s - c.s1 : 0;
          if (d < bd && !c.nav) { bd = d; best = c; }
        }
        if (best && bd <= 25) {
          m.corner = best;
          // a hairpin stays a hairpin even if the router words it as a turn
          if (m.kind === 'uturn' || !(best.hairpin || best.angle >= 135)) best.nav = m; else m.silent = true;
        }
      }
    }

    // corners
    for (const c of route.corners) {
      if (inRbt(c.s0, c.s1)) continue;
      if (c.nav) continue;
      if (o.detail === 'tight' && c.grade > 4) continue;
      if (o.detail === 'smart') {
        const lim = route.limitAt((c.s0 + c.s1) / 2);
        if (lim && Math.sqrt(2.0 * c.rEff) >= (lim / 3.6) * 1.1) continue;
      }
      c.called = true;
      notes.push({ s: c.s0, s1: c.s1, kind: 'corner', tokens: [cornerToken(c)], corner: c });
    }

    // navigation
    if (o.turns) {
      for (const m of route.maneuvers) {
        let tok = null;
        if (m.silent) continue;
        const d = m.dir === 'L' ? 'L' : m.dir === 'R' ? 'R' : null;
        if (m.kind === 'turn' && d) tok = [{ t: 'n', k: 'turn' + d }];
        else if (m.kind === 'bear' && d) { if (!m.corner) continue; tok = [{ t: 'n', k: 'bear' + d }]; }
        else if (m.kind === 'keep' && d) tok = [{ t: 'n', k: 'keep' + d }];
        else if (m.kind === 'exit' && d) tok = [{ t: 'n', k: 'exit' + d }];
        else if (m.kind === 'uturn') tok = [{ t: 'n', k: 'uturn' }];
        else if (m.kind === 'rbt') { tok = [{ t: 'n', k: 'rbt' }]; if (m.exit >= 1 && m.exit <= 6) tok.push({ t: 'n', k: 'exit' + m.exit }); }
        if (!tok) continue;
        const c = m.corner;
        notes.push({ s: c ? Math.min(c.s0, m.s) : m.s, s1: c ? Math.max(c.s1, m.s) : (m.kind === 'rbt' ? m.sEnd : m.s), kind: 'nav', nav: m.kind, tokens: tok, corner: c || null });
      }
    }
    route.checkpoints.forEach((s, i) => {
      const lastOne = i === route.checkpoints.length - 1;
      if (!lastOne && s < route.length - 30) notes.push({ s, s1: s, kind: 'nav', nav: 'checkpoint', tokens: [{ t: 'n', k: 'checkpoint' }] });
    });
    if (route.length > 0) notes.push({ s: route.length, s1: route.length, kind: 'nav', nav: 'finish', tokens: [{ t: 'n', k: 'finish' }] });

    // hazards
    const hz = route.hazards;
    for (let i = 0; i < hz.length; i++) {
      const h = hz[i];
      if (h._skip) continue;
      if (h.type === 'bump') {
        if (!o.bumps) continue;
        let j = i;
        while (j + 1 < hz.length) {
          let k = j + 1;
          while (k < hz.length && hz[k].type !== 'bump' && hz[k].s - hz[j].s <= 150) k++;
          if (k < hz.length && hz[k].type === 'bump' && hz[k].s - hz[j].s <= 150) j = k; else break;
        }
        notes.push({ s: h.s, s1: hz[j].s, kind: 'hazard', hz: 'bump', count: j > i ? 2 : 1, tokens: [{ t: 'h', k: j > i ? 'bumps' : 'bump' }] });
        // skip the bumps that were folded into this call
        for (let k = i + 1; k <= j; k++) if (hz[k].type === 'bump') hz[k]._skip = true;
        continue;
      }
      const on = { dip: o.bumps, chicane: o.bumps, narrows: o.bumps, rumble: o.bumps, camera: o.cameras, redlight: o.cameras, rail: o.rail, grid: o.grid, ford: o.ford,
        pothole: o.misc, animals: o.misc, rocks: o.misc, slippery: o.misc, roadwork: o.misc, incident: o.misc, closed: true }[h.type];
      if (!on) continue;
      notes.push({ s: h.s, s1: h.s, kind: 'hazard', hz: h.type, label: h.label || null, tokens: [{ t: 'h', k: h.type }] });
    }
    for (const h of hz) delete h._skip;
    if (o.surface) {
      for (let i = 1; i < route.surfaceRuns.length; i++) {
        const a = route.surfaceRuns[i - 1], b = route.surfaceRuns[i];
        if (a.cat === b.cat) continue;
        notes.push({ s: b.s0, s1: b.s0, kind: 'hazard', hz: 'surface', tokens: [{ t: 'h', k: b.cat }] });
      }
    }
    if (o.tunnels) for (const r of route.tunnels) if (r.s1 - r.s0 >= 30) notes.push({ s: r.s0, s1: r.s1, kind: 'hazard', hz: 'tunnel', tokens: [{ t: 'h', k: 'tunnel' }] });
    if (o.bridges) for (const r of route.bridges) if (r.s1 - r.s0 >= 30) notes.push({ s: r.s0, s1: r.s1, kind: 'hazard', hz: 'bridge', tokens: [{ t: 'h', k: 'bridge' }] });
    if (o.limits) {
      for (let i = 1; i < route.limitRuns.length; i++) {
        const a = route.limitRuns[i - 1], b = route.limitRuns[i];
        if (b.kph && b.kph !== a.kph) notes.push({ s: b.s0, s1: b.s0, kind: 'hazard', hz: 'limit', tokens: [{ t: 'l', v: b.kph }] });
      }
    }

    notes.sort((a, b) => a.s - b.s || (a.kind === 'nav' ? -1 : 1));
    // caution: a tight corner after a long quiet stretch
    if (o.caution) {
      let quietFrom = 0;
      for (const n of notes) {
        if (n.kind === 'corner') {
          const c = n.corner;
          if ((c.grade <= 2) && n.s - quietFrom >= 300) n.tokens.unshift({ t: 'caution' });
          quietFrom = n.s1;
        } else if (n.kind === 'nav' && n.nav !== 'checkpoint') quietFrom = n.s1;
      }
    }
    notes.forEach((n, i) => { n.id = i; });
    route.notes = notes;
    return notes;
  }

  function summarize(route) {
    const byGrade = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0 };
    let hairpins = 0, squares = 0, turnDeg = 0, total = 0;
    for (const c of route.corners) {
      if (route.rbtSpans.some(sp => c.s0 < sp[1] + 10 && c.s1 > sp[0] - 10)) continue;
      total++; byGrade[c.grade]++; turnDeg += c.angle;
      if (c.hairpin) hairpins++;
      if (c.square) squares++;
    }
    const surf = {};
    let surfTotal = 0;
    for (const r of route.surfaceRuns) { surf[r.cat] = (surf[r.cat] || 0) + (r.s1 - r.s0); surfTotal += r.s1 - r.s0; }
    const surface = Object.keys(surf).map(k => ({ cat: k, m: surf[k], pct: surfTotal ? surf[k] / surfTotal * 100 : 0 })).sort((a, b) => b.m - a.m);
    const count = (t) => route.hazards.filter(h => h.type === t).length;
    const km = route.length / 1000;
    return {
      km, corners: total, byGrade, hairpins, squares,
      perKm: km > 0 ? total / km : 0, degPerKm: km > 0 ? turnDeg / km : 0,
      bumps: count('bump') + count('dip') + count('rumble'), cameras: count('camera'), redlights: count('redlight'),
      rough: count('pothole') + count('slippery') + count('rocks'), works: count('roadwork') + count('closed') + count('incident'), animals: count('animals'),
      chicanes: count('chicane') + count('narrows'), rail: count('rail'), grids: count('grid'), fords: count('ford'),
      bridges: route.bridges.length, tunnels: route.tunnels.length, roundabouts: route.rbtSpans.length,
      surface, surfaceKnown: surfTotal > 0,
      unpavedPct: surfTotal ? ((surf.gravel || 0) + (surf.dirt || 0)) / surfTotal * 100 : 0
    };
  }

  // ------------------------------------------------------------------ words
  const SIMPLE_OF = [null, 'tight', 'tight', 'med', 'med', 'easy', 'easy'];
  const SIMPLE_WORD = { tight: 'Tight', med: 'Medium', easy: 'Easy' };
  const DIR_WORD = { L: 'left', R: 'right' };
  const MOD_WORD = V.MODS;
  const HZ_KEY = { bump: 'h:bump', bumps: 'h:bumps', dip: 'h:dip', rumble: 'h:rumble', chicane: 'h:chicane', narrows: 'h:narrows',
    camera: 'h:camera', bridge: 'h:bridge', tunnel: 'h:tunnel', rail: 'h:rail', grid: 'h:grid', ford: 'h:ford',
    gravel: 'h:gravel', dirt: 'h:dirt', asphalt: 'h:asphalt', rough: 'h:rough', cobbles: 'h:cobbles',
    pothole: 'h:pothole', animals: 'h:animals', rocks: 'h:rocks', slippery: 'h:slippery', redlight: 'h:redlight', roadwork: 'h:roadwork', closed: 'h:closed', incident: 'h:incident' };

  function phrase(key) { return (V.VOCAB[key] || '').replace(/[.!]$/, ''); }

  /**
   * Turn tokens into what to say.
   * Returns { text (for a speech synthesizer), clips (voice-pack keys), label (compact, for the screen) }.
   * opt: { style: 'numbers' | 'words', unit: 'm' | 'yd' }
   */
  function render(tokens, opt) {
    const style = (opt && opt.style) || 'numbers';
    const unit = (opt && opt.unit) || 'm';
    const text = [], clips = [], label = [];
    for (const tk of tokens) {
      if (tk.t === 'd') {
        const n = V.snapDistance(unit === 'yd' ? tk.m * 1.09361 : tk.m);
        text.push(String(n)); clips.push('d:' + n); label.push(String(n));
      } else if (tk.t === 'c') {
        const mods = tk.mods || [];
        if (tk.sp === 'H' || tk.sp === 'S') {
          const w = (tk.sp === 'H' ? 'Hairpin ' : 'Square ') + DIR_WORD[tk.dir];
          text.push(w); clips.push('c:' + tk.dir + tk.sp); label.push(w);
        } else if (style === 'words') {
          const k = SIMPLE_OF[tk.g];
          let w = SIMPLE_WORD[k] + ' ' + DIR_WORD[tk.dir];
          clips.push('s:' + tk.dir + ':' + k + (mods[0] ? ':' + mods[0] : ''));
          for (let i = 0; i < mods.length; i++) { w += ' ' + MOD_WORD[mods[i]]; if (i > 0) clips.push('m:' + mods[i]); }
          text.push(w); label.push(w);
        } else {
          let w = (tk.dir === 'L' ? 'Left ' : 'Right ') + tk.g;
          clips.push('c:' + tk.dir + tk.g + (mods[0] ? ':' + mods[0] : ''));
          for (let i = 0; i < mods.length; i++) { w += ' ' + MOD_WORD[mods[i]]; if (i > 0) clips.push('m:' + mods[i]); }
          text.push(w); label.push(tk.dir + tk.g + (mods.length ? ' ' + mods.map(m => MOD_WORD[m]).join(' ') : ''));
        }
      } else if (tk.t === 'k') {
        text.push(tk.w); clips.push('k:' + tk.w); label.push(tk.w === 'into' ? '>' : '+');
      } else if (tk.t === 'h') {
        const key = HZ_KEY[tk.k]; const w = phrase(key);
        text.push(w); clips.push(key); label.push(w);
      } else if (tk.t === 'n') {
        const w = phrase('n:' + tk.k);
        text.push(w); clips.push('n:' + tk.k); label.push(w);
      } else if (tk.t === 'l') {
        const n = V.snapLimit(tk.v);
        if (n) { text.push('Limit ' + n); clips.push('l:' + n); label.push('Limit ' + n); }
      } else if (tk.t === 'v') {
        // the entry speed of the corner just named, in the driver's unit
        const n = V.snapLimit(tk.v);
        if (n) { text.push('at ' + n); clips.push('v:' + n); label.push('@' + n); }
      } else if (tk.t === 'caution') {
        text.push('Caution'); clips.push('h:caution'); label.push('!');
      } else if (tk.t === 'y') {
        const w = phrase('y:' + tk.k).replace(/G P S/g, 'GPS');
        text.push(w); clips.push('y:' + tk.k); label.push(w);
      }
    }
    return { text: text.join(', ') + (text.length ? '.' : ''), clips, label: label.join(' ') };
  }

  /** Where a note sits on the ground, and a signature for recognising the same note on a rebuilt route. */
  function noteAnchor(route, note) {
    const p = pointAt(route.path, note.corner ? note.corner.sApex : note.s);
    return { lat: p.lat, lon: p.lon, sig: note.kind + ':' + render(note.tokens.filter(t => t.t !== 'caution'), {}).label };
  }

  /** Link word between two consecutive notes, from the gap between them. */
  function linkTokens(gap) {
    if (gap < 25) return [{ t: 'k', w: 'into' }];
    if (gap < 55) return [{ t: 'k', w: 'and' }];
    return [{ t: 'd', m: gap }];
  }

  /** The whole route as a road book: one entry per note, with the link that leads into it. */
  function roadbook(route, opt) {
    const out = [];
    let prev = null;
    for (const n of route.notes) {
      const gap = prev ? Math.max(0, n.s - prev.s1) : n.s;
      const lead = prev ? linkTokens(gap) : (gap >= 30 ? [{ t: 'd', m: gap }] : []);
      out.push({ note: n, gap, lead: render(lead, opt), call: render(n.tokens, opt) });
      prev = n;
    }
    return out;
  }

  // ------------------------------------------------------------------ call timing
  const LEAD = {
    corner: { k: 1.0, min: 45, max: 600 }, nav: { k: 1.45, min: 80, max: 700 }, camera: { k: 1.9, min: 250, max: 900 },
    hazard: { k: 1.1, min: 50, max: 600 }
  };

  /**
   * Decides what to say. Call update() with the distance along the route and the speed;
   * it returns a call ({tokens, notes}) when it is time to speak, otherwise null.
   * opt: { lead: seconds of warning before a corner (default 6.5), maxItems: calls per breath (default 3) }
   */
  function createScheduler(route, opt) {
    // brake: the slowing the driver finds comfortable (m/s2); tSay, tReact: seconds to hear the call and to act on it
    const o = Object.assign({ lead: 6.5, maxItems: 3, brake: 2.5, tSay: 1.6, tReact: 1.2 }, opt);
    let notes = route.notes;
    let done = new Uint8Array(notes.length);
    let base = 0, ahead = 0;
    let lastSpoken = null, lastTime = -1e9;

    function trig(n, v) {
      const L = n.kind === 'hazard' ? (n.hz === 'camera' || n.hz === 'redlight' ? LEAD.camera : LEAD.hazard) : n.kind === 'nav' ? (n.nav === 'finish' || n.nav === 'checkpoint' ? LEAD.corner : LEAD.nav) : LEAD.corner;
      let d = v * o.lead * L.k;
      // The faster the car and the slower the thing ahead, the more road it takes to slow down in comfort:
      // the call has to be heard and acted on, then the speed has to come off.
      const vt = targetSpeed(n);
      if (vt != null && v > vt && o.brake > 0) d = Math.max(d, v * (o.tSay + o.tReact) + (v * v - vt * vt) / (2 * o.brake));
      return clamp(d, L.min, L.max);
    }
    /** The speed a note asks for, where it asks for one (m/s). */
    function targetSpeed(n) {
      if (n.kind === 'corner') return n.corner && n.corner.vEntry != null ? n.corner.vEntry : null;
      if (n.kind === 'hazard') return n.hz === 'bump' || n.hz === 'dip' || n.hz === 'grid' || n.hz === 'pothole' ? 7 : n.hz === 'rail' || n.hz === 'ford' ? 8.3 : n.hz === 'closed' ? 0 : null;
      if (n.kind === 'nav') return n.nav === 'finish' ? 0 : n.nav === 'rbt' ? 7 : /^(turn|uturn)/.test(n.nav || '') ? 5.5 : null;
      return null;
    }

    return {
      setOptions(p) { Object.assign(o, p); },
      /** How far before a note it is called at this speed (m): for tests and for the screen. */
      leadFor(n, v) { return trig(n, Math.max(v || 0, 1.5)); },
      /** Start (or restart) from a position: everything behind it is treated as already passed. */
      reset(s, isDone) {
        notes = route.notes; done = new Uint8Array(notes.length); base = 0; ahead = 0; lastSpoken = null; lastTime = -1e9;
        for (let i = 0; i < notes.length; i++) {
          if (s != null && notes[i].s < s - 5) done[i] = 1;
          else if (isDone && isDone(notes[i])) done[i] = 1;
        }
      },
      /** Notes not yet passed on the road, nearest first, whether or not they have been spoken. */
      upcoming(s, count) {
        const out = [];
        if (ahead > 0 && ahead <= notes.length && notes[ahead - 1].s1 >= s - 2) ahead = 0; // moved backwards: rescan
        while (ahead < notes.length && notes[ahead].s1 < s - 2) ahead++;
        for (let i = ahead; i < notes.length && out.length < count; i++) if (notes[i].s1 >= s - 2) out.push(notes[i]);
        return out;
      },
      update(s, v, now) {
        v = Math.max(v || 0, 1.5);
        while (base < notes.length && (done[base] || notes[base].s < s - 8)) { done[base] = 1; base++; }
        if (base >= notes.length) return null;
        // is anything within its warning distance?
        let due = -1;
        for (let i = base; i < notes.length && i < base + 8; i++) {
          if (done[i]) continue;
          if (notes[i].s - s <= trig(notes[i], v)) { due = i; break; }
          if (notes[i].s - s > 1000) break;
        }
        if (due < 0) return null;
        // Speak in road order: begin with the earlier unspoken notes that are nearly due themselves.
        let start = due, early = false;
        for (let i = due - 1; i >= base; i--) {
          if (done[i]) continue;
          if (notes[i].s - s <= trig(notes[i], v) * 1.5 + 30) start = i; else { early = true; break; }
        }
        let items;
        if (early && notes[due].kind === 'hazard') {
          // Something nearer is still far from its own warning distance (a corner well before a camera, say).
          // The far warning goes out alone, so no corner is ever named ahead of a nearer one not yet called.
          items = [notes[due]];
          done[due] = 1;
        } else {
          if (early) { start = base; while (done[start]) start++; }
          items = [notes[start]];
          done[start] = 1;
          for (let j = start + 1; j < notes.length && items.length < o.maxItems; j++) {
            if (done[j]) continue;
            const prev = items[items.length - 1], n = notes[j];
            const gap = n.s - prev.s1;
            const soon = n.s - s <= trig(n, v) + v * (2.5 + items.length);
            if (j <= due || gap <= 60 || soon) { items.push(n); done[j] = 1; } else break;
          }
        }
        // words
        const tokens = [];
        const first = items[0];
        const d0 = first.s - s;
        const linked = lastSpoken && now != null && now - lastTime < 8000 && first.s - lastSpoken.s1 < 25 && first.id === lastSpoken.id + 1;
        if (linked) tokens.push({ t: 'k', w: 'into' });
        else if (d0 >= 35) tokens.push({ t: 'd', m: d0 });
        const extra = (n) => { const t = o.speedToken && o.speedToken(n, v); if (t) tokens.push(t); };
        tokens.push.apply(tokens, first.tokens); extra(first);
        for (let k = 1; k < items.length; k++) {
          tokens.push.apply(tokens, linkTokens(Math.max(0, items[k].s - items[k - 1].s1)));
          tokens.push.apply(tokens, items[k].tokens); extra(items[k]);
        }
        lastSpoken = items[items.length - 1]; lastTime = now == null ? lastTime : now;
        return { tokens, notes: items, s: first.s, sEnd: lastSpoken.s1 };
      }
    };
  }

  // ------------------------------------------------------------------ following the route
  /**
   * Tracks a GPS position along the route.
   * update({lat, lon, speed, heading, acc, t}) returns { s, off, onRoute, bearing, jumped }.
   */
  function createMatcher(route) {
    const path = route.path;
    const index = route.index || (route.index = buildIndex(path));
    let last = -1, lastT = 0, offCount = 0;
    let pend = null; // a place far from where the car should be, waiting for more fixes to agree

    function turnCost(i, fix) {
      if (fix.heading == null || !(fix.speed > 3)) return 0;
      const b = bearingDeg(path.lat[i], path.lon[i], path.lat[i + 1], path.lon[i + 1]);
      return Math.abs(angleDiffDeg(b, fix.heading)) > 100 ? 60 : 0;
    }

    // Best place inside a stretch of the route. Distance from the road counts in full. Being further along, or
    // further back, than the speed allows counts at half: that keeps the match on its own leg where the road
    // doubles back beside itself (stacked hairpins, an out-and-back) even when the position is poor, and never
    // holds the match back along a plain road.
    function evalWindow(i0, i1, fix, cosLat, sPred, slack, tol) {
      let best = null, near = null;
      for (let i = i0; i <= i1; i++) {
        const r = segDist(path, i, fix.lat, fix.lon, cosLat);
        const s = path.s[i] + r.t * (path.s[i + 1] - path.s[i]);
        const c = { cost: r.d + 0.5 * Math.max(0, Math.abs(s - sPred) - slack) + turnCost(i, fix), d: r.d, s, i };
        if (r.d <= tol && (!best || c.cost < best.cost)) best = c;
        if (!near || r.d < near.d) near = c;
      }
      return best || near; // the cheapest place within reach, else the nearest one (which is then out of reach)
    }

    return {
      reset(s) { last = s == null ? -1 : s; offCount = 0; pend = null; },
      get s() { return last; },
      update(fix) {
        if (path.n < 2) return { s: 0, off: 0, onRoute: false, bearing: 0 };
        const cosLat = Math.cos(fix.lat * D2R);
        const v = fix.speed > 0 ? fix.speed : 0;
        const dt = fix.t && lastT ? clamp((fix.t - lastT) / 1000, 0, 60) : 1;
        const tolOn = Math.max(35, Math.min(fix.acc || 0, 80) * 1.5);
        let best = null, jumped = false;
        const sPred = last >= 0 ? Math.min(path.length, last + v * dt) : 0;
        const slack = 15 + 0.3 * v * dt;
        if (last >= 0) {
          const a = locate(path, Math.max(0, last - 60)).i;
          const b = locate(path, Math.min(path.length, sPred + Math.max(250, v * 8 + 150))).i;
          best = evalWindow(a, Math.min(b, path.n - 2), fix, cosLat, sPred, slack, tolOn);
          if (best && best.d <= tolOn) pend = null;
        }
        if (!best || best.d > tolOn) {
          // not where it should be: look anywhere on the route
          const hits = findOnPath(path, index, fix.lat, fix.lon, Math.max(tolOn, 60));
          let g = null;
          if (last < 0) {
            // First fix. Where the route passes this place more than once (a loop that ends where it starts,
            // an out-and-back), begin at the earliest pass that fits about as well as the best one.
            let min = Infinity;
            for (const h of hits) { h.cost = h.d + turnCost(h.i, fix); if (h.d <= tolOn && h.cost < min) min = h.cost; }
            for (const h of hits) if (h.d <= tolOn && h.cost <= min + 25 && (!g || h.s < g.s)) g = h;
            if (g) best = g;
          } else {
            for (const h of hits) {
              if (h.d > tolOn) continue;
              const cost = h.d + turnCost(h.i, fix) + 0.5 * Math.max(0, Math.abs(h.s - sPred) - slack) + (h.s < last - 30 ? 20 : 0);
              if (!g || cost < g.cost) g = { cost, d: h.d, s: h.s, i: h.i };
            }
            if (g) {
              if (Math.abs(g.s - last) > 80) {
                // A jump along the route is believed only when three fixes in a row agree on it.
                pend = pend && Math.abs(g.s - pend.s) <= 40 + 1.5 * v * dt ? { s: g.s, n: pend.n + 1 } : { s: g.s, n: 1 };
                if (pend.n >= 3) { best = g; jumped = true; pend = null; }
              } else { best = g; pend = null; }
            } else pend = null;
          }
        }
        lastT = fix.t || lastT;
        if (!best || best.d > tolOn) {
          offCount++;
          const p = last >= 0 ? pointAt(path, last) : { bearing: 0 };
          return { s: last, off: best ? best.d : Infinity, onRoute: false, offCount, bearing: p.bearing, jumped: false };
        }
        offCount = 0;
        let s = best.s;
        if (last >= 0 && s < last && !jumped) s = last; // a car does not back up along its route: hold the place
        last = s;
        const i = clamp(s === best.s ? best.i : locate(path, s).i, 0, path.n - 2);
        return { s, off: best.d, onRoute: true, offCount: 0, jumped, bearing: bearingDeg(path.lat[i], path.lon[i], path.lat[i + 1], path.lon[i + 1]) };
      }
    };
  }

  // ------------------------------------------------------------------ preview drive
  /** A plausible speed for every 5 m of the route, used by the preview drive and by tests. */
  function speedProfile(route, opt) {
    const o = Object.assign({ step: 5, defaultKph: 70, aLat: 2.3, acc: 1.6, dec: 2.4, pace: 1 }, opt);
    const n = Math.max(2, Math.ceil(route.length / o.step) + 1);
    const v = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const lim = route.limitAt(i * o.step) || o.defaultKph;
      v[i] = lim / 3.6 * o.pace;
    }
    const cap = (s0, s1, vc) => {
      const a = clamp(Math.floor(s0 / o.step), 0, n - 1), b = clamp(Math.ceil(s1 / o.step), 0, n - 1);
      for (let i = a; i <= b; i++) if (v[i] > vc) v[i] = vc;
    };
    for (const c of route.corners) cap(c.s0, c.s1, Math.sqrt(o.aLat * c.rEff));
    for (const m of route.maneuvers) {
      if (m.kind === 'turn' || m.kind === 'uturn') cap(m.s - 8, m.s + 8, 5.5);
      else if (m.kind === 'rbt') cap(m.s - 5, m.sEnd + 5, 7);
    }
    for (const h of route.hazards) if (h.type === 'bump' || h.type === 'dip' || h.type === 'grid') cap(h.s - 4, h.s + 4, 7);
    v[n - 1] = Math.min(v[n - 1], 1.5);
    for (let i = n - 2; i >= 0; i--) v[i] = Math.min(v[i], Math.sqrt(v[i + 1] * v[i + 1] + 2 * o.dec * o.step));
    v[0] = Math.min(v[0], 2);
    for (let i = 1; i < n; i++) v[i] = Math.min(v[i], Math.sqrt(v[i - 1] * v[i - 1] + 2 * o.acc * o.step));
    return { v, step: o.step, at(s) { const f = clamp(s / o.step, 0, n - 1), i = Math.floor(f), t = f - i; return i >= n - 1 ? v[n - 1] : v[i] + (v[i + 1] - v[i]) * t; } };
  }

  function createSimulator(route, opt) {
    const prof = speedProfile(route, opt);
    let s = (opt && opt.start) || 0;
    return {
      get s() { return s; },
      seek(x) { s = clamp(x, 0, route.length); },
      step(dt) {
        const v = Math.max(1.5, prof.at(s));
        s = Math.min(route.length, s + v * dt);
        const p = pointAt(route.path, s);
        return { lat: p.lat, lon: p.lon, heading: p.bearing, speed: v, s, done: s >= route.length - 0.5 };
      }
    };
  }

  // ------------------------------------------------------------------ data from routing services
  const VAL_TURN = { 9: ['bear', 'R'], 10: ['turn', 'R'], 11: ['turn', 'R'], 12: ['uturn', 'R'], 13: ['uturn', 'L'], 14: ['turn', 'L'], 15: ['turn', 'L'], 16: ['bear', 'L'],
    18: ['keep', 'R'], 19: ['keep', 'L'], 20: ['exit', 'R'], 21: ['exit', 'L'], 23: ['keep', 'R'], 24: ['keep', 'L'], 26: ['rbt', null] };

  /** Valhalla /route (+ optional /trace_attributes) responses to analyzeRoute() input. */
  function fromValhalla(routeJson, attrsJson) {
    const trip = routeJson && routeJson.trip;
    if (!trip || !trip.legs || !trip.legs.length) throw new Error('No route in response');
    const coords = [], maneuvers = [], legEnds = [];
    let dist = 0, time = 0;
    const kmFactor = (trip.units === 'miles') ? 1609.344 : 1000;
    trip.legs.forEach((leg) => {
      const pts = decodePolyline(leg.shape, 6);
      const off = coords.length ? coords.length - 1 : 0;
      for (let i = coords.length ? 1 : 0; i < pts.length; i++) coords.push(pts[i]);
      for (const m of leg.maneuvers || []) {
        const map = VAL_TURN[m.type];
        if (!map) continue;
        maneuvers.push({
          idx: off + (m.begin_shape_index || 0), endIdx: off + (m.end_shape_index || 0), kind: map[0], dir: map[1],
          exit: m.roundabout_exit_count || null, street: (m.street_names && m.street_names[0]) || null
        });
      }
      legEnds.push(coords.length - 1);
      if (leg.summary) { dist += (leg.summary.length || 0) * kmFactor; time += leg.summary.time || 0; }
    });
    const input = { coords, maneuvers, legEnds, edges: [], distance: dist, duration: time, source: 'valhalla' };
    if (attrsJson && attrsJson.edges && attrsJson.edges.length) {
      const shape = attrsJson.shape ? decodePolyline(attrsJson.shape, 6) : coords;
      const ap = buildPath(shape);
      const rp = buildPath(coords);
      const scale = ap.length > 0 && Math.abs(ap.length - rp.length) / rp.length < 0.03 ? rp.length / ap.length : 1;
      const sA = (i) => ap.s[ap.map[clamp(i | 0, 0, ap.map.length - 1)]] * scale;
      for (const e of attrsJson.edges) {
        if (e.begin_shape_index == null || e.end_shape_index == null) continue;
        input.edges.push({
          s0: sA(e.begin_shape_index), s1: sA(e.end_shape_index),
          surface: e.surface || (e.unpaved ? 'gravel' : 'paved'),
          limit: e.speed_limit > 0 ? (attrsJson.units === 'miles' ? e.speed_limit * 1.609344 : e.speed_limit) : null,
          bridge: !!e.bridge, tunnel: !!e.tunnel, rbt: !!e.roundabout, name: (e.names && e.names[0]) || null
        });
      }
    }
    return input;
  }

  /** OSRM /route response (steps=true, overview=full) to analyzeRoute() input. No road attributes. */
  function fromOsrm(json) {
    const r = json && json.routes && json.routes[0];
    if (!r) throw new Error('No route in response');
    const geom = r.geometry;
    const coords = typeof geom === 'string' ? decodePolyline(geom, 6) : geom.coordinates.map(c => [c[1], c[0]]);
    const maneuvers = [], legEnds = [];
    let cursor = 0;
    const findIdx = (loc) => {
      let best = cursor, bd = Infinity;
      for (let i = cursor; i < coords.length; i++) {
        const d = Math.abs(coords[i][0] - loc[1]) + Math.abs(coords[i][1] - loc[0]);
        if (d < bd) { bd = d; best = i; if (d < 1e-7) break; }
        if (i - cursor > 4000 && bd < 1e-5) break;
      }
      cursor = best; return best;
    };
    const dirOf = (mod) => /left/.test(mod || '') ? 'L' : /right/.test(mod || '') ? 'R' : null;
    for (const leg of r.legs || []) {
      const steps = leg.steps || [];
      for (let k = 0; k < steps.length; k++) {
        const st = steps[k], mv = st.maneuver || {};
        const idx = findIdx(mv.location);
        const mod = mv.modifier || '', d = dirOf(mod);
        let kind = null;
        if (mv.type === 'turn' || mv.type === 'end of road' || mv.type === 'roundabout turn' || mv.type === 'continue') {
          if (mod === 'uturn') kind = 'uturn'; else if (/slight/.test(mod)) kind = 'bear'; else if (d && mod !== 'straight') kind = 'turn';
        } else if (mv.type === 'fork') kind = 'keep';
        else if (mv.type === 'off ramp') kind = 'exit';
        else if (mv.type === 'on ramp') kind = 'keep';
        else if (mv.type === 'roundabout' || mv.type === 'rotary') kind = 'rbt';
        if (!kind) continue;
        const m = { idx, kind, dir: d, exit: mv.exit || null, street: st.name || null };
        if (kind === 'rbt') {
          const nx = steps[k + 1];
          const save = cursor;
          m.endIdx = nx && nx.maneuver ? findIdx(nx.maneuver.location) : idx;
          cursor = save;
        }
        maneuvers.push(m);
      }
      const lastStep = steps[steps.length - 1];
      legEnds.push(lastStep && lastStep.maneuver ? findIdx(lastStep.maneuver.location) : coords.length - 1);
    }
    if (legEnds.length) legEnds[legEnds.length - 1] = coords.length - 1;
    return { coords, maneuvers, legEnds, edges: [], distance: r.distance, duration: r.duration, source: 'osrm' };
  }

  /** Overpass JSON to hazard points. */
  function hazardsFromOverpass(json) {
    const out = [];
    for (const el of (json && json.elements) || []) {
      if (el.type !== 'node' || !el.tags || el.lat == null) continue;
      const t = el.tags;
      let type = null;
      if (t.highway === 'speed_camera') type = 'camera';
      else if (t.traffic_calming) {
        const v = String(t.traffic_calming);
        if (/(^|;)\s*(bump|hump|table|cushion|mini_bumps|yes)\s*(;|$)/.test(v)) type = 'bump';
        else if (/dip/.test(v)) type = 'dip';
        else if (/chicane/.test(v)) type = 'chicane';
        else if (/choker/.test(v)) type = 'narrows';
        else if (/rumble_strip/.test(v)) type = 'rumble';
      } else if (t.hazard) {
        const v = String(t.hazard);
        if (/pothole|hole|damaged_road|frost_heave|bad_road/.test(v)) type = 'pothole';
        else if (/^bump/.test(v)) type = 'bump';
        else if (/^dip/.test(v)) type = 'dip';
        else if (/animal|deer|moose|wildlife|cattle|horse/.test(v)) type = 'animals';
        else if (/rock|landslide|avalanche/.test(v)) type = 'rocks';
        else if (/slippery|ice|loose_gravel/.test(v)) type = 'slippery';
      } else if (t.railway === 'level_crossing') type = 'rail';
      else if (t.barrier === 'cattle_grid') type = 'grid';
      else if (t.ford && t.ford !== 'no') type = 'ford';
      if (type) out.push({ lat: el.lat, lon: el.lon, type, id: el.id, sub: t.traffic_calming || null });
    }
    return out;
  }

  /** Points of a route thinned for a "near this line" query: no two kept points further apart than maxGap. */
  function thin(coords, tolM, maxGap) {
    const path = buildPath(coords);
    const kept = simplify(path, tolM);
    const out = [];
    for (let k = 0; k < kept.length; k++) {
      const i = kept[k];
      if (k > 0) {
        const j = kept[k - 1];
        const gap = path.s[i] - path.s[j];
        const extra = Math.floor(gap / maxGap);
        for (let e = 1; e <= extra; e++) {
          const p = pointAt(path, path.s[j] + gap * e / (extra + 1));
          out.push([p.lat, p.lon]);
        }
      }
      out.push([path.lat[i], path.lon[i]]);
    }
    return out;
  }

  return {
    VERSION: '1.0.0', DEFAULTS, NOTE_DEFAULTS,
    decodePolyline, encodePolyline, haversine, bearingDeg, angleDiffDeg,
    buildPath, pointAt, locate, slice, simplify, thin,
    detectCorners, kinkRadius, gradeOf,
    buildIndex, findOnPath,
    analyzeRoute, buildNotes, summarize,
    render, roadbook, linkTokens, noteAnchor,
    createScheduler, createMatcher, createSimulator, speedProfile,
    fromValhalla, fromOsrm, hazardsFromOverpass, cornerSpeeds
  };
});
