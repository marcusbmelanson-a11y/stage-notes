/* Stage Notes Lookout, the part on screen: the scan itself, alerts, police aircraft, the memory of past sightings and
 * the panel. Free software under the GNU General Public License, version 3 (see LICENSE); the rules are in lookout.js.
 *
 * The scan needs navigator.bluetooth.requestLEScan. On an iPhone that exists only in a Safari tab with the free
 * "beacio" (WebBLE) extension switched on: not in a Home Screen app, and not while Safari is behind another app.
 */
(function () {
  'use strict';
  const A = self.SNApp, L = self.SNLookout;
  if (!A || !L) return;
  const $ = A.$, esc = A.esc, store = A.store;
  let cfg = Object.assign({ voice: true, aircraft: true, airKm: 10, memKm: 2, fixed: true, glasses: false }, store.get('sn.lookout', {}));
  const save = () => store.set('sn.lookout', cfg);
  const reg = L.createRegistry();
  let scan = null, scanning = false, heard = 0, lastErr = '', timer = null, ticks = 0;
  let airList = null, aircraft = [], airNote = '', airFrom = '', airPos = null, airAt = 0, airBusy = false, airHost = '';
  const dead = {};   // feeds that would not answer this page, and when
  // The list is measured from one spot: when that spot is no longer the right one, it is asked for again.
  const moved = (m) => { const p = place(); return !!p && (!airPos || p.from !== airPos.from || (m && L.distM(p.lat, p.lon, airPos.lat, airPos.lon) > m)); };
  let log = store.get('sn.lookout.log', []);
  const told = new Map();   // what has been announced, and when
  // Where the phone is. A drive's own GPS comes first; while listening Lookout keeps its own watch; a position from
  // an earlier tap on "my location" may be old, so it is used for lists but never for alerts or for the memory.
  let own = null, geoWatch = null;
  const live = () => A.driveFix() || (own && Date.now() - own.t < 120000 ? own : null);
  const place = () => { const l = live(); if (l) return { lat: l.lat, lon: l.lon, from: '' };
    const k = A.lastLoc(); if (k) return { lat: k.lat, lon: k.lon, from: 'your last known position' };
    const c = A.center(); return c ? { lat: c.lat, lon: c.lon, from: c.route ? 'the start of the route' : 'the middle of the map' } : null; };
  function watchPlace(on) {
    if (!navigator.geolocation) return;
    if (geoWatch != null) { navigator.geolocation.clearWatch(geoWatch); geoWatch = null; }
    if (on) geoWatch = navigator.geolocation.watchPosition((p) => { const first = !own; own = { lat: p.coords.latitude, lon: p.coords.longitude, t: Date.now() }; if (first) airAt = 0; },
      () => {}, { enableHighAccuracy: true, maximumAge: 5000, timeout: 30000 });
  }
  const canScan = () => !!(navigator.bluetooth && navigator.bluetooth.requestLEScan);
  const fresh = (key, ms) => { const now = Date.now(), t = told.get(key) || 0; if (now - t < ms) return false; told.set(key, now); return true; };
  const away = (m, brg) => (m < 75 ? 'right here' : km(m) + ' ' + L.compass(brg));
  const km = (m) => (m < 950 ? Math.round(m / 50) * 50 + ' m' : (m / 1000).toFixed(m < 9500 ? 1 : 0) + ' km');

  // ------------------------------------------------------------------ alerts
  let alertTimer = null, speechReady = false;
  function unlockSpeech() { try { if (!speechReady && self.speechSynthesis) { const u = new SpeechSynthesisUtterance(' '); u.volume = 0; speechSynthesis.speak(u); speechReady = true; } } catch (e) { /* no speech here */ } }
  function say(text) { try { if (cfg.voice && self.speechSynthesis) { const u = new SpeechSynthesisUtterance(text); u.rate = 1.05; speechSynthesis.speak(u); } } catch (e) { /* ignore */ } }
  function alertUser(o) {   // o: {text, sub, voice, hot, kind, label}
    const el = $('lkAlert');
    el.innerHTML = esc(o.text) + (o.sub ? '<small>' + esc(o.sub) + '</small>' : '');
    el.className = o.hot ? 'hot' : ''; el.hidden = false;
    A.app.style.setProperty('--lk-h', (el.offsetHeight + 8) + 'px');   // the app's own messages move below it
    A.app.dataset.lk = 'alert';
    clearTimeout(alertTimer);
    alertTimer = setTimeout(() => { el.hidden = true; A.app.style.setProperty('--lk-h', '0px'); A.app.dataset.lk = scanning ? 'on' : 'off'; }, 9000);
    if (o.voice) say(o.voice);
    A.dbg('LOOKOUT ' + o.text + (o.sub ? ' | ' + o.sub : ''));
    const f = live();
    if (o.kind && f) { log.push({ t: Date.now(), lat: +f.lat.toFixed(5), lon: +f.lon.toFixed(5), k: o.kind, label: o.label || o.text }); if (log.length > 2000) log.splice(0, 400); store.set('sn.lookout.log', log); }
    render();
  }
  const span = (d) => { const r = d.rssi == null ? null : L.metresRange(d.rssi, d.tx); return !r ? '' : r[1] <= 1 ? ', within about a metre' : r[0] === r[1] ? ', roughly ' + r[0] + ' m' : ', roughly ' + r[0] + ' to ' + r[1] + ' m'; };
  const where = (d, now) => { const n = L.nearness(d.rssi), t = L.trend(d.samples, now); return n + (t === 'steady' ? '' : ', ' + t); };

  function consider(d, now) {
    const b = d.best;
    if (!b) return;
    if (b.cat === 'body' && b.score >= 60) { if (fresh('d:' + d.id, 300000)) alertUser({ text: b.label, sub: where(d, now) + '. ' + b.why, voice: 'Police gear, ' + where(d, now) + '.', hot: true, kind: 'gear', label: b.label }); }
    else if ((b.cat === 'alpr' || b.cat === 'sensor') && b.score >= 55 && cfg.fixed) { if (fresh('d:' + d.id, 1800000)) alertUser({ text: b.label, sub: where(d, now) + '. ' + b.why, voice: b.cat === 'alpr' ? 'Plate reader.' : 'Audio sensor.', kind: 'fixed', label: b.label }); }
    else if (b.cat === 'drone') { if (fresh('d:' + d.id, 300000)) alertUser({ text: b.label, sub: where(d, now), voice: 'Drone nearby.' }); }
    else if (b.cat === 'glasses' && cfg.glasses && b.score >= 50) { if (fresh('d:' + d.id, 600000)) alertUser({ text: b.label, sub: where(d, now) }); }
  }
  function onAdv(ev) {
    const now = Date.now(), d = reg.ingest(ev, now);
    heard++;
    if (d) consider(d, now);
  }
  function tick() {
    const now = Date.now();
    ticks++;
    for (const g of reg.vehicles(now)) {
      const key = 'v:' + g.members.map((m) => m.id).sort().join('+');
      if (!fresh(key, 300000)) continue;
      const strongest = g.members.slice().sort((p, q) => (q.rssi || -200) - (p.rssi || -200))[0];
      alertUser({ text: 'Possible police vehicle', sub: g.roles.join(' + ') + ' together, ' + where(strongest, now) + ' (' + g.confidence + '% sure)', voice: 'Possible patrol car, ' + where(strongest, now) + '.', hot: true, kind: 'vehicle', label: 'Possible police vehicle' });
    }
    if (ticks % 5 === 0) {
      reg.prune(now);
      const f = live();
      if (f && log.length) for (const s of L.hotSpots(log, f.lat, f.lon, 400)) {
        if (!fresh('m:' + s.lat.toFixed(3) + ':' + s.lon.toFixed(3), 3600000)) continue;
        if (Date.now() - s.last < 600000) continue;   // this is the sighting that was just written down
        alertUser({ text: 'Seen here before', sub: s.labels.join(', ') + ' on ' + s.times + ' different days, ' + away(s.dist, s.bearing), voice: 'Gear seen here before.' });
        break;
      }
    }
    if (ticks % 2 === 0 && panelBody()) render();
  }

  // ------------------------------------------------------------------ the scan
  async function start() {
    lastErr = '';
    unlockSpeech();
    if (!canScan()) { render(true); return; }
    try {
      navigator.bluetooth.addEventListener('advertisementreceived', onAdv);
      try { scan = await navigator.bluetooth.requestLEScan({ acceptAllAdvertisements: true, keepRepeatedDevices: true }); }
      catch (e1) { scan = await navigator.bluetooth.requestLEScan(); }
      scanning = true; A.app.dataset.lk = 'on'; watchPlace(true);
      clearInterval(timer); timer = setInterval(tick, 1000);
      A.dbg('LOOKOUT scan started');
    } catch (err) {
      lastErr = (err && err.message) || String(err); scanning = false;
      try { navigator.bluetooth.removeEventListener('advertisementreceived', onAdv); } catch (e) { /* ignore */ }
      A.dbg('LOOKOUT scan failed: ' + lastErr);
    }
    render(true);
  }
  function stop() {
    try { if (scan && scan.stop) scan.stop(); } catch (e) { /* ignore */ }
    try { navigator.bluetooth.removeEventListener('advertisementreceived', onAdv); } catch (e) { /* ignore */ }
    scan = null; scanning = false; clearInterval(timer); timer = null; A.app.dataset.lk = 'off'; watchPlace(false);
    render(true);
  }

  // ------------------------------------------------------------------ police aircraft
  async function pollAircraft() {
    if (airBusy) return;
    if ((self.SN_CONFIG || {}).aircraft === false) { airNote = 'The aircraft feeds are switched off here.'; airAt = Date.now(); return; }
    const p = place();
    if (!p) { airNote = 'Needs your position, or a route, to know where to look.'; return; }
    airFrom = p.from; airPos = p;
    airBusy = true; airAt = Date.now();
    try {
      if (!airList) airList = L.parseAircraft(await (await fetch(A.base + 'data/le-aircraft.tsv')).text());
      let feed = null;
      for (const url of L.feedUrls(p.lat, p.lon, cfg.airKm)) {
        const host = url.split('/')[2];
        if (dead[host] && Date.now() - dead[host] < 3600000) continue;   // it refused this page: leave it alone for an hour
        try {
          const r = await fetch(url);
          if (r.ok) { feed = await r.json(); airHost = host; break; }
          if (r.status === 429) { dead[host] = Date.now() - 3000000; airNote = 'The flight feed asked for a pause. Trying again in ten minutes.'; }
        } catch (e) { dead[host] = Date.now(); }
      }
      if (!feed) { if (!/pause/.test(airNote)) airNote = 'No flight feed can be read from this connection right now.'; aircraft = []; airHost = ''; }
      else {
        airNote = '';
        aircraft = L.policeAircraft(feed, airList, p.lat, p.lon).filter((x) => x.dist <= cfg.airKm * 1000 && !x.ground);
        if (live()) for (const x of aircraft) if (fresh('a:' + x.hex, 900000)) alertUser({ text: 'Police aircraft: ' + x.owner, sub: x.reg + ', ' + x.type + ', ' + km(x.dist) + ' ' + L.compass(x.bearing) + (x.altFt != null ? ', ' + Math.round(x.altFt / 100) * 100 + ' ft' : ''), voice: 'Police aircraft, ' + Math.max(1, Math.round(x.dist / 1000)) + ' kilometres, ' + L.compass(x.bearing) + '.', hot: true });
      }
    } catch (e) { airNote = 'The aircraft list could not be loaded.'; }
    airBusy = false;
    if (panelBody()) render();
  }

  // ------------------------------------------------------------------ the panel
  const panelBody = () => { const b = document.querySelector('#panel .panel-body[data-lk]'); return b && !$('panel').hidden ? b : null; };
  const sw = (key, label, small) => '<div class="field"><span>' + label + (small ? '<small>' + small + '</small>' : '') + '</span><button class="switch" role="switch" data-lksw="' + key + '" aria-checked="' + !!cfg[key] + '" aria-label="' + esc(label) + '"></button></div>';
  const seg = (key, opts) => '<span class="seg" data-lkseg="' + key + '">' + opts.map((o) => '<button data-v="' + o[0] + '" aria-pressed="' + (cfg[key] === o[0]) + '">' + o[1] + '</button>').join('') + '</span>';
  const b64 = (o) => btoa(unescape(encodeURIComponent(JSON.stringify(o)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const scheme = location.protocol === 'http:' ? 'http://' : 'https://';
  function safariLink() {   // the Safari page, with the current route in the address; a long route goes as its points only
    const rootPath = new URL(A.base || './', location.href).pathname, r = A.route();
    let hash = '';
    if (r) { try { hash = b64(r); if (hash.length > 24000) hash = b64({ v: 2, name: r.name, points: r.points }); hash = '#r=' + hash; } catch (e) { hash = ''; } }
    return location.host + rootPath + 'lookout/' + hash;
  }
  function html() {
    const now = Date.now();
    let h = '';
    if (A.standalone()) {
      h += '<p><b>Scanning runs in Safari.</b> An iPhone does not let a Home Screen app use Safari extensions, and it pauses Safari whenever another app is in front. So the scanner and the driving map share one Safari page: the same Stage Notes, opened in Safari.</p>' +
        '<div class="lk-row"><a class="btn primary" id="lkOpen" href="x-safari-' + scheme + esc(safariLink()) + '">Open in Safari</a><button class="btn line" id="lkCopy">Copy the link</button></div>' +
        '<p class="fine">Your current route goes along. If Safari does not open, copy the link and paste it into Safari. For a Home Screen icon that opens it: in Safari tap Share, Add to Home Screen, and switch off "Open as Web App".</p>';
    } else if (!canScan()) {
      h += '<p><b>One-time setup.</b> Safari needs the free "beacio" extension (also listed as WebBLE) to hear Bluetooth. Install it, then switch it on in Settings, Apps, Safari, Extensions and allow it for this site. Come back and reload.</p>' +
        '<div class="lk-row"><a class="btn primary" href="https://apps.apple.com/app/id6761301368" target="_blank" rel="noopener">Get the extension</a><button class="btn line" id="lkReload">Reload</button></div>';
    } else {
      h += '<div class="lk-row"><button class="btn ' + (scanning ? 'line' : 'primary') + '" id="lkToggle">' + (scanning ? 'Stop listening' : 'Start listening') + '</button></div>' +
        '<p class="fine">' + (scanning ? 'Listening. ' + reg.all(now).length + ' devices in range, ' + heard + ' broadcasts heard.' : 'Keep this Safari page open and the screen on while it listens.') + (lastErr ? ' <b>' + esc(lastErr) + '</b>' + (/not enabled|this origin/i.test(lastErr) ? ' In Safari, tap the extensions button in the address bar, open beacio and choose "Enable Web Bluetooth", then try again.' : '') : '') + '</p>';
    }
    const veh = reg.vehicles(now), flagged = reg.flagged(now);
    h += '<h3>Flagged now</h3>';
    if (!veh.length && !flagged.length) h += '<p class="fine">' + (scanning ? 'Nothing recognised in range.' : 'Not listening.') + '</p>';
    else {
      h += '<ul class="lk-list">';
      for (const g of veh) h += '<li><i class="lvl hot">' + g.confidence + '%</i><b>Possible police vehicle</b><span>' + esc(g.roles.join(' + ')) + ' together' + (g.correlated ? ', moving as one' : ', arrived together') + '</span></li>';
      for (const d of flagged) h += '<li><i class="lvl' + (d.best.cat === 'body' ? ' hot' : '') + '">' + d.best.score + '%</i><b>' + esc(d.best.label) + '</b><span>' + esc(where(d, now)) + span(d) + '. ' + esc(d.best.why) + '</span></li>';
      h += '</ul>';
    }
    h += '<h3>Police aircraft</h3>' + sw('aircraft', 'Watch for police aircraft', 'From open flight-tracking feeds, with your position rounded to about a kilometre.') +
      '<div class="field"><span>Range</span>' + seg('airKm', [[5, '5 km'], [10, '10 km'], [25, '25 km']]) + '</div>';
    if (cfg.aircraft) {
      if (aircraft.length) h += '<ul class="lk-list">' + aircraft.map((x) => '<li><b>' + esc(x.owner) + '</b><span>' + esc(x.reg + ', ' + x.type) + ', ' + km(x.dist) + ' ' + L.compass(x.bearing) + (x.altFt != null ? ', ' + Math.round(x.altFt / 100) * 100 + ' ft' : '') + '</span></li>').join('') + '</ul>';
      else h += '<p class="fine">' + esc(airNote || (airAt ? 'None within ' + cfg.airKm + ' km.' : 'Checking.')) + '</p>';
      if (airFrom && !airNote) h += '<p class="fine">Measured from ' + airFrom + '. Alerts wait for a live position: start a drive, or start listening.</p>';
    }
    const f = place(), spots = f ? L.hotSpots(log, f.lat, f.lon, cfg.memKm * 1000) : [];
    h += '<h3>Seen before near here</h3><div class="field"><span>Range</span>' + seg('memKm', [[0.5, '500 m'], [2, '2 km'], [5, '5 km']]) + '</div>';
    h += spots.length ? '<ul class="lk-list">' + spots.slice(0, 8).map((s) => '<li><b>' + esc(s.labels.join(', ')) + '</b><span>' + s.times + ' different days, ' + away(s.dist, s.bearing) + '</span></li>').join('') + '</ul>'
      : '<p class="fine">' + (log.length ? 'Nothing remembered in range.' : 'Empty so far. Places where gear is recognised on two different days are remembered on this phone only.') + '</p>';
    h += '<h3>Alerts</h3>' + sw('voice', 'Speak alerts') + sw('fixed', 'Plate readers and audio sensors') + sw('glasses', 'Camera glasses') +
      '<div class="lk-row"><button class="btn line" id="lkForget">Forget all sightings</button></div>';
    const all = reg.all(now);
    h += '<details><summary>Everything in range (' + all.length + ')</summary><p class="lk-raw">' + (all.length ? all.slice(0, 60).map((d) => esc((d.name || 'unnamed') + '  ' + (d.rssi != null ? Math.round(d.rssi) + ' dBm' : '') +
      (d.mfr.length ? '  maker ' + d.mfr.map((m) => '0x' + m.toString(16).toUpperCase().padStart(4, '0')).join(' ') : '') + (d.shorts.length ? '  services ' + d.shorts.map((m) => '0x' + m.toString(16).toUpperCase().padStart(4, '0')).join(' ') : ''))).join('\n') : 'Nothing heard yet.') + '</p></details>' +
      '<p class="fine">Lookout only listens. It recognises equipment by what it broadcasts, at tens of metres, and it can be wrong both ways: shops and couriers use some of the same gear, and much police equipment is silent. It cannot hear radar or laser. Signature rules ported from <a href="https://github.com/CIS-C0/RFSentinel" target="_blank" rel="noopener">RF Sentinel</a> (GPL-3.0).</p>';
    return h;
  }
  let openDetails = false, pressing = false, dirty = false, shown = '';
  document.addEventListener('pointerdown', (e) => { if (e.target.closest && e.target.closest('#panel')) pressing = true; }, true);
  ['pointerup', 'pointercancel'].forEach((n) => document.addEventListener(n, () => setTimeout(() => { pressing = false; if (dirty) render(); }, 350), true));
  function render(now) {   // now: the change comes from the tap itself, so repaint at once
    const body = panelBody();
    if (!body) return;
    if (pressing && !now) { dirty = true; return; }
    dirty = false;
    const h = html();
    if (h === shown && body.firstChild) return;
    const st = body.scrollTop, det = body.querySelector('details');
    if (det) openDetails = det.open;
    body.innerHTML = shown = h;
    const d2 = body.querySelector('details'); if (d2) d2.open = openDetails;
    body.scrollTop = st;
  }
  let watch = null, could = false;
  function open() {
    const body = A.openPanel('Lookout', '');
    body.dataset.lk = '1'; shown = '';
    // The extension can arrive a moment after the page: keep an eye on it while the panel is open.
    could = canScan(); clearInterval(watch);
    watch = setInterval(() => { if (!panelBody()) { clearInterval(watch); watch = null; } else if (canScan() !== could) { could = canScan(); render(); } }, 1000);
    body.addEventListener('click', (e) => {
      const t = e.target, s = t.closest('[data-lksw]'), g = t.closest('[data-lkseg] button');
      if (t.closest('#lkToggle')) { if (scanning) stop(); else start(); }
      else if (t.closest('#lkReload')) location.reload();
      else if (t.closest('#lkCopy')) { const link = scheme + safariLink(); (navigator.clipboard ? navigator.clipboard.writeText(link) : Promise.reject()).then(() => A.toast('Link copied. Paste it into Safari.'), () => A.toast(link, null, null, 9000)); }
      else if (t.closest('#lkForget')) { log = []; store.set('sn.lookout.log', log); render(true); A.toast('Sightings forgotten.'); }
      else if (s) { cfg[s.dataset.lksw] = !cfg[s.dataset.lksw]; save(); if (s.dataset.lksw === 'aircraft' && cfg.aircraft) { airAt = 0; pollAircraft(); } render(true); }
      else if (g) { cfg[g.parentNode.dataset.lkseg] = +g.dataset.v; save(); if (g.parentNode.dataset.lkseg === 'airKm') { airAt = 0; if (cfg.aircraft) pollAircraft(); } render(true); }
    });
    render(true);
    if (cfg.aircraft && (Date.now() - airAt > 60000 || (Date.now() - airAt > 8000 && moved(500)))) pollAircraft();
  }
  document.addEventListener('click', (e) => { if (e.target.closest('[data-lookout]')) open(); });
  // Police aircraft are watched whenever the app is on screen, listening or not: this part needs no extension.
  setInterval(() => {
    if (!cfg.aircraft || document.visibilityState !== 'visible') return;
    const busy = scanning || panelBody() || A.app.dataset.mode !== 'plan';
    const age = Date.now() - airAt;
    // OpenSky allows a few hundred requests a day without an account: once a minute is plenty for a helicopter.
    const every = /opensky/.test(airHost) || !airHost ? 60000 : 20000;
    if (age > (busy ? every : 180000) || (age > 8000 && moved(0))) pollAircraft();
  }, 4000);
  A.app.dataset.lk = 'off';
  self.SNLookoutUI = { open, start, stop, state: () => ({ scanning, heard, flagged: reg.flagged(Date.now()).length, vehicles: reg.vehicles(Date.now()).length, aircraft: aircraft.length, log: log.length }) };
  ['beacio:ready', 'beacio:extension:ready'].forEach((n) => self.addEventListener(n, () => render()));
  // On the Lookout page the panel opens by itself, once nothing else (the first-run notice) is in the way.
  if (self.SN_LOOKOUT) { const first = () => { if ($('panel').hidden) open(); else setTimeout(first, 700); }; setTimeout(first, 600); }
})();
