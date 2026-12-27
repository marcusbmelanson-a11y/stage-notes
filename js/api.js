/* Stage Notes network layer. Every service here is free and needs no key or account:
 *   routing            Valhalla, hosted by FOSSGIS (fallback: the OSRM demo server, without road attributes)
 *   hazards and roads  Overpass API (OpenStreetMap data)
 *   place search       Photon by komoot
 *   weather            Open-Meteo
 * They are shared public services: requests are debounced, cached and kept small.
 */
(function (root) {
  'use strict';
  const E = root.SNEngine;

  const CFG = Object.assign({
    valhalla: 'https://valhalla1.openstreetmap.de',
    osrm: 'https://router.project-osrm.org',
    overpass: [
      'https://overpass-api.de/api/interpreter',
      'https://overpass.private.coffee/api/interpreter',
      'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
      'https://overpass.kumi.systems/api/interpreter'
    ],
    overpassHedgeMs: 6000,   // a mirror that has not answered after this long gets company from the next one
    photon: 'https://photon.komoot.io',
    geocode: 'https://geocoding-api.open-meteo.com',
    meteo: 'https://api.open-meteo.com',
    tiles: 'https://tiles.openfreemap.org/planet',
    glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf'
  }, root.SN_CONFIG || {});

  function withTimeout(ms, signal) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(new DOMException('Timed out', 'TimeoutError')), ms);
    if (signal) {
      if (signal.aborted) ctl.abort(signal.reason);
      else signal.addEventListener('abort', () => ctl.abort(signal.reason), { once: true });
    }
    return { signal: ctl.signal, done: () => clearTimeout(timer) };
  }

  async function getJson(url, opt, ms, signal) {
    const t = withTimeout(ms || 15000, signal);
    try {
      const res = await fetch(url, Object.assign({ signal: t.signal }, opt || {}));
      const text = await res.text();
      let data = null;
      try { data = text ? JSON.parse(text) : null; } catch (e) { /* not JSON */ }
      if (!res.ok) {
        const err = new Error((data && (data.error || data.message)) || ('Request failed (' + res.status + ')'));
        err.status = res.status; err.data = data;
        throw err;
      }
      if (data == null) throw new Error('Empty response');
      return data;
    } finally { t.done(); }
  }

  // ---------------------------------------------------------------- routing
  /** points: [{lat, lon}], opt: {backRoads, heading, signal}. Returns engine input (see SNEngine.analyzeRoute). */
  async function route(points, opt) {
    opt = opt || {};
    const locations = points.map((p, i) => {
      const loc = { lat: +p.lat.toFixed(6), lon: +p.lon.toFixed(6), type: (i === 0 || i === points.length - 1) ? 'break' : 'break_through' };
      if (i === 0 && opt.heading != null) { loc.heading = Math.round(opt.heading); loc.heading_tolerance = 60; }
      return loc;
    });
    const body = { locations, costing: 'auto', units: 'kilometers', directions_options: { units: 'kilometers', language: 'en-US' } };
    if (opt.backRoads) body.costing_options = { auto: { use_highways: 0.05, use_tolls: 0.2 } };
    try {
      const json = await getJson(CFG.valhalla + '/route?json=' + encodeURIComponent(JSON.stringify(body)), null, 20000, opt.signal);
      const input = E.fromValhalla(json, null);
      input.raw = { route: json };
      return input;
    } catch (err) {
      if (err.name === 'AbortError') throw err;
      // Valhalla answers 400 with an error code when no road is near a point or no path exists: that is final.
      if (err.status === 400 && err.data && err.data.error_code) {
        const code = err.data.error_code;
        const e2 = new Error(code === 171 || code === 170 ? 'No road found near one of the points.' : code === 442 ? 'No drivable route between these points.' : (err.data.error || 'No route found.'));
        e2.final = true; throw e2;
      }
      // otherwise fall back to the OSRM demo server (geometry and turns only)
      const coords = points.map(p => p.lon.toFixed(6) + ',' + p.lat.toFixed(6)).join(';');
      const json = await getJson(CFG.osrm + '/route/v1/driving/' + coords + '?overview=full&geometries=polyline6&steps=true', null, 20000, opt.signal);
      if (json.code && json.code !== 'Ok') { const e3 = new Error('No drivable route between these points.'); e3.final = true; throw e3; }
      const input = E.fromOsrm(json);
      input.raw = { osrm: json };
      return input;
    }
  }

  /** Surface, speed limits, bridges and tunnels for a route shape. Resolves to an array of edges (maybe empty). */
  async function attributes(coords, signal, legEnds) {
    // A stop along the way adds a vertex in the middle of a road, which the exact matcher rejects:
    // leave those vertices out of the shape that is sent.
    let shape = coords;
    if (legEnds && legEnds.length > 1) { const drop = new Set(legEnds.slice(0, -1)); shape = coords.filter((c, i) => !drop.has(i)); }
    // The public server only matches shapes up to about 200 km: long routes go in pieces.
    const path = E.buildPath(shape);
    const PIECE = 110000;
    const cuts = [0];
    for (let i = 1, from = 0; i < path.n - 1; i++) if (path.s[i] - from >= PIECE && path.length - path.s[i] > 5000) { cuts.push(i); from = path.s[i]; }
    cuts.push(path.n - 1);
    const scale = path.length > 0 ? E.buildPath(coords).length / path.length : 1;
    const edges = [];
    for (let k = 0; k + 1 < cuts.length; k++) {
      const a = cuts[k], b = cuts[k + 1];
      const part = [];
      for (let i = a; i <= b; i++) part.push([path.lat[i], path.lon[i]]);
      const body = {
        encoded_polyline: E.encodePolyline(part, 6), shape_match: 'edge_walk', costing: 'auto',
        filters: { attributes: ['edge.names', 'edge.length', 'edge.begin_shape_index', 'edge.end_shape_index', 'edge.surface', 'edge.unpaved', 'edge.bridge', 'edge.tunnel', 'edge.roundabout', 'edge.speed_limit', 'edge.road_class', 'shape'], action: 'include' }
      };
      const post = (bd) => getJson(CFG.valhalla + '/trace_attributes', { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=UTF-8' }, body: JSON.stringify(bd) }, 30000, signal);
      let json;
      try { json = await post(body); }
      catch (err) {
        if (err.name === 'AbortError') throw err;
        body.shape_match = 'walk_or_snap';
        json = await post(body);
      }
      const fake = { trip: { legs: [{ shape: body.encoded_polyline, maneuvers: [], summary: {} }] } };
      const off = path.s[a];
      for (const e of E.fromValhalla(fake, json).edges) { e.s0 = (e.s0 + off) * scale; e.s1 = (e.s1 + off) * scale; edges.push(e); }
    }
    return { edges };
  }

  // ---------------------------------------------------------------- Overpass
  let overpassIdx = 0;
  /**
   * Asks the Overpass mirrors, starting with the one that answered last time. A mirror that fails hands over to
   * the next at once; one that is merely slow gets company after overpassHedgeMs. The first answer wins.
   */
  function overpass(query, ms, signal) {
    const n = CFG.overpass.length;
    const order = [];
    for (let k = 0; k < n; k++) order.push((overpassIdx + k) % n);
    const inner = new AbortController();
    if (signal) {
      if (signal.aborted) inner.abort(signal.reason);
      else signal.addEventListener('abort', () => inner.abort(signal.reason), { once: true });
    }
    return new Promise((resolve, reject) => {
      let started = 0, failed = 0, settled = false, lastErr = null, timer = null;
      const finish = (fn, v) => { if (settled) return; settled = true; clearTimeout(timer); fn(v); };
      const next = () => {
        if (settled || started >= n) return;
        const idx = order[started++];
        clearTimeout(timer);
        if (started < n) timer = setTimeout(next, CFG.overpassHedgeMs);
        getJson(CFG.overpass[idx], { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' }, body: 'data=' + encodeURIComponent(query) }, ms || 30000, inner.signal)
          .then((json) => { if (settled) return; overpassIdx = idx; finish(resolve, json); inner.abort(); },
            (err) => {
              if (settled) return;
              if (signal && signal.aborted) { finish(reject, err); return; }
              lastErr = err;
              if (++failed >= n) finish(reject, lastErr || new Error('Map data service unavailable'));
              else next();
            });
      };
      next();
    });
  }

  const HAZARD_FILTERS = ['[highway=speed_camera]', '[traffic_calming]', '[railway=level_crossing]', '[barrier=cattle_grid]', '[ford]', '[hazard]'];

  /** Speed bumps, cameras, rail crossings and the like near a route. Resolves to engine hazard points. */
  async function hazards(coords, signal) {
    // thin the line; coarser for long routes so the query stays small
    let tol = 15, pts = E.thin(coords, tol, 400);
    while (pts.length > 700 && tol < 200) { tol *= 2; pts = E.thin(coords, tol, 400 + tol * 4); }
    const radius = 45 + tol;
    const out = [];
    const CH = 350;
    for (let i = 0; i < pts.length; i += CH - 1) {
      const part = pts.slice(i, i + CH);
      if (part.length < 2 && i > 0) break;
      const line = part.map(p => p[0].toFixed(5) + ',' + p[1].toFixed(5)).join(',');
      const q = '[out:json][timeout:40];node(around:' + radius + ',' + line + ')->.n;(' + HAZARD_FILTERS.map(f => 'node.n' + f + ';').join('') + ');out body;';
      const json = await overpass(q, 45000, signal);
      for (const h of E.hazardsFromOverpass(json)) out.push(h);
      if (i + CH - 1 >= pts.length - 1) break;
    }
    const seen = new Set();
    return out.filter(h => (seen.has(h.id) ? false : (seen.add(h.id), true)));
  }

  /** Speed bumps and cameras inside a map view, for the map layers. */
  async function overlay(b, what, signal) {
    const box = '(' + [b.s, b.w, b.n, b.e].map(v => v.toFixed(4)).join(',') + ')';
    const parts = [];
    if (what.cameras) parts.push('node[highway=speed_camera]' + box + ';');
    if (what.bumps) parts.push('node[traffic_calming]' + box + ';');
    if (!parts.length) return [];
    const json = await overpass('[out:json][timeout:25];(' + parts.join('') + ');out body;', 30000, signal);
    return E.hazardsFromOverpass(json);
  }

  const ROAD_CLASSES = 'motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street|motorway_link|trunk_link|primary_link|secondary_link|tertiary_link';
  /** Roads and hazard points inside a box, for free roam. */
  async function roads(b, signal) {
    const box = '(' + [b.s, b.w, b.n, b.e].map(v => v.toFixed(5)).join(',') + ')';
    const cls = ROAD_CLASSES + (b.minor ? '|service|track' : '');
    const q = '[out:json][timeout:25];(way[highway~"^(' + cls + ')$"]' + box + ';' + HAZARD_FILTERS.map(f => 'node' + f + box + ';').join('') + ');out body geom;';
    return overpass(q, 30000, signal);
  }

  // ---------------------------------------------------------------- search and names
  function placeLabel(p) {
    const name = p.name || [p.housenumber, p.street].filter(Boolean).join(' ') || p.street || p.city || p.county || 'Unnamed place';
    const where = [p.street && p.name && p.street !== p.name ? p.street : null, p.city && p.city !== name ? p.city : (p.county && p.county !== name ? p.county : null), p.state, p.country]
      .filter((v, i, a) => v && a.indexOf(v) === i).slice(0, 3).join(', ');
    return { name, where };
  }

  async function search(text, near, signal) {
    let url = CFG.photon + '/api/?q=' + encodeURIComponent(text) + '&limit=6&lang=en';
    if (near) url += '&lat=' + near.lat.toFixed(4) + '&lon=' + near.lon.toFixed(4);
    try {
      const json = await getJson(url, null, 9000, signal);
      return (json.features || []).filter(f => f.geometry && f.geometry.coordinates).map(f => {
        const l = placeLabel(f.properties || {});
        return { lat: f.geometry.coordinates[1], lon: f.geometry.coordinates[0], name: l.name, where: l.where };
      });
    } catch (err) {
      if (err.name === 'AbortError' || !CFG.geocode) throw err;
      // Photon is not answering: fall back to the Open-Meteo place index (towns, villages and passes, no street addresses)
      const json = await getJson(CFG.geocode + '/v1/search?name=' + encodeURIComponent(text) + '&count=6&language=en&format=json', null, 9000, signal);
      return (json.results || []).filter(r => r.latitude != null && r.longitude != null).map(r => ({
        lat: r.latitude, lon: r.longitude, name: r.name, where: [r.admin1 !== r.name ? r.admin1 : null, r.country].filter(Boolean).join(', ')
      }));
    }
  }

  async function nameOf(lat, lon, signal) {
    try {
      const json = await getJson(CFG.photon + '/reverse?lat=' + lat.toFixed(5) + '&lon=' + lon.toFixed(5) + '&lang=en', null, 6000, signal);
      const p = json.features && json.features[0] && json.features[0].properties;
      if (!p) return null;
      return p.city || p.name || p.street || p.county || null;
    } catch (e) { return null; }
  }

  // ---------------------------------------------------------------- weather
  const WMO = { 0: 'Clear', 1: 'Mostly clear', 2: 'Partly cloudy', 3: 'Overcast', 45: 'Fog', 48: 'Freezing fog', 51: 'Light drizzle', 53: 'Drizzle', 55: 'Heavy drizzle',
    56: 'Freezing drizzle', 57: 'Freezing drizzle', 61: 'Light rain', 63: 'Rain', 65: 'Heavy rain', 66: 'Freezing rain', 67: 'Freezing rain', 71: 'Light snow', 73: 'Snow', 75: 'Heavy snow',
    77: 'Snow grains', 80: 'Showers', 81: 'Showers', 82: 'Heavy showers', 85: 'Snow showers', 86: 'Snow showers', 95: 'Thunderstorm', 96: 'Thunderstorm', 99: 'Thunderstorm' };

  const sum = (a) => (Array.isArray(a) ? a.reduce((x, y) => x + (+y || 0), 0) : 0);
  async function weather(lat, lon, signal) {
    const url = CFG.meteo + '/v1/forecast?latitude=' + lat.toFixed(3) + '&longitude=' + lon.toFixed(3) +
      '&current=temperature_2m,precipitation,weather_code,wind_speed_10m,wind_gusts_10m,snow_depth&hourly=rain,snowfall&past_hours=12&forecast_hours=1&wind_speed_unit=kmh&timezone=auto';
    const json = await getJson(url, null, 9000, signal);
    const c = json.current || {};
    if (c.temperature_2m == null) throw new Error('No weather');
    const code = c.weather_code;
    const wet = (c.precipitation || 0) > 0 || (code >= 51 && code <= 99);
    const snowy = (code >= 71 && code <= 77) || code === 85 || code === 86 || code === 56 || code === 57 || code === 66 || code === 67 || code === 48;
    return {
      tempC: c.temperature_2m, windKph: c.wind_speed_10m, gustKph: c.wind_gusts_10m, code, text: WMO[code] || '',
      // a plain flag, not a forecast: near or below freezing, or wintry precipitation
      slippery: snowy || c.temperature_2m <= 2, wet,
      // for the grip estimate: snow lying (cm), and what fell in the last twelve hours
      snowDepthCm: (c.snow_depth || 0) * 100, snow12Cm: sum(json.hourly && json.hourly.snowfall), rain12Mm: sum(json.hourly && json.hourly.rain)
    };
  }

  root.SNApi = { CFG, route, attributes, overpass, hazards, overlay, roads, search, nameOf, weather };
})(typeof self !== 'undefined' ? self : this);
