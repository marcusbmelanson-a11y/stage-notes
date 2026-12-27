"""Music and apps: Spotify sign-in (authorization code with PKCE), playlists, play on a device, token renewal,
a playlist that starts with a drive, and the links to Waze, Spotify and a Shortcut. Spotify is answered locally."""
import json, sys, re, hashlib, base64
from urllib.parse import urlparse, parse_qs
sys.path.insert(0, '/home/claude/stagenotes/test')
from e2e_quick import *
from e2e_drive import build_route

R = {}; checks = []
def check(name, cond, detail=''):
    checks.append((name, bool(cond)))
    if not cond: print('  FAIL: ' + name + ' ' + str(detail)[:600])
J = {'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*'}

with sync_playwright() as p:
    b, ctx, page, logs = launch(p)
    auth = {}; tokens = []; calls = []; S = {'token': 'AT1', 'nodevice': True, 'on': True}
    def authorize(route):
        q = parse_qs(urlparse(route.request.url).query); auth.update({k: v[0] for k, v in q.items()})
        route.fulfill(status=302, headers={'location': q['redirect_uri'][0] + '?code=CODE1&state=' + q['state'][0]})
    def token(route):
        if route.request.method == 'OPTIONS': return route.fulfill(status=204, headers=J)
        body = {k: v[0] for k, v in parse_qs(route.request.post_data or '').items()}; tokens.append(body)
        if body.get('grant_type') == 'refresh_token': S['token'] = 'AT2'
        route.fulfill(status=200, content_type='application/json', headers=J, body=json.dumps({'access_token': S['token'], 'refresh_token': 'RT1' if body.get('grant_type') == 'authorization_code' else 'RT2', 'expires_in': 3600}))
    def api(route):
        r = route.request
        if r.method == 'OPTIONS': return route.fulfill(status=204, headers=J)
        path = r.url.split('/v1')[1]; calls.append((r.method, path, r.headers.get('authorization'), r.post_data))
        ok = lambda body: route.fulfill(status=200, content_type='application/json', headers=J, body=json.dumps(body))
        if r.headers.get('authorization') != 'Bearer ' + S['token']: return route.fulfill(status=401, content_type='application/json', headers=J, body=json.dumps({'error': {'status': 401, 'message': 'The access token expired'}}))
        if path == '/me/player': return ok({'is_playing': S['on'], 'item': {'name': 'Song A', 'artists': [{'name': 'Artist X'}, {'name': 'Artist Y'}]}, 'device': {'name': 'iPhone'}})
        if path.startswith('/me/playlists'): return ok({'items': [{'name': 'Drive <mix>', 'uri': 'spotify:playlist:AAA111', 'items': {'total': 42}}, {'name': 'Calm', 'uri': 'spotify:playlist:BBB222', 'tracks': {'total': 9}}, None]})
        if path == '/me/player/devices': return ok({'devices': [{'id': 'dev1', 'name': 'iPhone', 'type': 'Smartphone', 'is_active': False}]})
        if path == '/me/player/play' and S['nodevice']: return route.fulfill(status=404, content_type='application/json', headers=J, body=json.dumps({'error': {'status': 404, 'message': 'Player command failed: No active device found', 'reason': 'NO_ACTIVE_DEVICE'}}))
        if path == '/me/player/pause': S['on'] = False
        route.fulfill(status=204, headers=J)
    ctx.route('https://accounts.spotify.com/authorize**', authorize); ctx.route('https://accounts.spotify.com/api/token', token); ctx.route('https://api.spotify.com/**', api)
    ctx.add_init_script("try { if (!localStorage.getItem('sn.settings')) localStorage.setItem('sn.settings', JSON.stringify({soundChecked: true, seenNotice: true, voice: 'system'})); } catch (e) {}")
    page.goto(BASE + '/app/index.html'); wait_map(page)

    # 1. before connecting
    page.locator('.plan-only [data-music]').click(); page.wait_for_selector('#muId')
    setup = page.evaluate("({ redirect: document.getElementById('muRedirect').textContent, apps: [...document.querySelectorAll('.apps a')].map(a => a.getAttribute('href')), title: document.querySelector('#panel h2').textContent })")
    check('setup names the address to register and links the apps', setup['redirect'] == BASE + '/app/index.html' and setup['apps'] == ['https://waze.com/ul?navigate=no', 'https://open.spotify.com/', 'shortcuts://run-shortcut?name=Drive'] and setup['title'] == 'Music and apps', setup)

    # 2. sign-in with PKCE
    page.locator('#muId').fill('abc 123-XYZ'); page.locator('[data-mu=connect]').click()
    page.wait_for_function("document.querySelector('.mu-now') && /Song A/.test(document.querySelector('.mu-now').innerText)", timeout=10000)
    t = tokens[0] if tokens else {}
    want = base64.urlsafe_b64encode(hashlib.sha256(t.get('code_verifier', '').encode()).digest()).decode().rstrip('=')
    check('authorize request', auth.get('client_id') == 'abc123XYZ' and auth.get('response_type') == 'code' and auth.get('code_challenge_method') == 'S256' and auth.get('redirect_uri') == BASE + '/app/index.html' and 'user-modify-playback-state' in auth.get('scope', '') and len(auth.get('state', '')) >= 12, auth)
    check('code exchanged with the matching verifier', t.get('grant_type') == 'authorization_code' and t.get('code') == 'CODE1' and t.get('client_id') == 'abc123XYZ' and t.get('redirect_uri') == BASE + '/app/index.html' and len(t.get('code_verifier', '')) >= 43 and want == auth.get('code_challenge'), [t, want])
    now = page.evaluate("({ url: location.href, text: document.querySelector('#panel .panel-body').innerText, lists: [...document.querySelectorAll('.mu-lists li')].map(li => li.innerText.replace(/\\n/g, ' ')), tags: document.querySelectorAll('.mu-lists mix').length, pkce: localStorage.getItem('sn.music.pkce') })")
    check('address cleaned, sign-in data dropped', now['url'] == BASE + '/app/index.html' and now['pkce'] is None, now['url'])
    check('what is playing and the playlists', 'Song A' in now['text'] and 'Artist X, Artist Y' in now['text'] and 'Pause' in now['text'] and now['lists'] == ['Drive <mix> 42 songs', 'Calm 9 songs'] and now['tags'] == 0, now['lists'])
    check('every request carries the token', calls and all(c[2] == 'Bearer AT1' for c in calls), calls[:3])

    # 3. play a playlist when nothing is active yet: it finds the phone
    del calls[:]
    def unlock(): S['nodevice'] = False
    page.locator('.mu-lists button').first.click(); page.wait_for_timeout(300)
    seq = [(c[0], c[1]) for c in calls][:2]
    S['nodevice'] = False
    page.wait_for_timeout(1500)
    steps = [c for c in calls if (c[0], c[1]) != ('GET', '/me/player')]; seq = [(c[0], c[1]) for c in steps]
    check('no active device: asks for devices, then plays on the phone', seq[:3] == [('PUT', '/me/player/play'), ('GET', '/me/player/devices'), ('PUT', '/me/player/play?device_id=dev1')] and json.loads(steps[0][3]) == {'context_uri': 'spotify:playlist:AAA111'} and json.loads(steps[2][3]) == {'context_uri': 'spotify:playlist:AAA111'}, seq)
    page.locator('[data-mu=toggle]').click(); page.wait_for_timeout(1300)
    check('pause', ('PUT', '/me/player/pause') in [(c[0], c[1]) for c in calls] and 'Play' in page.evaluate("document.querySelector('[data-mu=toggle]').textContent"))
    page.locator('[data-mu=auto]').click(); page.wait_for_timeout(200)
    kept = page.evaluate("JSON.parse(localStorage.getItem('sn.music'))")
    check('the chosen playlist is remembered to start with a drive', kept['auto'] is True and kept['uri'] == 'spotify:playlist:AAA111' and kept['uriName'] == 'Drive <mix>' and 'starts with a drive' in page.evaluate("document.querySelector('.mu-lists').innerText"), kept)
    page.screenshot(path=OUT + '/98-music.png')
    page.locator('#panel [data-close]').click()

    # 4. token renewal after it has run out
    page.evaluate("(() => { const t = JSON.parse(localStorage.getItem('sn.music.tok')); t.exp = Date.now() - 1000; localStorage.setItem('sn.music.tok', JSON.stringify(t)); })()")
    page.reload(); wait_map(page); del calls[:]
    page.locator('.plan-only [data-music]').click(); page.wait_for_function("document.querySelector('.mu-now') && /Song A/.test(document.querySelector('.mu-now').innerText)", timeout=8000)
    check('an expired token is renewed quietly', tokens[-1].get('grant_type') == 'refresh_token' and tokens[-1].get('refresh_token') == 'RT1' and calls and all(c[2] == 'Bearer AT2' for c in calls) and page.evaluate("JSON.parse(localStorage.getItem('sn.music.tok')).refresh") == 'RT2', [tokens[-1], calls[:2]])
    page.locator('#panel [data-close]').click()

    # 5. a drive starts the playlist; the links know the finish
    build_route(page, (42.5556, 1.5332), (42.5672, 1.5975)); del calls[:]
    page.locator('.plan-only [data-music]').click(); page.wait_for_selector('.apps a')
    apps = page.evaluate("[...document.querySelectorAll('.apps a')].map(a => a.getAttribute('href'))")
    check('Waze goes to the finish, Spotify to the playlist', re.match(r'^https://waze\.com/ul\?ll=42\.56\d+%2C1\.59\d+&navigate=yes$', apps[0]) and apps[1] == 'https://open.spotify.com/playlist/AAA111', apps)
    page.locator('#panel [data-close]').click(); del calls[:]
    page.locator('[data-act=drive]').click(); page.wait_for_timeout(1500)
    check('starting a drive starts the playlist', any(c[0] == 'PUT' and c[1].startswith('/me/player/play') and json.loads(c[3] or '{}') == {'context_uri': 'spotify:playlist:AAA111'} for c in calls) and page.evaluate("document.getElementById('app').dataset.mode") != 'plan', [(c[0], c[1]) for c in calls])
    page.locator('.drive-only [data-music]').click(); page.wait_for_selector('[data-mu=off]')
    page.locator('[data-mu=off]').click(); page.wait_for_selector('#muId')
    check('disconnect forgets the tokens', page.evaluate("localStorage.getItem('sn.music.tok')") is None)
    errs = [l for l in logs if l[0] == 'pageerror']
    check('no script errors', not errs, errs[:3])
    b.close()

good = all(c for _, c in checks)
print(json.dumps(R, indent=1, default=str)[:900])
print('%d of %d music checks passed' % (sum(1 for _, c in checks if c), len(checks)) if good else 'MUSIC CHECK FAILED: ' + ', '.join(nm for nm, c in checks if not c))
sys.exit(0 if good else 1)
