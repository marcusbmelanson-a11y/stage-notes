"""Lookout: the Safari page loads with its own name and paths, waits for the first-run notice, scans through a stand-in
for the Bluetooth extension, raises gear, vehicle, aircraft and remembered-place alerts, and takes a route handed over
from the Home Screen app. The aircraft feeds are answered locally: the first one fails, to exercise the fallback."""
import json, sys, re, time
sys.path.insert(0, '/home/claude/stagenotes/test')
from e2e_quick import *

DAY = 86400000
BLE = """
window.__ble = { listeners: new Set(), scans: 0, stops: 0, fail: false, opts: null };
if (window.SN_CONFIG) delete window.SN_CONFIG.aircraft;
(function () {
  const bt = {
    addEventListener(n, f) { if (n === 'advertisementreceived') window.__ble.listeners.add(f); },
    removeEventListener(n, f) { window.__ble.listeners.delete(f); },
    requestLEScan(o) { window.__ble.opts = o || null; if (window.__ble.fail) return Promise.reject(new Error('User has not enabled Web Bluetooth for this origin.'));
      window.__ble.scans++; return Promise.resolve({ active: true, stop() { window.__ble.stops++; } }); },
    requestDevice() { return Promise.reject(new Error('not used')); }
  };
  try { Object.defineProperty(Navigator.prototype, 'bluetooth', { get: () => bt, configurable: true }); } catch (e) { navigator.bluetooth = bt; }
  const dv = (a) => new DataView(new Uint8Array(a).buffer);
  window.__alerts = [];
  document.addEventListener('DOMContentLoaded', () => { const el = document.getElementById('lkAlert'); if (!el) return;
    new MutationObserver(() => { if (!el.hidden && el.innerText && window.__alerts[window.__alerts.length - 1] !== el.innerText) window.__alerts.push(el.innerText); }).observe(el, { childList: true, subtree: true, characterData: true, attributes: true }); });
  window.__adv = (o) => { const ev = { device: { id: o.id, name: o.name || null }, name: o.name, rssi: o.rssi, txPower: o.tx, uuids: o.uuids || [],
    manufacturerData: new Map(Object.entries(o.mfr || {}).map(([k, v]) => [+k, dv(v)])), serviceData: new Map(Object.entries(o.svc || {}).map(([k, v]) => [k, dv(v)])) };
    window.__ble.listeners.forEach((f) => f(ev)); };
})();
"""
OLD = "try { const t = Date.now(); localStorage.setItem('sn.lookout.log', JSON.stringify([{t: t - 9 * %d, lat: 42.5557, lon: 1.5333, k: 'gear', label: 'Axon body camera'}, {t: t - 2 * %d, lat: 42.5556, lon: 1.5331, k: 'gear', label: 'Axon body camera'}])); } catch (e) {}" % (DAY, DAY)
STANDALONE = "try { Object.defineProperty(Navigator.prototype, 'standalone', { get: () => true, configurable: true }); } catch (e) {}"
FEED = {'ac': [{'hex': 'c050d1', 'flight': 'CGEPS', 'lat': 42.60, 'lon': 1.52, 'alt_baro': 3200, 'gs': 80}, {'hex': 'a0b1c2', 'lat': 42.57, 'lon': 1.51, 'alt_baro': 12000}]}
R = {}
checks = []
def check(name, cond, detail=''):
    checks.append((name, bool(cond)))
    if not cond: print('  FAIL: ' + name + ' ' + str(detail)[:400])

with sync_playwright() as p:
    b, ctx, page, logs = launch(p)
    ctx.add_init_script(BLE)
    feeds = []
    def feed(route):
        feeds.append(route.request.url)
        if 'adsb.fi' not in route.request.url: route.abort()
        else: route.fulfill(status=200, content_type='application/json', headers={'access-control-allow-origin': '*'}, body=json.dumps({'aircraft': FEED['ac'], 'resultCount': 2}))
    for host in ('https://opensky-network.org/**', 'https://api.adsb.lol/**', 'https://opendata.adsb.fi/**'): ctx.route(host, feed)
    bad = []
    page.on('response', lambda r: bad.append((r.status, r.url)) if r.status >= 400 and r.url.startswith(BASE) else None)
    page.add_init_script(OLD)

    # 1. the Safari page: own title, no Home Screen app tags, assets found one folder up, notice first
    page.goto(BASE + '/app/lookout/index.html'); page.wait_for_timeout(1800)
    head = page.evaluate("() => ({ title: document.title, manifest: !!document.querySelector('link[rel=manifest]'), capable: !!document.querySelector('meta[name=apple-mobile-web-app-capable]'), icon: document.querySelector('link[rel=apple-touch-icon]').href, map: !!document.querySelector('.maplibregl-canvas'), panel: (document.querySelector('#panel h2') || {}).textContent || '', base: window.SN_BASE })")
    check('page identity', head['title'] == 'Lookout' and not head['manifest'] and not head['capable'] and head['icon'].endswith('/app/icons/lookout-180.png') and head['base'] == '../', head)
    check('map drawn from the shared files', head['map'], head)
    check('first-run notice is not pushed aside', head['panel'] == 'Before you drive', head)
    icon = page.evaluate("fetch(document.querySelector('link[rel=apple-touch-icon]').href).then(r => r.status)")
    check('icon exists', icon == 200, icon)
    page.locator('#okNotice').click()
    page.wait_for_selector('#lkToggle', timeout=5000)
    check('panel opens by itself after the notice', page.evaluate("document.querySelector('#panel h2').textContent") == 'Lookout')

    # 2. police aircraft: first feed fails, second answers; with no live position it is listed, not announced
    page.wait_for_function("document.querySelector('#panel .panel-body').innerText.includes('C-GEPS')", timeout=8000)
    body = page.evaluate("document.querySelector('#panel .panel-body').innerText")
    quiet = page.evaluate("({ hidden: document.getElementById('lkAlert').hidden, alerts: window.__alerts.length })")
    check('aircraft listed with what it is measured from, others ignored', body.count('C-GEPS') == 1 and re.search(r'Edmonton Police Service \(Air 2\)\s+C-GEPS, Airbus Helicopters H125, 2\.\d km north, 3200 ft', body) and 'Measured from the middle of the map' in body and 'a0b1c2' not in body.lower(), body[:500])
    check('no alert without a live position', quiet['hidden'] and quiet['alerts'] == 0, quiet)
    check('feeds asked in order with a rounded position', len(feeds) >= 3 and re.search(r'^https://opensky-network\.org/api/states/all\?lamin=42\.\d\d&lomin=1\.\d\d&lamax=42\.\d\d&lomax=1\.\d\d$', feeds[0]) and re.search(r'^https://api\.adsb\.lol/v2/point/42\.58/1\.5\d/7$', feeds[1]) and re.search(r'^https://opendata\.adsb\.fi/api/v2/lat/42\.58/lon/1\.5\d/dist/7$', feeds[2]), feeds[:4])
    page.screenshot(path=OUT + '/80-lookout-panel.png')

    # 3. a position, then the memory list
    page.locator('#panel [data-close]').click(); page.wait_for_timeout(200)
    page.locator('#btnLocate').click(); page.wait_for_timeout(1500)
    page.locator('.plan-only .lkbtn').click(); page.wait_for_selector('#lkToggle')
    body = page.evaluate("document.querySelector('#panel .panel-body').innerText")
    check('remembered place listed', '2 different days' in body and 'Axon body camera' in body, body[-700:])

    # 4. the extension is there but not allowed for this site yet
    page.evaluate("window.__ble.fail = true"); page.locator('#lkToggle').click(); page.wait_for_timeout(400)
    body = page.evaluate("document.querySelector('#panel .panel-body').innerText")
    check('explains how to allow the site', 'Enable Web Bluetooth' in body and not page.evaluate("SNLookoutUI.state().scanning"), body[:300])
    page.evaluate("window.__ble.fail = false"); page.locator('#lkToggle').click(); page.wait_for_timeout(400)
    st = page.evaluate("({ s: SNLookoutUI.state(), opts: window.__ble.opts, n: window.__ble.listeners.size, btn: document.getElementById('lkToggle').textContent })")
    check('scan starts for every broadcast, repeats kept', st['s']['scanning'] and st['opts'] == {'acceptAllAdvertisements': True, 'keepRepeatedDevices': True} and st['n'] == 1 and st['btn'] == 'Stop listening', st)

    # 5. listening brings a live position: the aircraft is announced, and so is the remembered place
    page.wait_for_function("window.__alerts.some(a => a.includes('Police aircraft')) && window.__alerts.some(a => a.includes('Seen here before'))", timeout=14000)
    al = page.evaluate("window.__alerts")
    R['aircraft alert'] = [a for a in al if 'Police aircraft' in a][0]; R['memory alert'] = [a for a in al if 'Seen here before' in a][0]
    check('aircraft alert names owner, mark, distance and direction', re.search(r'Edmonton Police Service \(Air 2\)\nC-GEPS, Airbus Helicopters H125, 5\.\d km north, 3200 ft', R['aircraft alert']), R['aircraft alert'])
    check('feeds that refused are left alone afterwards', len(feeds) >= 4 and all('adsb.fi' in u for u in feeds[3:]), feeds[3:6])
    check('remembered place announced', '2 different days, right here' in R['memory alert'], R['memory alert'])

    # 6. a camera and a radio that arrive and strengthen together, and somebody's phone
    for i in range(12):
        page.evaluate("(i) => { __adv({ id: 'cam', rssi: -92 + 3 * i, mfr: { 845: [1, 2, 3] } }); __adv({ id: 'rad', rssi: -95 + 3 * i, mfr: { 1260: [1] } }); __adv({ id: 'ph', name: 'Marcus iPhone', rssi: -60, mfr: { 76: [16, 5, 1] } }); }", i)
        page.wait_for_timeout(250)
    page.wait_for_function("window.__alerts.some(a => a.includes('Possible police vehicle'))", timeout=5000)
    al = page.evaluate("window.__alerts")
    R['gear alert'] = ([a for a in al if a.startswith('Axon')] or [''])[0]; R['vehicle alert'] = [a for a in al if 'Possible police vehicle' in a][0]
    page.wait_for_timeout(2300)
    body = page.evaluate("document.querySelector('#panel .panel-body').innerText")
    st = page.evaluate("({ s: SNLookoutUI.state(), lk: document.getElementById('app').dataset.lk, hot: document.getElementById('lkAlert').className, spoken: window.__spoken.map(x => x.text) })")
    R['spoken'] = st['spoken']; R['state'] = st['s']
    check('gear alert', 'Axon' in R['gear alert'], R['gear alert'])
    check('vehicle alert', 'body camera + two-way radio' in R['vehicle alert'] and '% sure' in R['vehicle alert'], R['vehicle alert'])
    check('panel lists the vehicle, both devices and everything in range', 'Possible police vehicle' in body and 'Motorola' in body and 'Axon' in body and 'Everything in range (3)' in body and 'iPhone' not in body.split('Everything in range')[0], body[:600])
    check('state', st['s']['flagged'] == 2 and st['s']['vehicles'] == 1 and st['s']['log'] == 4 and st['lk'] == 'alert' and st['hot'] == 'hot', st)
    check('distance shown as a span', re.search(r'roughly \d+ to \d+ m|within about a metre', body), body[:400])
    page.locator('#panel [data-close]').click(); page.wait_for_timeout(300)
    page.screenshot(path=OUT + '/81-lookout-alert.png')
    page.locator('.plan-only .lkbtn').click(); page.wait_for_selector('#lkToggle')
    sp = ' | '.join(st['spoken'])
    check('spoken alerts', all(k in sp for k in ('Police aircraft', 'Gear seen here before', 'Police gear', 'Possible patrol car')), sp)
    page.locator('#lkToggle').click(); page.wait_for_timeout(300)
    st = page.evaluate("({ s: SNLookoutUI.state(), stops: window.__ble.stops, n: window.__ble.listeners.size, lk: document.getElementById('app').dataset.lk })")
    check('scan stops cleanly', not st['s']['scanning'] and st['stops'] == 1 and st['n'] == 0 and st['lk'] == 'off', st)
    check('no missing files', not bad, bad[:5])
    errs = [l for l in logs if l[0] in ('pageerror', 'console.error') and 'adsb.lol' not in l[1] and 'ERR_FAILED' not in l[1]]
    check('no script errors', not errs, errs[:5])

    # 7. the Home Screen app: scanning is explained and the route is handed to Safari
    ctx2 = b.new_context(viewport={'width': 393, 'height': 852}, device_scale_factor=2, is_mobile=True, has_touch=True, geolocation={'latitude': 42.5556, 'longitude': 1.5332}, permissions=['geolocation'])
    ctx2.add_init_script(INIT); ctx2.add_init_script(BLE); ctx2.add_init_script(STANDALONE)
    ctx2.add_init_script("try { if (!localStorage.getItem('sn.settings')) localStorage.setItem('sn.settings', JSON.stringify({seenNotice: true, soundChecked: true, voice: 'system'})); } catch (e) {}")
    [ctx2.route(host, feed) for host in ('https://opensky-network.org/**', 'https://api.adsb.lol/**', 'https://opendata.adsb.fi/**')]
    app = ctx2.new_page(); app.goto(BASE + '/app/index.html'); app.wait_for_timeout(1500)
    for q in ('Ordino', 'Canillo'):
        app.locator('#q').fill(q); app.wait_for_timeout(1500)
        app.locator('#results [data-i="0"]').click(); app.wait_for_timeout(700)
    app.wait_for_function("document.querySelector('[data-act=drive]')", timeout=25000); app.wait_for_timeout(2500)
    app.locator('.plan-only .lkbtn').click(); app.wait_for_selector('#lkOpen')
    app.wait_for_function("document.querySelector('#panel .panel-body').innerText.includes('the start of the route')", timeout=8000)
    info = app.evaluate("({ href: document.getElementById('lkOpen').getAttribute('href'), text: document.querySelector('#panel .panel-body').innerText, toggle: !!document.getElementById('lkToggle'), alerts: window.__alerts.length })")
    check('Home Screen app explains and links out', info['href'].startswith('x-safari-http://127.0.0.1:8787/app/lookout/#r=') and 'Scanning runs in Safari' in info['text'] and not info['toggle'], {k: str(v)[:120] for k, v in info.items()})
    m = re.search(r'Measured from ([^.]+)\.', info['text']); R['home screen app measures from'] = m.group(1) if m else None; R['home screen alerts before driving'] = info['alerts']
    check('Home Screen app lists aircraft, quietly, and says what it measures from', m and m.group(1) == 'the start of the route' and re.search(r'[45]\.\d km north', info['text']) and info['alerts'] == 0, [R['home screen app measures from'], info['alerts']])
    R['link length'] = len(info['href'])
    app.screenshot(path=OUT + '/82-lookout-standalone.png')
    link = info['href'].replace('x-safari-', '')
    got = ctx.new_page(); got.goto(link); got.wait_for_function("document.querySelector('[data-act=drive]')", timeout=15000)
    sheet = got.evaluate("({ t: document.getElementById('sheetBody').innerText.slice(0, 140), hash: location.hash })")
    check('handed-over route opens in the Safari page', 'corners' in sheet['t'] and sheet['hash'] == '', sheet)
    # a long route travels as its points only and is worked out again; nothing in a link can become markup
    pts = app.evaluate("JSON.parse(localStorage.getItem('sn.session')).points")
    pts[0]['name'] = '<img src=x onerror="window.__xss=1">Start'
    payload = app.evaluate("(o) => btoa(unescape(encodeURIComponent(JSON.stringify(o)))).replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/, '')", {'v': 2, 'name': '<b>x</b>', 'points': pts, '__proto__x': 1})
    got2 = ctx.new_page(); got2.goto(BASE + '/app/lookout/index.html#r=' + payload); got2.wait_for_function("document.querySelector('[data-act=drive]')", timeout=25000)
    safe = got2.evaluate("({ t: document.getElementById('sheetBody').innerText.slice(0, 260), xss: window.__xss || 0, imgs: document.querySelectorAll('#sheetBody img, .pts img').length, first: (document.querySelector('.pts') || document.getElementById('sheetBody')).innerText.slice(0, 80) })")
    check('points-only hand-over is routed again, markup stays text', 'km' in safe['t'] and 'Drive' in safe['t'] and not safe['xss'] and safe['imgs'] == 0 and '<' not in safe['first'] and 'Start' in safe['first'], safe)
    R['points-only'] = safe
    # 8. the Home Screen app on a real drive: GPS is live, so the aircraft is announced there too, with no extension
    app.locator('#panel [data-close]').click(); app.wait_for_timeout(200)
    app.locator('[data-act=drive]').click()
    app.wait_for_function("window.__alerts.some(a => a.includes('Police aircraft'))", timeout=40000)
    drv = app.evaluate("({ mode: document.getElementById('app').dataset.mode, alert: window.__alerts[0], spoken: window.__spoken.map(x => x.text).filter(t => t.includes('aircraft')) })")
    check('aircraft announced during a drive in the Home Screen app', drv['mode'] != 'plan' and re.search(r'5\.\d km north', drv['alert']) and len(drv['spoken']) == 1, drv)
    app.screenshot(path=OUT + '/83-lookout-drive.png')
    b.close()

good = all(c for _, c in checks)
print(json.dumps(R, indent=1, default=str)[:2600])
print('%d of %d Lookout checks passed' % (sum(1 for _, c in checks if c), len(checks)) if good else 'LOOKOUT CHECK FAILED: ' + ', '.join(n for n, c in checks if not c))
sys.exit(0 if good else 1)
