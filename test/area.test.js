'use strict';
/* Open data about a place: reading it, matching it to a route, the rundown. Run: node test/area.test.js */
const E = require('../src/engine.js');
const A = require('../src/js/area.js');
const P = require('../src/js/profile.js');
const { Road } = require('./synth.js');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  FAIL: ' + m); } };

// --- reading the publishers' answers
const isd = A.addTickets(A.parseIsd([{ site_id: 'ED1017', approach: '50 Street', cross_street: 'at 23 Avenue', travel_direction: 'Northbound', posted_speed: '60 km/h', latitude: '53.454837', longitude: '-113.420109' },
  { site_id: 'ED9', approach: 'X <b>', cross_street: 'at Y', travel_direction: 'Sideways', latitude: '53.5', longitude: '-113.5' }, { site_id: 'bad', latitude: 'x' }]), [{ site_id: 'ED1017', red: '3113' }]);
ok(isd.length === 2 && isd[0].dir === 0 && isd[0].label === '50 Street at 23 Avenue' && isd[0].limit === 60 && isd[0].red === 3113 && isd[1].dir === null && isd[1].label === 'X at Y' && isd[1].red === 0, 'red light cameras: ' + JSON.stringify(isd[0]));
const hist = A.parseHistory([{ site_id: '7016', road_name: 'Anthony Henday Dr', enforced_speed_limit: '80', latitude: '53.4826', longitude: '-113.3627', hours: '1133.548858', tickets: '7070', first: '2020-04-30T00:00:00.000', last: '2024-04-30T00:00:00.000' }, { site_id: 'z', latitude: '53', longitude: '-113', hours: '0' }]);
ok(hist.length === 1 && hist[0].hours === 1134 && hist[0].tickets === 7070 && hist[0].first === '2020-04' && hist[0].last === '2024-04' && hist[0].limit === 80, 'photo radar history: ' + JSON.stringify(hist[0]));
const merged = A.parseHistory([{ site_id: 'S', road_name: 'A St', enforced_speed_limit: '50', latitude: '53.5', longitude: '-113.5', hours: '10', tickets: '5', first: '2021-01-31', last: '2022-01-31' },
  { site_id: 'S', road_name: 'A St', enforced_speed_limit: '60', latitude: '53.5001', longitude: '-113.5001', hours: '90', tickets: '40', first: '2019-06-30', last: '2021-12-31' }, { site_id: 'T', latitude: '53.6', longitude: '-113.6', hours: '200', tickets: '1' }]);
ok(merged.length === 2 && merged[0].id === 'T' && merged[1].hours === 100 && merged[1].tickets === 45 && merged[1].limit === 60 && merged[1].lat === 53.5001 && merged[1].first === '2019-06' && merged[1].last === '2022-01', 'one site listed twice is one place: ' + JSON.stringify(merged[1]));
const evJson = { features: [{ attributes: { ID: 5604, EventType: 'roadwork', EventSubType: 'bridgeConstruction', Description: 'Bridge construction on <b>Anthony Henday Dr</b>  Both Directions', RoadwayName: 'Anthony Henday Dr', LastUpdated: '2026-12-20', PlannedEndDate: '2027-08-01' }, geometry: { x: -113.5119, y: 53.435 } },
  { attributes: { ID: 7, EventType: 'closures', EventSubType: 'general', Description: 'Closed', RoadwayName: 'Hwy 14' }, geometry: { paths: [[[-113.3, 53.45], [-113.29, 53.45]]] } },
  { attributes: { ID: 8, EventType: 'accidentsAndIncidents', EventSubType: 'roadBreakup', Description: 'Rough' }, geometry: { x: -113.4, y: 53.5 } },
  { attributes: { ID: 9, EventType: 'accidentsAndIncidents', EventSubType: 'collision', Description: 'Crash' }, geometry: { x: -113.4, y: 53.5 } },
  { attributes: { ID: 10, EventType: 'generalInfo' }, geometry: { x: -113.4, y: 53.5 } }, { attributes: { ID: 11, EventType: 'roadwork' }, geometry: {} }] };
const evs = A.parseEvents(evJson);
ok(evs.map((e) => e.type).join() === 'roadwork,closed,pothole,incident,info' && evs[0].text === 'Bridge construction on Anthony Henday Dr Both Directions' && evs[0].pts[0][0] === 53.435 && evs[1].pts.length === 2 && evs[1].pts[1][1] === -113.29, 'road reports: ' + evs.map((e) => e.type).join());
const u = A.urls(null, { s: 53.4, w: -113.6, n: 53.6, e: -113.4 }, '2025-12-27');
ok(/7fnd-72gr\.json/.test(u.isd) && /qytp-zt97/.test(u.tickets) && /month_end_date>'2025-12-27'/.test(u.tickets) && /r53s-3xgt/.test(u.history) && !/ /.test(u.history) && /FeatureServer\/1\/query/.test(u.eventPoints) && /geometry=-113\.630%2C53\.370%2C-113\.370%2C53\.630/.test(u.eventLines), 'addresses');

// --- loading, with the week-long memory for the city lists
(async () => {
  const asked = [];
  const mem = {}, store = { get: (k, d) => (k in mem ? mem[k] : d), set: (k, v) => { mem[k] = v; } };
  const get = async (url) => { asked.push(url); if (/7fnd/.test(url)) return [{ site_id: 'A', approach: 'a', cross_street: 'b', travel_direction: 'Eastbound', latitude: '53.5', longitude: '-113.5' }]; if (/qytp/.test(url)) return [{ site_id: 'A', red: '12' }]; if (/r53s/.test(url)) return [{ site_id: '1', latitude: '53.5', longitude: '-113.5', hours: '10', tickets: '3' }]; return /FeatureServer\/1\//.test(url) ? evJson : { features: [] }; };
  const box = { s: 53.4, w: -113.6, n: 53.6, e: -113.4 };
  const a1 = await A.load(box, { store, get, now: 1e12 });
  ok(a1.region.edm && a1.region.ab && a1.isd.length === 1 && a1.isd[0].red === 12 && a1.history.length === 1 && a1.events.length === 5 && !a1.errors.length && asked.length === 5 && mem['sn.area.edm2'].isd.length === 1, 'first load asks all five');
  asked.length = 0;
  const a2 = await A.load(box, { store, get, now: 1e12 + 3 * 86400000 });
  ok(a2.isd.length === 1 && asked.length === 2 && asked.every((x) => /FeatureServer/.test(x)), 'within the week only the live road reports are asked again');
  asked.length = 0;
  const a3 = await A.load({ s: 42.5, w: 1.4, n: 42.6, e: 1.6 }, { store, get, now: 1e12 });
  ok(!a3.region.edm && !a3.region.ab && asked.length === 0 && !a3.isd.length, 'outside Alberta nothing is asked');
  const a4 = await A.load(box, { store, get: async () => { throw new Error('down'); }, now: 1e12 + 9 * 86400000 });
  ok(a4.isd.length === 1 && a4.errors.join() === 'edmonton-old,events', 'when the publisher is down the last list is used: ' + a4.errors.join());
  const a5 = await A.load(box, { get: async () => { throw new Error('down'); }, now: 1e12 });
  ok(!a5.isd.length && a5.errors.length === 2, 'and with nothing kept it says so');

  // --- along a route
  const road = new Road().straight(600).arc(40, 90, 'L', 5).straight(700).arc(25, 100, 'R', 4).straight(900);
  const coords = road.coords(), path = E.buildPath(coords);
  const at = (s, side) => { const p = E.pointAt(path, s); const b = (p.bearing + 90) * Math.PI / 180, k = 6371008.8 * Math.PI / 180; return { lat: p.lat + Math.cos(b) * side / k, lon: p.lon + Math.sin(b) * side / (k * Math.cos(p.lat * Math.PI / 180)), bearing: p.bearing }; };
  const c1 = at(300, 10), c2 = at(1000, 10), z1 = at(450, 20), z2 = at(1500, 30), far = at(900, 400), e1 = at(1800, 5), e2 = at(1900, 5);
  const area = { isd: [{ id: 'A', lat: c1.lat, lon: c1.lon, dir: Math.round(c1.bearing), label: 'Main at First', red: 9 }, { id: 'B', lat: c2.lat, lon: c2.lon, dir: (Math.round(c2.bearing) + 180) % 360, label: 'Other way', red: 1 }],
    history: [{ id: '1', lat: z1.lat, lon: z1.lon, limit: 50, hours: 300, tickets: 900, first: '2019-01', last: '2023-05', road: 'Main St' }, { id: '2', lat: z2.lat, lon: z2.lon, limit: 60, hours: 1200, tickets: 5000, first: '2019-01', last: '2025-06', road: '' }, { id: '3', lat: far.lat, lon: far.lon, limit: 60, hours: 9999, tickets: 1, first: '', last: '' }],
    events: [{ id: 1, type: 'roadwork', sub: 'paving', road: 'Hwy 2', text: 'Paving, right lane closed', until: '2027-01-01', pts: [[e1.lat, e1.lon], [e2.lat, e2.lon]] }, { id: 2, type: 'info', sub: '', road: '', text: 'x', pts: [[e1.lat, e1.lon]] }, { id: 3, type: 'closed', sub: '', road: 'Elsewhere', text: 'y', pts: [[far.lat, far.lon]] }] };
  const hz = A.toHazards(area);
  ok(hz.filter((h) => h.type === 'redlight').length === 2 && hz.filter((h) => h.type === 'roadwork').length === 2 && hz.filter((h) => h.type === 'closed').length === 1 && !hz.some((h) => h.type === 'info'), 'hazard points for the notes');
  const nums = P.numbers({}, { tempC: 12, wet: false, code: 1 });
  const edges = [{ s0: 0, s1: 500, surface: 'paved', limit: 80 }, { s0: 500, s1: 1400, surface: 'paved', limit: 50 }, { s0: 1400, s1: 1700, surface: 'paved', limit: 30 }, { s0: 1700, s1: path.length, surface: 'paved', limit: 50 }];
  const route = E.analyzeRoute({ coords, hazards: hz, edges }, { speeds: { aLat: nums.aLat, aLoose: nums.aLoose, capKph: 80 } });
  const day = 86400000, m = A.along(E, route, area, { sightings: [{ lat: c1.lat, lon: c1.lon, t: 3 * day, label: 'x' }, { lat: c1.lat, lon: c1.lon, t: 3 * day + 5, label: 'x' }, { lat: z2.lat, lon: z2.lon, t: 9 * day, label: 'x' }, { lat: far.lat, lon: far.lon, t: 20 * day, label: 'x' }] });
  ok(m.redlights.length === 1 && m.redlights[0].label === 'Main at First' && Math.abs(m.redlights[0].s - 300) < 15, 'only the camera facing the driver counts');
  ok(m.history.length === 2 && m.history[0].id === '2' && m.hours === 1500 && m.tickets === 5900, 'former enforcement zones on the way, busiest first');
  ok(m.events.length === 2 && m.events.map((e) => e.type).sort().join() === 'info,roadwork' && Math.abs(m.events.find((e) => e.type === 'roadwork').s - 1800) < 20, 'road reports on the way, at their first point: ' + JSON.stringify(m.events.map((e) => [e.type, Math.round(e.s)])));
  ok(m.drops.length === 2 && m.drops[0].from === 80 && m.drops[0].to === 50 && m.drops[1].to === 30 && m.zones30.length === 1 && Math.abs(m.zones30[0].s0 - 1400) < 30, 'limit drops and 30 zones: ' + JSON.stringify(m.drops.map((d) => [d.from, d.to])));
  ok(m.slowest.length >= 1 && m.slowest[0].v <= (m.slowest[1] ? m.slowest[1].v : 99) && m.seen === 2, 'slowest corner first; sightings counted by day: ' + m.seen);

  // --- the rundown
  const ctx = { n: nums, w: { tempC: 12, gustKph: 62 }, dist: (x) => (x / 1000).toFixed(1) + ' km', speed: (v) => Math.floor(v * 3.6 / 5) * 5 + ' km/h', limit: (k) => String(k), temp: (c) => Math.round(c) + '\u00b0C', region: { edm: true, ab: true }, state: 'ok', corners: route.corners.length, length: route.length };
  const b = A.brief(m, ctx), all = b.sections.map((s) => s.title + ': ' + s.lines.join(' ')).join('\n');
  ok(b.sections.map((s) => s.title).join() === 'Road today,The road,Cameras and enforcement,Road reports', 'four parts');
  { // the same road under a 20 limit: the limit, not the bends, now sets every planned speed
    const slow = E.analyzeRoute({ coords, hazards: hz, edges: [{ s0: 0, s1: path.length, surface: 'paved', limit: 20 }] }, { speeds: { aLat: nums.aLat, aLoose: nums.aLoose, capKph: 80 } });
    const m2 = A.along(E, slow, area, {}), heldN = slow.corners.filter((c) => c.limited && c.vFree > c.vCap * 1.05).length;
    const withRef = A.brief(m2, Object.assign({}, ctx, { theory: true })), road = withRef.sections[1].lines.join(' '), without = A.brief(m2, ctx).sections[1].lines.join(' ');
    ok(heldN >= 1 && m2.held.n === heldN && m2.held.top.free > m2.held.top.cap && m2.held.top.known && m.held.n === 0, 'corners held to the limit are counted: ' + heldN);
    ok(new RegExp(heldN + ' corners? (is|are) held to the limit, not the bend\\. For reference.*widest gap is \\d+ km/h where the limit is 20, \\d').test(road) && !/held to the limit/.test(without) && !/held to the limit/.test(all), 'the rundown gives the reference speed only when asked: ' + road);
    ok(!/held to the limit|widest gap/.test(withRef.say), 'and never reads it aloud'); }
  ok(/Dry road, 12°C/.test(all) && /Grip about 0\.85/.test(all) && /Wind gusts to 62/.test(all) && /Slowest corner: a grade \d (left|right) at \d+ km\/h/.test(all) && /Limit drops: 80 to 50 at 0\.5 km, 50 to 30 at 1\.4 km/.test(all) && /1 stretch at 30/.test(all) && /Playground zones/.test(all), 'road and limits:\n' + all);
  ok(/1 red light camera facing your direction: Main at First \(0\.3 km\)/.test(all) && /2 former photo radar zones on the way: 1,500 hours of enforcement and 5,900 tickets/.test(all) && /busiest is the 60 zone 1\.5 km in: 1,200 hours, last used 2025-06/.test(all) && /no longer run/.test(all) && /2 earlier days/.test(all) && /not published anywhere/.test(all), 'enforcement lines');
  ok(/Road works 1\.8 km in, Hwy 2: Paving, right lane closed/.test(all) && /red light camera/.test(b.say) && /road report/.test(b.say) && b.say.length < 400, 'reports and the spoken version: ' + b.say);
  const none = A.brief(A.along(E, E.analyzeRoute({ coords }, {}), null), Object.assign({}, ctx, { region: { edm: false, ab: false }, w: null, n: P.numbers({ road: 'ice' }, null) }));
  ok(none.sections.length === 3 && /No open enforcement data covers this area/.test(none.sections[2].lines.join(' ')) && /Calls come earlier/.test(none.sections[0].lines.join(' ')) && /Ice road/.test(none.sections[0].lines[0]), 'elsewhere it says what it does not know');
  ok(/Still checking/.test(A.brief(m, Object.assign({}, ctx, { state: 'loading' })).sections[2].lines.join(' ')), 'and when it is still loading');

  // --- for the map
  const f = A.features(area, [{ lat: 1, lon: 2 }, null]).features;
  ok(f.filter((x) => x.properties.k === 'hist').length === 3 && f.filter((x) => x.properties.k === 'hist').every((x) => x.properties.w > 0 && x.properties.w <= 1) && f.filter((x) => x.properties.k === 'isd').length === 2 && f.filter((x) => x.properties.k === 'ev').length === 2 && f.filter((x) => x.properties.k === 'own').length === 1, 'map points');
  const geom = [{ lat: 1, lon: 1 }, { lat: 1, lon: 1.001 }];
  const q = A.quality({ elements: [{ type: 'way', geometry: geom, tags: { smoothness: 'excellent', surface: 'asphalt' } }, { type: 'way', geometry: geom, tags: { smoothness: 'very_bad' } }, { type: 'way', geometry: geom, tags: { surface: 'gravel' } }, { type: 'way', geometry: geom, tags: { surface: 'sett' } },
    { type: 'way', geometry: geom, tags: { surface: 'asphalt' } }, { type: 'way', geometry: geom, tags: { highway: 'x' } }, { type: 'node', tags: { smoothness: 'good' } }] });
  ok(JSON.stringify(q.count) === '{"good":1,"mid":1,"bad":1,"loose":1,"plain":1}' && q.data.features.length === 5 && q.data.features[0].geometry.coordinates[1][0] === 1.001, 'road quality classes: ' + JSON.stringify(q.count));
  ok(/\[smoothness\]\(1\.0000,2\.0000,3\.0000,4\.0000\)/.test(A.qualityQuery({ s: 1, w: 2, n: 3, e: 4 })) && /out tags geom/.test(A.qualityQuery({ s: 1, w: 2, n: 3, e: 4 })), 'the question for the map service');
  console.log(`${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
