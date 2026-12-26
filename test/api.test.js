'use strict';
/* Network layer checks that need no network: the fallbacks. Run: node test/api.test.js */
global.self = global;
global.SNEngine = require('../src/engine.js');
let calls = [];
const answers = {};
global.fetch = async (url) => {
  calls.push(String(url));
  for (const k of Object.keys(answers)) if (String(url).includes(k)) { const a = answers[k]; if (a instanceof Error) throw a; return { ok: true, status: 200, text: async () => JSON.stringify(a) }; }
  throw new TypeError('Failed to fetch');
};
require('../src/js/api.js');
const Api = global.SNApi;
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  FAIL: ' + m); } };

(async () => {
  // place search: Photon answers
  answers['photon.komoot.io/api'] = { features: [{ geometry: { coordinates: [1.5332, 42.5556] }, properties: { name: 'Ordino', country: 'Andorra' } }] };
  let r = await Api.search('Ordino', null);
  ok(r.length === 1 && r[0].name === 'Ordino' && Math.abs(r[0].lat - 42.5556) < 1e-6, 'Photon result is used');
  ok(calls.length === 1, 'one request when Photon answers');
  // place search: Photon is down, the fallback index answers
  calls = []; answers['photon.komoot.io/api'] = new TypeError('Failed to fetch');
  answers['geocoding-api.open-meteo.com'] = { results: [{ name: 'Ordino', latitude: 42.55623, longitude: 1.53319, country: 'Andorra', admin1: 'Ordino' }, { name: 'Ordino', latitude: 57.6, longitude: 37.93, country: 'Russia', admin1: 'Yaroslavl Oblast' }] };
  r = await Api.search('Ordino', { lat: 42.5, lon: 1.5 });
  ok(r.length === 2 && r[0].lat === 42.55623 && r[0].lon === 1.53319 && r[0].where === 'Andorra' && r[1].where === 'Yaroslavl Oblast, Russia', 'fallback results are mapped: ' + JSON.stringify(r));
  ok(calls.length === 2 && calls[1].includes('name=Ordino'), 'fallback is asked after Photon fails');
  // both down: the error reaches the caller
  delete answers['geocoding-api.open-meteo.com'];
  let threw = false; try { await Api.search('Ordino', null); } catch (e) { threw = true; }
  ok(threw, 'search fails when both are down');
  // nothing found is not an error
  answers['photon.komoot.io/api'] = { features: [] };
  r = await Api.search('zzzz', null);
  ok(Array.isArray(r) && r.length === 0, 'no results is an empty list');
  console.log(`${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
