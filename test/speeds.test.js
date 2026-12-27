'use strict';
/* Car and driver profile, corner entry speeds and call timing. Run: node test/speeds.test.js */
const E = require('../src/engine.js');
const P = require('../src/js/profile.js');
const { Road } = require('./synth.js');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  FAIL: ' + m); } };
const near = (a, b, tol) => Math.abs(a - b) <= tol;
const mild = { tempC: 15, wet: false, code: 1 };

// --- profile: grip, share, vehicle
let n = P.numbers({}, mild);
ok(n.state === 'dry' && near(n.mu, 0.85, 1e-9) && near(n.share, 0.38, 1e-9) && near(n.aLat, 0.38 * 0.85 * 9.81, 1e-6) && near(n.brake, 2.5, 1e-9), 'defaults: all-season, dry, normal: ' + JSON.stringify([n.state, n.mu, n.share, +n.aLat.toFixed(2), n.brake]));
const withComfort = (c) => P.numbers({ driver: { comfort: c } }, mild).aLat;
ok(withComfort('relaxed') < withComfort('normal') && withComfort('normal') < withComfort('brisk'), 'comfort orders the plan');
const cold = { tempC: -8, wet: false, code: 3, snowDepthCm: 12, snow12Cm: 0 };
const onSnow = (kind) => P.numbers({ tyres: { kind } }, cold);
ok(onSnow('winter').state === 'snow' && onSnow('winter').aLat > onSnow('all_season').aLat && onSnow('all_weather').aLat > onSnow('all_season').aLat && onSnow('summer').aLat < onSnow('all_season').aLat, 'on packed snow winter tyres plan faster than all-seasons, summer tyres slower');
ok(P.numbers({ tyres: { kind: 'studded' }, road: 'ice' }, cold).mu > P.numbers({ tyres: { kind: 'winter' }, road: 'ice' }, cold).mu, 'studs grip ice better');
ok(near(onSnow('winter').share, 0.38 * 0.85, 1e-9) && near(P.numbers({ road: 'ice' }, cold).share, 0.38 * 0.75, 1e-9), 'more is kept in hand on snow and ice');
const wetDay = { tempC: 12, wet: true, code: 61 };
ok(P.numbers({ tyres: { tread: 'worn' } }, wetDay).aLat < P.numbers({ tyres: { tread: 'good' } }, wetDay).aLat && near(P.numbers({ tyres: { tread: 'low' } }, mild).mu, 0.85, 1e-9), 'worn tread costs grip in the wet, not in the dry');
ok(near(P.grip({ kind: 'summer' }, 'dry', -5), 0.9 * 0.75, 1e-9) && near(P.grip({ kind: 'summer' }, 'dry', 20), 0.9, 1e-9) && near(P.grip({ kind: 'winter' }, 'dry', 22), 0.75 * 0.92, 1e-9) && near(P.grip({ kind: 'all_season', old: true }, 'wet', 10), 0.65 * 0.97 * 0.93, 1e-9), 'temperature and age of the rubber');
ok(n.brake <= 0.45 * n.mu * 9.81 && near(P.numbers({ road: 'ice' }, cold).brake, 0.45 * 0.10 * 9.81, 1e-6), 'braking is planned within the grip: ' + P.numbers({ road: 'ice' }, cold).brake.toFixed(2));

// --- road state from the weather
const st = (w, pick) => P.surfaceState(w, pick).state;
ok(st({ tempC: -1, code: 66 }) === 'ice' && st({ tempC: -3, code: 3, rain12Mm: 2 }) === 'ice' && st({ tempC: -6, code: 3, snowDepthCm: 8 }) === 'snow' && st({ tempC: -2, code: 73 }) === 'snow' &&
  st({ tempC: 9, wet: true, code: 61 }) === 'wet' && st({ tempC: 9, code: 2, rain12Mm: 3 }) === 'wet' && st({ tempC: 18, code: 0 }) === 'dry' && st({ tempC: 18, code: 0 }, 'snow') === 'snow', 'road state rules');
ok(st(null) === 'wet' && P.surfaceState(null, 'auto', { lat: 53.5, month: 11 }).state === 'snow' && P.surfaceState(null, 'auto', { lat: 53.5, month: 6 }).state === 'wet' && P.surfaceState(null, 'auto', { lat: -45, month: 6 }).state === 'snow' && P.surfaceState(null, 'dry', { lat: 53.5, month: 0 }).state === 'dry' && /Set it by hand/.test(P.surfaceState(null).why), 'with no weather report the plan is for the worse case of the season, never for a dry road');
ok(/ice patches/.test(P.surfaceState({ tempC: -4, code: 0 }).why), 'a dry freezing day still warns of ice patches');

// --- vehicle
const sedan = { trackF: 160, trackR: 160, heightCm: 145.5 }, tall = { trackF: 160, trackR: 162, heightCm: 180 };
ok(near(P.ssf(sedan), 1.3746, 1e-3) && near(P.ssf(tall), 1.118, 1e-3) && P.ssf(null) === null, 'stability factor from track and height');
ok(P.vehicleFactor({ specs: sedan }) > P.vehicleFactor({ specs: tall }) && P.vehicleFactor({ specs: tall, lifted: true }) < P.vehicleFactor({ specs: tall }) && near(P.vehicleFactor({ body: 'suv' }), 0.93, 1e-9) && near(P.vehicleFactor({}), 1, 1e-9), 'tall and lifted vehicles plan slower');

// --- driver
const novice = P.numbers({ car: { year: 2008, km: 310000, condition: 'poor' }, driver: { years: 1, kmInCar: 300, comfort: 'relaxed' } }, mild);
const expert = P.numbers({ driver: { years: 15, trained: true, kmInCar: 40000, comfort: 'brisk' } }, mild);
ok(novice.share === 0.20 && near(expert.share, 0.49, 1e-9) && expert.share <= 0.50, 'share stays between 20% and 50% of the grip: ' + novice.share + ' ' + expert.share);
const moved = P.numbers({ car: { body: 'suv' }, driver: { kmInCar: 500 }, prev: { make: 'x', body: 'sports', tyres: 'summer_perf' } }, mild);
ok(moved.parts.some((t) => /previous car/.test(t)) && near(moved.share, 0.38 - 0.04 - 0.03, 1e-9), 'habits from a grippier previous car are discounted while the new car is new: ' + moved.parts.join(' | '));
ok(!P.numbers({ car: { body: 'suv' }, driver: { kmInCar: 20000 }, prev: { make: 'x', body: 'sports', tyres: 'summer_perf' } }, mild).parts.some((t) => /previous car/.test(t)), 'and not once the driver knows the new car');

// --- learning from the driver's own corners
const prof = P.fill({});
for (let i = 0; i < 11; i++) P.observe(prof, Math.sqrt(0.25 * 0.85 * 9.81 * 50), 50, 0.85, 1);
ok(P.habit(prof.obs) === null && near(P.numbers(prof, mild).share, 0.38, 1e-9), 'eleven corners are not enough to go by');
P.observe(prof, Math.sqrt(0.25 * 0.85 * 9.81 * 50), 50, 0.85, 1);
ok(P.habit(prof.obs).n === 12 && near(P.numbers(prof, mild).share, 0.28, 1e-3), 'a careful driver gets a lower plan (limited to 10 points down): ' + P.numbers(prof, mild).share.toFixed(3));
const keen = P.fill({});
for (let i = 0; i < 20; i++) P.observe(keen, Math.sqrt(0.6 * 0.85 * 9.81 * 50), 50, 0.85, 1);
ok(near(P.numbers(keen, mild).share, 0.44, 1e-9), 'a fast driver raises it by 6 points at most');
ok(near(P.numbers(Object.assign(keen, { learn: false }), mild).share, 0.38, 1e-9), 'learning can be switched off');
ok(!P.observe(prof, 2, 50, 0.85, 1) && !P.observe(prof, 20, 400, 0.85, 1) && !P.observe(prof, 10, 50, 0.3, 1), 'stops, sweeping bends and slippery days teach nothing');
for (let i = 0; i < 200; i++) P.observe(prof, 10, 50, 0.85, 1);
ok(prof.obs.length === 80, 'only the last 80 corners are kept');

// --- specifications
const specs = P.parseSpecs({ Results: [{ Specs: [{ Name: 'Make', Value: 'KIA' }, { Name: 'Model', Value: 'OPTIMA 4DR SEDAN EX <b>' }, { Name: 'OL', Value: '484' }, { Name: 'OH', Value: '145' }, { Name: 'TWF', Value: '160' }, { Name: 'TWR', Value: '160' }, { Name: 'CW', Value: '1458' }] }, { Specs: [{ Name: 'Model', Value: 'NO HEIGHT' }] }] });
ok(specs.length === 1 && specs[0].label === 'OPTIMA 4DR SEDAN EX b' && specs[0].heightCm === 145 && specs[0].kg === 1458 && near(P.ssf(specs[0]), 1.379, 1e-3), 'specifications parsed, markup removed: ' + JSON.stringify(specs[0]));

// --- corner entry speeds on a road
const road = new Road().straight(500).arc(50, 90, 'L', 6).straight(400).arc(20, 120, 'R', 4).straight(500).arc(300, 50, 'L', 20).straight(400);
const coords = road.coords();
const plain = E.analyzeRoute({ coords });
ok(plain.corners.length >= 2 && plain.corners.every((c) => c.vEntry === undefined), 'no profile, no speeds');
const r = E.analyzeRoute({ coords }, { speeds: { aLat: 3.2, aLoose: 1.8, capKph: 80 } });
const c50 = r.corners[0], c20 = r.corners[1], cBig = r.corners[r.corners.length - 1];
ok(near(c50.vEntry, Math.sqrt(3.2 * c50.rEff), 1e-9) && near(c50.vEntry * 3.6, 45.5, 5) && c20.vEntry < c50.vEntry && near(c20.vEntry * 3.6, 28.8, 5), 'speed follows the driven radius: ' + [c50, c20].map((c) => c.rEff.toFixed(0) + ' m -> ' + (c.vEntry * 3.6).toFixed(0) + ' km/h').join(', '));
ok(cBig.limited && near(cBig.vEntry, 80 / 3.6, 1e-9) && !cBig.limitKnown, 'a fast bend is held at the cap when no limit is known');
const path = E.buildPath(coords);
const withLimit = E.analyzeRoute({ coords, edges: [{ s0: 0, s1: 700, surface: 'paved', limit: 30 }, { s0: 700, s1: 1100, surface: 'gravel', limit: 60 }, { s0: 1100, s1: path.length, surface: 'paved', limit: 60 }] }, { speeds: { aLat: 3.2, aLoose: 1.8, capKph: 80 } });
ok(near(withLimit.corners[0].vEntry, 30 / 3.6, 1e-9) && withLimit.corners[0].limited && withLimit.corners[0].limitKnown, 'never above the posted limit');
ok(near(withLimit.corners[1].vEntry, Math.sqrt(1.8 * withLimit.corners[1].rEff), 1e-9), 'slower on gravel');
{ const h = withLimit.corners[0];
  ok(h.vFree > h.vEntry && near(h.vFree, Math.sqrt(3.2 * Math.max(4, h.rEff)), 1e-9) && near(h.vCap, 30 / 3.6, 1e-9), 'the bend\'s own speed is kept beside the limit-held one: ' + (h.vFree * 3.6).toFixed(0) + ' against 30');
  ok(r.corners.concat(withLimit.corners).every((c) => c.vFree >= c.vEntry - 1e-9 && (c.limited ? c.vFree >= c.vCap - 1e-9 : near(c.vFree, c.vEntry, 1e-9))), 'the reference speed is never below the planned one, and equals it where the bend sets the speed');
  ok(plain.corners.every((c) => c.vFree === undefined && c.vCap === undefined), 'no profile, no reference speed');
  // the voice and the call timing keep to the limit-held speed
  const mk = (rt) => E.createScheduler(rt, { lead: 1, brake: 2.5 });
  const n0 = withLimit.notes.find((n) => n.corner === h), nr = r.notes.find((n) => n.corner === r.corners[0]), v = 60 / 3.6;
  const held = n0 && mk(withLimit).leadFor(n0, v), open = nr && mk(r).leadFor(nr, v);
  ok(n0 && nr && near(r.corners[0].rEff, h.rEff, 1e-6) && held > open + 5 && near(held, v * 2.8 + (v * v - h.vEntry * h.vEntry) / 5, 1e-6),
    'calls are timed to the limit-held speed, not the reference one: ' + [held, open].map((x) => (x || 0).toFixed(0) + ' m').join(' with the limit, ') + ' without'); }

// --- call timing
const sched = E.createScheduler(r, { lead: 6.5, brake: 2.5 });
const note = r.notes.find((x) => x.kind === 'corner' && x.corner === c20);
const v20 = c20.vEntry;
ok(near(sched.leadFor(note, 10), 65, 0.01), 'at 36 km/h the plain warning time is enough: ' + sched.leadFor(note, 10).toFixed(0) + ' m');
ok(near(sched.leadFor(note, 30), 30 * 2.8 + (900 - v20 * v20) / 5, 0.01) && sched.leadFor(note, 30) > 195, 'at 108 km/h the call comes earlier, with room to brake: ' + sched.leadFor(note, 30).toFixed(0) + ' m against 195');
sched.setOptions({ brake: 0.6 });
ok(sched.leadFor(note, 14) > 91 + 40, 'and earlier still when the road allows little braking: ' + sched.leadFor(note, 14).toFixed(0) + ' m against 91');
ok(near(E.createScheduler(plain, {}).leadFor(plain.notes.find((x) => x.kind === 'corner'), 30), 195, 0.01), 'without speeds the timing is as before');

// --- hazards: direction, new kinds, words
const at = (s, side) => { const p = E.pointAt(path, s); const b = (p.bearing + 90) * Math.PI / 180, k = 6371008.8 * Math.PI / 180; return { lat: p.lat + Math.cos(b) * side / k, lon: p.lon + Math.sin(b) * side / (k * Math.cos(p.lat * Math.PI / 180)), bearing: p.bearing }; };
const a = at(300, 8), b2 = at(350, 8);
const hz = E.analyzeRoute({ coords, hazards: [{ type: 'redlight', lat: a.lat, lon: a.lon, dir: a.bearing, label: 'With the road' }, { type: 'redlight', lat: b2.lat, lon: b2.lon, dir: (b2.bearing + 180) % 360, label: 'Against it' }, Object.assign({ type: 'pothole' }, at(420, 0))] });
ok(hz.hazards.filter((h) => h.type === 'redlight').length === 1 && hz.hazards.find((h) => h.type === 'redlight').label === 'With the road' && hz.summary.redlights === 1 && hz.summary.rough === 1, 'a camera that watches the other direction is left out');
ok(hz.notes.some((x) => x.hz === 'redlight' && x.label === 'With the road') && hz.notes.some((x) => x.hz === 'pothole'), 'new hazards become notes');
ok(E.analyzeRoute({ coords, hazards: [Object.assign({ type: 'pothole' }, at(420, 0))] }, { notes: { misc: false } }).notes.every((x) => x.hz !== 'pothole'), 'and can be switched off');
const sameSpot = E.analyzeRoute({ coords, hazards: [{ type: 'redlight', lat: a.lat, lon: a.lon, dir: a.bearing, label: 'Official' }, Object.assign({ type: 'camera' }, at(310, 6)), Object.assign({ type: 'camera' }, at(900, 6))] });
ok(sameSpot.hazards.map((h) => h.type).join() === 'redlight,camera' && sameSpot.summary.cameras === 1 && sameSpot.summary.redlights === 1, 'a mapped camera at an official red light camera is not called twice: ' + sameSpot.hazards.map((h) => h.type + '@' + Math.round(h.s)).join());
const ov = E.hazardsFromOverpass({ elements: [{ type: 'node', id: 1, lat: 1, lon: 1, tags: { hazard: 'pothole' } }, { type: 'node', id: 2, lat: 1, lon: 1, tags: { hazard: 'animal_crossing' } }, { type: 'node', id: 3, lat: 1, lon: 1, tags: { hazard: 'frost_heave' } }, { type: 'node', id: 4, lat: 1, lon: 1, tags: { hazard: 'curve' } }] });
ok(ov.map((h) => h.type).join() === 'pothole,animals,pothole', 'hazards from the map: ' + ov.map((h) => h.type).join());
const said = E.render([{ t: 'c', dir: 'L', g: 3, mods: [] }, { t: 'v', v: 42 }, { t: 'h', k: 'redlight' }], {});
ok(said.clips.join() === 'c:L3,v:40,h:redlight' && /at 40/.test(said.text) && /Red light camera/.test(said.text), 'spoken: ' + said.text);
const V = require('../src/vocab.js').VOCAB;
ok(said.clips.every((k) => V[k]) && V['v:130'] === 'At one thirty.' && V['h:closed'], 'every new word has a clip text');
console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
