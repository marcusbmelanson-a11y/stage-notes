/* Stage Notes app: planning screen, drive screen, settings. Plain DOM, no framework. */
(function () {
  'use strict';
  const E = self.SNEngine, Api = self.SNApi, Voice = self.SNVoice, MS = self.SNMapStyle;
  const $ = (id) => document.getElementById(id);
  const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const icon = (name) => '<svg><use href="#i-' + name + '"/></svg>';

  const store = {
    get(key, def) { try { const v = localStorage.getItem(key); return v == null ? def : JSON.parse(v); } catch (e) { return def; } },
    set(key, val) { try { localStorage.setItem(key, JSON.stringify(val)); return true; } catch (e) { return false; } },
    del(key) { try { localStorage.removeItem(key); } catch (e) { /* ignore */ } }
  };

  // ------------------------------------------------------------------ settings
  const DEFAULTS = {
    style: 'numbers', unit: 'metric', voice: 'a', systemVoice: null, rate: 1.1, volume: 1, mix: true,
    brief: true, briefSay: true, lead: 6.5, detail: 'all', turns: true, bumps: true, cameras: true, surface: true, tunnels: true, bridges: false, other: true, limits: false,
    theme: 'auto', tilt: true, backRoads: false, seenNotice: false, soundChecked: false
  };
  const settings = Object.assign({}, DEFAULTS, store.get('sn.settings', {}));
  const saveSettings = () => store.set('sn.settings', settings);
  const noteOptions = () => ({
    detail: settings.detail, turns: settings.turns, bumps: settings.bumps, cameras: settings.cameras, surface: settings.surface,
    tunnels: settings.tunnels, bridges: settings.bridges, rail: settings.other, grid: settings.other, ford: settings.other, misc: settings.other, limits: settings.limits, caution: true
  });
  // ------------------------------------------------------------------ car and driver
  const P = self.SNProfile;
  const profile = P.fill(store.get('sn.profile', null));
  const saveProfile = () => store.set('sn.profile', profile);
  /** Where and when the plan is for: the season decides what to assume when no weather report can be had. */
  const planAt = () => { const c = S.input && S.input.coords && S.input.coords.length ? S.input.coords[Math.floor(S.input.coords.length / 2)] : null, f = !c && (D.fix || S.myLoc); return { lat: c ? c[0] : f ? f.lat : null, month: new Date().getMonth() }; };
  const speedNumbers = () => P.numbers(profile, S.weather, planAt());
  const speedOpts = () => { const n = speedNumbers(); return { aLat: n.aLat, aLoose: n.aLoose, capKph: 80 }; };
  const analysisOpts = () => ({ notes: noteOptions(), speeds: speedOpts() });
  /** A speed as the screen and the voice give it: rounded down, in the driver's unit. */
  function speedDown(mps) {
    const x = mps * (imperial() ? 2.23694 : 3.6) + 1e-6;
    return Math.max(imperial() ? 5 : 10, x >= 80 ? Math.floor(x / 10) * 10 : Math.floor(x / 5) * 5);
  }
  const entryOut = (c) => (c && c.vEntry != null ? speedDown(c.vEntry) : null);
  /** What the bend alone would allow at the same margin, where the limit is the lower of the two. A reference for the
   *  screen: the voice, the call timing and the learning all keep to vEntry, which never passes the limit. */
  const freeOut = (c) => { if (!profile.theory || !c || c.vFree == null || !c.limited) return null; const f = speedDown(c.vFree); return f > entryOut(c) ? f : null; };
  /** The corner's entry speed as a spoken token: when asked for, or when the car is faster than it. */
  function speedToken(n, v) {
    if (profile.speak === 'off' || !n.corner || n.corner.vEntry == null) return null;
    if (profile.speak !== 'always' && !(v > n.corner.vEntry * 1.08 + 1)) return null;
    return { t: 'v', v: entryOut(n.corner) };
  }
  const schedOpts = () => ({ lead: settings.lead, brake: speedNumbers().brake, speedToken });
  const noteKey = (n) => n.kind + ':' + (n.hz || n.nav || (n.corner ? n.corner.dir + n.corner.grade : '')) + ':' + Math.round(n.s / 20);
  const renderOpt = () => ({ style: settings.style, unit: settings.unit === 'imperial' ? 'yd' : 'm' });
  function applyVoiceSettings() {
    Voice.setOptions({ engine: settings.voice, systemVoice: settings.systemVoice, rate: settings.rate, volume: settings.volume, mix: settings.mix, style: settings.style, unit: settings.unit === 'imperial' ? 'yd' : 'm' });
  }

  // ------------------------------------------------------------------ formatting
  const imperial = () => settings.unit === 'imperial';
  function fmtDist(m) {
    if (imperial()) { const yd = m * 1.09361; return yd < 950 ? Math.round(yd / 10) * 10 + ' yd' : (m / 1609.344).toFixed(m < 16093 ? 1 : 0) + ' mi'; }
    return m < 950 ? Math.round(m / 10) * 10 + ' m' : (m / 1000).toFixed(m < 100000 ? 1 : 0) + ' km';
  }
  function fmtBig(m) { return imperial() ? [(m / 1609.344).toFixed(1), 'mi'] : [(m / 1000).toFixed(1), 'km']; }
  function fmtMark(m) { return imperial() ? (m / 1609.344).toFixed(2) : (m / 1000).toFixed(2); }
  function fmtTime(sec) { const min = Math.round(sec / 60); return min < 60 ? min + ' min' : Math.floor(min / 60) + ' h ' + (min % 60) + ' min'; }
  const speedOut = (mps) => Math.round(mps * (imperial() ? 2.23694 : 3.6));
  const limitOut = (kph) => (imperial() ? Math.round(kph / 1.609344 / 5) * 5 : Math.round(kph));
  const tempOut = (c) => (imperial() ? Math.round(c * 9 / 5 + 32) + '°F' : Math.round(c) + '°C');
  const windOut = (kph) => (imperial() ? Math.round(kph / 1.609344) + ' mph' : Math.round(kph) + ' km/h');

  // ------------------------------------------------------------------ glyphs
  /** A road-book arrow: how sharp the bend looks is how sharp the corner is. */
  function tulip(dir, kind) {
    const sgn = dir === 'L' ? -1 : 1;
    const pts = [[0, 0], [0, -13]];
    let heading;
    if (kind === 'S' || kind === 'turn') { pts.push([sgn * 16, -13]); heading = Math.PI / 2; }
    else {
      const g = +kind;
      const ang = (kind === 'H' || kind === 'uturn' ? 180 : kind === 'bear' ? 28 : [0, 122, 96, 72, 52, 34, 20][g]) * Math.PI / 180;
      const r = kind === 'H' || kind === 'uturn' ? 6.5 : kind === 'bear' ? 30 : [0, 7, 9, 12, 16, 22, 32][g];
      const cx = sgn * r, cy = -13;
      const steps = Math.max(4, Math.round(ang / 0.2));
      for (let i = 1; i <= steps; i++) { const a = ang * i / steps; pts.push([cx - sgn * r * Math.cos(a), cy - r * Math.sin(a)]); }
      const last = pts[pts.length - 1];
      const L = kind === 'H' || kind === 'uturn' ? 8 : 9;
      pts.push([last[0] + sgn * Math.sin(ang) * L, last[1] - Math.cos(ang) * L]);
      heading = ang;
    }
    const tip = pts[pts.length - 1];
    const dx = sgn * Math.sin(heading), dy = -Math.cos(heading);
    const rot = (x, y, a) => [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)];
    const h1 = rot(-dx, -dy, 0.52), h2 = rot(-dx, -dy, -0.52);
    const head = [[tip[0] + h1[0] * 7, tip[1] + h1[1] * 7], tip, [tip[0] + h2[0] * 7, tip[1] + h2[1] * 7]];
    const all = pts.concat(head);
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const p of all) { x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]); }
    const k = Math.min(34 / Math.max(x1 - x0, 1), 34 / Math.max(y1 - y0, 1), 1.5);
    const ox = 24 - (x0 + x1) / 2 * k, oy = 24 - (y0 + y1) / 2 * k;
    const d = (arr) => arr.map((p, i) => (i ? 'L' : 'M') + (p[0] * k + ox).toFixed(1) + ' ' + (p[1] * k + oy).toFixed(1)).join('');
    return '<svg viewBox="0 0 48 48"><path d="' + d(pts) + '"/><path d="' + d(head) + '"/></svg>';
  }
  const HZ_ICON = { bump: 'bump', bumps: 'bump', dip: 'bump', rumble: 'bump', pothole: 'bump', camera: 'camera', redlight: 'camera', gravel: 'surface', dirt: 'surface', asphalt: 'surface', rough: 'surface' };
  const HZ_TEXT = { tunnel: 'T', bridge: 'B', rail: 'X', grid: 'G', ford: 'W', chicane: 'S', narrows: 'N', animals: 'A', rocks: '!', slippery: '~', roadwork: 'RW', closed: 'NO', incident: '!' };
  function tileFor(note) {
    const tk = note.tokens.find((t) => t.t !== 'caution' && t.t !== 'd' && t.t !== 'k');
    if (!tk) return '<div class="tile"></div>';
    if (tk.t === 'c') return '<div class="tile" data-g="' + (tk.sp === 'H' ? 7 : (note.corner ? note.corner.grade : tk.g)) + '">' + tulip(tk.dir, tk.sp || tk.g) + '</div>';
    if (tk.t === 'n') {
      const k = tk.k;
      if (k === 'finish') return '<div class="tile nav">' + icon('flag') + '</div>';
      if (k === 'checkpoint') return '<div class="tile nav">' + icon('check') + '</div>';
      if (k === 'rbt') return '<div class="tile nav"><svg viewBox="0 0 48 48"><circle cx="24" cy="24" r="10"/><path d="M24 44V34M34 24h10M38 19l6 5-6 5"/></svg></div>';
      if (k === 'uturn') return '<div class="tile nav">' + tulip('L', 'uturn') + '</div>';
      const dir = k.slice(-1) === 'L' ? 'L' : 'R';
      return '<div class="tile nav">' + tulip(dir, k.indexOf('turn') === 0 ? 'turn' : 'bear') + '</div>';
    }
    if (tk.t === 'h') return '<div class="tile hz">' + (HZ_ICON[tk.k] ? icon(HZ_ICON[tk.k]) : '<span class="txt">' + (HZ_TEXT[tk.k] || '!') + '</span>') + '</div>';
    if (tk.t === 'l') return '<div class="tile hz"><span class="txt">' + limitOut(tk.v) + '</span></div>';
    return '<div class="tile"></div>';
  }
  function splitCall(note) {
    // main line and a quieter second line for the screen
    const toks = note.tokens.filter((t) => t.t !== 'caution');
    const c = toks.find((t) => t.t === 'c');
    if (c && !c.sp) {
      const main = E.render([{ t: 'c', dir: c.dir, g: c.g, mods: [] }], renderOpt()).text.replace(/\.$/, '');
      return { main, sub: c.mods.map((m) => ({ t: 'tightens', o: 'opens', l: 'long', v: 'very long' }[m])).join(', ') };
    }
    const txt = E.render(toks, renderOpt()).text.replace(/\.$/, '');
    const i = txt.indexOf(', ');
    return i > 0 ? { main: txt.slice(0, i), sub: txt.slice(i + 2) } : { main: txt, sub: '' };
  }

  // ------------------------------------------------------------------ state
  const S = {
    points: [], input: null, route: null, name: null, weather: null,
    gen: 0, ctl: null, status: '', statusErr: false, loading: false, enrich: { attrs: 'idle', hazards: 'idle' },
    layers: { bumps: false, cameras: false, surface: false, enforce: false, quality: false },
    area: null, areaState: 'none', areaHz: [], weatherAt: 0,
    mode: 'plan', detent: 'peek', myLoc: null
  };
  const app = $('app');
  let map, markers = [], locMarker = null, puck = null, scrubMarker = null;
  let noMap = false; // true when this browser cannot draw the map (no WebGL): everything else still works
  const dbg = (msg) => { if (self.SNDebug) self.SNDebug.log(msg); };

  // ------------------------------------------------------------------ theme
  const darkQuery = self.matchMedia ? self.matchMedia('(prefers-color-scheme: dark)') : null;
  function themeNow() { return settings.theme === 'auto' ? (darkQuery && darkQuery.matches ? 'night' : 'day') : settings.theme; }
  let css = {};
  function readCss() {
    const cs = getComputedStyle(app);
    css = {};
    for (const k of ['ink', 'muted', 'rule', 'card', 'paper', 'signal', 'warn', 'ochre', 'g1', 'g2', 'g3', 'g4', 'g5', 'g6', 'g7', 'g1i', 'g2i', 'g3i', 'g4i', 'g5i', 'g6i', 'g7i']) css[k] = cs.getPropertyValue('--' + k).trim();
  }
  function applyTheme(first) {
    const t = themeNow();
    if (app.dataset.theme === t && !first) return;
    app.dataset.theme = t;
    document.documentElement.dataset.theme = t; // the page background follows the theme too
    readCss();
    if (map && !first) { map.setStyle(MS.buildStyle(t, Api.CFG)); map.once('styledata', () => { pushRoute(); pushOverlay(); pushArea(); pushQuality(); applyLayerVisibility(); pushTrail(); }); }
  }
  if (darkQuery && darkQuery.addEventListener) darkQuery.addEventListener('change', () => applyTheme());

  // ------------------------------------------------------------------ toast / panels
  let toastTimer = null;
  function toast(msg, action, fn, ms) {
    const t = $('toast');
    t.innerHTML = esc(msg) + (action ? '<button>' + esc(action) + '</button>' : '');
    if (action) t.querySelector('button').onclick = () => { t.classList.remove('show'); fn(); };
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), ms || 3200);
  }
  function openPanel(title, html, cls) {
    const p = $('panel');
    p.className = 'panel ' + (cls || '');
    p.innerHTML = '<div class="panel-head"><h2>' + esc(title) + '</h2><button class="iconbtn" data-close aria-label="Close">' + icon('close') + '</button></div><div class="panel-body">' + html + '</div>';
    p.hidden = false; $('scrim').hidden = false;
    p.querySelector('[data-close]').onclick = closePanel;
    return p.querySelector('.panel-body');
  }
  function closePanel() { $('panel').hidden = true; $('scrim').hidden = true; $('panel').innerHTML = ''; }
  $('scrim').addEventListener('click', () => { if (!$('panel').classList.contains('modal')) closePanel(); });

  // ------------------------------------------------------------------ map
  function initMap() {
    const view = store.get('sn.view', null);
    try {
      map = new maplibregl.Map({
        container: 'map', style: MS.buildStyle(themeNow(), Api.CFG),
        center: view ? [view.lon, view.lat] : [8, 30], zoom: view ? view.zoom : 1.4,
        attributionControl: false, dragRotate: false, pitchWithRotate: false, maxPitch: 62, fadeDuration: 0, renderWorldCopies: true
      });
    } catch (err) {
      // No WebGL (an old browser, or Lockdown Mode on an iPhone). Routes then come from search, and the road book,
      // Preview and Drive work from the notes alone.
      noMap = true; app.classList.add('nomap'); map = blankMap(); self.__snMap = map;
      dbg('map could not start: ' + (err && err.message));
      const d = document.createElement('div'); d.className = 'nomap-note';
      d.innerHTML = '<b>The map cannot be drawn in this browser.</b><p>Search for the start and the finish instead. The notes, the road book, Preview and Drive work as usual.</p>';
      $('map').appendChild(d);
      return;
    }
    map.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-left');
    setTimeout(collapseAttribution, 6000);
    map.touchZoomRotate.disableRotation();
    map.touchPitch.disable();
    map.on('click', (e) => { if (S.mode === 'plan' && $('panel').hidden) { hideResults(); addPoint({ lat: e.lngLat.lat, lon: e.lngLat.lng }); } });
    map.on('moveend', () => {
      if (S.mode !== 'plan') return;
      const c = map.getCenter();
      store.set('sn.view', { lat: +c.lat.toFixed(5), lon: +c.lng.toFixed(5), zoom: +map.getZoom().toFixed(2) });
      scheduleOverlay();
      if (S.layers.quality) scheduleQuality();
    });
    map.on('dragstart', (e) => { if (S.mode !== 'plan' && e.originalEvent) setFollow(false); });
    map.on('load', () => { pushRoute(); pushArea(); applyLayerVisibility(); });
    self.__snMap = map;
  }
  /** Stands in for the map where it cannot be drawn: every call on it does nothing and returns itself. */
  function blankMap() {
    const hole = new Proxy(function () {}, {
      get(t, k) { return k === Symbol.toPrimitive ? () => 0 : k === 'then' ? undefined : hole; },
      apply() { return hole; }
    });
    return hole;
  }
  /** A map marker, or a stand-in that does nothing when there is no map. */
  function marker(opts) {
    if (!noMap) return new maplibregl.Marker(opts);
    const m = { _map: null, setLngLat: () => m, addTo: () => { m._map = map; return m; }, remove: () => { m._map = null; return m; }, setRotation: () => m, setDraggable: () => m, on: () => m, getLngLat: () => ({ lat: 0, lng: 0 }) };
    return m;
  }
  /** Fold the map credits down to their "i" button (they stay one tap away). */
  function collapseAttribution() {
    const a = document.querySelector('.maplibregl-ctrl-attrib');
    if (a) { a.classList.remove('maplibregl-compact-show'); a.removeAttribute('open'); }
  }
  const empty = () => ({ type: 'FeatureCollection', features: [] });
  function setData(id, data) { const src = map && map.getSource(id); if (src) src.setData(data); }
  const HZ_MARK = { bump: 'B', dip: 'D', rumble: 'R', chicane: 'S', narrows: 'N', camera: 'C', redlight: 'C', rail: 'X', grid: 'G', ford: 'W', pothole: 'P', animals: 'A', rocks: '!', slippery: '!', roadwork: 'W', closed: 'X', incident: '!' };
  function pushRoute() {
    if (!map || !map.getSource('route')) return;
    const r = S.route;
    if (!r || r.path.n < 2) { setData('route', empty()); setData('marks', empty()); return; }
    const line = (k, coords, extra) => ({ type: 'Feature', properties: Object.assign({ k }, extra || {}), geometry: { type: 'LineString', coordinates: coords } });
    const feats = [line('base', r.path.lon.map((lo, i) => [lo, r.path.lat[i]]))];
    for (const run of r.surfaceRuns) if (run.cat === 'gravel' || run.cat === 'dirt') feats.push(line('unpaved', r.slice(run.s0, run.s1)));
    const inRbt = (c) => r.rbtSpans.some((sp) => c.s0 < sp[1] + 10 && c.s1 > sp[0] - 10);
    const marks = [];
    const pt = (s, props) => { const p = r.pointAt(s); marks.push({ type: 'Feature', properties: props, geometry: { type: 'Point', coordinates: [p.lon, p.lat] } }); };
    for (const c of r.corners) {
      if (inRbt(c)) continue;
      const g = c.hairpin ? 7 : c.grade;
      feats.push(line('corner', r.slice(c.s0, c.s1), { g }));
      pt(c.sApex, { k: 'corner', g, label: c.hairpin ? 'H' : c.square ? 'Sq' : String(c.callGrade) });
    }
    for (const h of r.hazards) marks.push({ type: 'Feature', properties: { k: 'hz', label: HZ_MARK[h.type] || '!' }, geometry: { type: 'Point', coordinates: [h.lon, h.lat] } });
    for (const t of r.tunnels) pt(t.s0, { k: 'hz', label: 'T' });
    setData('route', { type: 'FeatureCollection', features: feats });
    setData('marks', { type: 'FeatureCollection', features: marks });
  }
  function fitRoute(animate) {
    const r = S.route;
    if (!r || r.path.n < 2) return;
    let w = 180, e = -180, s = 90, n = -90;
    for (let i = 0; i < r.path.n; i++) { const la = r.path.lat[i], lo = r.path.lon[i]; if (lo < w) w = lo; if (lo > e) e = lo; if (la < s) s = la; if (la > n) n = la; }
    const land = app.clientWidth > app.clientHeight && app.clientHeight < 560;
    map.fitBounds([[w, s], [e, n]], {
      padding: land ? { top: 40, bottom: 40, left: Math.min(app.clientWidth * 0.52, 480) + 30, right: 40 } : { top: $('top').offsetHeight + 24, bottom: sheetVisible() + 30, left: 36, right: 36 },
      duration: animate === false ? 0 : 500, maxZoom: 15.5
    });
  }
  function wpEl(label, cls) { const d = document.createElement('div'); d.className = 'wpwrap'; d.innerHTML = '<div class="wp ' + (cls || '') + '"><b>' + label + '</b></div>'; d.addEventListener('click', (e) => e.stopPropagation()); return d; }
  function pointLabel(i) { return i === 0 ? 'S' : i === S.points.length - 1 ? 'F' : String(i); }
  function syncMarkers() {
    markers.forEach((m) => m.remove()); markers = [];
    if (S.mode !== 'plan' && S.mode !== 'preview' && S.mode !== 'drive') return;
    S.points.forEach((p, i) => {
      const m = marker({ element: wpEl(pointLabel(i), i === 0 ? 'start' : ''), draggable: S.mode === 'plan', anchor: 'bottom' }).setLngLat([p.lon, p.lat]).addTo(map);
      m.on('dragend', () => { const ll = m.getLngLat(); S.points[i] = { lat: ll.lat, lon: ll.lng }; pointsChanged(); });
      markers.push(m);
    });
  }

  // ------------------------------------------------------------------ geolocation
  const Geo = {
    watch: null, prev: null,
    norm(pos) {
      const c = pos.coords;
      const fix = { lat: c.latitude, lon: c.longitude, acc: c.accuracy || 0, speed: c.speed != null && c.speed >= 0 ? c.speed : null, heading: c.heading != null && !isNaN(c.heading) && c.speed > 0.8 ? c.heading : null, t: pos.timestamp || Date.now() };
      const p = Geo.prev;
      if (p) {
        const dt = (fix.t - p.t) / 1000, d = E.haversine(p.lat, p.lon, fix.lat, fix.lon);
        if (fix.speed == null) fix.speed = dt > 0.3 && dt < 6 ? d / dt : (p.speed || 0);
        if (fix.heading == null) fix.heading = d > 4 && fix.speed > 1.2 ? E.bearingDeg(p.lat, p.lon, fix.lat, fix.lon) : p.heading;
      } else if (fix.speed == null) fix.speed = 0;
      Geo.prev = fix;
      return fix;
    },
    once() {
      return new Promise((res, rej) => {
        if (!navigator.geolocation) return rej(new Error('This browser has no location service.'));
        navigator.geolocation.getCurrentPosition((p) => res(Geo.norm(p)), (err) => rej(Geo.explain(err)), { enableHighAccuracy: true, timeout: 15000, maximumAge: 5000 });
      });
    },
    start(onFix, onErr) {
      Geo.stop(); Geo.prev = null;
      if (!navigator.geolocation) { onErr(new Error('This browser has no location service.')); return; }
      Geo.watch = navigator.geolocation.watchPosition((p) => onFix(Geo.norm(p)), (err) => onErr(Geo.explain(err)), { enableHighAccuracy: true, timeout: 20000, maximumAge: 1000 });
    },
    stop() { if (Geo.watch != null) { navigator.geolocation.clearWatch(Geo.watch); Geo.watch = null; } },
    explain(err) {
      const e = new Error(err && err.code === 1 ? 'Location is switched off for this page. Allow it in your browser settings, then try again.' : err && err.code === 3 ? 'No GPS fix yet. Try again with a clear view of the sky.' : 'Your position is not available right now.');
      e.code = err && err.code; return e;
    }
  };
  async function locateMe(fly) {
    try {
      const fix = await Geo.once();
      S.myLoc = fix;
      if (!locMarker) { const d = document.createElement('div'); d.className = 'dot'; locMarker = marker({ element: d }).setLngLat([fix.lon, fix.lat]).addTo(map); }
      else locMarker.setLngLat([fix.lon, fix.lat]);
      if (fly !== false) map.easeTo({ center: [fix.lon, fix.lat], zoom: Math.max(map.getZoom(), 13.5), duration: 600 });
      return fix;
    } catch (err) { toast(err.message, null, null, 5000); return null; }
  }

  // ------------------------------------------------------------------ planning
  function addPoint(p, quiet) {
    if (S.points.length >= 12) { toast('That is the most stops one route can have.'); return; }
    S.points.push({ lat: p.lat, lon: p.lon, name: p.name || null });
    pointsChanged();
    if (!quiet && S.points.length === 1) toast('Start set. Now tap where the drive ends.');
  }
  function pointsChanged() {
    syncMarkers();
    S.name = null;
    if (S.points.length < 2) {
      S.gen++; if (S.ctl) S.ctl.abort();
      S.input = null; S.route = null; S.weather = null; S.status = ''; S.statusErr = false; S.loading = false;
      pushRoute(); renderSheet(); saveSession();
      return;
    }
    clearTimeout(pointsChanged.t);
    S.loading = true; S.status = 'Reading the road…'; S.statusErr = false; renderSheet();
    pointsChanged.t = setTimeout(buildRoute, 250);
  }
  async function buildRoute() {
    const gen = ++S.gen;
    if (S.ctl) S.ctl.abort();
    const ctl = S.ctl = new AbortController();
    const live = () => gen === S.gen;
    try {
      const input = await Api.route(S.points, { backRoads: settings.backRoads, signal: ctl.signal });
      if (!live()) return;
      delete input.raw;
      S.input = input; S.weather = null;
      S.enrich = { attrs: 'loading', hazards: 'loading' };
      analyze(); S.loading = false; refreshStatus();
      setDetent('peek'); renderSheet(); fitRoute();
      enrich(input, ctl.signal, live);
    } catch (err) {
      if (!live() || err.name === 'AbortError') return;
      S.loading = false; S.statusErr = true;
      S.status = err.final ? err.message : 'The routing service did not answer. Check your connection and try again.';
      if (!err.final) S.retry = true;
      renderSheet();
    }
  }
  // ------------------------------------------------------------------ open data about the area
  const Area = self.SNArea;
  let areaGen = 0;
  const ownSightings = () => store.get('sn.lookout.log', []);
  const fullInput = (input) => (S.areaHz.length ? Object.assign({}, input, { hazards: (input.hazards || []).concat(S.areaHz) }) : input);
  function pushArea() { setData('area', Area.features(S.area, S.layers.enforce ? ownSightings() : [])); }
  /** Red light cameras, former enforcement zones and road reports for a box, where anyone publishes them. */
  function loadArea(box) {
    if ((self.SN_CONFIG || {}).area === false) { S.areaState = 'off'; return; }
    if (!Area.covers(box, (self.SN_CONFIG || {}).areaCfg).ab) { S.areaState = 'none'; return; }
    const gen = ++areaGen;
    S.areaState = 'loading';
    Area.load(box, { store, cfg: (self.SN_CONFIG || {}).areaCfg }).then((a) => {
      if (gen !== areaGen) return;
      S.area = a; S.areaHz = Area.toHazards(a);
      S.areaState = a.errors.indexOf('edmonton') >= 0 || (a.errors.indexOf('events') >= 0 && !a.region.edm) ? 'failed' : 'ok';
      dbg('area: ' + a.isd.length + ' red light cameras, ' + a.history.length + ' former zones, ' + a.events.length + ' road reports' + (a.errors.length ? ', failed: ' + a.errors.join(' ') : ''));
      pushArea();
      if (S.input) { analyze(); driveRefresh(); }
      if (S.mode === 'plan') renderSheet();
      refreshBrief();
    }).catch(() => { if (gen === areaGen) S.areaState = 'failed'; });
  }
  /** The weather at the middle of the route, for the grip estimate. Asked again when it is more than 20 minutes old. */
  function refreshWeather(force) {
    if (!S.input || (!force && S.weather && Date.now() - S.weatherAt < 1200000)) return;
    const mid = S.input.coords[Math.floor(S.input.coords.length / 2)], gen = S.gen;
    Api.weather(mid[0], mid[1]).then((w) => { if (gen !== S.gen) return; gotWeather(w, mid); refreshBrief(); }).catch(() => { if (gen === S.gen && lastWeather(mid)) refreshBrief(); });
  }
  function gotWeather(w, mid) {
    S.weather = w; S.weatherAt = Date.now();
    store.set('sn.weather', { w, t: S.weatherAt, lat: mid[0], lon: mid[1] });
    refreshSpeeds();
  }
  /** No report could be had: the last one is still good for three hours, within about 60 km. */
  function lastWeather(mid) {
    const k = store.get('sn.weather', null);
    if (S.weather || !k || !k.w || Date.now() - k.t > 3 * 3600000 || Math.abs(k.lat - mid[0]) > 0.55 || Math.abs(k.lon - mid[1]) > 0.9) return false;
    S.weather = k.w; S.weatherAt = k.t; refreshSpeeds();
    return true;
  }

  function enrich(input, signal, live) {
    loadArea(Area.boxOf(input.coords));
    Api.attributes(input.coords, signal, input.legEnds).then((r) => { if (!live()) return; input.edges = r.edges; S.enrich.attrs = 'ok'; analyze(); driveRefresh(); refreshStatus(); renderSheet(); saveSession(); })
      .catch((err) => { if (!live() || err.name === 'AbortError') return; S.enrich.attrs = 'failed'; refreshStatus(); renderSheet(); });
    const askHazards = (left) => Api.hazards(input.coords, signal).then((h) => { if (!live()) return; input.hazards = h; S.enrich.hazards = 'ok'; analyze(); driveRefresh(); refreshStatus(); renderSheet(); saveSession(); })
      .catch((err) => {
        if (!live() || err.name === 'AbortError') return;
        S.enrich.hazards = 'failed'; refreshStatus(); renderSheet();
        // the shared map data service is often busy for a moment: ask again by itself, twice
        if (left > 0) setTimeout(() => { if (live() && S.enrich.hazards === 'failed') { S.enrich.hazards = 'loading'; refreshStatus(); renderSheet(); askHazards(left - 1); } }, left === 2 ? 15000 : 45000);
      });
    askHazards(2);
    const mid = input.coords[Math.floor(input.coords.length / 2)];
    Api.weather(mid[0], mid[1], signal).then((w) => { if (!live()) return; gotWeather(w, mid); renderSheet(); }).catch((err) => { if (live() && err.name !== 'AbortError' && lastWeather(mid)) renderSheet(); });
    const a = input.coords[0], b = input.coords[input.coords.length - 1];
    Promise.all([Api.nameOf(a[0], a[1], signal), Api.nameOf(b[0], b[1], signal)]).then(([n1, n2]) => {
      if (!live()) return;
      S.name = n1 && n2 ? (n1 === n2 ? n1 + ' loop' : n1 + ' to ' + n2) : (n2 || n1 || null);
      saveSession();
    }).catch(() => {});
  }
  function refreshStatus() {
    const e = S.enrich;
    S.statusErr = false;
    if (e.attrs === 'loading' || e.hazards === 'loading') S.status = 'Checking surface, limits, bumps and cameras…';
    else if (e.attrs === 'failed' && e.hazards === 'failed') S.status = 'Corners are ready. Surface, limits, bumps and cameras could not be loaded.';
    else if (e.attrs === 'failed') S.status = 'Corners are ready. Surface and speed limits could not be loaded.';
    else if (e.hazards === 'failed') S.status = 'Corners are ready. Bumps and cameras could not be loaded.';
    else S.status = S.input && S.input.source === 'osrm' ? 'Backup routing in use: no surface or speed limit data.' : '';
  }
  function analyze() {
    if (!S.input) { S.route = null; pushRoute(); return; }
    S.route = E.analyzeRoute(fullInput(S.input), analysisOpts());
    pushRoute();
    if (self.SNDebug) { const r = S.route, sm = r.summary; dbg('route ' + (r.length / 1000).toFixed(2) + ' km, ' + sm.corners + ' corners, ' + r.notes.length + ' notes, ' + (S.input.edges ? S.input.edges.length : 0) + ' edges, ' + (S.input.hazards ? S.input.hazards.length : 0) + ' hazards, ' + (S.input.maneuvers ? S.input.maneuvers.length : 0) + ' turns'); }
  }
  function saveSession() {
    if (!S.input || S.points.length < 2) { store.del('sn.session'); return; }
    store.set('sn.session', packRoute());
  }
  // Stored routes keep everything needed to rebuild the notes with no signal. Edges and hazards are packed
  // into short arrays so a long route stays small.
  function packRoute() {
    const i = S.input;
    return {
      v: 2, name: S.name, points: S.points, poly: E.encodePolyline(i.coords, 6), maneuvers: i.maneuvers, legEnds: i.legEnds,
      edges: (i.edges || []).map((e) => [Math.round(e.s0), Math.round(e.s1), e.surface || '', e.limit || 0, (e.bridge ? 1 : 0) | (e.tunnel ? 2 : 0) | (e.rbt ? 4 : 0)]),
      hazards: (i.hazards || []).map((h) => [+h.lat.toFixed(6), +h.lon.toFixed(6), h.type]),
      distance: i.distance, duration: i.duration, source: i.source
    };
  }
  function unpackRoute(d) {
    S.points = d.points || []; S.name = d.name || null;
    const edges = (d.edges || []).map((e) => (Array.isArray(e) ? { s0: e[0], s1: e[1], surface: e[2] || null, limit: e[3] || null, bridge: !!(e[4] & 1), tunnel: !!(e[4] & 2), rbt: !!(e[4] & 4) } : e));
    const hazards = (d.hazards || []).map((h, k) => (Array.isArray(h) ? { lat: h[0], lon: h[1], type: h[2], id: k } : h));
    S.input = { coords: E.decodePolyline(d.poly, 6), maneuvers: d.maneuvers || [], legEnds: d.legEnds || [], edges, hazards, distance: d.distance, duration: d.duration, source: d.source };
    S.enrich = { attrs: 'ok', hazards: 'ok' }; S.status = ''; S.statusErr = false; S.loading = false; S.weather = null; S.gen++;
    analyze(); syncMarkers(); renderSheet();
    loadArea(Area.boxOf(S.input.coords)); refreshWeather(true);   // a restored route still needs today's road and reports
  }

  // ------------------------------------------------------------------ sheet
  const standalone = () => navigator.standalone === true || !!(self.matchMedia && self.matchMedia('(display-mode: standalone)').matches);
  let safeProbe = null;
  function safeBottom() {
    if (!safeProbe) { safeProbe = document.createElement('div'); safeProbe.style.cssText = 'position:fixed;left:0;bottom:0;width:0;height:env(safe-area-inset-bottom,0px);visibility:hidden;pointer-events:none'; document.body.appendChild(safeProbe); }
    return safeProbe.offsetHeight || 0;
  }
  function sheetVisible() { return parseFloat(getComputedStyle($('sheet')).getPropertyValue('--sheet-visible')) || 160; }
  function setDetent(d) {
    S.detent = d;
    const sheet = $('sheet'), full = sheet.offsetHeight;
    let vis;
    if (d === 'full') vis = full;
    else if (d === 'half') vis = Math.min(full, Math.round(app.clientHeight * 0.56));
    else { const head = $('sheetBody').querySelector('[data-peek]'); vis = Math.min(full, 26 + (head ? head.offsetHeight : 120) + 14 + safeBottom()); }
    sheet.dataset.detent = d;
    sheet.style.setProperty('--sheet-visible', vis + 'px');
    app.style.setProperty('--map-bottom', (d === 'full' ? Math.round(app.clientHeight * 0.56) : vis) + 'px');
  }
  (function sheetDrag() {
    const grab = $('sheetGrab'), sheet = $('sheet');
    let y0 = 0, v0 = 0, moved = false, on = false;
    grab.addEventListener('pointerdown', (e) => { on = true; moved = false; y0 = e.clientY; v0 = sheetVisible(); sheet.classList.add('dragging'); try { grab.setPointerCapture(e.pointerId); } catch (err) { /* pointer already gone */ } });
    grab.addEventListener('pointermove', (e) => { if (!on) return; const dy = y0 - e.clientY; if (Math.abs(dy) > 4) moved = true; sheet.style.setProperty('--sheet-visible', clamp(v0 + dy, 80, sheet.offsetHeight) + 'px'); });
    const end = () => {
      if (!on) return; on = false; sheet.classList.remove('dragging');
      if (!moved) { setDetent(S.detent === 'peek' ? 'half' : 'peek'); return; }
      const vis = sheetVisible(), h = app.clientHeight;
      setDetent(vis > h * 0.72 ? 'full' : vis > h * 0.36 ? 'half' : 'peek');
    };
    grab.addEventListener('pointerup', end); grab.addEventListener('pointercancel', end);
  })();

  function pointsRow() {
    let h = '<div class="points"><div class="pts">';
    S.points.forEach((p, i) => { h += '<span class="pt"><b>' + pointLabel(i) + '</b><span>' + esc(p.name || (i === 0 ? 'Start' : i === S.points.length - 1 ? 'Finish' : 'Stop ' + i)) + '</span><button data-del="' + i + '" aria-label="Remove">' + icon('close') + '</button></span>'; });
    h += '</div><span class="pt-tools">' + (S.points.length > 1 ? '<button class="iconbtn" data-act="reverse" aria-label="Reverse direction">' + icon('swap') + '</button>' : '') +
      '<button class="iconbtn" data-act="undo" aria-label="Remove last point">' + icon('undo') + '</button><button class="iconbtn" data-act="clear" aria-label="Clear route">' + icon('trash') + '</button></span></div>';
    return h;
  }
  function renderSheet() {
    const body = $('sheetBody');
    const r = S.route;
    let h = '';
    if (!S.points.length) {
      h = '<div class="hint" data-peek><h2>Where are you driving?</h2><p>' + (noMap ? 'Search for the start, then for the finish. Search again to add stops along the way.' : 'Tap the map to set the start, then the finish. Tap again to add stops along the way.') + '</p>' +
        '<div class="row"><button class="btn line" data-act="fromhere">' + icon('locate') + 'From my location</button>' + (self.SNRoam ? '<button class="btn line" data-act="roam">' + icon('roam') + 'Free roam</button>' : '') + '</div>' +
        (standalone() ? '' : '<p class="fine tip">To run it full screen, open the Share menu and choose Add to Home Screen.</p>') + '</div>';
    } else if (S.points.length === 1 || (!r && !S.loading && !S.statusErr)) {
      h = '<div class="hint" data-peek>' + pointsRow() + '<h2>Now the finish</h2><p>' + (noMap ? 'Search for the place where the drive ends.' : 'Tap the map where the drive ends, or search for a place.') + '</p></div>';
    } else if (!r) {
      h = '<div data-peek>' + pointsRow() + '<p class="status' + (S.statusErr ? ' err' : '') + '">' + esc(S.status) + '</p>' + (S.statusErr && S.retry ? '<div class="actions"><button class="btn line" data-act="retry">Try again</button></div>' : '') + '</div>';
    } else {
      const sm = r.summary, big = fmtBig(r.length);
      const w = S.weather;
      h = '<div data-peek>' + pointsRow() + '<div class="headline"><div class="big num">' + big[0] + '<small>' + big[1] + '</small></div>' +
        (S.input.duration ? '<div class="big num">' + fmtTime(S.input.duration).replace(/ (min|h)/g, '<small>$1</small>') + '</div>' : '') +
        (w ? '<div class="weather"><b>' + tempOut(w.tempC) + '</b> ' + esc(w.text) + '<br>' + (w.slippery ? '<span class="slip">Grip may be low</span>' : 'Wind ' + windOut(w.windKph)) + '</div>' : '') + '</div>' +
        '<p class="status' + (S.statusErr ? ' err' : '') + '">' + esc(S.status || (sm.corners ? sm.corners + (sm.corners === 1 ? ' corner' : ' corners') + ', ' + (sm.perKm >= 1 ? (imperial() ? (sm.perKm * 1.609344).toFixed(1) + ' per mile' : sm.perKm.toFixed(1) + ' per km') : 'one every ' + fmtDist(r.length / sm.corners)) : 'No corners worth a call on this road')) + '</p>' +
        '<button class="pf-line" data-act="profile">' + icon('wheel') + '<span>' + esc(profileLine()) + '</span></button>' +
        '<div class="actions"><button class="btn primary" data-act="drive">' + icon('wheel') + 'Drive</button><button class="btn line" data-act="preview">' + icon('play') + 'Preview</button><button class="iconbtn" data-act="save" aria-label="Save route">' + icon('save') + '</button></div></div>';
      // the whole road at a glance
      h += '<div class="ribbon-wrap"><canvas class="ribbon" id="ribbon"></canvas><div class="ribbon-scale"><span>Start</span><span>Drag across to look along the road</span><span>Finish</span></div></div>';
      const counts = [sm.hairpins, sm.byGrade[1] - sm.hairpins, sm.byGrade[2], sm.byGrade[3], sm.byGrade[4], sm.byGrade[5], sm.byGrade[6]];
      const mx = Math.max(1, Math.max.apply(null, counts));
      h += '<div class="grades">' + counts.map((n, i) => '<div><b class="num">' + n + '</b><i style="height:' + Math.round(n / mx * 52) + 'px;background:var(--g' + (i === 0 ? 7 : i) + ')"></i><span>' + (i === 0 ? 'H' : i) + '</span></div>').join('') + '</div>' +
        '<p class="caption">Corners by grade. 1 is the tightest, 6 the fastest, H a hairpin.</p>';
      const pending = (k) => (S.enrich[k] === 'loading' ? '…' : S.enrich[k] === 'failed' ? '?' : null);
      const fact = (v, label) => '<div><b class="num">' + v + '</b><span>' + label + '</span></div>';
      h += '<div class="facts">' + fact(sm.corners, 'Corners') + fact(pending('hazards') || sm.bumps, 'Speed bumps') + fact(pending('hazards') || sm.cameras, 'Cameras') + fact(pending('hazards') || sm.rail, 'Rail crossings') +
        fact(pending('attrs') || sm.tunnels, 'Tunnels') + fact(pending('attrs') || sm.bridges, 'Bridges') + fact(sm.roundabouts, 'Roundabouts') + (sm.redlights ? fact(sm.redlights, 'Red light cameras') : '') + (sm.works ? fact(sm.works, 'Road reports') : '') + fact(pending('attrs') || (sm.surfaceKnown ? Math.round(sm.unpavedPct) + '%' : '?'), 'Unpaved') + '</div>';
      if (sm.surfaceKnown) {
        const names = { asphalt: 'Asphalt', rough: 'Rough paving', gravel: 'Gravel', dirt: 'Dirt' };
        h += '<div class="surface"><div class="surface-bar">' + sm.surface.map((s) => '<i class="sf-' + s.cat + '" style="width:' + s.pct.toFixed(1) + '%"></i>').join('') + '</div><div class="surface-key">' +
          sm.surface.map((s) => '<span><i class="sf-' + s.cat + '"></i>' + names[s.cat] + ' ' + (s.pct < 1 ? '<1' : Math.round(s.pct)) + '%</span>').join('') + '</div></div>';
      }
      h += '<h3 class="book-title">Road book</h3>' + bookKey(r) + '<ul class="book" id="book">' + bookRows(r) + '</ul><p class="fine" style="margin-top:14px">Notes are worked out from OpenStreetMap geometry. They can be wrong or missing, and they describe the shape of the road, not grip or traffic.</p>';
    }
    body.innerHTML = h;
    setDetent(S.detent);
    if (r && $('ribbon')) drawRibbon();
  }
  /** A key for the two speed figures, shown only when some corner on this route is held to the limit. */
  function bookKey(r) {
    const c = r.corners.find((x) => freeOut(x) != null);
    return c ? '<p class="fine book-key"><span class="spd num lim">' + entryOut(c) + '</span> held to the limit. <span class="spt num">' + freeOut(c) + '</span> the bend alone at your margin: a reference, never spoken.</p>' : '';
  }
  function bookRows(r) {
    const book = E.roadbook(r, renderOpt());
    let h = '';
    for (const b of book) {
      const sc = splitCall(b.note);
      const cautious = b.note.tokens.some((t) => t.t === 'caution');
      h += '<li data-s="' + b.note.s.toFixed(0) + '"><span class="km num">' + fmtMark(b.note.s) + '</span><span class="gap num">' + (b.gap > 1000 ? fmtDist(b.gap).replace(' ', '\u00a0') : b.lead.text ? esc(b.lead.text.replace(/\.$/, '')) : '') + '</span>' + tileFor(b.note) +
        '<span class="what">' + (cautious ? 'Caution, ' : '') + esc(sc.main) + (sc.sub || b.note.label ? '<small>' + esc([sc.sub, b.note.label].filter(Boolean).join(', ')) + '</small>' : '') + '</span>' +
        (b.note.corner && b.note.corner.vEntry != null ? '<span class="spds"><span class="spd num' + (b.note.corner.limited ? ' lim' : '') + '">' + entryOut(b.note.corner) + '</span>' +
          (freeOut(b.note.corner) != null ? '<span class="spt num" title="What the bend alone would allow">' + freeOut(b.note.corner) + '</span>' : '') + '</span>' : '') + '</li>';
    }
    return h;
  }
  function drawRibbon() {
    const c = $('ribbon'), r = S.route;
    if (!c || !r) return;
    const dpr = self.devicePixelRatio || 1, w = c.clientWidth, hh = c.clientHeight;
    c.width = Math.round(w * dpr); c.height = Math.round(hh * dpr);
    const g = c.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, hh);
    const X = (s) => s / r.length * w;
    g.fillStyle = css.ochre;
    for (const run of r.surfaceRuns) if (run.cat === 'gravel' || run.cat === 'dirt') g.fillRect(X(run.s0), hh - 4, Math.max(1, X(run.s1) - X(run.s0)), 4);
    for (const cn of r.corners) {
      if (r.rbtSpans.some((sp) => cn.s0 < sp[1] + 10 && cn.s1 > sp[0] - 10)) continue;
      const gr = cn.hairpin ? 7 : cn.grade;
      g.fillStyle = css['g' + gr];
      const x = X(cn.s0), ww = Math.max(1.5, X(cn.s1) - x), tall = (7.6 - (cn.hairpin ? 0.6 : cn.grade)) / 7 * (hh - 6);
      g.fillRect(x, hh - 5 - tall, ww, tall);
    }
    g.fillStyle = css.ink;
    for (const h of r.hazards) { g.beginPath(); g.arc(X(h.s), 4, 2.2, 0, 6.3); g.fill(); }
  }
  function scrubRibbon(clientX) {
    const c = $('ribbon'), r = S.route; if (!c || !r) return;
    const rect = c.getBoundingClientRect();
    const s = clamp((clientX - rect.left) / rect.width, 0, 1) * r.length;
    const p = r.pointAt(s);
    if (!scrubMarker) { const d = document.createElement('div'); d.className = 'dot'; scrubMarker = marker({ element: d }).setLngLat([p.lon, p.lat]).addTo(map); }
    else scrubMarker.setLngLat([p.lon, p.lat]);
    map.easeTo({ center: [p.lon, p.lat], zoom: Math.max(map.getZoom(), 14.5), offset: openMapOffset(), duration: 0 });
  }
  function landscape() { return app.clientWidth > app.clientHeight && app.clientHeight < 560; }
  /** Middle of the map that the sheet and the search bar leave open, relative to the middle of the screen. */
  function openMapOffset() {
    const W = app.clientWidth, H = app.clientHeight;
    if (landscape()) { const right = $('sheet').getBoundingClientRect().right; return [(Math.min(right, W - 80) + W) / 2 - W / 2, 0]; }
    const top = $('top').getBoundingClientRect().bottom, bottom = Math.max(top + 80, H - sheetVisible());
    return [0, (top + bottom) / 2 - H / 2];
  }
  $('sheetBody').addEventListener('pointerdown', (e) => { if (e.target.id === 'ribbon') { try { e.target.setPointerCapture(e.pointerId); } catch (err) { /* pointer already gone */ } e.target.dataset.on = '1'; if (S.detent === 'full' && !landscape()) setDetent('half'); scrubRibbon(e.clientX); } });
  $('sheetBody').addEventListener('pointermove', (e) => { if (e.target.id === 'ribbon' && e.target.dataset.on) scrubRibbon(e.clientX); });
  const endScrub = (e) => { if (e.target.id === 'ribbon') { delete e.target.dataset.on; if (scrubMarker) { scrubMarker.remove(); scrubMarker = null; } } };
  $('sheetBody').addEventListener('pointerup', endScrub); $('sheetBody').addEventListener('pointercancel', endScrub);

  $('sheetBody').addEventListener('click', async (e) => {
    const del = e.target.closest('[data-del]');
    if (del) { S.points.splice(+del.dataset.del, 1); pointsChanged(); return; }
    const row = e.target.closest('#book li');
    if (row && S.route) { const p = S.route.pointAt(+row.dataset.s); setDetent('peek'); map.easeTo({ center: [p.lon, p.lat], zoom: 16, duration: 500 }); return; }
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const act = b.dataset.act;
    if (act === 'undo') { S.points.pop(); pointsChanged(); }
    else if (act === 'clear') { const old = S.points.slice(); S.points = []; pointsChanged(); toast('Route cleared.', 'Undo', () => { S.points = old; pointsChanged(); }); }
    else if (act === 'reverse') { S.points.reverse(); pointsChanged(); }
    else if (act === 'retry') { S.retry = false; pointsChanged(); }
    else if (act === 'fromhere') { const fix = await locateMe(); if (fix) { addPoint({ lat: fix.lat, lon: fix.lon, name: 'My location' }, true); toast('Start set at your position. Now tap where the drive ends.'); } }
    else if (act === 'save') saveRoute();
    else if (act === 'profile') openProfile();
    else if (act === 'drive') beginDrive('drive');
    else if (act === 'preview') beginDrive('preview');
    else if (act === 'roam') beginDrive('roam');
  });

  // ------------------------------------------------------------------ search
  let searchCtl = null, searchTimer = null, lastResults = [];
  function hideResults() { $('results').hidden = true; }
  $('q').addEventListener('input', () => {
    clearTimeout(searchTimer);
    const text = $('q').value.trim();
    if (text.length < 3) { hideResults(); return; }
    searchTimer = setTimeout(async () => {
      if (searchCtl) searchCtl.abort();
      searchCtl = new AbortController();
      try {
        const c = map.getCenter();
        lastResults = await Api.search(text, map.getZoom() > 5 ? { lat: c.lat, lon: c.lng } : null, searchCtl.signal);
        const ul = $('results');
        ul.innerHTML = lastResults.length ? lastResults.map((r, i) => '<li><button data-i="' + i + '"><b>' + esc(r.name) + '</b><small>' + esc(r.where) + '</small></button></li>').join('') : '<li class="empty">Nothing found for that. Try a town or a street name.</li>';
        ul.hidden = false;
      } catch (err) { if (err.name !== 'AbortError') { $('results').innerHTML = '<li class="empty">' + (noMap ? 'Search is not answering. Try again in a moment.' : 'Search is not answering. You can still tap the map.') + '</li>'; $('results').hidden = false; } }
    }, 350);
  });
  $('q').addEventListener('keydown', (e) => { if (e.key === 'Enter' && lastResults.length && !$('results').hidden) pickResult(0); });
  $('results').addEventListener('click', (e) => { const b = e.target.closest('[data-i]'); if (b) pickResult(+b.dataset.i); });
  function pickResult(i) {
    const r = lastResults[i]; if (!r) return;
    hideResults(); $('q').value = ''; $('q').blur();
    if (!S.points.length && S.myLoc) addPoint({ lat: S.myLoc.lat, lon: S.myLoc.lon, name: 'My location' }, true);
    addPoint({ lat: r.lat, lon: r.lon, name: r.name }, true);
    if (S.points.length < 2) { map.easeTo({ center: [r.lon, r.lat], zoom: Math.max(map.getZoom(), 12.5), duration: 600 }); toast(r.name + ' set as the start. Now choose the finish.'); }
  }

  // ------------------------------------------------------------------ map layers (bumps, cameras, unpaved)
  let ovlTimer = null, ovlCtl = null, ovlData = [];
  const ovlCache = new Map();
  function applyLayerVisibility() {
    if (!map || !map.getLayer('road-unpaved')) return;
    map.setLayoutProperty('road-unpaved', 'visibility', S.layers.surface ? 'visible' : 'none');
    for (const id of ['ovl-bump', 'ovl-bump-label']) map.setLayoutProperty(id, 'visibility', S.layers.bumps ? 'visible' : 'none');
    for (const id of ['ovl-camera', 'ovl-camera-label']) map.setLayoutProperty(id, 'visibility', S.layers.cameras ? 'visible' : 'none');
    if (!map.getLayer('area-heat')) return;
    const vis = (on) => (on ? 'visible' : 'none'), either = S.layers.enforce || S.layers.quality;
    for (const id of ['area-heat', 'area-isd', 'area-own']) map.setLayoutProperty(id, 'visibility', vis(S.layers.enforce));
    for (const id of ['area-ev', 'area-label']) map.setLayoutProperty(id, 'visibility', vis(either));
    map.setFilter('area-label', S.layers.enforce ? ['!=', ['get', 'k'], 'hist'] : ['==', ['get', 'k'], 'ev']);
    map.setLayoutProperty('qual-line', 'visibility', vis(S.layers.quality));
  }
  function pushOverlay() {
    setData('ovl', { type: 'FeatureCollection', features: ovlData.map((h) => ({ type: 'Feature', properties: { t: h.type === 'camera' ? 'camera' : 'bump' }, geometry: { type: 'Point', coordinates: [h.lon, h.lat] } })) });
  }
  function scheduleOverlay() { clearTimeout(ovlTimer); ovlTimer = setTimeout(loadOverlay, 700); }
  async function loadOverlay() {
    if (noMap) return;
    const note = $('layerNote');
    const want = { bumps: S.layers.bumps && map.getZoom() >= 12.5, cameras: S.layers.cameras && map.getZoom() >= 9.5 };
    const tooFar = (S.layers.bumps && !want.bumps) || (S.layers.cameras && !want.cameras);
    note.hidden = !tooFar;
    if (tooFar) note.textContent = S.layers.bumps && !want.bumps ? 'Zoom in to see speed bumps' : 'Zoom in to see cameras';
    if (!want.bumps && !want.cameras) return;
    const b = map.getBounds();
    const q = 0.02, box = { s: Math.floor(b.getSouth() / q) * q, w: Math.floor(b.getWest() / q) * q, n: Math.ceil(b.getNorth() / q) * q, e: Math.ceil(b.getEast() / q) * q };
    const key = [box.s, box.w, box.n, box.e].map((v) => v.toFixed(2)).join(',') + (want.bumps ? 'b' : '') + (want.cameras ? 'c' : '');
    if (ovlCache.has(key)) { ovlData = ovlCache.get(key); pushOverlay(); return; }
    if (ovlCtl) ovlCtl.abort();
    ovlCtl = new AbortController();
    const chips = [$('lyBumps'), $('lyCameras')];
    chips.forEach((c) => c.classList.toggle('loading', c.getAttribute('aria-pressed') === 'true'));
    try {
      const data = await Api.overlay(box, want, ovlCtl.signal);
      ovlCache.set(key, data); if (ovlCache.size > 40) ovlCache.delete(ovlCache.keys().next().value);
      ovlData = data; pushOverlay();
      if (!data.length) { note.hidden = false; note.textContent = 'None mapped in this area'; }
    } catch (err) { if (err.name !== 'AbortError') { note.hidden = false; note.textContent = 'Map data service is busy. Move the map to try again.'; } }
    finally { chips.forEach((c) => c.classList.remove('loading')); }
  }
  function bindLayer(id, key) {
    $(id).addEventListener('click', () => {
      S.layers[key] = !S.layers[key];
      $(id).setAttribute('aria-pressed', String(S.layers[key]));
      applyLayerVisibility();
      if (key === 'surface') { const n = $('layerNote'); n.hidden = !S.layers.surface || map.getZoom() >= 8; n.textContent = 'Zoom in to see unpaved roads'; }
      else { if (!S.layers.bumps && !S.layers.cameras) { $('layerNote').hidden = true; ovlData = []; pushOverlay(); } else loadOverlay(); }
    });
  }
  bindLayer('lyBumps', 'bumps'); bindLayer('lyCameras', 'cameras'); bindLayer('lySurface', 'surface');

  // Enforcement: red light cameras in use, where photo radar worked (shaded by the hours it spent there), road
  // reports, and what the scanner itself has seen. Only where a public body publishes it.
  $('lyEnforce').addEventListener('click', () => {
    S.layers.enforce = !S.layers.enforce;
    $('lyEnforce').setAttribute('aria-pressed', String(S.layers.enforce));
    pushArea(); applyLayerVisibility();
    const n = $('layerNote');
    n.hidden = !S.layers.enforce;
    if (!S.layers.enforce) return;
    const say = () => {
      const a = S.area;
      n.textContent = S.areaState === 'loading' ? 'Reading the open data…' : S.areaState === 'failed' ? 'The open data could not be read just now.'
        : a && a.region.edm ? a.isd.length + (a.isd.length === 1 ? ' red light camera' : ' red light cameras') + ' in use. Shading: where photo radar worked from 2019 to 2025 (' + a.history.length + (a.history.length === 1 ? ' zone' : ' zones') + ', now ended).'
        : a && a.region.ab ? 'Only road reports here: no city in view publishes its enforcement.' : 'No open enforcement data for this area.';
    };
    if (!S.area && S.areaState !== 'loading' && !noMap) { const b = map.getBounds(); loadArea({ s: b.getSouth(), w: b.getWest(), n: b.getNorth(), e: b.getEast() }); }
    say(); const t = setInterval(() => { say(); if (S.areaState !== 'loading' || !S.layers.enforce) clearInterval(t); }, 600);
  });

  // Road quality: what mappers have recorded about each road's surface and smoothness, plus road reports.
  let qualTimer = null, qualCtl = null, qualData = { type: 'FeatureCollection', features: [] };
  const qualCache = new Map();
  function pushQuality() { setData('qual', qualData); }
  function scheduleQuality() { clearTimeout(qualTimer); qualTimer = setTimeout(loadQuality, 800); }
  async function loadQuality() {
    if (noMap || !S.layers.quality) return;
    const note = $('layerNote');
    note.hidden = false;
    if (map.getZoom() < 12.3) { note.textContent = 'Zoom in to see road quality'; return; }
    const b = map.getBounds(), q = 0.02, box = { s: Math.floor(b.getSouth() / q) * q, w: Math.floor(b.getWest() / q) * q, n: Math.ceil(b.getNorth() / q) * q, e: Math.ceil(b.getEast() / q) * q };
    const key = [box.s, box.w, box.n, box.e].map((v) => v.toFixed(2)).join(',');
    const show = (r) => {
      qualData = r.data; pushQuality();
      const c = r.count, rated = c.good + c.mid + c.bad;
      note.textContent = !r.data.features.length ? 'Nothing recorded for the roads in view.' : rated ? 'Green good, amber fair, red bad, brown unpaved. Grey: paved, condition not recorded.' : 'Nobody has rated the smoothness of these roads yet. Brown is unpaved, grey is paved.';
    };
    if (qualCache.has(key)) { show(qualCache.get(key)); return; }
    if (qualCtl) qualCtl.abort();
    qualCtl = new AbortController();
    $('lyQuality').classList.add('loading'); note.textContent = 'Reading the map…';
    try {
      const r = Area.quality(await Api.overpass(Area.qualityQuery(box), 30000, qualCtl.signal));
      qualCache.set(key, r); if (qualCache.size > 12) qualCache.delete(qualCache.keys().next().value);
      show(r);
    } catch (err) { if (err.name !== 'AbortError') note.textContent = 'Map data service is busy. Move the map to try again.'; }
    finally { $('lyQuality').classList.remove('loading'); }
  }
  $('lyQuality').addEventListener('click', () => {
    S.layers.quality = !S.layers.quality;
    $('lyQuality').setAttribute('aria-pressed', String(S.layers.quality));
    applyLayerVisibility();
    if (S.layers.quality) { if (!S.area && S.areaState !== 'loading' && !noMap) { const b = map.getBounds(); loadArea({ s: b.getSouth(), w: b.getWest(), n: b.getNorth(), e: b.getEast() }); } loadQuality(); }
    else { $('layerNote').hidden = true; qualData = { type: 'FeatureCollection', features: [] }; pushQuality(); }
  });

  // ------------------------------------------------------------------ saved routes
  function savedRoutes() { return store.get('sn.routes', []); }
  function saveRoute() {
    if (!S.input) return;
    const list = savedRoutes();
    const rec = Object.assign(packRoute(), { id: Date.now(), name: S.name || 'Route of ' + new Date().toLocaleDateString(), km: S.route.length / 1000, corners: S.route.summary.corners });
    list.unshift(rec);
    if (!store.set('sn.routes', list.slice(0, 25))) { toast('This browser would not store the route.'); return; }
    toast(storeRouteMap(S.route) ? 'Saved as "' + rec.name + '". Its map is being stored for driving without a signal.' : 'Saved as "' + rec.name + '".', null, null, 4500);
  }
  /** Ask the service worker to keep the map tiles along a route. Returns false when that is not possible here. */
  function storeRouteMap(route) {
    try {
      if (noMap) return false;
      const sw = navigator.serviceWorker && navigator.serviceWorker.controller;
      const src = map.getSource('omt');
      const tmpl = src && src.tiles && src.tiles[0];
      if (!sw || !tmpl || !route) return false;
      const urls = new Set();
      for (const z of [14, 13, 12, 11, 10, 9]) {
        const n = Math.pow(2, z), step = z >= 13 ? 150 : 600;
        for (let s = 0; s <= route.length; s += step) {
          const p = route.pointAt(s);
          const x = Math.floor((p.lon + 180) / 360 * n), lat = p.lat * Math.PI / 180;
          const y = Math.floor((1 - Math.log(Math.tan(lat) + 1 / Math.cos(lat)) / Math.PI) / 2 * n);
          for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
            const xx = x + dx, yy = y + dy;
            if (xx >= 0 && yy >= 0 && xx < n && yy < n) urls.add(tmpl.replace('{z}', z).replace('{x}', xx).replace('{y}', yy));
          }
        }
        if (urls.size > 1400) break;
      }
      sw.postMessage({ type: 'prefetch', urls: Array.from(urls).slice(0, 1500) });
      return true;
    } catch (e) { return false; }
  }
  function openRoutes() {
    const list = savedRoutes();
    const body = openPanel('Saved routes', list.length ? '<ul class="saved">' + list.map((r, i) => '<li><button class="open" data-open="' + i + '"><b>' + esc(r.name) + '</b><small>' + fmtDist(r.km * 1000) + ', ' + r.corners + ' corners</small></button><button class="iconbtn" data-rm="' + i + '" aria-label="Delete">' + icon('trash') + '</button></li>').join('') + '</ul><p class="fine">Saved routes keep their notes, so they open without a signal.</p>'
      : '<p>No saved routes yet.</p><p class="fine">Build a route, then tap the bookmark next to Preview. Saved routes keep their notes, so they open without a signal.</p>');
    body.addEventListener('click', (e) => {
      const o = e.target.closest('[data-open]'), rm = e.target.closest('[data-rm]');
      if (o) { unpackRoute(list[+o.dataset.open]); closePanel(); setDetent('peek'); fitRoute(); saveSession(); }
      else if (rm) { list.splice(+rm.dataset.rm, 1); store.set('sn.routes', list); openRoutes(); }
    });
  }
  $('btnRoutes').addEventListener('click', openRoutes);
  $('btnLocate').addEventListener('click', () => locateMe());

  // ------------------------------------------------------------------ settings panel
  function openSettings() {
    const seg = (key, opts) => '<span class="seg" data-seg="' + key + '">' + opts.map((o) => '<button data-v="' + o[0] + '" aria-pressed="' + (String(settings[key]) === String(o[0])) + '">' + o[1] + '</button>').join('') + '</span>';
    const sw = (key) => '<button class="switch" role="switch" data-sw="' + key + '" aria-checked="' + !!settings[key] + '" aria-label="' + key + '"></button>';
    const voices = Voice.systemVoices();
    const h =
      '<h3>Car and driver</h3>' +
      '<div class="field"><span>Corner speeds<small>' + esc(profileLine()) + '</small></span><button class="btn line" id="openProfile">Edit</button></div>' +
      '<h3>Before a drive</h3>' +
      '<div class="field"><span>Rundown<small>Road state, slowest corner, limit drops, cameras, former enforcement zones and road reports along the route.</small></span>' + sw('brief') + '</div>' +
      '<div class="field"><span>Read it aloud</span>' + sw('briefSay') + '</div>' +
      '<h3>Calls</h3>' +
      '<div class="field"><span>Call style<small>' + (settings.style === 'numbers' ? 'Left 3 tightens, into Right 5. 1 is tightest, 6 fastest.' : 'Medium left tightens, into easy right.') + '</small></span>' + seg('style', [['numbers', '1 to 6'], ['words', 'Words']]) + '</div>' +
      '<div class="field"><span>Which corners<small>' + ({ all: 'Every corner on the road.', smart: 'Skips corners that need no slowing at the speed limit.', tight: 'Only grades 1 to 4.' }[settings.detail]) + '</small></span>' + seg('detail', [['all', 'All'], ['smart', 'Smart'], ['tight', 'Tight']]) + '</div>' +
      '<div class="field"><span>Warning time<small>How early a corner is called at a steady speed. Calls come earlier by themselves when there is speed to lose first.</small></span>' + seg('lead', [[5, 'Late'], [6.5, 'Normal'], [8.5, 'Early']]) + '</div>' +
      '<div class="field"><span>Junction turns</span>' + sw('turns') + '</div>' +
      '<div class="field"><span>Speed bumps and dips</span>' + sw('bumps') + '</div>' +
      '<div class="field"><span>Speed and red light cameras</span>' + sw('cameras') + '</div>' +
      '<div class="field"><span>Surface changes</span>' + sw('surface') + '</div>' +
      '<div class="field"><span>Tunnels</span>' + sw('tunnels') + '</div>' +
      '<div class="field"><span>Bridges</span>' + sw('bridges') + '</div>' +
      '<div class="field"><span>Other hazards<small>Rail crossings, cattle guards, water crossings, potholes, animals, road works.</small></span>' + sw('other') + '</div>' +
      '<div class="field"><span>Speed limit changes</span>' + sw('limits') + '</div>' +
      '<h3>Voice</h3>' +
      '<div class="field"><span>Co-driver<small>Recorded voices work the same on every phone.</small></span>' + seg('voice', [['a', 'A'], ['b', 'B'], ['system', 'Phone voice']]) + '</div>' +
      (settings.voice === 'system' && voices.length ? '<div class="field"><span>Phone voice</span><select id="sysVoice">' + voices.map((v) => '<option value="' + esc(v.voiceURI) + '"' + (settings.systemVoice === v.voiceURI ? ' selected' : '') + '>' + esc(v.name) + '</option>').join('') + '</select></div>' : '') +
      '<div class="field"><span>Speaking pace</span><input type="range" id="rate" min="0.85" max="1.3" step="0.05" value="' + settings.rate + '"></div>' +
      '<div class="field"><span>Loudness</span><input type="range" id="volume" min="0.5" max="2" step="0.1" value="' + settings.volume + '"></div>' +
      '<div class="field"><span>Play over my music<small>On: calls mix with music from other apps, and follow the ring and silent switch. Off: calls play even on silent, but other audio pauses.</small></span>' + sw('mix') + '</div>' +
      '<div class="field"><span>Hear a sample</span><button class="btn line" id="testVoice" style="height:40px">' + icon('play') + 'Play</button></div>' +
      '<h3>Display</h3>' +
      '<div class="field"><span>Units</span>' + seg('unit', [['metric', 'km, m'], ['imperial', 'mi, yd']]) + '</div>' +
      '<div class="field"><span>Colours</span>' + seg('theme', [['auto', 'Auto'], ['day', 'Day'], ['night', 'Night']]) + '</div>' +
      '<div class="field"><span>Tilted map while driving</span>' + sw('tilt') + '</div>' +
      '<h3>Routes</h3>' +
      '<div class="field"><span>Prefer back roads<small>Keeps routes off motorways and toll roads where it can.</small></span>' + sw('backRoads') + '</div>' +
      '<h3>About</h3>' +
      '<div class="field"><span>Show diagnostic log<small>Puts a small log of errors, network answers and spoken calls at the top of the screen. Useful to screenshot when something goes wrong.</small></span><button class="switch" role="switch" id="dbgSwitch" aria-checked="' + !!self.SNDebug + '" aria-label="Show diagnostic log"></button></div>' +
      '<p class="fine">Stage Notes ' + E.VERSION + (self.SN_BUILT && !/^__/.test(self.SN_BUILT) ? ', built ' + esc(self.SN_BUILT) : '') + '. It works out pace notes from OpenStreetMap geometry. Notes can be wrong or missing, and they describe the shape of the road, not grip, traffic or the legal limit. Set up before you move and keep your eyes on the road.</p>' +
      '<p class="fine">Map data &copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap contributors</a>. Map tiles by <a href="https://openfreemap.org" target="_blank" rel="noopener">OpenFreeMap</a> and <a href="https://www.openmaptiles.org/" target="_blank" rel="noopener">OpenMapTiles</a>. Routing by <a href="https://github.com/valhalla/valhalla" target="_blank" rel="noopener">Valhalla</a>, hosted by FOSSGIS. Hazards through the <a href="https://overpass-api.de" target="_blank" rel="noopener">Overpass API</a>. Search by <a href="https://photon.komoot.io" target="_blank" rel="noopener">Photon</a>. Weather by <a href="https://open-meteo.com" target="_blank" rel="noopener">Open-Meteo</a>. Map drawn with MapLibre GL JS. Typeface: Overpass.</p>';
    const body = openPanel('Settings', h);
    const scroll = body.scrollTop;
    body.addEventListener('click', (e) => {
      const sb = e.target.closest('[data-seg] button'), swb = e.target.closest('[data-sw]');
      if (e.target.closest('#openProfile')) { openProfile(); return; }
      if (e.target.closest('#dbgSwitch')) { try { if (self.SNDebug) localStorage.removeItem('sn.debug'); else localStorage.setItem('sn.debug', '1'); } catch (err) { /* private mode */ } location.replace(location.pathname); return; }
      if (sb) { const key = sb.parentNode.dataset.seg; let v = sb.dataset.v; if (key === 'lead') v = +v; settings[key] = v; settingChanged(key); const st = body.scrollTop; openSettings(); $('panel').querySelector('.panel-body').scrollTop = st; }
      else if (swb) { const key = swb.dataset.sw; settings[key] = !settings[key]; swb.setAttribute('aria-checked', String(settings[key])); settingChanged(key); }
      else if (e.target.closest('#testVoice')) { Voice.unlock(); Voice.stop(); Voice.say([{ t: 'd', m: 100 }, { t: 'c', dir: 'L', g: 4, mods: ['t'] }, { t: 'k', w: 'into' }, { t: 'c', dir: 'R', g: 5, mods: [] }]); }
    });
    body.addEventListener('input', (e) => {
      if (e.target.id === 'rate') { settings.rate = +e.target.value; settingChanged('rate'); }
      else if (e.target.id === 'volume') { settings.volume = +e.target.value; settingChanged('volume'); }
      else if (e.target.id === 'sysVoice') { settings.systemVoice = e.target.value; settingChanged('systemVoice'); }
    });
    body.scrollTop = scroll;
  }
  function settingChanged(key) {
    saveSettings();
    applyVoiceSettings();
    if (key === 'theme') applyTheme();
    if (['style', 'unit', 'detail', 'turns', 'bumps', 'cameras', 'surface', 'tunnels', 'bridges', 'other', 'limits'].indexOf(key) >= 0) {
      if (D.roam) D.roam.setOptions({ notes: noteOptions(), speeds: speedOpts() });   // free roam rebuilds its own notes
      else if (S.route) {
        E.buildNotes(S.route, noteOptions());
        if (key === 'unit') refreshSpeeds();
        if (S.mode === 'plan') renderSheet();
        else if (D.sched) D.sched.reset(D.s);
      }
    }
    if (key === 'lead' && D.sched) D.sched.setOptions({ lead: settings.lead });
    if (key === 'backRoads' && S.points.length > 1 && S.mode === 'plan') pointsChanged();
    if (key === 'unit') $('speedUnit').textContent = imperial() ? 'mph' : 'km/h';
  }
  $('btnSettings').addEventListener('click', openSettings);

  // ------------------------------------------------------------------ car and driver panel
  function profileLine() {
    const n = speedNumbers(), name = P.carName(profile.car);
    return (name || 'Set up your car') + ', ' + P.TYRES[profile.tyres.kind].name.toLowerCase() + ' tyres, ' + n.stateName + ' road';
  }
  const speedText = (mps) => speedDown(mps) + (imperial() ? ' mph' : ' km/h');
  function profileResult() {
    const n = speedNumbers(), pc = (x) => Math.round(x * 100) + '%';
    let h = '<p><b>Today: ' + esc(P.TYRES[profile.tyres.kind].name.toLowerCase()) + ' tyres on a ' + n.stateName + ' road</b> (' + esc(n.why) + ').</p>' +
      '<p>Grip about <b>' + n.mu.toFixed(2) + '</b>. Corners are planned at <b>' + pc(n.share) + '</b> of it' + (n.f !== 1 ? ', times ' + n.f.toFixed(2) + ' for this vehicle' : '') + ': <b>' + n.g.toFixed(2) + ' g</b> sideways. Calls allow for braking at <b>' + n.brake.toFixed(1) + ' m/s\u00b2</b>.</p>' +
      '<p>That gives ' + [[30, 2], [55, 3], [95, 4], [160, 5]].map((x) => 'a grade ' + x[1] + ' corner (' + x[0] + ' m) ' + speedText(P.speedFor(x[0], n))).join(', ') + ', and never more than the posted limit.' + (profile.theory ? ' Where the limit is the lower of the two, a dashed figure beside it shows what the bend alone would allow at this same share. It is a reference for study: not the car\'s limit, and not a speed to drive.' : '') + '</p>';
    h += '<p class="fine">The share starts at ' + pc(P.COMFORT[profile.driver.comfort].share) + ' for a ' + P.COMFORT[profile.driver.comfort].name.toLowerCase() + ' driver' + (n.parts.length ? ': ' + n.parts.map(esc).join('; ') : '') + '.' +
      (n.state === 'snow' || n.state === 'ice' ? ' On ' + n.stateName + ' a further ' + (n.state === 'snow' ? '15' : '25') + '% is kept in hand, because the grip comes in patches.' : '') + '</p>';
    return h;
  }
  let pfFound = { car: null, prev: null };
  function openProfile() {
    const val = (path) => { const k = path.split('.'); return k.length === 1 ? profile[k[0]] : profile[k[0]][k[1]]; };
    const inp = (path, type, ph) => '<input class="pf-in" type="' + type + '" inputmode="' + (type === 'number' ? 'numeric' : 'text') + '" data-pf="' + path + '" value="' + esc(val(path)) + '" placeholder="' + (ph || '') + '" autocomplete="off">';
    const sel = (path, table) => '<select class="pf-in" data-pf="' + path + '">' + Object.keys(table).map((k) => '<option value="' + k + '"' + (val(path) === k ? ' selected' : '') + '>' + esc(table[k].name) + '</option>').join('') + '</select>';
    const seg = (path, opts) => '<span class="seg" data-pfseg="' + path + '">' + opts.map((o) => '<button data-v="' + o[0] + '" aria-pressed="' + (String(val(path)) === String(o[0])) + '">' + o[1] + '</button>').join('') + '</span>';
    const sw = (path, label) => '<button class="switch" role="switch" data-pfsw="' + path + '" aria-checked="' + !!val(path) + '" aria-label="' + esc(label) + '"></button>';
    const field = (label, control, small) => '<div class="field"><span>' + label + (small ? '<small>' + small + '</small>' : '') + '</span>' + control + '</div>';
    const measured = (which) => {
      const c = profile[which], sp = c.specs, list = pfFound[which];
      let h = '<div class="lk-row"><button class="btn line" data-pflook="' + which + '">Look up its measurements</button>' + (sp ? '<button class="btn line" data-pfclear="' + which + '">Clear</button>' : '') + '</div>';
      if (list) h += '<select class="pf-in wide" data-pfpick="' + which + '"><option value="">' + list.length + ' found: choose yours</option>' + list.map((o, i) => '<option value="' + i + '">' + esc(o.label) + (o.kg ? ', ' + Math.round(o.kg) + ' kg' : '') + '</option>').join('') + '</select>';
      h += '<p class="fine" id="pfNote-' + which + '">' + (sp ? 'Measured: ' + esc(sp.label) + ', ' + Math.round(sp.heightCm) + ' cm tall' + (sp.trackF ? ', track ' + Math.round(sp.trackF) + ' cm' : '') + (sp.kg ? ', ' + Math.round(sp.kg) + ' kg' : '') + (P.ssf(sp) ? '. Stability factor ' + P.ssf(sp).toFixed(2) + ' (track over twice the height of the centre of mass): the higher, the flatter it corners.' : '.')
        : 'From Transport Canada\'s vehicle specifications. Without them the body style below is used.') + '</p>';
      return h;
    };
    const learned = P.habit(profile.obs);
    const h = '<div class="pf-result" id="pfResult">' + profileResult() + '</div>' +
      '<h3>Car</h3>' + field('Year', inp('car.year', 'number', '2019')) + field('Make', inp('car.make', 'text', 'Make')) + field('Model', inp('car.model', 'text', 'Model')) + measured('car') +
      field('Body style', sel('car.body', P.BODY), profile.car.specs ? 'Not used while measurements are set.' : '') + field('Odometer, km', inp('car.km', 'number', '120000')) +
      field('Condition<small>Dampers, bushings, alignment, brakes.</small>', seg('car.condition', [['excellent', 'Excellent'], ['good', 'Good'], ['fair', 'Fair'], ['poor', 'Poor']])) +
      field('Lowered or on coilovers', sw('car.lowered', 'Lowered')) + field('Lift kit', sw('car.lifted', 'Lift kit')) + field('Roof box, heavy load or trailer', sw('car.load', 'Load')) +
      '<h3>Tyres</h3>' + field('Kind', sel('tyres.kind', P.TYRES)) + field('Tread', seg('tyres.tread', [['new', 'New'], ['good', 'Good'], ['worn', 'Worn'], ['low', 'Low']]), 'Worn is 3 to 4 mm, low is near the wear bars.') + field('More than six years old', sw('tyres.old', 'Old tyres')) +
      '<h3>Driver</h3>' + field('Years of driving', inp('driver.years', 'number', '5')) + field('Km driven in this car', inp('driver.kmInCar', 'number', '3000')) + field('Advanced course or track days', sw('driver.trained', 'Training')) +
      field('Comfort<small>How much of the grip you like to use in a corner.</small>', seg('driver.comfort', [['relaxed', 'Relaxed'], ['normal', 'Normal'], ['brisk', 'Brisk']])) +
      '<h3>Previous car</h3><p class="fine">Habits come from the last car. If it held the road better than this one, the plan keeps a little more in hand for your first 5,000 km in the new one.</p>' +
      field('Year', inp('prev.year', 'number', '')) + field('Make', inp('prev.make', 'text', '')) + field('Model', inp('prev.model', 'text', '')) + measured('prev') + field('Body style', sel('prev.body', P.BODY)) + field('Tyres it wore', sel('prev.tyres', P.TYRES)) +
      '<h3>Road today</h3>' + field('Surface', seg('road', [['auto', 'Auto'], ['dry', 'Dry'], ['wet', 'Wet'], ['snow', 'Snow'], ['ice', 'Ice']]), 'Auto reads the weather at the middle of the route. Set it by hand when you can see better.') +
      '<h3>On the drive</h3>' + field('Say the corner speed', seg('speak', [['off', 'Never'], ['fast', 'To slow down'], ['always', 'Always']]), 'To slow down: said only when you are going faster than the corner allows at the moment it is called.') +
      field('Show what the bend alone allows', sw('theory', 'Reference speed'), 'Where the posted limit is lower than the corner would allow, a second, dashed figure shows the corner\'s own speed at your margin. It is a reference: it is never spoken, and no call is timed by it.') +
      field('Learn from my drives<small>' + (learned ? 'Following your own cornering over ' + learned.n + ' corners: ' + Math.round(learned.share * 100) + '% of the grip.' : profile.obs.length + ' of 12 corners recorded so far.') + ' It can lower the plan by 10 points at most and raise it by 6.</small>', sw('learn', 'Learn')) +
      '<div class="lk-row"><button class="btn line" id="pfForget">Forget what was learned</button></div>' +
      '<p class="fine">These speeds are estimates. The radius comes from map geometry, the grip from typical figures for your kind of tyre and today\'s weather, not from your car. They are rounded down, never above the posted limit, and no substitute for what you see through the windscreen.</p>';
    const body = openPanel('Car and driver', h);
    const set = (path, v) => { const k = path.split('.'); if (k.length === 1) profile[k[0]] = v; else profile[k[0]][k[1]] = v; saveProfile(); };
    const again = () => { const st = body.scrollTop; openProfile(); $('panel').querySelector('.panel-body').scrollTop = st; refreshSpeeds(); };
    let later = null;
    body.addEventListener('input', (e) => {
      const el = e.target.closest('[data-pf]');
      if (!el) return;
      set(el.dataset.pf, el.value.slice(0, 40));
      $('pfResult').innerHTML = profileResult();
      clearTimeout(later); later = setTimeout(refreshSpeeds, 500);
    });
    body.addEventListener('change', (e) => {
      const pick = e.target.closest('[data-pfpick]');
      if (pick && pick.value !== '') { const which = pick.dataset.pfpick; profile[which].specs = pfFound[which][+pick.value]; pfFound[which] = null; saveProfile(); again(); }
      else if (e.target.closest('select[data-pf]')) again();
    });
    body.addEventListener('click', (e) => {
      const sb = e.target.closest('[data-pfseg] button'), swb = e.target.closest('[data-pfsw]'), look = e.target.closest('[data-pflook]'), clr = e.target.closest('[data-pfclear]');
      if (sb) { set(sb.parentNode.dataset.pfseg, sb.dataset.v); again(); }
      else if (swb) { set(swb.dataset.pfsw, !val(swb.dataset.pfsw)); again(); }
      else if (clr) { profile[clr.dataset.pfclear].specs = null; saveProfile(); again(); }
      else if (e.target.closest('#pfForget')) { profile.obs = []; saveProfile(); again(); toast('Forgotten.'); }
      else if (look) lookupSpecs(look.dataset.pflook, again);
    });
  }
  async function lookupSpecs(which, done) {
    const c = profile[which], note = $('pfNote-' + which);
    if (!c.year || !c.make) { note.textContent = 'Enter the year and the make first.'; return; }
    note.textContent = 'Looking it up…';
    try {
      const url = ((self.SN_CONFIG || {}).vpic || 'https://vpic.nhtsa.dot.gov') + '/api/vehicles/GetCanadianVehicleSpecifications/?year=' + encodeURIComponent(c.year) + '&make=' + encodeURIComponent(c.make) + '&model=' + encodeURIComponent(c.model || '') + '&units=&format=json';
      const r = await fetch(url);
      const list = P.parseSpecs(await r.json()).slice(0, 60);
      if (!list.length) { note.textContent = 'Nothing found under that name. Try the model as one word, or use the body style instead.'; return; }
      if (list.length === 1) profile[which].specs = list[0]; else pfFound[which] = list;
      saveProfile(); done();
    } catch (err) { note.textContent = 'The lookup is not answering. Use the body style instead.'; }
  }

  // ------------------------------------------------------------------ driving
  const D = {
    kind: null, route: null, matcher: null, sched: null, sim: null, roam: null,
    s: 0, v: 0, tFix: 0, bearing: 0, camBearing: null, camZoom: 16.4, onRoute: false, offCount: 0, lastFixAt: 0, gpsState: 'ok',
    follow: true, timer: null, wake: null, pace: 1, rerouteGen: 0, rerouting: false, points: [], finished: false, trail: [], acquired: false, lastUi: 0
  };
  self.__snDrive = D;

  function soundCheck(next) {
    const body = openPanel('Sound check', '<p>Turn the volume up. If the car has Bluetooth, connect it first.</p><div class="check"><button class="btn line" id="scPlay">' + icon('play') + 'Play a sample call</button><button class="btn primary" id="scYes">I heard it</button><button class="btn quiet" id="scNo">I heard nothing</button></div><div id="scTips" hidden><p><b>Three things to try.</b> First, the ring and silent switch on the side of the phone: set it to ring. Next, the volume buttons. Then, in Settings here, turn off "Play over my music" or pick the phone voice.</p></div>', 'modal');
    $('scPlay').onclick = () => { Voice.unlock(); Voice.stop(); Voice.say([{ t: 'y', k: 'ready' }, { t: 'd', m: 100 }, { t: 'c', dir: 'L', g: 4, mods: ['t'] }]); };
    $('scYes').onclick = () => { settings.soundChecked = true; saveSettings(); closePanel(); next(); };
    $('scNo').onclick = () => { $('scTips').hidden = false; body.scrollTop = body.scrollHeight; };
  }

  function beginDrive(kind) {
    Voice.unlock();
    if (kind !== 'roam' && !S.route) return;
    if (!settings.soundChecked) { soundCheck(() => beginDrive(kind)); $('scPlay').click(); return; }
    if (kind === 'drive' && settings.brief && (self.SN_CONFIG || {}).brief !== false) { openBrief(); return; }
    startDrive(kind);
  }

  // ------------------------------------------------------------------ the rundown before a drive
  function briefData() {
    const r = S.route, box = Area.boxOf(S.input.coords);
    const m = Area.along(E, r, S.area, { sightings: ownSightings() });
    return Area.brief(m, { n: speedNumbers(), w: S.weather, dist: fmtDist, speed: speedText, limit: (k) => String(limitOut(k)), temp: tempOut, theory: !!profile.theory,
      region: S.area ? S.area.region : Area.covers(box, (self.SN_CONFIG || {}).areaCfg), state: S.areaState, corners: r.summary.corners, length: r.length });
  }
  function sayText(text) {
    try {
      if (!self.speechSynthesis) return;
      speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.rate = clamp(settings.rate || 1, 0.8, 1.3); u.volume = settings.volume == null ? 1 : settings.volume;
      const v = settings.systemVoice && speechSynthesis.getVoices().find((x) => x.voiceURI === settings.systemVoice); if (v) u.voice = v;
      speechSynthesis.speak(u);
    } catch (e) { /* no speech here */ }
  }
  const hush = () => { try { if (self.speechSynthesis) speechSynthesis.cancel(); } catch (e) { /* ignore */ } };
  function briefHtml(b) {
    return b.sections.map((sc) => '<h3>' + esc(sc.title) + '</h3><ul class="brief">' + sc.lines.map((l) => '<li>' + esc(l) + '</li>').join('') + '</ul>').join('');
  }
  function refreshBrief() {
    const el = document.getElementById('briefBody');
    if (el && !$('panel').hidden && S.route) el.innerHTML = briefHtml(briefData());
  }
  function openBrief() {
    refreshWeather();
    const b = briefData();
    const body = openPanel('Before you go', '<div id="briefBody">' + briefHtml(b) + '</div>' +
      (self.SNMusic ? '<h3>Your other apps</h3>' + self.SNMusic.launchRow() : '') +
      '<div class="lk-row brief-go"><button class="btn primary" id="briefGo">' + icon('wheel') + 'Start the drive</button><button class="btn line" id="briefSay">Read it to me</button></div>' +
      '<p class="fine">From today\'s weather, the map, and open data where a public body publishes it. Switch this rundown off in Settings.</p>');
    body.addEventListener('click', (e) => {
      if (e.target.closest('#briefGo')) { hush(); closePanel(); startDrive('drive'); }
      else if (e.target.closest('#briefSay')) sayText(briefData().say);
    });
    if (settings.briefSay) sayText(b.say);
  }

  function bindRoute(route, s0, isDone) {
    D.route = route; S.route = route;
    D.matcher = E.createMatcher(route);
    D.sched = E.createScheduler(route, schedOpts());
    D.sched.reset(s0 == null ? 0 : s0, isDone);
    D.ci = 0; D.learnC = null;
    if (s0 != null) D.matcher.reset(s0);
    D.sStart = null; // where on this route the car first was: set by the first fix that lands on it
    pushRoute();
  }

  async function startDrive(kind) {
    if (kind === 'roam' && !self.SNRoam) return;
    D.said = new Set(); D.acc = 0; D.ci = 0; D.learnC = null;
    D.kind = kind; D.s = 0; D.v = 0; D.tFix = 0; D.onRoute = false; D.offCount = 0; D.finished = false; D.follow = true; D.camBearing = null; D.rerouting = false; D.acquired = false;
    D.trail = []; D.pace = 1; D.gpsState = 'ok'; D.weak = 0; D.geoErr = false; D.lastFixAt = Date.now(); D.points = S.points.slice();
    D.planRoute = S.route; D.planInput = S.input;
    S.mode = kind; app.dataset.mode = kind;
    $('btnPace').hidden = kind !== 'preview'; $('btnPace').textContent = '1x';
    $('speedUnit').textContent = imperial() ? 'mph' : 'km/h';
    banner(null);
    syncMarkers(); if (locMarker) { locMarker.remove(); locMarker = null; }
    collapseAttribution();
    app.style.setProperty('--map-bottom', $('bar').offsetHeight + 'px');
    map.resize();
    map.touchZoomRotate.enableRotation();
    Voice.setActive(true);
    requestWake();
    if (kind === 'drive' && self.SNMusic) self.SNMusic.driveStarted();
    if (!puck) { const d = document.createElement('div'); d.className = 'puck'; d.innerHTML = '<svg viewBox="0 0 24 24"><path d="M12 2.5 20 21l-8-4.2L4 21z"/></svg>'; puck = marker({ element: d, rotationAlignment: 'map', pitchAlignment: 'map' }); }
    if (kind === 'roam') {
      S.route = null; D.route = null; pushRoute();
      D.roam = self.SNRoam.create({ engine: E, fetchRoads: (b) => Api.roads(b), notes: noteOptions(), speeds: speedOpts() });
      setCall({ main: 'Free roam', sub: 'Finding your road' }); banner('Waiting for GPS', true);
      Voice.say([{ t: 'y', k: 'roam' }]);
      Geo.start(onFix, onGeoError);
      D.timer = setInterval(tick, 200);
    } else {
      bindRoute(S.route, null);
      const p0 = S.route.pointAt(0);
      puck.setLngLat([p0.lon, p0.lat]).setRotation(p0.bearing).addTo(map);
      map.jumpTo({ center: [p0.lon, p0.lat], zoom: 16.2, bearing: p0.bearing, pitch: settings.tilt ? 52 : 0, padding: drivePadding() });
      Voice.say([{ t: 'y', k: 'ready' }]);
      if (kind === 'preview') {
        D.sim = E.createSimulator(S.route, { aLat: speedNumbers().aLat }); D.onRoute = true; D.acquired = true;   // the preview takes corners at the planned speeds
        let last = performance.now();
        D.timer = setInterval(() => {
          const now = performance.now(), dt = Math.min(0.5, (now - last) / 1000); last = now;
          const f = D.sim.step(dt * D.pace);
          onFix({ lat: f.lat, lon: f.lon, speed: f.speed, heading: f.heading, acc: 5, t: Date.now(), sim: true });
        }, 100);
      } else {
        banner('Waiting for GPS', true);
        Geo.start(onFix, onGeoError);
        D.timer = setInterval(tick, 200);
      }
    }
    D.watchdog = setInterval(gpsWatch, 1000);
    updateHud(0);
  }

  function drivePadding() {
    const land = app.clientWidth > app.clientHeight && app.clientHeight < 560;
    const h = app.clientHeight;
    return land ? { top: Math.round(h * 0.35), bottom: 20, left: Math.min(app.clientWidth * 0.46, 430) + 70, right: 10 }
      : { top: $('hud').offsetHeight + Math.round(h * 0.26), bottom: $('bar').offsetHeight + 30, left: 70, right: 10 };
  }

  function onGeoError(err) { D.geoErr = true; banner(err.message); if (err.code === 1) toast(err.message, null, null, 6000); }

  function gpsWatch() {
    if (D.kind === 'preview' || !D.kind) return;
    const age = Date.now() - D.lastFixAt;
    if (age > 7000 && D.gpsState !== 'lost') { D.gpsState = 'lost'; banner('GPS signal lost'); if (D.acquired) Voice.say([{ t: 'y', k: 'gpsLost' }], { priority: true }); }
  }

  function onFix(fix) {
    if (!D.kind) return;
    const now = Date.now();
    D.lastFixAt = now;
    if (D.geoErr) { D.geoErr = false; banner(null); }
    if (!fix.sim) {
      if (D.gpsState === 'lost') { D.gpsState = 'ok'; banner(null); if (D.acquired) Voice.say([{ t: 'y', k: 'gpsBack' }]); }
      if (fix.acc > 70) { D.weak = (D.weak || 0) + 1; if (D.weak === 6) { banner('GPS signal weak'); if (D.acquired) Voice.say([{ t: 'y', k: 'gpsWeak' }]); D.gpsState = 'weak'; } }
      else { if (D.gpsState === 'weak') { D.gpsState = 'ok'; banner(null); } D.weak = 0; }
    }
    D.fix = fix;
    if (D.kind === 'roam') return roamFix(fix, now);
    const m = D.matcher.update(fix), wasOn = D.onRoute;
    if (m.onRoute) {
      if (!D.onRoute) {
        D.onRoute = true; banner(null);
        if (D.acquired && D.offCount >= 4) Voice.say([{ t: 'y', k: 'onRoute' }]);
        D.sched.reset(m.s);
        D.rerouteGen++; D.rerouting = false;
      }
      D.acquired = true; D.offCount = 0;
      if (D.sStart == null) D.sStart = m.s;
      // Speed: the GPS's own figure, or progress along the road when it gives none. Acceleration lets the calls
      // allow for a car that is still gaining speed.
      const dt = wasOn && D.tFix ? (now - D.tFix) / 1000 : 0;
      let v = fix.speed;
      if (v == null) { const vd = dt > 0.2 && dt < 4 ? (m.s - D.s) / dt : -1; v = vd >= 0 && vd < 75 ? D.v * 0.4 + vd * 0.6 : (wasOn ? D.v : 0); }
      D.acc = dt > 0.2 && dt < 4 ? clamp((D.acc || 0) * 0.6 + (v - D.v) / dt * 0.4, -6, 4) : 0;
      D.s = m.s; D.v = v; D.tFix = now; D.bearing = m.bearing; D.pos = null;
      if (!fix.sim && fix.speed != null) learnCorner(m.s, fix.speed);
    } else {
      D.offCount++;
      D.v = fix.speed || 0; D.pos = fix;
      if (fix.heading != null && fix.speed > 1.5) D.bearing = fix.heading;
      if (D.onRoute && D.offCount >= 4) { D.onRoute = false; offRoute(fix); }
      else if (!D.acquired) {
        const p0 = D.route.pointAt(0);
        const d = E.haversine(fix.lat, fix.lon, p0.lat, p0.lon);
        banner('Head to the start, ' + fmtDist(d) + ' away', true);
      }
    }
    if (D.kind === 'preview') tick();
  }

  function offRoute(fix) {
    banner('Off route');
    Voice.say([{ t: 'y', k: 'offRoute' }], { priority: true });
    const gen = ++D.rerouteGen;
    D.rerouting = true;
    const attempt = async () => {
      if (gen !== D.rerouteGen || !D.kind || D.onRoute) return;
      const f = D.fix || fix;
      const remaining = D.points.filter((p, i) => i > 0 && (i === D.points.length - 1 || (D.route.checkpoints[i - 1] != null && D.route.checkpoints[i - 1] > D.s + 60)));
      try {
        const input = await Api.route([{ lat: f.lat, lon: f.lon }].concat(remaining), { backRoads: settings.backRoads, heading: f.speed > 2 ? f.heading : null });
        if (gen !== D.rerouteGen || !D.kind || D.onRoute) return;
        delete input.raw;
        D.points = [{ lat: f.lat, lon: f.lon }].concat(remaining);
        S.input = input;
        bindRoute(E.analyzeRoute(fullInput(input), analysisOpts()), null);
        D.onRoute = false; D.offCount = 0; D.rerouting = false; banner(null);
        Voice.say([{ t: 'y', k: 'reroute' }]);
        const live = () => gen === D.rerouteGen && D.kind && S.input === input;
        Api.attributes(input.coords, null, input.legEnds).then((r) => { if (!live()) return; input.edges = r.edges; rebindKeepingPlace(input); }).catch(() => {});
        Api.hazards(input.coords).then((h) => { if (!live()) return; input.hazards = h; rebindKeepingPlace(input); }).catch(() => {});
      } catch (err) {
        if (gen !== D.rerouteGen) return;
        banner(err.final ? 'Off route. No road found from here.' : 'Off route. No connection: notes resume when you rejoin.');
        setTimeout(attempt, 12000);
      }
    };
    attempt();
  }
  function rebindKeepingPlace(input) {
    const s = D.s, from = D.sStart;
    bindRoute(E.analyzeRoute(fullInput(input), analysisOpts()), s);
    D.sStart = from;
  }
  /** The route in the plan was rebuilt (its surface, limits or hazards arrived) while it is being driven: the drive
   *  takes the new notes from where it is, without repeating what was already called. */
  function driveRefresh() {
    if (!D.kind || D.kind === 'roam' || !D.route || !S.route || D.route === S.route || D.rerouting) return;
    if (Math.abs(D.route.length - S.route.length) > 1) return;   // not the same road any more
    const from = D.sStart;
    bindRoute(S.route, D.s, (n) => D.said.has(noteKey(n)));
    D.sStart = from;
    dbg('drive took the new notes: ' + S.route.notes.length);
  }
  /** What the driver does in corners, for the profile: the slowest real GPS speed inside each one. */
  function learnCorner(s, v) {
    const r = D.route;
    if (!profile.learn || !r || D.kind !== 'drive') return;
    const cs = r.corners;
    let c = D.learnC;
    if (c && s > c.c.s1 + 6) {
      const n = speedNumbers();
      if (!c.c.limited && (n.state === 'dry' || n.state === 'wet') && P.observe(profile, c.vMin, c.c.rEff, n.mu, n.f)) { saveProfile(); dbg('learned corner ' + c.c.rEff.toFixed(0) + ' m at ' + (c.vMin * 3.6).toFixed(0) + ' km/h'); }
      D.learnC = c = null;
    }
    while (D.ci < cs.length && cs[D.ci].s1 < s - 6) D.ci++;
    if (!c && D.ci < cs.length && s >= cs[D.ci].s0 && s <= cs[D.ci].s1) D.learnC = c = { c: cs[D.ci], vMin: Infinity };
    if (c && v < c.vMin) c.vMin = v;
  }
  /** The profile, the road state or the weather changed: every corner speed and the call timing follow. */
  function refreshSpeeds() {
    const o = speedOpts();
    if (S.route) E.cornerSpeeds(S.route, o);
    if (D.route && D.route !== S.route) E.cornerSpeeds(D.route, o);
    if (D.sched) D.sched.setOptions({ brake: speedNumbers().brake });
    if (D.roam) D.roam.setOptions({ notes: noteOptions(), speeds: o });
    if (S.mode === 'plan' && S.route) renderSheet();
  }

  function roamFix(fix, now) {
    const r = D.roam.update(fix);
    D.trail.push([fix.lon, fix.lat]); if (D.trail.length > 4000) D.trail.splice(0, 1000);
    if (D.trail.length % 5 === 0) pushTrail();
    D.v = fix.speed || 0; D.tFix = now;
    if (r.changed && r.route) {
      D.route = r.route; S.route = r.route;
      D.sched = E.createScheduler(r.route, schedOpts());
      D.sched.reset(r.s, (n) => D.roam.wasSpoken(n));
      pushRoute();
    }
    if (r.state === 'ok' && r.route) { D.onRoute = true; D.acquired = true; D.s = r.s; D.bearing = r.bearing; D.pos = null; D.roadName = r.roadName; D.roamLimit = r.limitKph; banner(null); }
    else { D.onRoute = false; D.pos = fix; if (fix.heading != null) D.bearing = fix.heading; banner(r.state === 'loading' ? 'Reading the roads around you' : r.state === 'nodata' ? 'No map data here yet' : 'Looking for your road', true); }
  }
  function pushTrail() { setData('trail', D.kind === 'roam' && D.trail.length > 1 ? { type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: D.trail } }] } : empty()); }

  function currentS() {
    if (D.kind === 'preview' || !D.onRoute) return D.s;
    const dt = clamp((Date.now() - D.tFix) / 1000, 0, 2);
    return Math.min(D.route ? D.route.length : 0, D.s + D.v * dt);
  }

  function tick() {
    if (!D.kind) return;
    const now = Date.now();
    const route = D.route;
    let s = D.s;
    if (route && D.onRoute) {
      s = currentS();
      const u = D.sched.update(s, D.v + Math.max(0, D.acc || 0) * 1.5, now);
      if (u) {
        const end = u.sEnd;
        u.notes.forEach((n) => D.said.add(noteKey(n)));
        if (D.roam) u.notes.forEach((n) => D.roam.markSpoken(n));
        Voice.say(u.tokens, { relevant: () => currentS() < end + 25 });
      }
      // The drive ends at the finish only after real progress along the route, so a loop that finishes where it
      // starts, or a poor first fix near the end, cannot end it at once.
      if (self.SNDebug && now - (D.lastDbg || 0) > 3000) { D.lastDbg = now; dbg(D.kind + ' s=' + Math.round(s) + '/' + Math.round(route.length) + ' v=' + (D.v * 3.6).toFixed(0) + 'km/h'); }
      const arrived = D.sStart != null && s - D.sStart >= Math.min(100, route.length * 0.3);
      if (D.kind !== 'roam' && !D.finished && arrived && s >= route.length - 12) { D.finished = true; setTimeout(() => finishDrive(), D.kind === 'preview' ? 1500 : 4000); }
    }
    // camera and screen: at most about 12 times a second
    if (now - D.lastUi < 80) return;
    D.lastUi = now;
    let lat, lon, brg = D.bearing;
    if (route && D.onRoute) { const p = route.pointAt(s); lat = p.lat; lon = p.lon; brg = p.bearing; }
    else if (D.pos) { lat = D.pos.lat; lon = D.pos.lon; }
    if (lat != null) {
      puck.setLngLat([lon, lat]).setRotation(brg);
      if (!puck._map) puck.addTo(map);
      if (D.follow) {
        D.camBearing = D.camBearing == null ? brg : D.camBearing + E.angleDiffDeg(D.camBearing, brg) * 0.22;
        const targetZoom = clamp(17.1 - D.v / 24, 15.3, 17.1);
        D.camZoom += (targetZoom - D.camZoom) * 0.08;
        map.jumpTo({ center: [lon, lat], bearing: D.camBearing, zoom: D.camZoom, pitch: settings.tilt ? 52 : 0, padding: drivePadding() });
      }
    }
    updateHud(s);
  }

  function setCall(c) {
    $('callGlyph').innerHTML = c.tile || '<div class="tile"></div>';
    $('callMain').textContent = c.main || '';
    $('callSub').textContent = c.sub || '';
    $('callDist').innerHTML = c.dist || '';
    const cs = $('callSpeed');
    cs.hidden = c.speed == null;
    if (c.speed != null) { cs.textContent = c.speed; cs.classList.toggle('over', !!c.over); }
    const cf = $('callFree');
    cf.hidden = c.free == null;
    if (c.free != null) cf.textContent = c.free;
  }
  function banner(msg, info) { const b = $('banner'); b.hidden = !msg; b.textContent = msg || ''; b.classList.toggle('info', !!info); }

  function updateHud(s) {
    const route = D.route;
    $('speedVal').textContent = speedOut(D.v);
    const lim = route && D.onRoute ? (route.limitAt(s) || (D.kind === 'roam' ? D.roamLimit : null)) : null;
    const lb = $('limit');
    lb.hidden = !lim;
    if (lim) { $('limitVal').textContent = limitOut(lim); lb.dataset.sign = (D.fix ? D.fix.lon : 0) < -25 ? 'rect' : 'round'; }
    $('bar').querySelector('.speed').classList.toggle('over', !!lim && D.v * 3.6 > lim + 4);
    const land = app.clientWidth > app.clientHeight && app.clientHeight < 560;
    const hudH = $('hud').offsetHeight;
    if (hudH !== D.hudH) { D.hudH = hudH; app.style.setProperty('--hud-h', hudH + 'px'); app.style.setProperty('--map-bottom', (land ? 0 : $('bar').offsetHeight) + 'px'); }
    if (!route) { drawStrip(0); return; }
    if (D.kind === 'roam') { $('progressFill').style.width = '0'; $('progressText').textContent = D.roadName || 'Free roam'; }
    else {
      $('progressFill').style.width = (clamp(s / route.length, 0, 1) * 100).toFixed(1) + '%';
      $('progressText').textContent = fmtDist(Math.max(0, route.length - s)) + ' to go';
    }
    if (D.onRoute && D.sched) {
      const up = D.sched.upcoming(s, 3);
      if (up.length) {
        const n = up[0], sc = splitCall(n), d = n.s - s;
        const caution = n.tokens.some((t) => t.t === 'caution');
        setCall({ tile: tileFor(n), main: sc.main, sub: (caution ? 'Caution' + (sc.sub ? ', ' : '') : '') + sc.sub, dist: d > 15 ? fmtDist(d).replace(/ (\S+)$/, '<small>$1</small>') : '<small>now</small>',
          speed: n.corner ? entryOut(n.corner) : null, free: n.corner ? freeOut(n.corner) : null, over: !!n.corner && n.corner.vEntry != null && D.v > n.corner.vEntry * 1.08 + 1 });
        $('then').innerHTML = up.slice(1).map((m) => { const c2 = splitCall(m); return '<div class="next">' + tileFor(m) + '<span>' + esc(c2.main) + '</span><small>' + fmtDist(Math.max(0, m.s - s)) + '</small></div>'; }).join('');
      } else { setCall({ main: D.kind === 'roam' ? 'Clear road' : 'Finish', sub: D.kind === 'roam' ? 'Nothing to call ahead' : '' }); $('then').innerHTML = ''; }
    }
    drawStrip(s);
  }

  /** The road ahead, straightened: corners bulge to their side, sized by how tight they are. */
  function drawStrip(s) {
    const c = $('strip');
    const w = c.clientWidth, h = c.clientHeight;
    if (!w || !h) return;
    const dpr = self.devicePixelRatio || 1;
    if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); }
    const g = c.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h);
    const route = D.route, mid = w / 2;
    const ahead = clamp(D.v * 24, 320, 900), y0 = h - 26, top = 10;
    const Y = (x) => y0 - (x - s) / ahead * (y0 - top);
    g.strokeStyle = css.rule; g.lineWidth = 3; g.lineCap = 'round';
    g.beginPath(); g.moveTo(mid, h - 8); g.lineTo(mid, top); g.stroke();

    if (route && D.onRoute) {
      const inRbt = (cn) => route.rbtSpans.some((sp) => cn.s0 < sp[1] + 10 && cn.s1 > sp[0] - 10);
      for (const cn of route.corners) {
        if (cn.s1 < s - 20 || cn.s0 > s + ahead) continue;
        if (cn.s1 < s - 20) continue;
        if (inRbt(cn)) continue;
        const a = clamp(Y(cn.s0), top, h - 8), b = clamp(Y(cn.s1), top, h - 8);
        const gr = cn.hairpin ? 7 : cn.grade;
        const amp = (cn.hairpin ? 1 : (7.5 - cn.grade) / 7) * (mid - 5) * (cn.dir === 'L' ? -1 : 1);
        const len = Math.max(a - b, 9), ym = (a + b) / 2;
        g.fillStyle = css['g' + gr];
        g.beginPath(); g.moveTo(mid, ym + len / 2); g.quadraticCurveTo(mid + amp * 2, ym, mid, ym - len / 2); g.closePath(); g.fill();
        if (len > 13) { g.fillStyle = css['g' + gr + 'i']; g.font = '800 11px Overpass, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(cn.hairpin ? 'H' : cn.square ? 'Sq' : String(cn.callGrade), mid + amp * 0.52, ym); }
      }
      g.textAlign = 'center'; g.textBaseline = 'middle'; g.font = '800 10px Overpass, sans-serif';
      for (const n of route.notes) {
        if (n.kind === 'corner' || n.s < s - 5 || n.s > s + ahead) continue;
        const y = Y(n.s);
        const nav = n.kind === 'nav';
        g.fillStyle = nav ? css.signal : css.card; g.strokeStyle = css.ink; g.lineWidth = 2;
        g.beginPath(); g.arc(mid, y, 8, 0, 6.3); g.fill(); if (!nav) g.stroke();
        const tk = n.tokens.find((t) => t.t === 'h' || t.t === 'n' || t.t === 'l');
        const lab = !tk ? '' : tk.t === 'l' ? '' : tk.t === 'n' ? ({ turnL: '←', turnR: '→', bearL: '←', bearR: '→', keepL: '←', keepR: '→', exitL: '←', exitR: '→', rbt: 'O', finish: 'F', checkpoint: '✓', uturn: 'U' }[tk.k] || '') : ({ bump: 'B', bumps: 'B', dip: 'D', rumble: 'R', chicane: 'S', narrows: 'N', camera: 'C', rail: 'X', grid: 'G', ford: 'W', tunnel: 'T', bridge: 'B', gravel: 'G', dirt: 'D', asphalt: 'A', rough: 'R' }[tk.k] || '!');
        g.fillStyle = nav ? '#fff' : css.ink; g.fillText(lab, mid, y + 0.5);
      }
    }
    // distance ticks along the right edge
    const unit = imperial() ? 0.9144 : 1, stepU = ahead / unit > 500 ? 200 : 100;
    g.font = '700 9.5px Overpass, sans-serif'; g.textAlign = 'right'; g.textBaseline = 'middle'; g.lineWidth = 1.5; g.strokeStyle = css.muted;
    for (let d = stepU; d * unit < ahead; d += stepU) {
      const y = Y(s + d * unit);
      if (y < top + 8) break;
      const label = String(d), tw = g.measureText(label).width;
      g.fillStyle = css.card; g.globalAlpha = 0.85; g.fillRect(w - 6 - tw - 2, y - 6, tw + 4, 12); g.globalAlpha = 1;
      g.fillStyle = css.muted; g.fillText(label, w - 5, y);
    }
    // you are here
    g.fillStyle = css.signal; g.beginPath(); g.moveTo(mid, y0 - 9); g.lineTo(mid + 8, y0 + 8); g.lineTo(mid, y0 + 4); g.lineTo(mid - 8, y0 + 8); g.closePath(); g.fill();
  }

  function setFollow(on) { D.follow = on; $('btnRecenter').hidden = on; }
  $('btnRecenter').addEventListener('click', () => { D.camBearing = null; setFollow(true); tick(); });
  $('btnMute').addEventListener('click', () => {
    const m = !Voice.options().muted;
    Voice.setOptions({ muted: m });
    if (m) Voice.stop();
    $('btnMute').setAttribute('aria-pressed', String(m));
    $('btnMute').innerHTML = icon(m ? 'mute' : 'sound');
    $('btnMute').setAttribute('aria-label', m ? 'Unmute voice' : 'Mute voice');
  });
  $('btnPace').addEventListener('click', () => { D.pace = D.pace >= 8 ? 1 : D.pace * 2; $('btnPace').textContent = D.pace + 'x'; });
  $('btnEnd').addEventListener('click', () => finishDrive(true));

  function finishDrive(byUser) {
    if (!D.kind) return;
    const kind = D.kind;
    D.kind = null;
    clearInterval(D.timer); clearInterval(D.watchdog); D.timer = null;
    Geo.stop(); Voice.stop(); Voice.setActive(false); releaseWake();
    D.sim = null; D.roam = null;
    if (puck) puck.remove();
    setData('trail', empty());
    S.mode = 'plan'; app.dataset.mode = 'plan';
    map.touchZoomRotate.disableRotation();
    if (kind === 'roam') { S.route = null; S.input = S.input && S.points.length > 1 ? S.input : null; analyze(); }
    else if (D.planInput && S.input !== D.planInput) { S.input = D.planInput; analyze(); }   // a reroute happened: show the planned route again
    map.resize();
    syncMarkers(); renderSheet();
    map.easeTo({ bearing: 0, pitch: 0, padding: { top: 0, bottom: 0, left: 0, right: 0 }, duration: 0 });
    if (S.route) fitRoute(false);
    if (!byUser && kind === 'drive') toast('Finish. Nice drive.');
  }

  // keep the screen awake while driving
  async function requestWake() {
    try {
      if (navigator.wakeLock) { D.wake = await navigator.wakeLock.request('screen'); D.wake.addEventListener('release', () => { D.wake = null; }); return; }
    } catch (e) { D.wake = null; }
    // Older phones, and some Home Screen web apps, refuse. Say so once: a locked screen stops the notes.
    if (D.kind && D.kind !== 'preview' && document.visibilityState === 'visible' && !D.wakeWarned) {
      D.wakeWarned = true;
      toast('This phone will not let the app keep the screen on. For the drive, set Auto-Lock to Never in the phone settings.', null, null, 9000);
    }
  }
  function releaseWake() { try { if (D.wake) D.wake.release(); } catch (e) { /* ignore */ } D.wake = null; }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && D.kind) { Voice.resume(); if (!D.wake) requestWake(); D.lastFixAt = Date.now(); }
  });
  self.addEventListener('resize', () => { if (S.mode === 'plan') setDetent(S.detent); });

  // ------------------------------------------------------------------ iPhone Home Screen height
  // A Home Screen web app on an iPhone can start, or come back from the keyboard or from another app, a status
  // bar short of the full screen, with a strip at the bottom that no layout can reach (WebKit bugs 313800 and
  // 237961). Two things are done about it. The page background matches the panel above the strip (see the
  // stylesheet), so the strip reads as part of the panel. And the page is measured again at the moments the height
  // goes missing, which wins it back on the iOS versions where that works.
  const iosApp = navigator.standalone === true;
  let healFails = 0, healTimer = null;
  function fullHeight() { const sc = self.screen || {}, a = sc.width || 0, b = sc.height || 0; return innerWidth > innerHeight ? Math.min(a, b) : Math.max(a, b); }
  function heightShort() { const full = fullHeight(); return full > 0 && innerHeight < full - 4; }
  function healViewport(why) {
    if (!iosApp || healFails >= 3 || !heightShort()) return;
    const el = document.activeElement;
    if (el && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) return; // the keyboard is up: not now
    const before = innerHeight, keep = [$('sheetBody'), $('panel').querySelector('.panel-body')].filter(Boolean).map((n) => [n, n.scrollTop]);
    app.style.display = 'none'; void app.offsetHeight; app.style.display = '';
    keep.forEach((k) => { k[0].scrollTop = k[1]; });
    if (map) map.resize();
    setTimeout(() => {
      if (heightShort()) healFails++; else healFails = 0;
      dbg('height after ' + why + ': ' + before + ' -> ' + innerHeight + ' of ' + fullHeight());
      if (S.mode === 'plan') setDetent(S.detent); else app.style.setProperty('--map-bottom', $('bar').offsetHeight + 'px');
      if (map) map.resize();
    }, 80);
  }
  function healSoon(why, ms) { if (!iosApp) return; clearTimeout(healTimer); healTimer = setTimeout(() => healViewport(why), ms); }
  $('q').addEventListener('blur', () => healSoon('keyboard', 220));
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') healSoon('return', 400); });
  self.addEventListener('resize', () => healSoon('resize', 500));
  self.addEventListener('orientationchange', () => healSoon('turn', 700));
  healSoon('start', 900);

  // speaking indicator
  Voice.on((type) => { if (type === 'start') $('call').classList.add('speaking'); else if (type === 'end' || type === 'drop') $('call').classList.remove('speaking'); });

  // ------------------------------------------------------------------ boot
  function firstRunNotice() {
    const body = openPanel('Before you drive', '<div class="notice"><p>Stage Notes reads the map, not the road. Calls can be wrong or missing, and they describe the shape of the road, not grip, traffic or weather.</p><p>Set your route before you move, keep your eyes on the road, and stay inside the limit.</p><button class="btn primary" id="okNotice">Understood</button></div>', 'modal');
    body.querySelector('#okNotice').onclick = () => {
      settings.seenNotice = true; saveSettings(); closePanel();
      if (!store.get('sn.view', null) && !S.points.length) locateMe();   // first visit: show the map where the driver is
    };
  }
  // What the Lookout layer (js/lookout-ui.js) may use of this app.
  const BASE = self.SN_BASE || '';
  self.SNApp = { $, esc, icon, store, app, base: BASE, openPanel, closePanel, toast, dbg, standalone,
    driveFix: () => (D.kind && D.kind !== 'preview' && D.fix) || null, lastLoc: () => S.myLoc || null,
    center: () => { if (S.route) { const p = S.route.pointAt(0); return { lat: p.lat, lon: p.lon, route: true }; } const v = store.get('sn.view', null); return v && v.zoom > 6 ? { lat: v.lat, lon: v.lon } : null; },
    route: () => (S.input && S.points.length > 1 ? packRoute() : null),
    dest: () => (S.points.length > 1 ? S.points[S.points.length - 1] : null) };

  function cleanHanded(v, depth) {
    if (v == null || typeof v === 'boolean') return v;
    if (typeof v === 'number') return isFinite(v) ? v : 0;
    if (typeof v === 'string') return v.length > 400000 ? '' : v.replace(/[<>]/g, '');
    if (typeof v !== 'object' || depth > 6) return null;
    if (Array.isArray(v)) return v.slice(0, 20000).map((x) => cleanHanded(x, depth + 1));
    const o = {};
    for (const k of Object.keys(v).slice(0, 60)) if (k !== '__proto__' && k !== 'constructor' && k !== 'prototype') o[k] = cleanHanded(v[k], depth + 1);
    return o;
  }

  function boot() {
    applyTheme(true);
    // A route handed over in the address (from the Home Screen app to the Safari page) becomes the session.
    // It comes from outside the app, so it is checked like any other outside data before it is kept. A long route
    // arrives as its chosen points only and is worked out again here.
    const handed = /^#r=([A-Za-z0-9_-]+)$/.exec(location.hash);
    let handedPts = null;
    if (handed) {
      try {
        const d = cleanHanded(JSON.parse(decodeURIComponent(escape(atob(handed[1].replace(/-/g, '+').replace(/_/g, '/'))))), 0);
        const label = (x) => (typeof x === 'string' && x ? x.slice(0, 120) : null);
        const pts = (d && Array.isArray(d.points) ? d.points : []).filter((q) => q && typeof q.lat === 'number' && typeof q.lon === 'number' && Math.abs(q.lat) <= 90 && Math.abs(q.lon) <= 180)
          .slice(0, 25).map((q) => ({ lat: q.lat, lon: q.lon, name: label(q.name) }));
        if (pts.length > 1) {
          d.points = pts; d.name = label(d.name);
          if (typeof d.poly === 'string' && /^[?-~]+$/.test(d.poly)) store.set('sn.session', d); else handedPts = pts;
        }
      } catch (e) { /* not a route */ }
      try { history.replaceState(null, '', location.pathname + location.search); } catch (e) { /* ignore */ }
    }
    Voice.init({ basePath: BASE + 'voice/' });
    applyVoiceSettings();
    initMap();
    const sess = handedPts ? null : store.get('sn.session', null);
    if (handedPts) {
      const go = () => { S.points = handedPts; pointsChanged(); };
      store.del('sn.session'); renderSheet();
      if (noMap) go(); else map.once('load', go);
    } else if (sess && sess.poly) { try { unpackRoute(sess); map.once('load', () => fitRoute(false)); } catch (e) { store.del('sn.session'); renderSheet(); } }
    else renderSheet();
    if (!settings.seenNotice) firstRunNotice();
    if ('serviceWorker' in navigator && (location.protocol === 'https:' || /[?&]sw=1/.test(location.search))) navigator.serviceWorker.register(BASE + 'sw.js').catch(() => {});
  }
  boot();
})();
