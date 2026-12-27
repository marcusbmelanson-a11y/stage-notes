/* Stage Notes free roam.
 *
 * Driving with no planned route: the road ahead is predicted from OpenStreetMap ways and handed to
 * the engine as if it were a route, so corners and hazards are called the same way as in route mode.
 *
 * Pure logic, no DOM and no network of its own. The app injects fetchRoads(), which returns
 * Overpass JSON (ways with geometry and node ids, plus hazard nodes) for a bounding box.
 * Runs in the browser (window.SNRoam) and in Node (tests).
 *
 * Everything is driven by update(fix), which is synchronous: results of earlier fetches are picked
 * up at the start of the next update, and time is taken from fix.t, never from a timer.
 *
 *   const roam = SNRoam.create({ engine: SNEngine, fetchRoads, notes, params });
 *   const res = roam.update({ lat, lon, speed, heading, acc, t });
 *   res = { state, route, changed, s, off, bearing, onRoad, roadName, limitKph, horizon }
 *
 * state:  'loading'    no road data for this place yet, a request is on its way
 *         'nodata'     no road data and the last request failed, or the loaded area has no road near the car
 *         'searching'  roads are loaded but the car is not on one of them (or has not moved yet, so its
 *                      direction is unknown)
 *         'ok'         following a predicted path: `route` is an engine route, `s` the distance along it
 * changed: `route` is not the object returned by the previous update. The caller then makes a new
 *          scheduler and calls sched.reset(res.s, n => roam.wasSpoken(n)), and calls roam.markSpoken(n)
 *          for every note of every call, so nothing is said twice when the prediction is rebuilt.
 * To change note options while driving use roam.setOptions({ notes }), not engine.buildNotes(): the
 * route's notes are filtered here (no finish call, nothing from the unfinished end of the prediction).
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SNRoam = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const D2R = Math.PI / 180;
  const R_EARTH = 6371008.8;
  const M_PER_DEG = R_EARTH * D2R;   // metres per degree of latitude
  const CELL = 0.002;                // grid cell, degrees of latitude (about 220 m)

  const THROUGH = { motorway: 1, trunk: 1, primary: 1, secondary: 1, tertiary: 1, unclassified: 1, residential: 1, living_street: 1 };

  const TUNE = {
    backDist: 60,        // m of road kept behind the car so a corner being driven keeps its shape
    minAhead: 1500,      // m predicted ahead at least
    aheadSecs: 90,       // ... or this many seconds of driving
    maxAhead: 4000,      // ... but never more than this
    lowHorizon: 600,     // m: extend the prediction when less than this is left
    lowHorizonSecs: 30,  // ... or less than this many seconds of driving
    rebuildGap: 3000,    // ms between rebuilds unless the car left the predicted road
    reqGap: 6000,        // ms between request starts
    reqGapMax: 60000,    // ms, ceiling of the back-off after failures
    cutTail: 60,         // m at the end of an unfinished prediction where calls are held back
    spokenMax: 40, spokenDist: 35,
    storeMax: 6000, storeKeep: 8000,
    forcedTurn: 60,      // deg: a junction where the road ends and every way on needs more than this stops the prediction
    maxDefl: 120         // deg: sharper branches are never predicted
  };

  // ------------------------------------------------------------------ small helpers
  function clamp(x, a, b) { return x < a ? a : x > b ? b : x; }

  /** Flat-earth distance between two close points, same formula as the engine's path length. */
  function distM(la0, lo0, la1, lo1) {
    const c = Math.cos((la0 + la1) * 0.5 * D2R);
    return Math.hypot((lo1 - lo0) * D2R * c * R_EARTH, (la1 - la0) * D2R * R_EARTH);
  }

  function bearingDeg(la0, lo0, la1, lo1) {
    const dx = (lo1 - lo0) * Math.cos((la0 + la1) * 0.5 * D2R), dy = la1 - la0;
    if (dx === 0 && dy === 0) return 0;
    const b = Math.atan2(dx, dy) / D2R;
    return b < 0 ? b + 360 : b;
  }

  function angleDiff(a, b) {
    let d = (b - a) % 360;
    if (d > 180) d -= 360; else if (d < -180) d += 360;
    return d;
  }

  /** Point `m` metres from (lat, lon) along a compass bearing. */
  function offsetPoint(lat, lon, bearing, m) {
    const b = bearing * D2R;
    return {
      lat: lat + Math.cos(b) * m / M_PER_DEG,
      lon: lon + Math.sin(b) * m / (M_PER_DEG * Math.max(0.05, Math.cos(lat * D2R)))
    };
  }

  /** "50", "50 km/h", "30 mph" to km/h. Anything else (signals, none, zone codes) is unknown. */
  function parseMaxspeed(v) {
    if (v == null) return null;
    const m = /^\s*(\d+(?:\.\d+)?)\s*(km\/h|kmh|kph|mph)?\s*$/i.exec(String(v));
    if (!m) return null;
    const n = parseFloat(m[1]);
    if (!(n > 0)) return null;
    return m[2] && m[2].toLowerCase() === 'mph' ? n * 1.609344 : n;
  }

  const SURFACE = {
    asphalt: 'paved', concrete: 'paved', paved: 'paved', chipseal: 'paved',
    sett: 'paved_rough', cobblestone: 'paved_rough', unhewn_cobblestone: 'paved_rough', 'paving_stones:rough': 'paved_rough',
    compacted: 'compacted', fine_gravel: 'compacted',
    gravel: 'gravel', pebblestone: 'gravel',
    unpaved: 'dirt', dirt: 'dirt', earth: 'dirt', ground: 'dirt', sand: 'dirt', grass: 'dirt', mud: 'dirt'
  };

  /** OSM surface tag to the engine's edge surface strings. */
  function mapSurface(tags) {
    const s = tags && tags.surface != null ? String(tags.surface).toLowerCase() : null;
    if (s && SURFACE[s]) return SURFACE[s];
    if (!s && tags && tags.highway === 'track') return 'gravel';
    return 'paved';
  }

  /** 1 = only in node order, -1 = only against node order, 0 = both ways. */
  function parseOneway(tags) {
    const o = tags && tags.oneway != null ? String(tags.oneway).toLowerCase() : null;
    if (tags && (tags.junction === 'roundabout' || tags.junction === 'circular')) return o === '-1' || o === 'reverse' ? -1 : 1;
    if (o === 'yes' || o === '1' || o === 'true') return 1;
    if (o === '-1' || o === 'reverse') return -1;
    if (o === 'no' || o === '0' || o === 'false') return 0;
    if (tags && (tags.highway === 'motorway' || tags.highway === 'motorway_link')) return 1;
    return 0;
  }

  function isYes(v) { return v != null && v !== 'no' && v !== '0' && v !== 'false'; }

  // ------------------------------------------------------------------ the module
  function create(cfg) {
    cfg = cfg || {};
    const E = cfg.engine;
    const fetchRoads = cfg.fetchRoads;
    let noteOptions = cfg.notes || null, speedOptions = cfg.speeds || null;
    let params = cfg.params || null;
    const T = Object.assign({}, TUNE, cfg.tune);

    // loaded road data
    let ways = new Map();          // way id -> way record
    let nodeWays = new Map();      // node id -> [{w, i}] every place a way touches that node
    let grid = new Map();          // cell key -> [{w, i}] segments (point i to i + 1)
    let hazNodes = new Map();      // node id -> Overpass node element
    let boxes = [];                // areas already fetched: {s, w, n, e, minor}
    let cellLon = 0;               // grid cell width in degrees of longitude, fixed at the first load
    let dataVersion = 0;

    // requests
    let inflight = false, lastReqStart = -1e12, reqGap = T.reqGap, lastReqFailed = false, everLoaded = false;
    let arrived = [];              // results delivered by promises, ingested on the next update
    const recent = [];             // recent request centres, to avoid asking for the same place again and again
    const counts = { requests: 0, failures: 0, rebuilds: 0, dropped: 0 };

    // prediction
    let route = null, matcher = null, pathInfo = null;
    let prevRoute = null;          // route returned by the previous update, for `changed`
    let offCount = 0, lostCount = 0, lastBuildT = -1e12, builtVersion = -1;
    let lastWay = null, lastDir = 0;
    let lastT = 0, lastResult = null, prevFix = null, motion = null;
    const spoken = [];

    // ---------------------------------------------------------------- road store
    function cellKey(ci, cj) { return ci * 400000 + cj; }

    function addToGrid(w) {
      for (let i = 0; i < w.n - 1; i++) {
        const la0 = w.lat[i], lo0 = w.lon[i], la1 = w.lat[i + 1], lo1 = w.lon[i + 1];
        const steps = Math.max(1, Math.ceil(Math.max(Math.abs(la1 - la0) / CELL, Math.abs(lo1 - lo0) / cellLon) * 2));
        let lastKey = null;
        for (let k = 0; k <= steps; k++) {
          const key = cellKey(Math.floor((la0 + (la1 - la0) * k / steps) / CELL), Math.floor((lo0 + (lo1 - lo0) * k / steps) / cellLon));
          if (key === lastKey) continue;
          lastKey = key;
          let arr = grid.get(key);
          if (!arr) { arr = []; grid.set(key, arr); }
          arr.push({ w, i });
        }
      }
    }

    function addToNodes(w) {
      for (let i = 0; i < w.n; i++) {
        const id = w.nodes[i];
        let arr = nodeWays.get(id);
        if (!arr) { arr = []; nodeWays.set(id, arr); }
        arr.push({ w, i });
      }
    }

    function makeWay(el) {
      const g = el.geometry, nodes = el.nodes;
      if (!Array.isArray(g) || !Array.isArray(nodes) || g.length !== nodes.length || g.length < 2) return null;
      const n = g.length;
      const lat = new Float64Array(n), lon = new Float64Array(n), cum = new Float64Array(n);
      let minLat = 90, maxLat = -90, minLon = 180, maxLon = -180;
      for (let i = 0; i < n; i++) {
        const p = g[i];
        if (!p || !isFinite(p.lat) || !isFinite(p.lon)) return null;
        lat[i] = p.lat; lon[i] = p.lon;
        if (i) cum[i] = cum[i - 1] + distM(lat[i - 1], lon[i - 1], lat[i], lon[i]);
        if (p.lat < minLat) minLat = p.lat; if (p.lat > maxLat) maxLat = p.lat;
        if (p.lon < minLon) minLon = p.lon; if (p.lon > maxLon) maxLon = p.lon;
      }
      const tags = el.tags || {};
      const cls = String(tags.highway || '');
      return {
        id: el.id, nodes, n, lat, lon, cum, minLat, maxLat, minLon, maxLon,
        cls, link: /_link$/.test(cls), minor: cls === 'service' || cls === 'track', through: !!THROUGH[cls],
        name: tags.name || null, ref: tags.ref || null,
        oneway: parseOneway(tags), rbt: tags.junction === 'roundabout' || tags.junction === 'circular',
        limit: parseMaxspeed(tags.maxspeed), surface: mapSurface(tags),
        bridge: isYes(tags.bridge), tunnel: isYes(tags.tunnel)
      };
    }

    /** Take in one Overpass result. Returns false when it is not usable. */
    function ingest(json, box) {
      if (!json || typeof json !== 'object' || !Array.isArray(json.elements)) return false;
      for (const el of json.elements) {
        if (!el || typeof el !== 'object') continue;
        if (el.type === 'way') {
          if (el.id == null || ways.has(el.id)) continue;
          const w = makeWay(el);
          if (!w) continue;
          if (!cellLon) cellLon = CELL / Math.max(0.2, Math.cos(w.lat[0] * D2R));
          ways.set(w.id, w);
          addToNodes(w);
          addToGrid(w);
        } else if (el.type === 'node' && el.tags && isFinite(el.lat) && isFinite(el.lon)) {
          if (el.id != null) hazNodes.set(el.id, el);
        }
      }
      if (!cellLon) cellLon = CELL / Math.max(0.2, Math.cos(((box.s + box.n) / 2) * D2R));
      boxes.push(box);
      dataVersion++;
      everLoaded = true;
      return true;
    }

    function covered(lat, lon) {
      for (const b of boxes) if (lat >= b.s && lat <= b.n && lon >= b.w && lon <= b.e) return true;
      return false;
    }
    function coveredMinor(lat, lon) {
      for (const b of boxes) if (b.minor && lat >= b.s && lat <= b.n && lon >= b.w && lon <= b.e) return true;
      return false;
    }

    /** Keep memory bounded: when the store is large, forget everything far from the car. */
    function capStore(lat, lon) {
      if (ways.size <= T.storeMax) return;
      const cos = Math.max(0.05, Math.cos(lat * D2R));
      const far = (minLat, maxLat, minLon, maxLon) => {
        const dLat = lat < minLat ? minLat - lat : lat > maxLat ? lat - maxLat : 0;
        const dLon = lon < minLon ? minLon - lon : lon > maxLon ? lon - maxLon : 0;
        return Math.hypot(dLat * M_PER_DEG, dLon * M_PER_DEG * cos) > T.storeKeep;
      };
      const keep = new Map();
      for (const w of ways.values()) { if (far(w.minLat, w.maxLat, w.minLon, w.maxLon)) counts.dropped++; else keep.set(w.id, w); }
      if (keep.size === ways.size) return;
      ways = keep; nodeWays = new Map(); grid = new Map();
      for (const w of ways.values()) { addToNodes(w); addToGrid(w); }
      // an area whose roads were partly forgotten no longer counts as loaded
      boxes = boxes.filter(b => !far(b.s, b.n, b.w, b.e));
      for (const [id, nd] of hazNodes) if (far(nd.lat, nd.lat, nd.lon, nd.lon)) hazNodes.delete(id);
      dataVersion++;
    }

    function nearSegments(lat, lon, maxDist) {
      const out = [];
      if (!cellLon) return out;
      const reach = Math.max(1, Math.ceil(maxDist / 200));
      const ci = Math.floor(lat / CELL), cj = Math.floor(lon / cellLon);
      for (let a = -reach; a <= reach; a++) for (let b = -reach; b <= reach; b++) {
        const arr = grid.get(cellKey(ci + a, cj + b));
        if (arr) for (let k = 0; k < arr.length; k++) out.push(arr[k]);
      }
      return out;
    }

    /** Distance from a point to segment i of a way, plus the fraction along the segment. */
    function segDist(w, i, lat, lon, cosLat) {
      const k = M_PER_DEG;
      const ax = (w.lon[i] - lon) * cosLat * k, ay = (w.lat[i] - lat) * k;
      const bx = (w.lon[i + 1] - lon) * cosLat * k, by = (w.lat[i + 1] - lat) * k;
      const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
      let t = L2 > 0 ? -(ax * dx + ay * dy) / L2 : 0;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      return { d: Math.hypot(ax + t * dx, ay + t * dy), t };
    }

    function allowed(w, dir) { return w.oneway === 0 || w.oneway === dir; }

    // ---------------------------------------------------------------- where is the car
    /**
     * Nearest road segment and direction of travel. Needs to know which way the car is facing:
     * from its heading while moving, otherwise only the way and direction it was last on.
     */
    function locateCar(fix) {
      const tol = clamp(Math.max(25, 1.5 * (fix.acc || 0)), 25, 90);
      const cosLat = Math.cos(fix.lat * D2R);
      const moving = fix.facing;
      let best = null;
      const cand = nearSegments(fix.lat, fix.lon, tol);
      for (let c = 0; c < cand.length; c++) {
        const w = cand[c].w, i = cand[c].i;
        const r = segDist(w, i, fix.lat, fix.lon, cosLat);
        if (r.d > tol) continue;
        const fwd = bearingDeg(w.lat[i], w.lon[i], w.lat[i + 1], w.lon[i + 1]);
        for (let q = 0; q < 2; q++) {
          const dir = q === 0 ? 1 : -1;
          if (!allowed(w, dir)) continue;
          let cost = r.d;
          if (moving) {
            const diff = Math.abs(angleDiff(dir > 0 ? fwd : (fwd + 180) % 360, fix.heading));
            if (diff > 60) continue;
            cost += diff * 0.25;
          } else if (w !== lastWay || dir !== lastDir) {
            continue;              // no idea which way the car faces: wait for movement
          }
          if (w === lastWay) cost -= 4;
          if (w.minor) cost += 3;
          if (!best || cost < best.cost) best = { w, i, t: r.t, dir, d: r.d, cost };
        }
      }
      return best;
    }

    function roadsNearby(lat, lon, maxDist) {
      const cosLat = Math.cos(lat * D2R);
      const cand = nearSegments(lat, lon, maxDist);
      for (let c = 0; c < cand.length; c++) if (segDist(cand[c].w, cand[c].i, lat, lon, cosLat).d <= maxDist) return true;
      return false;
    }

    // ---------------------------------------------------------------- predicting the road ahead
    /** Bearing of travel when leaving node k of a way in direction dir, measured over about `span` metres. */
    function bearingFrom(w, k, dir, span) {
      let j = k + dir;
      while (j + dir >= 0 && j + dir < w.n && Math.abs(w.cum[j] - w.cum[k]) < span) j += dir;
      return bearingDeg(w.lat[k], w.lon[k], w.lat[j], w.lon[j]);
    }

    /**
     * Walk the road graph forward from the car. Returns the predicted path:
     * { pts: [[lat, lon]...], plen: running metres, segW: way of every segment, segRbt, carS, endReason }
     * endReason: 'length' (long enough), 'junction' (forced turn), 'deadend', 'edge' (loaded data ends), 'loop'.
     */
    function walk(loc, speed) {
      const target = clamp(Math.max(T.minAhead, T.aheadSecs * speed), T.minAhead, T.maxAhead);
      const pts = [], plen = [], segW = [], segRbt = [];
      const push = (la, lo, w, rbt) => {
        if (pts.length) {
          const p = pts[pts.length - 1];
          const d = distM(p[0], p[1], la, lo);
          if (d < 0.05) return;                    // the same place twice adds nothing
          plen.push(plen[plen.length - 1] + d); segW.push(w); segRbt.push(!!rbt);
        } else plen.push(0);
        pts.push([la, lo]);
      };
      // bearing of travel over the last few metres of the path built so far
      const pathBearing = () => {
        const n = pts.length;
        let k = n - 2;
        while (k > 0 && plen[n - 1] - plen[k] < 15) k--;
        return bearingDeg(pts[k][0], pts[k][1], pts[n - 1][0], pts[n - 1][1]);
      };

      let w = loc.w, dir = loc.dir;
      const aheadIdx = dir > 0 ? loc.i + 1 : loc.i, behindIdx = dir > 0 ? loc.i : loc.i + 1;
      const carLat = w.lat[loc.i] + (w.lat[loc.i + 1] - w.lat[loc.i]) * loc.t;
      const carLon = w.lon[loc.i] + (w.lon[loc.i + 1] - w.lon[loc.i]) * loc.t;

      // the road just behind the car, on the same way
      const back = [];
      let acc = 0, prevLat = carLat, prevLon = carLon;
      for (let b = behindIdx; b >= 0 && b < w.n; b -= dir) {
        const d = distM(prevLat, prevLon, w.lat[b], w.lon[b]);
        if (acc + d >= T.backDist) {
          const f = d > 0 ? (T.backDist - acc) / d : 0;
          back.push([prevLat + (w.lat[b] - prevLat) * f, prevLon + (w.lon[b] - prevLon) * f]);
          acc = T.backDist;
          break;
        }
        acc += d;
        back.push([w.lat[b], w.lon[b]]);
        prevLat = w.lat[b]; prevLon = w.lon[b];
      }
      for (let k = back.length - 1; k >= 0; k--) push(back[k][0], back[k][1], w, w.rbt);
      const carS = acc;
      if (!pts.length) push(carLat, carLon, w, w.rbt);
      push(w.lat[aheadIdx], w.lon[aheadIdx], w, w.rbt);

      let j = aheadIdx;
      let endReason = 'length';
      const seen = new Set();
      for (let guard = 0; guard < 20000; guard++) {
        if (plen[plen.length - 1] - carS >= target) { endReason = 'length'; break; }
        const key = w.id + ':' + j + ':' + dir;
        if (seen.has(key)) { endReason = 'loop'; break; }
        seen.add(key);

        const nodeId = w.nodes[j];
        const hasNext = j + dir >= 0 && j + dir < w.n;
        const cands = [];
        const conns = nodeWays.get(nodeId) || [];
        for (let c = 0; c < conns.length; c++) {
          const cw = conns[c].w, ci = conns[c].i;
          for (let q = 0; q < 2; q++) {
            const d2 = q === 0 ? 1 : -1, k2 = ci + d2;
            if (k2 < 0 || k2 >= cw.n || !allowed(cw, d2)) continue;
            if (cw === w && ci === j && d2 === -dir) continue;         // never reverse
            cands.push({ w: cw, k: ci, dir: d2, same: cw === w && (ci !== j || d2 === dir) });
          }
        }
        if (!cands.length) { endReason = covered(w.lat[j], w.lon[j]) ? 'deadend' : 'edge'; break; }

        // roundabouts
        if (w.rbt) {
          // the car is on the ring (the prediction started here): leave at the first exit
          let exit = null;
          const inB = pathBearing();
          for (const c of cands) {
            if (c.w.rbt) continue;
            c.defl = Math.abs(angleDiff(inB, bearingFrom(c.w, c.k, c.dir, 20)));
            if (!exit || c.defl < exit.defl) exit = c;
          }
          const next = exit || cands.find(c => c.w.rbt);
          push(next.w.lat[next.k + next.dir], next.w.lon[next.k + next.dir], next.w, next.w.rbt);
          w = next.w; j = next.k + next.dir; dir = next.dir;
          continue;
        }
        const ringIn = cands.find(c => c.w.rbt);
        if (ringIn) {
          const ring = walkRing(ringIn, pathBearing());
          if (!ring) { endReason = covered(w.lat[j], w.lon[j]) ? 'deadend' : 'edge'; break; }
          for (const p of ring.nodes) push(p.w.lat[p.k], p.w.lon[p.k], p.w, true);
          const ex = ring.exit;
          push(ex.w.lat[ex.k + ex.dir], ex.w.lon[ex.k + ex.dir], ex.w, false);
          w = ex.w; j = ex.k + ex.dir; dir = ex.dir;
          continue;
        }

        // ordinary junction or plain continuation: straighter is better, staying on the same road is better
        const inB = pathBearing();
        let best = null, real = 0;
        const only = cands.length === 1;   // a single way on is the same road, however sharply it bends
        for (const c of cands) {
          c.defl = Math.abs(angleDiff(inB, bearingFrom(c.w, c.k, c.dir, 15)));
          if (!only && !c.same && c.defl > T.maxDefl) continue;
          let score = c.defl;
          if (c.same) score -= 30;
          if (w.ref && c.w.ref && w.ref === c.w.ref) score -= 30;
          if (w.name && c.w.name && w.name === c.w.name) score -= 20;
          if (c.w.cls === w.cls) score -= 10;
          if (c.w.minor && !w.minor) score += 70;
          if (c.w.link && !w.link) score += 25;
          c.score = score;
          if (!c.w.minor || w.minor) real++;
          if (!best || score < best.score) best = c;
        }
        if (!best) { endReason = 'junction'; break; }
        // the road ends at a junction and every way on is a real turn: nobody can know which one the driver takes
        if (!hasNext && real >= 2 && best.defl > T.forcedTurn) { endReason = 'junction'; break; }
        push(best.w.lat[best.k + best.dir], best.w.lon[best.k + best.dir], best.w, false);
        w = best.w; j = best.k + best.dir; dir = best.dir;
      }
      return { pts, plen, segW, segRbt, carS, endReason, endLat: pts[pts.length - 1][0], endLon: pts[pts.length - 1][1] };
    }

    /**
     * Go round a roundabout from the entry and pick the exit that best continues the entry bearing
     * (straight across). Returns the ring nodes up to that exit and the exit itself, or null.
     */
    function walkRing(entry, inB) {
      const ring = [], exits = [];
      let w = entry.w, k = entry.k, len = 0;
      const startNode = w.nodes[k];
      for (let guard = 0; guard < 400; guard++) {
        if (k + 1 >= w.n) {
          // this piece of the ring ends: carry on along the next piece (or wrap a closed ring)
          const id = w.nodes[k];
          let nxt = null;
          for (const c of nodeWays.get(id) || []) {
            if (c.w.rbt && c.i + 1 < c.w.n && !(c.w === w && c.i === k)) { nxt = c; break; }
          }
          if (!nxt) break;
          w = nxt.w; k = nxt.i;
        }
        len += w.cum[k + 1] - w.cum[k];
        k++;
        ring.push({ w, k });
        const id = w.nodes[k];
        if (id === startNode || len > 700) break;
        for (const c of nodeWays.get(id) || []) {
          if (c.w.rbt) continue;
          for (let q = 0; q < 2; q++) {
            const d2 = q === 0 ? 1 : -1, k2 = c.i + d2;
            if (k2 < 0 || k2 >= c.w.n || !allowed(c.w, d2)) continue;
            exits.push({ at: ring.length - 1, w: c.w, k: c.i, dir: d2, defl: Math.abs(angleDiff(inB, bearingFrom(c.w, c.i, d2, 20))) });
          }
        }
      }
      if (!exits.length) return null;
      let best = exits[0];
      for (const e of exits) if (e.defl < best.defl - 1e-9) best = e;
      return { nodes: ring.slice(0, best.at + 1), exit: best };
    }

    /** Predicted path to an engine route, with the calls that may still change held back. */
    function toRoute(p) {
      const edges = [];
      for (let k = 0; k < p.segW.length; k++) {
        const w = p.segW[k], rbt = p.segRbt[k] || w.rbt;
        const last = edges[edges.length - 1];
        if (last && last._w === w && last.rbt === rbt) { last.s1 = p.plen[k + 1]; continue; }
        edges.push({ _w: w, s0: p.plen[k], s1: p.plen[k + 1], surface: w.surface, limit: w.limit, bridge: w.bridge, tunnel: w.tunnel, rbt, name: w.name || w.ref || null });
      }
      for (const e of edges) delete e._w;
      // hazard nodes near the path; the engine does the exact projection
      let minLat = 90, maxLat = -90, minLon = 180, maxLon = -180;
      for (const q of p.pts) {
        if (q[0] < minLat) minLat = q[0]; if (q[0] > maxLat) maxLat = q[0];
        if (q[1] < minLon) minLon = q[1]; if (q[1] > maxLon) maxLon = q[1];
      }
      const pad = 0.001;
      const near = [];
      for (const nd of hazNodes.values()) {
        if (nd.lat >= minLat - pad && nd.lat <= maxLat + pad && nd.lon >= minLon - pad * 2 && nd.lon <= maxLon + pad * 2) near.push(nd);
      }
      const hazards = near.length ? E.hazardsFromOverpass({ elements: near }) : [];
      const r = E.analyzeRoute({ coords: p.pts, edges, hazards, source: 'roam' }, { notes: noteOptions || undefined, speeds: speedOptions || undefined, params: params || undefined });
      // No finish call in free roam. Where the prediction will be extended, calls near its end may
      // still be cut off, so they wait for the next rebuild. A prediction that stops at a forced
      // turn or a dead end is complete up to that point and keeps its last calls.
      const open = p.endReason === 'length' || p.endReason === 'edge' || p.endReason === 'loop';
      r.notes = r.notes.filter(n => {
        if (n.nav === 'finish') return false;
        if (open && n.s > r.length - T.cutTail) return false;
        if (open && n.kind === 'corner' && n.s1 > r.length - 15) return false;
        return true;
      });
      // The engine adds "caution" to a tight corner after a long quiet stretch, but it only sees the
      // road from 60 m behind the car. If a corner was called moments ago the stretch was not quiet.
      if (spoken.some(sp => sp.dir && lastT - sp.t < 20000)) {
        for (const n of r.notes) {
          if (n.kind === 'corner' && n.s - p.carS < 300 && n.tokens[0] && n.tokens[0].t === 'caution') n.tokens.shift();
        }
      }
      r.notes.forEach((n, i) => { n.id = i; });
      r.roam = { endReason: p.endReason };
      return r;
    }

    function rebuild(fix, t, speed) {
      const loc = locateCar(fix);
      if (!loc) return false;
      const p = walk(loc, speed);
      if (p.pts.length < 2) return false;
      const r = toRoute(p);
      // engine distance of every path point, to look up the way under the car later
      const ptS = new Float64Array(p.pts.length);
      for (let k = 0; k < p.pts.length; k++) ptS[k] = r.path.n ? r.path.s[r.path.map[k]] : 0;
      route = r;
      matcher = E.createMatcher(r);
      pathInfo = { segW: p.segW, ptS, endReason: p.endReason, endLat: p.endLat, endLon: p.endLon, endBearing: bearingDeg(p.pts[p.pts.length - 2][0], p.pts[p.pts.length - 2][1], p.endLat, p.endLon) };
      lastWay = loc.w; lastDir = loc.dir;
      lastBuildT = t; builtVersion = dataVersion; offCount = 0; lostCount = 0;
      counts.rebuilds++;
      return true;
    }

    function wayAt(s) {
      if (!pathInfo) return null;
      const a = pathInfo.ptS;
      let lo = 0, hi = a.length - 1;
      while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (a[mid] <= s) lo = mid; else hi = mid; }
      return pathInfo.segW[Math.min(lo, pathInfo.segW.length - 1)] || null;
    }

    // ---------------------------------------------------------------- requests
    function startRequest(lat, lon, half, minor, t) {
      const dLat = half / M_PER_DEG, dLon = half / (M_PER_DEG * Math.max(0.05, Math.cos(lat * D2R)));
      const box = { s: lat - dLat, w: lon - dLon, n: lat + dLat, e: lon + dLon, minor: !!minor };
      inflight = true; lastReqStart = t; counts.requests++;
      recent.push({ lat, lon, t, minor: !!minor });
      if (recent.length > 8) recent.shift();
      const fail = () => { inflight = false; lastReqFailed = true; counts.failures++; reqGap = Math.min(T.reqGapMax, reqGap * 2); };
      let pr;
      try { pr = Promise.resolve(fetchRoads({ s: box.s, w: box.w, n: box.n, e: box.e, minor: box.minor })); } catch (err) { fail(); return; }
      pr.then((json) => {
        if (json && typeof json === 'object' && Array.isArray(json.elements)) { inflight = false; arrived.push({ json, box }); }
        else fail();
      }, fail);
    }

    function maybeRequest(fix, t, speed, m) {
      if (inflight || typeof fetchRoads !== 'function') return;
      if (t - lastReqStart < reqGap) return;
      const heading = fix.facing ? fix.heading : (m ? m.bearing : null);
      const half = speed < 15 ? 1200 : speed < 25 ? 2500 : 4000;
      const minor = speed < 15;
      let lat = null, lon = null;
      const ahead = (la, lo, b, d) => (b == null ? { lat: la, lon: lo } : offsetPoint(la, lo, b, d));
      if (!covered(fix.lat, fix.lon)) {
        const c = ahead(fix.lat, fix.lon, heading, half * 0.6); lat = c.lat; lon = c.lon;
      } else if (route && m && pathInfo.endReason === 'edge' && route.length - m.s < Math.max(1200, 60 * speed)) {
        // the prediction stops where the loaded data stops: fetch around and beyond its end
        const c = offsetPoint(pathInfo.endLat, pathInfo.endLon, pathInfo.endBearing, half * 0.5); lat = c.lat; lon = c.lon;
      } else {
        // is the ground the car is heading for loaded?
        const look = Math.max(800, 40 * speed);
        let p;
        if (route && m) { const q = route.pointAt(Math.min(route.length, m.s + look)); p = { lat: q.lat, lon: q.lon }; }
        else p = ahead(fix.lat, fix.lon, heading, look);
        if (!covered(p.lat, p.lon)) { const c = ahead(fix.lat, fix.lon, heading, half * 0.6); lat = c.lat; lon = c.lon; }
        else if (!route && lostCount >= 2 && minor && !coveredMinor(fix.lat, fix.lon)) {
          // loaded, yet the car is on no known road: it may be on a service road or track that was left out
          lat = fix.lat; lon = fix.lon;
        }
      }
      if (lat == null) return;
      // do not ask again for a place that was asked for moments ago
      for (const r of recent) if (t - r.t < 60000 && r.minor === minor && distM(r.lat, r.lon, lat, lon) < 200 && !lastReqFailed) return;
      startRequest(lat, lon, half, minor, t);
    }

    // ---------------------------------------------------------------- the update
    function snapshot(state, m, fix) {
      const w = route && m ? wayAt(m.s) : null;
      const res = {
        state, route, changed: route !== prevRoute,
        s: route && m ? m.s : 0,
        off: route && m ? m.off : null,
        bearing: route && m ? m.bearing : (fix && fix.heading != null ? fix.heading : 0),
        onRoad: !!(route && m && m.onRoute),
        roadName: w ? (w.name || w.ref || null) : null,
        limitKph: w ? w.limit : null,
        horizon: route && m ? Math.max(0, route.length - m.s) : 0
      };
      prevRoute = route;
      lastResult = res;
      return res;
    }

    /**
     * Fill in what a GPS fix may lack: phones often give no heading (and sometimes no speed),
     * so both are worked out from the previous fix when the car has clearly moved.
     */
    function normalise(raw, t) {
      const fix = { lat: raw.lat, lon: raw.lon, acc: raw.acc > 0 ? raw.acc : 0, t,
        speed: raw.speed > 0 && isFinite(raw.speed) ? raw.speed : null,
        heading: raw.heading != null && isFinite(raw.heading) ? raw.heading : null, facing: false };
      // bearing of the last few metres actually driven: trustworthy at any speed
      if (prevFix && t > prevFix.t) {
        const d = distM(prevFix.lat, prevFix.lon, fix.lat, fix.lon), dt = (t - prevFix.t) / 1000;
        if (fix.speed == null && raw.speed == null && dt < 8) fix.speed = d / dt;
        if (d > 6 && dt < 8) motion = { b: bearingDeg(prevFix.lat, prevFix.lon, fix.lat, fix.lon), t };
        if (d > 6 || dt >= 8) prevFix = { lat: fix.lat, lon: fix.lon, t };
      } else if (!prevFix) prevFix = { lat: fix.lat, lon: fix.lon, t };
      if (fix.speed == null) fix.speed = 0;
      const moved = motion && t - motion.t <= 5000;
      if (fix.speed > 3 && fix.heading != null) fix.facing = true;            // GPS heading is good at speed
      else if (moved) { fix.heading = motion.b; fix.facing = true; }           // crawling, or no heading from the phone
      return fix;
    }

    function step(raw) {
      const t = raw.t != null && isFinite(raw.t) ? raw.t : Date.now();
      lastT = t;
      const fix = normalise(raw, t);
      const speed = fix.speed;

      // data that arrived since the last update
      if (arrived.length) {
        const got = arrived; arrived = [];
        for (const a of got) {
          if (ingest(a.json, a.box)) { lastReqFailed = false; reqGap = T.reqGap; }
          else { lastReqFailed = true; counts.failures++; reqGap = Math.min(T.reqGapMax, reqGap * 2); }
        }
      }
      capStore(fix.lat, fix.lon);

      // follow the current prediction
      let m = null, left = false;
      if (route) {
        m = matcher.update(fix);
        const tol = Math.max(18, 1.5 * (fix.acc || 0));
        const wrongWay = fix.speed > 4 && fix.heading != null && Math.abs(angleDiff(m.bearing, fix.heading)) > 55;
        if (!m.onRoute || m.off > tol || wrongWay) offCount++; else offCount = 0;
        left = offCount >= 2;
      }

      // rebuild when needed
      let build = false;
      if (!route) build = ways.size > 0;
      else if (left) build = true;
      else if (t - lastBuildT >= T.rebuildGap) {
        // new data can add hazards and side roads to the stretch already predicted, and lets a prediction
        // that stopped at the edge of the loaded area go on; otherwise extend when little is left ahead
        if (dataVersion !== builtVersion) build = true;
        else if (route.length - m.s < Math.max(T.lowHorizon, T.lowHorizonSecs * speed)) build = pathInfo.endReason === 'length' || pathInfo.endReason === 'loop';
      }
      if (build) {
        const ok = rebuild(fix, t, speed);
        if (ok) m = matcher.update(fix);
        else if (left || !route) { route = null; matcher = null; pathInfo = null; m = null; lostCount++; }
      }

      maybeRequest(fix, t, speed, m);

      let state;
      if (route) state = 'ok';
      else if (!covered(fix.lat, fix.lon)) state = (lastReqFailed || (!inflight && !everLoaded && typeof fetchRoads !== 'function')) ? 'nodata' : 'loading';
      else state = roadsNearby(fix.lat, fix.lon, 300) ? 'searching' : 'nodata';
      return snapshot(state, m, fix);
    }

    function update(fix) {
      try {
        if (!fix || !isFinite(fix.lat) || !isFinite(fix.lon)) {
          return lastResult ? Object.assign({}, lastResult, { changed: false }) : snapshot('loading', null, null);
        }
        return step(fix);
      } catch (err) {
        // never let a data problem reach the caller: drop the prediction and start again on the next fix
        counts.errors = (counts.errors || 0) + 1;
        counts.lastError = String(err && err.stack || err);
        route = null; matcher = null; pathInfo = null;
        return snapshot(everLoaded ? 'searching' : 'loading', null, fix);
      }
    }

    // ---------------------------------------------------------------- spoken notes
    // A note is remembered by the engine's anchor (place and wording). Corners also remember where
    // they start and which way they turn, because a rebuilt prediction can move the tightest point
    // of a long even corner, or shift its grade by one, without it being a different corner.
    function anchorOf(note, r) {
      try {
        r = r || route;
        const a = E.noteAnchor(r, note);
        const p0 = r.pointAt(note.s);
        a.lat0 = p0.lat; a.lon0 = p0.lon;
        a.dir = note.kind === 'corner' && note.corner ? note.corner.dir : null;
        a.t = lastT;
        return a;
      } catch (err) { return null; }
    }
    function wasSpoken(note, r) {
      const a = anchorOf(note, r);
      if (!a) return false;
      for (const sp of spoken) {
        if (sp.sig === a.sig && distM(sp.lat, sp.lon, a.lat, a.lon) <= T.spokenDist) return true;
        if (a.dir && sp.dir === a.dir && distM(sp.lat0, sp.lon0, a.lat0, a.lon0) <= 25 && distM(sp.lat, sp.lon, a.lat, a.lon) <= 80) return true;
      }
      return false;
    }
    function markSpoken(note, r) {
      const a = anchorOf(note, r);
      if (!a) return;
      spoken.push(a);
      if (spoken.length > T.spokenMax) spoken.shift();
    }

    return {
      update, wasSpoken, markSpoken,
      /** Forget the position and the prediction. Loaded roads stay. */
      reset() {
        route = null; matcher = null; pathInfo = null; offCount = 0; lostCount = 0; lastWay = null; lastDir = 0;
        lastBuildT = -1e12; lastResult = null; prevFix = null; motion = null; spoken.length = 0;
      },
      /** New note options or geometry parameters: the prediction is rebuilt on the next update. */
      setOptions(o) {
        if (o && 'notes' in o) noteOptions = o.notes;
        if (o && 'speeds' in o) speedOptions = o.speeds;
        if (o && 'params' in o) params = o.params;
        route = null; matcher = null; pathInfo = null;
      },
      debug() {
        return {
          ways: ways.size, nodes: hazNodes.size, boxes: boxes.length, requests: counts.requests, failures: counts.failures,
          rebuilds: counts.rebuilds, dropped: counts.dropped, errors: counts.errors || 0, lastError: counts.lastError || null,
          inflight, reqGap, endReason: pathInfo ? pathInfo.endReason : null, lastT
        };
      }
    };
  }

  return { create, parseMaxspeed, mapSurface, parseOneway, TUNE };
});
