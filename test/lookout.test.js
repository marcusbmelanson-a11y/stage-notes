'use strict';
/* Lookout engine checks. Run: node test/lookout.test.js */
const fs = require('fs'), path = require('path');
const L = require('../src/js/lookout.js');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  FAIL: ' + m); } };
const adv = (id, o) => Object.assign({ device: { id }, rssi: -70, uuids: [], manufacturerData: new Map(), serviceData: new Map() }, o);
const u16 = (n) => '0000' + n.toString(16).padStart(4, '0') + '-0000-1000-8000-00805f9b34fb';
const cls = (o) => L.classify(L.normalize(adv('x', o), 0));
const bytes = (s) => new Uint8Array(Array.from(s).map((c) => c.charCodeAt(0)));

// --- signatures
let h = cls({ manufacturerData: new Map([[0x034D, new Uint8Array([1, 2, 3, 4])]]) });
ok(h.length === 1 && h[0].cat === 'body' && h[0].score === 60 && h[0].role === 'body camera', 'TASER company ID is Axon gear: ' + JSON.stringify(h));
h = cls({ manufacturerData: new Map([[0x034D, new Uint8Array(8)]]), uuids: [u16(0x0AF0)] });
ok(h.length === 0, 'a watch that borrows the TASER ID and shows its own service is ignored');
h = cls({ manufacturerData: new Map([[0x034D, new Uint8Array(8)]]), name: 'ID207' });
ok(h.length === 0, 'a watch that borrows the TASER ID is ignored by name');
h = cls({ serviceData: new Map([[u16(0xFE6B), bytes('xxBWCDEVICExx')]]) });
ok(h[0].label === 'Axon body camera' && h[0].score === 90, 'the BWCDEVICE tag marks a body camera');
h = cls({ manufacturerData: { 0x04EC: [1, 2] } });
ok(h[0].cat === 'safety' && h[0].role === 'two-way radio', 'Motorola Solutions ID is a radio (plain object input accepted)');
h = cls({ uuids: [u16(0xFE79)], name: 'XXRBJ214500123' });
ok(h[0].score === 65 && h[0].role === 'mobile printer', 'Zebra ZQ5 with its service: ' + JSON.stringify(h[0]));
h = cls({ uuids: [u16(0xFE79)], name: 'Warehouse 3' });
ok(h[0].score === 30, 'a renamed Zebra is a plain printer');
h = cls({ name: 'Penguin-12345', manufacturerData: new Map([[0x09C8, new Uint8Array(4)]]) });
ok(h[0].cat === 'alpr' && h[0].score === 80, 'Flock Penguin with its module ID');
h = cls({ name: 'FS Ext Battery' });
ok(h[0].cat === 'alpr' && h[0].score === 80, 'Flock battery by name');
h = cls({ uuids: [u16(0x3200), u16(0x3100)] });
ok(h[0].cat === 'sensor' && h[0].score === 80, 'Raven sensor by its services');
const rid = new Uint8Array(27); rid[0] = 0x0D; rid[2] = 0x02; rid[3] = 0x12; bytes('1581F5FKD229N00A').forEach((b, i) => { rid[4 + i] = b; });
h = cls({ serviceData: new Map([[u16(0xFFFA), rid]]) });
ok(h[0].cat === 'drone' && /1581F5FKD229N00A/.test(h[0].label), 'Remote ID drone with its serial: ' + h[0].label);
h = cls({ manufacturerData: new Map([[0x04BC, new Uint8Array(2)]]) });
ok(h[0].role === 'impairment-screening device', 'Dräger is a screening device');
h = cls({ name: 'Marcus iPhone', manufacturerData: new Map([[0x004C, new Uint8Array([0x10, 5, 1])]]), uuids: [u16(0x180F)] });
ok(h.length === 0, 'an ordinary phone raises nothing');
h = cls({ manufacturerData: new Map([[0x0D53, new Uint8Array(3)]]) });
ok(h[0].cat === 'glasses', 'Ray-Ban Meta glasses');

// --- patrol vehicle grouping
const series = (t0, n, f) => Array.from({ length: n }, (_, i) => [t0 + i * 1000, Math.round(f(i))]);
const now = 100000, pass1 = (i) => -90 + 30 * Math.exp(-((i - 10) ** 2) / 30);          // a signal that swells and fades as it passes
const mem = (id, role, samples, first) => ({ id, role, samples, first: first == null ? samples[0][0] : first, last: now });
let g = L.groups([mem('a', 'body camera', series(80000, 20, pass1)), mem('b', 'two-way radio', series(80000, 20, (i) => pass1(i) - 6))], now);
ok(g.length === 1 && g[0].correlated && g[0].confidence === 58 && g[0].roles.length === 2, 'camera and radio that rise and fall together are one vehicle: ' + JSON.stringify(g.map((x) => [x.roles, x.confidence])));
g = L.groups([mem('a', 'two-way radio', series(80000, 20, pass1)), mem('b', 'mobile printer', series(80000, 20, pass1))], now);
ok(g.length === 0, 'a radio and a printer alone are not a vehicle');
g = L.groups([mem('a', 'body camera', series(80000, 20, pass1)), mem('b', 'two-way radio', series(80000, 20, () => -70))], now);
ok(g.length === 0, 'one moving and one still are not together');
g = L.groups([mem('a', 'body camera', [[95000, -70]]), mem('b', 'mobile printer', [[99000, -75]])], now);
ok(g.length === 1 && !g[0].correlated && g[0].confidence === 48, 'heard once each within half a minute: grouped on arrival');
g = L.groups([mem('a', 'body camera', [[40000, -70]], 40000), mem('b', 'mobile printer', [[99000, -75]])], now);
ok(g.length === 0, 'arrivals a minute apart are not grouped');
g = L.groups([mem('a', 'body camera', series(80000, 20, pass1)), mem('b', 'body camera', series(80000, 20, pass1))], now);
ok(g.length === 0, 'two of the same kind are not a vehicle');
ok(L.isVehicle(['two-way radio', 'vehicle cellular router']) && !L.isVehicle(['mobile printer', 'vehicle interface module']), 'role rules');

// --- registry, trend
const reg = L.createRegistry();
for (let i = 0; i < 8; i++) reg.ingest(adv('cam', { rssi: -90 + i * 4, manufacturerData: new Map([[0x034D, new Uint8Array(4)]]) }), 1000 + i * 1000);
const d = reg.flagged(9000)[0];
ok(d && d.best.cat === 'body' && L.trend(d.samples, 9000) === 'closing', 'a strengthening signal is closing');
ok(L.nearness(-55) === 'very close' && L.nearness(-95) === 'far', 'nearness words');

// --- aircraft
const tsv = fs.readFileSync(path.join(__dirname, '../src/data/le-aircraft.tsv'), 'utf8');
const list = L.parseAircraft(tsv);
let checked = 0, wrong = 0;
for (const line of tsv.split('\n')) { const f = line.split('\t'); if (/^c0/i.test(f[0]) && /^C-[FGI][A-Z]{3}$/.test(f[1])) { checked++; if (L.hexOfCanadianReg(f[1]) !== f[0].toLowerCase()) wrong++; } }
ok(checked >= 40 && wrong === 0, 'the Canadian mark-to-address rule matches the registry extract: ' + checked + ' checked, ' + wrong + ' wrong');
ok(list.get('c00c2b') && list.get('c00c2b').reg === 'C-FEPU' && list.get('c050d1').reg === 'C-GEPS', 'Edmonton Police helicopters are added');
ok(list.size > 1400, 'aircraft list loaded: ' + list.size);
const feed = { ac: [{ hex: 'c050d1', lat: 53.60, lon: -113.50, alt_baro: 3200, gs: 80 }, { hex: 'abcdef', lat: 53.5, lon: -113.5 }] };
const pa = L.policeAircraft(feed, list, 53.5461, -113.4938);
ok(pa.length === 1 && Math.abs(pa[0].dist - 6010) < 150 && L.compass(pa[0].bearing) === 'north', 'police aircraft picked out and measured: ' + JSON.stringify(pa.map((p) => [p.reg, Math.round(p.dist), Math.round(p.bearing)])));
const urls = L.feedUrls(53.54612, -113.49381, 10);
ok(urls.length === 3 && urls[0] === 'https://opensky-network.org/api/states/all?lamin=53.44&lomin=-113.67&lamax=53.65&lomax=-113.32' && urls[1] === 'https://api.adsb.lol/v2/point/53.55/-113.49/7', 'feed addresses round the position and cover the whole range: ' + urls[0]);
const sky = { time: 1, states: [['c050d1', 'CGEPS   ', 'Canada', 1, 1, -113.50, 53.60, 975.36, false, 41.2, 90, 0, null, 990.6, '1200', false, 0], ['c00c2b', 'CFEPU', 'Canada', 1, 1, -113.5, 53.55, null, true, 0, 0, 0, null, null, null, false, 0], null] };
const ps = L.policeAircraft(sky, list, 53.5461, -113.4938);
ok(ps.length === 2 && ps.find((x) => x.reg === 'C-GEPS').altFt > 3190 && ps.find((x) => x.reg === 'C-GEPS').altFt < 3210 && Math.round(ps.find((x) => x.reg === 'C-GEPS').speedKt) === 80 && ps.find((x) => x.reg === 'C-FEPU').ground, 'OpenSky rows read in feet and knots, one on the ground: ' + JSON.stringify(ps.map((x) => [x.reg, Math.round(x.altFt || 0), x.ground])));
ok(L.policeAircraft({ aircraft: feed.ac }, list, 53.5461, -113.4938).length === 1, 'the other feed format is read too');
const mr = L.metresRange(-80, null);
ok(mr[0] === 5 && mr[1] === 10 && L.metresRange(-55, null)[1] === 1 && L.metresRange(-120, null)[1] === 300 && L.metresRange(null) === null, 'distance is a span, not a point: ' + JSON.stringify(mr));

// --- memory
const day = 86400000, log = [{ t: 1 * day, lat: 53.5, lon: -113.5, k: 'gear', label: 'A' }, { t: 3 * day, lat: 53.5003, lon: -113.5002, k: 'gear', label: 'A' }, { t: 3 * day + 5, lat: 53.6, lon: -113.5, k: 'gear', label: 'B' }, { t: 3 * day + 9, lat: 53.6, lon: -113.5, k: 'gear', label: 'B' }];
const hs = L.hotSpots(log, 53.501, -113.5, 2000);
ok(hs.length === 1 && hs[0].times === 2 && hs[0].dist < 200, 'a place seen on two days is remembered, a place seen twice in one day is not: ' + JSON.stringify(hs.map((x) => [x.times, Math.round(x.dist)])));
console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
