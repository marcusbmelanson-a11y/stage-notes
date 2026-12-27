/* Stage Notes: music and the other apps of a drive.
 *
 * Spotify is steered from inside the app through Spotify's own Web API, so choosing a playlist does not mean
 * leaving the notes. Spotify asks two things for that: a Premium account, and a free "app" entry of your own in
 * its developer dashboard, whose Client ID is pasted here once. Nothing is sent anywhere but to Spotify, and the
 * sign-in happens on Spotify's own page.
 *
 * Waze, Spotify and an iPhone Shortcut can be opened from here. A web page cannot start other apps by itself:
 * the Shortcut does that, and the phone can run it by itself when it connects to the car.
 */
(function () {
  'use strict';
  const A = self.SNApp;
  if (!A) return;
  const $ = A.$, esc = A.esc, store = A.store, C = (self.SN_CONFIG || {}).spotify || {};
  const AUTH = C.auth || 'https://accounts.spotify.com', API = C.api || 'https://api.spotify.com/v1';
  const SCOPES = 'user-read-playback-state user-modify-playback-state user-read-currently-playing playlist-read-private playlist-read-collaborative';
  let cfg = Object.assign({ clientId: '', shortcut: 'Drive', auto: false, uri: '', uriName: '' }, store.get('sn.music', {}));
  let tok = store.get('sn.music.tok', null);
  const save = () => store.set('sn.music', cfg);
  const here = () => location.origin + location.pathname;
  const b64url = (buf) => btoa(String.fromCharCode.apply(null, new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const rand = (n) => { const a = new Uint8Array(n); crypto.getRandomValues(a); return b64url(a.buffer); };
  let state = { playing: null, lists: null, err: '', busy: false, device: '' };

  // ------------------------------------------------------------------ signing in (authorization code with PKCE)
  async function connect() {
    if (!cfg.clientId) return;
    const verifier = rand(48), st = rand(12);
    const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
    store.set('sn.music.pkce', { verifier, st, t: Date.now(), back: here() });
    location.href = AUTH + '/authorize?client_id=' + encodeURIComponent(cfg.clientId) + '&response_type=code&redirect_uri=' + encodeURIComponent(here()) +
      '&code_challenge_method=S256&code_challenge=' + challenge + '&state=' + st + '&scope=' + encodeURIComponent(SCOPES);
  }
  async function token(params) {
    const r = await fetch(AUTH + '/api/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(Object.assign({ client_id: cfg.clientId }, params)).toString() });
    if (!r.ok) throw new Error('Spotify did not accept the sign-in (' + r.status + ').');
    const j = await r.json();
    tok = { access: j.access_token, refresh: j.refresh_token || (tok && tok.refresh) || '', exp: Date.now() + (j.expires_in || 3600) * 1000 };
    store.set('sn.music.tok', tok);
  }
  /** Back from Spotify's sign-in page with a code in the address. */
  async function finishSignIn() {
    const q = new URLSearchParams(location.search), code = q.get('code'), st = q.get('state'), err = q.get('error');
    if (!code && !err) return;
    const p = store.get('sn.music.pkce', null);
    try { history.replaceState(null, '', location.pathname); } catch (e) { /* ignore */ }
    if (!p || p.st !== st) return;            // not ours: some other code in the address
    store.del('sn.music.pkce');
    if (err) { A.toast('Spotify sign-in was cancelled.'); return; }
    try { await token({ grant_type: 'authorization_code', code, redirect_uri: p.back, code_verifier: p.verifier }); A.toast('Spotify is connected.'); setTimeout(open, 400); }
    catch (e) { A.toast(e.message); }
  }
  function disconnect() { tok = null; store.del('sn.music.tok'); state = { playing: null, lists: null, err: '', busy: false, device: '' }; render(); }

  // ------------------------------------------------------------------ talking to Spotify
  async function api(method, path, body, again) {
    if (!tok) throw new Error('Not connected.');
    if (tok.exp < Date.now() + 60000 && tok.refresh) await token({ grant_type: 'refresh_token', refresh_token: tok.refresh });
    const r = await fetch(API + path, { method, headers: Object.assign({ Authorization: 'Bearer ' + tok.access }, body ? { 'Content-Type': 'application/json' } : {}), body: body ? JSON.stringify(body) : undefined });
    if (r.status === 401 && !again && tok.refresh) { await token({ grant_type: 'refresh_token', refresh_token: tok.refresh }); return api(method, path, body, true); }
    if (r.status === 204 || r.status === 202) return null;
    let j = null; try { j = await r.json(); } catch (e) { /* no body */ }
    if (!r.ok) {
      const reason = j && j.error && (j.error.reason || j.error.message) || '';
      const e = new Error(r.status === 403 && /PREMIUM/i.test(reason) ? 'Spotify only lets Premium accounts be steered from another app.' : r.status === 404 && /NO_ACTIVE_DEVICE/i.test(reason) ? 'nodevice' : r.status === 401 ? 'Spotify asks you to connect again.' : 'Spotify said: ' + (reason || r.status));
      e.status = r.status; throw e;
    }
    return j;
  }
  /** A device to play on: the one already active, else this phone, else the first there is. */
  async function device() {
    const d = ((await api('GET', '/me/player/devices')) || {}).devices || [];
    const pick = d.find((x) => x.is_active) || d.find((x) => /smartphone/i.test(x.type || '')) || d[0];
    state.device = pick ? pick.name : '';
    return pick ? pick.id : null;
  }
  async function play(uri) {
    const go = (id) => api('PUT', '/me/player/play' + (id ? '?device_id=' + encodeURIComponent(id) : ''), uri ? { context_uri: uri } : undefined);
    try { await go(null); }
    catch (e) {
      if (e.message !== 'nodevice') throw e;
      const id = await device();
      if (!id) throw new Error('Spotify is not running anywhere. Open the Spotify app once, then come back.');
      await go(id);
    }
  }
  async function refresh() {
    if (!tok) return;
    try {
      const p = await api('GET', '/me/player');
      state.playing = p && p.item ? { name: p.item.name, by: (p.item.artists || []).map((a) => a.name).join(', '), on: !!p.is_playing } : null;
      state.device = p && p.device ? p.device.name : state.device;
      if (!state.lists) state.lists = (((await api('GET', '/me/playlists?limit=40')) || {}).items || []).filter(Boolean).map((l) => ({ name: l.name, uri: l.uri, n: (l.items && l.items.total) || (l.tracks && l.tracks.total) || null }));
      state.err = '';
    } catch (e) { state.err = e.message === 'nodevice' ? '' : e.message; if (e.status === 401 && !tok.refresh) tok = null; }
    render();
  }
  async function act(fn) {
    if (state.busy) return;
    state.busy = true; state.err = '';
    try { await fn(); } catch (e) { state.err = e.message === 'nodevice' ? 'Spotify is not running anywhere. Open the Spotify app once, then come back.' : e.message; }
    state.busy = false;
    setTimeout(refresh, 700);
    render();
  }

  // ------------------------------------------------------------------ the other apps
  /** Links that open Waze at the route's finish, Spotify, and the driver's own Shortcut. */
  function launchRow() {
    const d = A.dest && A.dest();
    const waze = 'https://waze.com/ul?' + (d ? 'll=' + d.lat.toFixed(6) + '%2C' + d.lon.toFixed(6) + '&navigate=yes' : 'navigate=no');
    return '<div class="lk-row apps"><a class="btn line" href="' + waze + '" target="_blank" rel="noopener" data-app="waze">Waze' + (d ? ' to the finish' : '') + '</a>' +
      '<a class="btn line" href="' + esc(cfg.uri && /^spotify:playlist:[A-Za-z0-9]+$/.test(cfg.uri) ? 'https://open.spotify.com/playlist/' + cfg.uri.split(':')[2] : 'https://open.spotify.com/') + '" target="_blank" rel="noopener" data-app="spotify">Spotify</a>' +
      (cfg.shortcut ? '<a class="btn line" href="shortcuts://run-shortcut?name=' + encodeURIComponent(cfg.shortcut) + '" data-app="shortcut">Run "' + esc(cfg.shortcut) + '"</a>' : '') + '</div>';
  }

  // ------------------------------------------------------------------ the panel
  const body = () => { const b = document.querySelector('#panel .panel-body[data-music]'); return b && !$('panel').hidden ? b : null; };
  function html() {
    let h = '';
    if (tok) {
      const p = state.playing;
      h += '<div class="mu-now"><b>' + (p ? esc(p.name) : 'Nothing playing') + '</b><span>' + (p ? esc(p.by) : state.device ? 'Ready on ' + esc(state.device) : 'Open Spotify once so it can be steered from here.') + '</span></div>' +
        '<div class="lk-row mu-keys"><button class="btn line" data-mu="prev" aria-label="Previous">\u23EE</button><button class="btn primary" data-mu="toggle">' + (p && p.on ? 'Pause' : 'Play') + '</button><button class="btn line" data-mu="next" aria-label="Next">\u23ED</button></div>';
      if (state.err) h += '<p class="fine"><b>' + esc(state.err) + '</b></p>';
      h += '<h3>Your playlists</h3>' + (state.lists ? (state.lists.length ? '<ul class="mu-lists">' + state.lists.map((l, i) => '<li><button data-mu="list" data-i="' + i + '"><b>' + esc(l.name) + '</b>' + (l.n ? '<span>' + l.n + ' songs</span>' : '') + (cfg.uri === l.uri ? '<i>starts with a drive</i>' : '') + '</button></li>').join('') + '</ul>' : '<p class="fine">No playlists in this account.</p>') : '<p class="fine">Loading…</p>') +
        '<div class="field"><span>Start it with a drive<small>' + (cfg.uriName ? 'Plays "' + esc(cfg.uriName) + '" when you start a drive. Tap a playlist to change it.' : 'Tap a playlist, then switch this on: it starts when a drive starts.') + '</small></span><button class="switch" role="switch" data-mu="auto" aria-checked="' + !!cfg.auto + '" aria-label="Start with a drive"></button></div>' +
        '<div class="lk-row"><button class="btn line" data-mu="off">Disconnect Spotify</button></div>';
    } else {
      h += '<p><b>Spotify inside Stage Notes.</b> Choose playlists and skip songs without leaving the notes. Spotify asks for two things: a Premium account, and a free entry of your own in its developer dashboard.</p>' +
        '<ol class="mu-steps"><li>Open <a href="https://developer.spotify.com/dashboard" target="_blank" rel="noopener">developer.spotify.com/dashboard</a>, sign in and choose Create app. Tick Web API.</li>' +
        '<li>Under Redirect URIs add this address exactly:<br><code id="muRedirect">' + esc(here()) + '</code> <button class="btn line small" data-mu="copy">Copy</button></li>' +
        '<li>Copy the app\'s Client ID and paste it here:</li></ol>' +
        '<input class="pf-in wide" id="muId" inputmode="text" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="Client ID" value="' + esc(cfg.clientId) + '">' +
        '<div class="lk-row"><button class="btn primary" data-mu="connect">Connect Spotify</button></div>' +
        '<p class="fine">You sign in on Spotify\'s own page. This app never sees your password, and what it is allowed to do is listed there: see what is playing, start, pause, skip, and read your playlists. The Home Screen app and the Lookout page in Safari each need their own address in step 2.</p>';
    }
    h += '<h3>Other apps</h3>' + launchRow() +
      '<div class="field"><span>Shortcut name<small>A Shortcut on your iPhone that opens the apps you drive with. The button above runs it.</small></span><input class="pf-in" id="muShortcut" value="' + esc(cfg.shortcut) + '" autocomplete="off"></div>' +
      '<details class="mu-how"><summary>How to make the shortcut</summary><ol class="mu-steps">' +
      '<li>Tap New shortcut below. In the editor, tap the name at the top, choose Rename and call it <b>' + esc(cfg.shortcut || 'Drive') + '</b>.</li>' +
      '<li>Add these seven actions, in this order, from the search box at the bottom: <b>Open App</b> (choose your detector\'s app), <b>Wait</b> (3 seconds), <b>Open App</b> (Waze), <b>Wait</b> (2 seconds), <b>Open App</b> (Spotify), <b>Wait</b> (2 seconds), <b>Go to Home Screen</b>. Tap Done.</li>' +
      '<li>To have the phone run it by itself: in Shortcuts open the Automation tab, tap the plus, choose Bluetooth or CarPlay, pick your car, choose Run Immediately, then pick the shortcut.</li>' +
      '<li>Unlock the phone as you get in: an iPhone will not open apps while it is locked. When the three apps have opened, tap Stage Notes.</li></ol>' +
      '<div class="lk-row"><a class="btn line" href="shortcuts://create-shortcut">New shortcut</a></div></details>' +
      '<p class="fine">A web page cannot start other apps by itself, and an iPhone only accepts shortcut files signed by a Mac or by iCloud, so this one is made by hand, once. Stage Notes itself has to be the app in front, or its notes stop.</p>';
    return h;
  }
  let shown = '';
  function render() {
    const b = body();
    if (!b) return;
    const el = document.activeElement;
    if (el && b.contains(el) && el.tagName === 'INPUT') return;   // do not pull a field away while it is being typed in
    const h = html();
    if (h !== shown) { const st = b.scrollTop; b.innerHTML = shown = h; b.scrollTop = st; }
  }
  let poll = null;
  function open() {
    const b = A.openPanel('Music and apps', '');
    b.dataset.music = '1'; shown = '';
    b.addEventListener('click', (e) => {
      const t = e.target.closest('[data-mu]');
      if (!t) return;
      const k = t.dataset.mu;
      if (k === 'connect') { cfg.clientId = ($('muId').value || '').trim().replace(/[^A-Za-z0-9]/g, '').slice(0, 64); save(); if (cfg.clientId) connect(); else A.toast('Paste the Client ID first.'); }
      else if (k === 'copy') (navigator.clipboard ? navigator.clipboard.writeText(here()) : Promise.reject()).then(() => A.toast('Copied.'), () => A.toast(here(), null, null, 9000));
      else if (k === 'off') disconnect();
      else if (k === 'toggle') act(() => (state.playing && state.playing.on ? api('PUT', '/me/player/pause') : play(null)));
      else if (k === 'next') act(() => api('POST', '/me/player/next'));
      else if (k === 'prev') act(() => api('POST', '/me/player/previous'));
      else if (k === 'list') { const l = state.lists[+t.dataset.i]; cfg.uri = l.uri; cfg.uriName = l.name; save(); act(() => play(l.uri)); }
      else if (k === 'auto') { cfg.auto = !cfg.auto; save(); render(); }
    });
    b.addEventListener('change', (e) => { if (e.target.id === 'muShortcut') { cfg.shortcut = e.target.value.trim().slice(0, 60); save(); shown = ''; setTimeout(render, 0); } });
    render();
    if (tok) refresh();
    clearInterval(poll);
    poll = setInterval(() => { if (!body()) { clearInterval(poll); poll = null; } else if (tok && document.visibilityState === 'visible') refresh(); }, 10000);
  }
  document.addEventListener('click', (e) => { if (e.target.closest('[data-music]')) open(); });
  self.SNMusic = { open, launchRow, connected: () => !!tok,
    /** A drive has started: the chosen playlist starts with it, when asked to. */
    driveStarted() { if (tok && cfg.auto && cfg.uri) play(cfg.uri).catch((e) => A.dbg('music: ' + e.message)); } };
  finishSignIn();
})();
