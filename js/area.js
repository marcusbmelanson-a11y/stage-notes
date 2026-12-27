/* Stage Notes: what is known about a place beyond the map.
 *
 * Official open data only, each read live from its publisher:
 *   City of Edmonton open data   red light cameras in use, tickets they issued, where photo radar worked 2019 to 2025
 *   511 Alberta (ArcGIS copy)    road works, closures and incidents on provincial highways, refreshed every 15 minutes
 * Nothing here says where police are now: nobody publishes that. It says where cameras are, where enforcement
 * was, and what the road authority reports.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SNArea = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const EDM = { s: 53.33, n: 53.72, w: -113.75, e: -113.25, name: 'Edmonton' };
  const AB = { s: 48.99, n: 60.0, w: -120.0, e: -110.0, name: 'Alberta' };
  const touches = (b, box) => !(box.e < b.w || box.w > b.e || box.n < b.s || box.s > b.n);
  const boxOf = (coords) => { const b = { s: 90, n: -90, w: 180, e: -180 }; for (const c of coords) { if (c[0] < b.s) b.s = c[0]; if (c[0] > b.n) b.n = c[0]; if (c[1] < b.w) b.w = c[1]; if (c[1] > b.e) b.e = c[1]; } return b; };
  const DIRS = { northbound: 0, eastbound: 90, southbound: 180, westbound: 270 };
  const num = (x) => { const n = parseFloat(x); return isFinite(n) ? n : null; };
  const clean = (x, max) => String(x == null ? '' : x).replace(/<[^>]*>/g, ' ').replace(/[<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, max || 300);
  const ym = (x) => String(x || '').slice(0, 7);

  // ------------------------------------------------------------------ reading the answers
  /** Red light cameras ("intersection safety devices"). Each watches one direction of travel on one approach. */
  function parseIsd(rows) {
    const out = [];
    for (const r of rows || []) {
      const lat = num(r.latitude), lon = num(r.longitude);
      if (lat == null || lon == null) continue;
      const d = DIRS[String(r.travel_direction || '').toLowerCase()];
      out.push({ id: clean(r.site_id, 20), lat, lon, dir: d == null ? null : d, label: clean([r.approach, r.cross_street].filter(Boolean).join(' '), 80), limit: num(r.posted_speed), red: 0 });
    }
    return out;
  }
  /** Red light tickets per camera over the period asked for: added to the cameras as "red". */
  function addTickets(isd, rows) {
    const m = new Map();
    for (const r of rows || []) m.set(clean(r.site_id, 20), num(r.red) || 0);
    for (const c of isd) c.red = m.get(c.id) || 0;
    return isd;
  }
  /** Where photo radar vans worked, with the hours they spent and the tickets they issued. */
  function parseHistory(rows) {
    // The publisher lists a site once for every limit and position it was recorded with: they are one place.
    const sites = new Map();
    for (const r of rows || []) {
      const lat = num(r.latitude), lon = num(r.longitude), hours = num(r.hours);
      if (lat == null || lon == null || !(hours > 0)) continue;
      const id = clean(r.site_id, 20), first = ym(r.first), last = ym(r.last), tickets = num(r.tickets) || 0;
      const z = sites.get(id);
      if (!z) sites.set(id, { id, lat, lon, limit: num(r.enforced_speed_limit), hours, tickets, first, last, road: clean(r.road_name, 60), top: hours });
      else {
        if (hours > z.top) { z.top = hours; z.lat = lat; z.lon = lon; z.limit = num(r.enforced_speed_limit); z.road = clean(r.road_name, 60) || z.road; }
        z.hours += hours; z.tickets += tickets;
        if (first && (!z.first || first < z.first)) z.first = first;
        if (last > z.last) z.last = last;
      }
    }
    return Array.from(sites.values()).map((z) => ({ id: z.id, lat: z.lat, lon: z.lon, limit: z.limit, hours: Math.round(z.hours), tickets: Math.round(z.tickets), first: z.first, last: z.last, road: z.road }))
      .filter((z) => z.hours > 0).sort((a, b) => b.hours - a.hours);
  }
  /** Road reports. Points come as {x, y}, lines as paths of [lon, lat]. */
  function parseEvents(json) {
    const out = [];
    for (const f of (json && json.features) || []) {
      const a = f.attributes || {}, g = f.geometry || {};
      const sub = clean(a.EventSubType, 40);
      const type = a.EventType === 'closures' ? 'closed' : a.EventType === 'roadwork' ? 'roadwork' : a.EventType === 'accidentsAndIncidents' ? (/rough|breakup|pothole/i.test(sub) ? 'pothole' : 'incident') : 'info';
      const pts = typeof g.x === 'number' ? [[g.y, g.x]] : (g.paths || []).reduce((acc, p) => acc.concat(p.map((q) => [q[1], q[0]])), []);
      if (!pts.length || !pts.every((p) => isFinite(p[0]) && isFinite(p[1]))) continue;
      out.push({ id: num(a.ID) || num(a.OBJECTID) || out.length, type, sub, road: clean(a.RoadwayName, 60), text: clean(a.Description, 260), updated: clean(a.LastUpdated, 12), until: clean(a.PlannedEndDate, 12), pts });
    }
    return out;
  }

  // ------------------------------------------------------------------ where to ask
  function urls(cfg, box, sinceIso) {
    const soc = (cfg && cfg.soc) || 'https://data.edmonton.ca/resource/', arc = (cfg && cfg.arc) || 'https://services.arcgis.com/wjcPoefzjpzCgffS/ArcGIS/rest/services/Alberta511/FeatureServer/';
    const q = (id, query) => soc + id + '.json?' + query.replace(/ /g, '%20');
    const env = box ? [box.w - 0.03, box.s - 0.03, box.e + 0.03, box.n + 0.03].map((v) => v.toFixed(3)).join('%2C') : '';
    const ev = (layer) => arc + layer + '/query?where=1%3D1&geometry=' + env + '&geometryType=esriGeometryEnvelope&inSR=4326&spatialRel=esriSpatialRelIntersects' +
      '&outFields=ID,EventType,EventSubType,Description,RoadwayName,LastUpdated,PlannedEndDate&outSR=4326&f=json';
    return {
      isd: q('7fnd-72gr', '$select=site_id,approach,cross_street,travel_direction,posted_speed,latitude,longitude&$limit=1000'),
      tickets: q('qytp-zt97', "$select=site_id,sum(total_red_light_tickets) as red&$where=month_end_date>'" + sinceIso + "'&$group=site_id&$limit=1000"),
      history: q('r53s-3xgt', '$select=site_id,road_name,enforced_speed_limit,latitude,longitude,sum(deployment_hours) as hours,sum(total_speeding_tickets) as tickets,min(month_end_date) as first,max(month_end_date) as last' +
        '&$group=site_id,road_name,enforced_speed_limit,latitude,longitude&$order=hours DESC&$limit=6000'),
      eventPoints: ev(1), eventLines: ev(2)
    };
  }
  async function getJson(url, ms) {
    const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null, t = setTimeout(() => ctl && ctl.abort(), ms || 14000);
    try { const r = await fetch(url, ctl ? { signal: ctl.signal } : undefined); if (!r.ok) throw new Error('HTTP ' + r.status); return await r.json(); } finally { clearTimeout(t); }
  }

  /** Which publishers cover a box. cfg.everywhere (tests) treats any place as covered. */
  const covers = (box, cfg) => ({ edm: !!(cfg && cfg.everywhere) || touches(EDM, box), ab: !!(cfg && cfg.everywhere) || touches(AB, box) });
  const WEEK = 7 * 86400000;
  /**
   * Everything known for a box {s, w, n, e}. opt: { store (get/set), cfg, get (url to JSON), now }.
   * Returns { isd, history, events, region: {edm, ab}, errors: [..], at }. Edmonton's lists are kept for a week.
   */
  async function load(box, opt) {
    const o = opt || {}, get = o.get || getJson, now = o.now || Date.now();
    const out = { isd: [], history: [], events: [], region: covers(box, o.cfg), errors: [], at: now };
    const jobs = [];
    if (out.region.edm) {
      const kept = o.store && o.store.get('sn.area.edm2', null);
      if (kept && now - kept.t < WEEK && kept.isd && kept.history) { out.isd = kept.isd; out.history = kept.history; }
      else {
        const since = new Date(now - 365 * 86400000).toISOString().slice(0, 10), u = urls(o.cfg, box, since);
        jobs.push(Promise.all([get(u.isd), get(u.tickets).catch(() => []), get(u.history)]).then((r) => {
          out.isd = addTickets(parseIsd(r[0]), r[1]); out.history = parseHistory(r[2]);
          if (o.store && out.isd.length) o.store.set('sn.area.edm2', { t: now, isd: out.isd, history: out.history });
        }).catch(() => { if (kept && kept.isd) { out.isd = kept.isd; out.history = kept.history || []; out.errors.push('edmonton-old'); } else out.errors.push('edmonton'); }));
      }
    }
    if (out.region.ab) {
      const u = urls(o.cfg, box, '');
      jobs.push(Promise.all([get(u.eventPoints), get(u.eventLines).catch(() => null)]).then((r) => { out.events = parseEvents(r[0]).concat(parseEvents(r[1])); }).catch(() => out.errors.push('events')));
    }
    await Promise.all(jobs);
    return out;
  }

  // ------------------------------------------------------------------ for the notes
  /** Hazard points for the engine: red light cameras with the direction they watch, and road reports. */
  function toHazards(area) {
    const out = [];
    if (!area) return out;
    for (const c of area.isd) out.push({ type: 'redlight', lat: c.lat, lon: c.lon, dir: c.dir, label: c.label, id: 'isd' + c.id });
    for (const ev of area.events) {
      if (ev.type === 'info') continue;
      const step = Math.max(1, Math.ceil(ev.pts.length / 120)), label = ev.road || ev.sub;
      for (let i = 0; i < ev.pts.length; i += step) out.push({ type: ev.type, lat: ev.pts[i][0], lon: ev.pts[i][1], label, id: 'ev' + ev.id + '.' + i });
    }
    return out;
  }

  /**
   * What lies along a route. E: the engine. opt: { sightings: [{lat, lon, t, label}] } (the scanner's own record).
   * Returns { redlights, cameras, history, hours, tickets, events, drops, zones30, slowest, seen }
   */
  function along(E, route, area, opt) {
    const path = route.path, index = route.index || E.buildIndex(path);
    const first = (lat, lon, tol) => { let best = null; for (const h of E.findOnPath(path, index, lat, lon, tol)) if (!best || h.s < best.s) best = h; return best; };
    const out = { redlights: [], cameras: 0, history: [], hours: 0, tickets: 0, events: [], drops: [], zones30: [], slowest: [], seen: 0 };
    for (const h of route.hazards) { if (h.type === 'redlight') out.redlights.push({ s: h.s, label: h.label || 'Red light camera' }); else if (h.type === 'camera') out.cameras++; }
    for (const z of (area && area.history) || []) {
      const hit = first(z.lat, z.lon, 45);
      if (hit) { out.history.push(Object.assign({ s: hit.s }, z)); out.hours += z.hours; out.tickets += z.tickets; }
    }
    out.history.sort((a, b) => b.hours - a.hours);
    for (const ev of (area && area.events) || []) {
      let s = null;
      const step = Math.max(1, Math.ceil(ev.pts.length / 120));
      for (let i = 0; i < ev.pts.length; i += step) { const hit = first(ev.pts[i][0], ev.pts[i][1], 60); if (hit && (s == null || hit.s < s)) s = hit.s; }
      if (s != null) out.events.push({ s, type: ev.type, sub: ev.sub, road: ev.road, text: ev.text, until: ev.until });
    }
    out.events.sort((a, b) => a.s - b.s);
    const runs = route.limitRuns || [];
    for (let i = 0; i < runs.length; i++) {
      const b = runs[i], a = runs[i - 1];
      if (a && a.kph && b.kph && a.kph - b.kph >= 20) out.drops.push({ s: b.s0, from: a.kph, to: b.kph });
      if (b.kph && b.kph <= 30) { const last = out.zones30[out.zones30.length - 1]; if (last && b.s0 - last.s1 < 30) last.s1 = b.s1; else out.zones30.push({ s0: b.s0, s1: b.s1 }); }
    }
    out.slowest = route.corners.filter((c) => c.vEntry != null && !c.limited).sort((a, b) => a.vEntry - b.vEntry).slice(0, 3).map((c) => ({ s: c.s0, v: c.vEntry, dir: c.dir, grade: c.grade, hairpin: !!c.hairpin }));
    // corners where the limit, not the bend, sets the planned speed: how many, and the widest gap between the two
    const held = route.corners.filter((c) => c.limited && c.vFree != null && c.vCap != null && c.vFree > c.vCap * 1.05);
    const top = held.reduce((a, b) => (!a || b.vFree - b.vCap > a.vFree - a.vCap ? b : a), null);
    out.held = { n: held.length, top: top ? { s: top.s0, free: top.vFree, cap: top.vCap, known: !!top.limitKnown } : null };
    const days = new Set();
    for (const g of (opt && opt.sightings) || []) if (g && isFinite(g.lat) && first(g.lat, g.lon, 150)) days.add(Math.floor(g.t / 86400000));
    out.seen = days.size;
    return out;
  }

  // ------------------------------------------------------------------ the rundown before a drive
  const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many || one + 's');
  /**
   * The rundown. m: along()'s answer. c: { n (profile numbers), w (weather), dist(m), speed(mps), limit(kph), temp(c),
   * region, state: 'ok' | 'loading' | 'failed' | 'off', corners, length }.
   * Returns { sections: [{title, lines}], say }
   */
  function brief(m, c) {
    const sec = [], say = [], n = c.n, w = c.w;
    // the road today
    const l1 = [n.stateName.charAt(0).toUpperCase() + n.stateName.slice(1) + ' road' + (w && w.tempC != null ? ', ' + c.temp(w.tempC) : '') + ' (' + n.why + ').',
      'Grip about ' + n.mu.toFixed(2) + ': corners are planned at ' + n.g.toFixed(2) + ' g and calls allow for braking at ' + n.brake.toFixed(1) + ' m/s\u00b2.'];
    if (n.state === 'snow' || n.state === 'ice') l1.push('Calls come earlier than on a dry road, because slowing down takes longer.');
    if (w && w.gustKph >= 50) l1.push('Wind gusts to ' + c.limit(w.gustKph) + '.');
    sec.push({ title: 'Road today', lines: l1 });
    say.push(n.stateName.charAt(0).toUpperCase() + n.stateName.slice(1) + ' road' + (w && w.tempC != null ? ', ' + c.temp(w.tempC).replace('-', 'minus ') : '') + '.' + (n.state === 'snow' || n.state === 'ice' ? ' Grip is low.' : ''));
    // the road itself
    const l2 = [plural(c.corners, 'corner') + ' over ' + c.dist(c.length) + '.'];
    if (m.slowest.length) { const s = m.slowest[0]; l2.push('Slowest corner: ' + (s.hairpin ? 'a hairpin ' : 'a grade ' + s.grade + ' ') + (s.dir === 'L' ? 'left' : 'right') + ' at ' + c.speed(s.v) + ', ' + c.dist(s.s) + ' in.'); say.push('Slowest corner ' + c.speed(s.v) + ', ' + c.dist(s.s) + ' in.'); }
    if (c.theory && m.held && m.held.n) { const t = m.held.top; l2.push(plural(m.held.n, 'corner') + (m.held.n === 1 ? ' is' : ' are') + ' held to the limit, not the bend. For reference, the bend alone would allow more at your margin: the widest gap is ' + c.speed(t.free) + (t.known ? ' where the limit is ' + c.limit(Math.round(t.cap * 3.6)) : ' where no limit is mapped and ' + c.limit(Math.round(t.cap * 3.6)) + ' is assumed') + ', ' + c.dist(t.s) + ' in.'); }
    if (m.drops.length) { l2.push('Limit drops: ' + m.drops.slice(0, 3).map((d) => c.limit(d.from) + ' to ' + c.limit(d.to) + ' at ' + c.dist(d.s)).join(', ') + (m.drops.length > 3 ? ' and ' + (m.drops.length - 3) + ' more' : '') + '.'); say.push('Limit drops to ' + c.limit(m.drops[0].to) + ' at ' + c.dist(m.drops[0].s) + '.'); }
    if (m.zones30.length) { l2.push(plural(m.zones30.length, 'stretch', 'stretches') + ' at ' + c.limit(30) + ', the first ' + c.dist(m.zones30[0].s0) + ' in.' + (c.region && c.region.edm ? ' Playground zones in Edmonton are 30 from 7:30 to 21:00, every day.' : '')); say.push(plural(m.zones30.length, 'thirty zone') + '.'); }
    sec.push({ title: 'The road', lines: l2 });
    // cameras and enforcement
    const l3 = [];
    if (m.redlights.length) { l3.push(plural(m.redlights.length, 'red light camera') + ' facing your direction: ' + m.redlights.slice(0, 4).map((r) => r.label + ' (' + c.dist(r.s) + ')').join(', ') + (m.redlights.length > 4 ? ' and ' + (m.redlights.length - 4) + ' more' : '') + '.'); say.push(plural(m.redlights.length, 'red light camera') + ' facing your way.'); }
    else if (c.region && c.region.edm && c.state === 'ok') l3.push('No red light camera faces your direction on this route.');
    if (m.cameras) { l3.push(plural(m.cameras, 'speed camera') + ' on the map along the route.'); say.push(plural(m.cameras, 'speed camera') + '.'); }
    if (m.history.length) {
      const z = m.history[0];
      l3.push(plural(m.history.length, 'former photo radar zone') + ' on the way: ' + m.hours.toLocaleString('en-CA') + ' hours of enforcement and ' + m.tickets.toLocaleString('en-CA') + ' tickets between 2019 and 2025. The busiest is the ' + (z.limit ? c.limit(z.limit) + ' zone ' : 'zone ') + c.dist(z.s) + ' in' + (z.road ? ' (' + z.road + ')' : '') + ': ' + z.hours.toLocaleString('en-CA') + ' hours, last used ' + z.last + '.');
      l3.push('Photo radar vans no longer run in Edmonton. These are the stretches the city judged worth watching.');
      say.push(plural(m.history.length, 'former photo radar zone') + '.');
    }
    if (m.seen) { l3.push('Your scanner has recognised equipment near this route on ' + plural(m.seen, 'earlier day') + '.'); say.push('Equipment seen near this route before.'); }
    if (c.state === 'loading') l3.push('Still checking the open data for this area.');
    else if (c.state === 'failed') l3.push('The open data for this area could not be read just now.');
    else if (!(c.region && c.region.edm)) l3.push('No open enforcement data covers this area: only cameras drawn on OpenStreetMap are known.');
    l3.push('Where police stop traffic is not published anywhere. A radar detector and other drivers\u2019 reports are the only live sources for that.');
    sec.push({ title: 'Cameras and enforcement', lines: l3 });
    // road reports
    if (c.region && c.region.ab) {
      const l4 = m.events.length ? m.events.slice(0, 4).map((e) => (e.type === 'closed' ? 'Closure' : e.type === 'roadwork' ? 'Road works' : e.type === 'pothole' ? 'Rough road' : e.type === 'info' ? 'Notice' : 'Incident') + ' ' + c.dist(e.s) + ' in' + (e.road ? ', ' + e.road : '') + ': ' + e.text)
        : [c.state === 'loading' ? 'Checking 511 Alberta.' : 'Nothing reported on this route by 511 Alberta (provincial highways only).'];
      if (m.events.length) say.push(m.events.some((e) => e.type === 'closed') ? 'A closure is reported on the route.' : plural(m.events.length, 'road report') + ' on the route.');
      sec.push({ title: 'Road reports', lines: l4 });
    }
    return { sections: sec, say: say.join(' ') };
  }

  // ------------------------------------------------------------------ for the map
  /** Points for the map: former photo radar zones weighted by hours, red light cameras, road reports, own sightings. */
  function features(area, sightings) {
    const f = [], pt = (lat, lon, p) => f.push({ type: 'Feature', properties: p, geometry: { type: 'Point', coordinates: [lon, lat] } });
    if (area) {
      for (const z of area.history) pt(z.lat, z.lon, { k: 'hist', w: Math.min(1, Math.log10(z.hours + 1) / 3.1), hours: z.hours });
      for (const c of area.isd) pt(c.lat, c.lon, { k: 'isd', label: 'R' });
      for (const ev of area.events) if (ev.type !== 'info') pt(ev.pts[Math.floor(ev.pts.length / 2)][0], ev.pts[Math.floor(ev.pts.length / 2)][1], { k: 'ev', label: ev.type === 'closed' ? 'X' : ev.type === 'roadwork' ? 'W' : '!' });
    }
    for (const g of sightings || []) if (g && isFinite(g.lat) && isFinite(g.lon)) pt(g.lat, g.lon, { k: 'own', label: 'S' });
    return { type: 'FeatureCollection', features: f };
  }

  /** Roads with a recorded surface or smoothness, as coloured lines. json: Overpass ways with geometry. */
  function quality(json) {
    const GOOD = /^(excellent|good)$/, MID = /^(intermediate)$/, BAD = /^(bad|very_bad|horrible|very_horrible|impassable)$/;
    const LOOSE = /^(unpaved|gravel|fine_gravel|compacted|dirt|ground|earth|mud|sand|grass|pebblestone)$/, HARD = /^(sett|cobblestone|unhewn_cobblestone|paving_stones|concrete:plates|concrete:lanes|metal|wood)$/;
    const f = [], count = { good: 0, mid: 0, bad: 0, loose: 0, plain: 0 };
    for (const el of (json && json.elements) || []) {
      if (el.type !== 'way' || !el.geometry || el.geometry.length < 2 || !el.tags) continue;
      const sm = String(el.tags.smoothness || ''), su = String(el.tags.surface || '');
      const q = GOOD.test(sm) ? 'good' : MID.test(sm) ? 'mid' : BAD.test(sm) ? 'bad' : LOOSE.test(su) ? 'loose' : HARD.test(su) ? 'mid' : su ? 'plain' : null;
      if (!q) continue;
      count[q]++;
      f.push({ type: 'Feature', properties: { q }, geometry: { type: 'LineString', coordinates: el.geometry.map((p) => [p.lon, p.lat]) } });
    }
    return { data: { type: 'FeatureCollection', features: f }, count };
  }
  /** The Overpass question for quality(): roads in a box that carry a surface or a smoothness. */
  function qualityQuery(b) {
    const box = '(' + [b.s, b.w, b.n, b.e].map((v) => v.toFixed(4)).join(',') + ')';
    const cls = '^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|motorway_link|trunk_link|primary_link|secondary_link|tertiary_link)$';
    return '[out:json][timeout:25];(way[highway~"' + cls + '"][smoothness]' + box + ';way[highway~"' + cls + '"][surface]' + box + ';);out tags geom;';
  }

  return { EDM, AB, touches, covers, boxOf, parseIsd, addTickets, parseHistory, parseEvents, urls, load, toHazards, along, brief, features, quality, qualityQuery };
});
