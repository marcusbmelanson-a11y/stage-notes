'use strict';
/* QA: look for real loop routes (finish = start, arriving in the direction of departure) on the mock Valhalla. */
const E = require('../../src/engine.js');
const BASE = 'http://127.0.0.1:8787';
async function route(points) {
  const locations = points.map((p, i) => ({ lat: p[0], lon: p[1], type: (i === 0 || i === points.length - 1) ? 'break' : 'break_through' }));
  const body = { locations, costing: 'auto', units: 'kilometers' };
  const r = await fetch(BASE + '/valhalla/route?json=' + encodeURIComponent(JSON.stringify(body)));
  const j = await r.json();
  if (!j.trip) return null;
  return E.analyzeRoute(E.fromValhalla(j, null), {});
}
(async () => {
  const cands = {
    'Andorra la Vella block': [[42.5063, 1.5218], [42.5078, 1.5262], [42.5092, 1.5300], [42.5063, 1.5218]],
    'Ordino - La Massana - Ordino': [[42.5556, 1.5332], [42.5450, 1.5150], [42.5556, 1.5332]],
    'Canillo loop': [[42.5665, 1.5980], [42.5720, 1.6100], [42.5665, 1.5980]],
    'Escaldes ring': [[42.5090, 1.5390], [42.5120, 1.5440], [42.5075, 1.5445], [42.5090, 1.5390]],
    'Sant Julia ring': [[42.4637, 1.4913], [42.4690, 1.4930], [42.4660, 1.4960], [42.4637, 1.4913]],
    'Encamp ring': [[42.5340, 1.5800], [42.5380, 1.5840], [42.5360, 1.5770], [42.5340, 1.5800]],
    'La Massana ring': [[42.5445, 1.5148], [42.5470, 1.5120], [42.5430, 1.5110], [42.5445, 1.5148]]
  };
  for (const name in cands) {
    const r = await route(cands[name]);
    if (!r) { console.log(name, ': no route'); continue; }
    const a = r.pointAt(0), a2 = r.pointAt(15), b = r.pointAt(r.length), b2 = r.pointAt(r.length - 15);
    const gap = E.haversine(a.lat, a.lon, b.lat, b.lon);
    const hd = Math.abs(E.angleDiffDeg(a2.bearing, b2.bearing));
    console.log(`${name}: ${(r.length / 1000).toFixed(2)} km, start-finish gap ${gap.toFixed(1)} m, departure bearing ${a2.bearing.toFixed(0)}, arrival bearing ${b2.bearing.toFixed(0)} (diff ${hd.toFixed(0)}), start ${a.lat.toFixed(6)},${a.lon.toFixed(6)}`);
  }
})();
