'use strict';
/* Network layer checks that need no network: the fallbacks. Run: node test/api.test.js */
global.self = global;
global.SNEngine = require('../src/engine.js');
global.SN_CONFIG = { overpassHedgeMs: 60, overpass: ['https://m1.test/api', 'https://m2.test/api', 'https://m3.test/api'] };
let calls = [];
const answers = {};
// answers[key]: a value (answered at once), an Error (fails at once), { wait: ms, value } or 'hang' (never answers)
global.fetch = (url, opt) => new Promise((resolve, reject) => {
  calls.push(String(url));
  const sig = opt && opt.signal;
  if (sig) sig.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
  const reply = (a) => resolve({ ok: !(a && a.status >= 400), status: (a && a.status) || 200, text: async () => JSON.stringify(a && a.status ? {} : a) });
  for (const k of Object.keys(answers)) if (String(url).includes(k)) {
    const a = answers[k];
    if (a instanceof Error) return reject(a);
    if (a === 'hang') return;
    if (a && a.wait != null) return void setTimeout(() => reply(a.value), a.wait);
    return reply(a);
  }
  reject(new TypeError('Failed to fetch'));
});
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
  // Overpass mirrors: a mirror that fails hands over at once
  const good = { elements: [{ type: 'node', id: 1, lat: 1, lon: 2, tags: { highway: 'speed_camera' } }] };
  for (const k of Object.keys(answers)) delete answers[k];
  calls = []; answers['m1.test'] = new TypeError('Failed to fetch'); answers['m2.test'] = { status: 504 }; answers['m3.test'] = good;
  let t0 = Date.now();
  let j = await Api.overpass('q');
  ok(j.elements.length === 1 && calls.length === 3 && Date.now() - t0 < 50, 'failing mirrors hand over at once: ' + calls.length + ' calls, ' + (Date.now() - t0) + ' ms');
  // the mirror that answered is asked first next time
  calls = [];
  j = await Api.overpass('q');
  ok(calls.length === 1 && calls[0].includes('m3.test'), 'the mirror that worked is asked first next time: ' + calls.join(' '));
  // a slow mirror gets company; the first answer wins and the other is dropped
  calls = []; answers['m3.test'] = 'hang'; answers['m1.test'] = { wait: 20, value: good }; t0 = Date.now();
  j = await Api.overpass('q');
  const dt = Date.now() - t0;
  ok(j.elements.length === 1 && calls.length === 2 && dt >= 60 && dt < 200, 'a silent mirror is joined by the next after the hedge delay: ' + calls.length + ' calls, ' + dt + ' ms');
  // all down
  calls = []; answers['m1.test'] = new TypeError('x'); answers['m2.test'] = new TypeError('x'); answers['m3.test'] = new TypeError('x');
  threw = false; try { await Api.overpass('q'); } catch (e) { threw = true; }
  ok(threw && calls.length === 3, 'fails when every mirror fails');
  // the caller can cancel
  answers['m1.test'] = 'hang'; answers['m2.test'] = 'hang'; answers['m3.test'] = 'hang';
  const ctl = new AbortController(); setTimeout(() => ctl.abort(), 30);
  threw = false; try { await Api.overpass('q', 5000, ctl.signal); } catch (e) { threw = e.name === 'AbortError'; }
  ok(threw, 'a cancelled request ends with AbortError');
  console.log(`${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
