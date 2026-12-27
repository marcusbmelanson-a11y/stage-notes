"""Open data along a route (red light camera, former photo radar zone, road report), the map layers, and the
rundown before a drive. The publishers are answered locally with records placed on the test route."""
import json, sys, time, subprocess, os, re
sys.path.insert(0, '/home/claude/stagenotes/test')
from e2e_quick import *
from e2e_drive import build_route

A, B = (42.5556, 1.5332), (42.5672, 1.5975)
js = r"""
const E = require('/home/claude/stagenotes/src/engine.js'); const { getRoute } = require('/home/claude/stagenotes/test/real.js');
(async () => { const { input } = await getRoute([[%f,%f],[%f,%f]]); const route = E.analyzeRoute(input, {});
  const at = (s) => { const p = route.pointAt(s); return [p.lat, p.lon, p.bearing]; };
  const sim = E.createSimulator(route, { start: 1250 }); const pts = [];
  for (let i = 0; i < 45; i++) { const f = sim.step(1); pts.push([f.lat, f.lon, f.heading, f.s]); }
  console.log(JSON.stringify({ cam: at(1700), zone: at(3000), work: at(6000), pts })); })();
""" % (A[0], A[1], B[0], B[1])
env = dict(os.environ, NO_PROXY='127.0.0.1', no_proxy='127.0.0.1')
fx = json.loads(subprocess.check_output(['node', '-e', js], env=env))
card = lambda b: ['Northbound', 'Eastbound', 'Southbound', 'Westbound'][int(((b % 360) + 45) // 90) % 4]
ISD = [{'site_id': 'T1', 'approach': 'Carretera General', 'cross_street': 'at Test Street', 'travel_direction': card(fx['cam'][2]), 'posted_speed': '50 km/h', 'latitude': str(fx['cam'][0]), 'longitude': str(fx['cam'][1])},
       {'site_id': 'T2', 'approach': 'Carretera General', 'cross_street': 'the other way', 'travel_direction': card(fx['cam'][2] + 180), 'posted_speed': '50 km/h', 'latitude': str(fx['cam'][0]), 'longitude': str(fx['cam'][1])}]
HIST = [{'site_id': '9', 'road_name': 'Test Road', 'enforced_speed_limit': '50', 'latitude': str(fx['zone'][0]), 'longitude': str(fx['zone'][1]), 'hours': '812.4', 'tickets': '4100', 'first': '2019-03-31T00:00:00.000', 'last': '2024-09-30T00:00:00.000'}]
EVENTS = {'features': [{'attributes': {'ID': 77, 'EventType': 'roadwork', 'EventSubType': 'paving', 'Description': 'Paving on the test highway, right lane closed', 'RoadwayName': 'Hwy Test', 'LastUpdated': '2026-12-20', 'PlannedEndDate': '2027-03-01'}, 'geometry': {'x': fx['work'][1], 'y': fx['work'][0]}}]}
WAYS = {'elements': [{'type': 'way', 'id': 1, 'tags': {'highway': 'primary', 'smoothness': 'good', 'surface': 'asphalt'}, 'geometry': [{'lat': 42.556, 'lon': 1.533}, {'lat': 42.557, 'lon': 1.535}]},
                     {'type': 'way', 'id': 2, 'tags': {'highway': 'residential', 'smoothness': 'bad'}, 'geometry': [{'lat': 42.556, 'lon': 1.534}, {'lat': 42.555, 'lon': 1.536}]},
                     {'type': 'way', 'id': 3, 'tags': {'highway': 'tertiary', 'surface': 'gravel'}, 'geometry': [{'lat': 42.554, 'lon': 1.533}, {'lat': 42.553, 'lon': 1.531}]}]}
R = {}; checks = []
def check(name, cond, detail=''):
    checks.append((name, bool(cond)))
    if not cond: print('  FAIL: ' + name + ' ' + str(detail)[:600])

with sync_playwright() as p:
    b, ctx, page, logs = launch(p)
    asked = []
    def soc(route):
        u = route.request.url; asked.append(u)
        body = ISD if '7fnd-72gr' in u else [{'site_id': 'T1', 'red': '321'}] if 'qytp-zt97' in u else HIST if 'r53s-3xgt' in u else []
        route.fulfill(status=200, content_type='application/json', headers={'access-control-allow-origin': '*'}, body=json.dumps(body))
    def arc(route):
        asked.append(route.request.url)
        route.fulfill(status=200, content_type='application/json', headers={'access-control-allow-origin': '*'}, body=json.dumps(EVENTS if '/FeatureServer/1/' in route.request.url else {'features': []}))
    def over(route):
        if 'smoothness' in (route.request.post_data or ''): route.fulfill(status=200, content_type='application/json', headers={'access-control-allow-origin': '*'}, body=json.dumps(WAYS))
        else: route.continue_()
    ctx.route('https://data.edmonton.ca/**', soc); ctx.route('https://services.arcgis.com/**', arc); ctx.route(BASE + '/overpass/**', over)
    ctx.add_init_script("delete window.SN_CONFIG.brief; window.SN_CONFIG.areaCfg = { everywhere: true };")
    ctx.add_init_script("try { if (!localStorage.getItem('sn.settings')) localStorage.setItem('sn.settings', JSON.stringify({soundChecked: true, seenNotice: true, voice: 'system'})); if (!localStorage.getItem('sn.profile')) localStorage.setItem('sn.profile', JSON.stringify({road: 'dry'})); } catch (e) {}")
    ctx.set_geolocation({'latitude': fx['pts'][0][0], 'longitude': fx['pts'][0][1], 'accuracy': 5})
    page.goto(BASE + '/app/index.html'); wait_map(page)
    build_route(page, A, B)
    page.wait_for_function("/Red light cameras/.test(document.getElementById('sheetBody').innerText)", timeout=15000)

    # 1. the plan
    plan = page.evaluate("""() => ({ facts: [...document.querySelectorAll('.facts div')].map(d => d.innerText.replace(/\\n/g, ' ')),
      rows: [...document.querySelectorAll('#book li')].filter(li => /Red light|Road works/.test(li.innerText)).map(li => li.innerText.replace(/\\n+/g, ' | ')),
      kept: !!localStorage.getItem('sn.area.edm2') })""")
    R['plan'] = plan
    check('five questions to the publishers', len(asked) == 5 and sum('data.edmonton.ca' in u for u in asked) == 3, asked)
    check('the sheet counts the camera and the report', '1 Red light cameras' in plan['facts'] and '1 Road reports' in plan['facts'], plan['facts'])
    check('the road book names them, and only the camera facing this way', len(plan['rows']) == 2 and 'Carretera General at Test Street' in plan['rows'][0] and 'Hwy Test' in plan['rows'][1], plan['rows'])
    check('the city lists are kept for the week', plan['kept'])

    # 2. the layers
    page.locator('#lyEnforce').click(); page.wait_for_timeout(900)
    enf = page.evaluate("""() => { const m = window.__snMap, d = m.getSource('area').serialize().data.features; return { note: document.getElementById('layerNote').textContent,
      heat: m.getLayoutProperty('area-heat', 'visibility'), isd: m.getLayoutProperty('area-isd', 'visibility'), kinds: d.map(f => f.properties.k).sort().join() }; }""")
    check('enforcement layer', enf['heat'] == 'visible' and enf['isd'] == 'visible' and enf['kinds'] == 'ev,hist,isd,isd' and '2 red light cameras in use' in enf['note'] and '1 zone, now ended' in enf['note'], enf)
    page.evaluate("window.__snMap.jumpTo({ center: [1.5340, 42.5555], zoom: 14.5 })"); page.wait_for_timeout(600)
    page.screenshot(path=OUT + '/95-enforcement.png')
    page.locator('#lyEnforce').click()
    page.locator('#lyQuality').click(); page.wait_for_function("/Green good/.test(document.getElementById('layerNote').textContent)", timeout=8000)
    qual = page.evaluate("""() => { const m = window.__snMap; return { note: document.getElementById('layerNote').textContent, vis: m.getLayoutProperty('qual-line', 'visibility'), heat: m.getLayoutProperty('area-heat', 'visibility'),
      q: m.getSource('qual').serialize().data.features.map(f => f.properties.q).join() }; }""")
    check('road quality layer', qual['vis'] == 'visible' and qual['heat'] == 'none' and qual['q'] == 'good,bad,loose', qual)
    page.screenshot(path=OUT + '/96-quality.png')
    page.locator('#lyQuality').click(); page.wait_for_timeout(300)

    # 3. the rundown
    page.locator('[data-act=drive]').click(); page.wait_for_selector('#briefGo')
    brief = page.evaluate("({ title: document.querySelector('#panel h2').textContent, text: document.getElementById('briefBody').innerText, mode: document.getElementById('app').dataset.mode, said: window.__spoken.map(x => x.text) })")
    R['rundown'] = brief['text']; R['rundown spoken'] = brief['said'][-1] if brief['said'] else None
    t = brief['text']
    check('the rundown comes before the drive', brief['title'] == 'Before you go' and brief['mode'] == 'plan')
    check('road today and the road itself', re.search(r'Dry road', t) and re.search(r'Grip about 0\.85', t) and re.search(r'\d+ corners over 15\.\d km', t) and re.search(r'Slowest corner: a (hairpin|grade \d) (left|right) at \d+ km/h', t), t[:500])
    check('cameras and former zones', '1 red light camera facing your direction: Carretera General at Test Street (1.7 km)' in t and '1 former photo radar zone on the way: 812 hours of enforcement and 4,100 tickets' in t and 'last used 2024-09' in t and 'not published anywhere' in t, t)
    check('road reports', 'Road works 6.0 km in, Hwy Test: Paving on the test highway, right lane closed' in t, t[-400:])
    check('read aloud', R['rundown spoken'] and 'red light camera' in R['rundown spoken'] and 'road report' in R['rundown spoken'], brief['said'])
    page.screenshot(path=OUT + '/97-rundown.png')
    page.locator('#briefGo').click(); page.wait_for_timeout(500)
    check('start begins the drive', page.evaluate("document.getElementById('app').dataset.mode") != 'plan' and page.evaluate("document.getElementById('panel').hidden"))

    # 4. on the road: the camera is called
    t0 = time.time(); n = 0
    for pt in fx['pts']:
        ctx.set_geolocation({'latitude': pt[0], 'longitude': pt[1], 'accuracy': 5})
        n += 1; wait = t0 + n * 1.0 - time.time()
        if wait > 0: page.wait_for_timeout(int(wait * 1000))
    said = page.evaluate("window.__spoken.map(x => x.text)")
    R['on the road'] = said[-6:]
    check('the red light camera is called on the way', any('Red light camera' in x for x in said), said)
    errs = [l for l in logs if l[0] == 'pageerror']
    check('no script errors', not errs, errs[:3])
    b.close()

good = all(c for _, c in checks)
print(json.dumps(R, indent=1, default=str)[:3600])
print('%d of %d open data checks passed' % (sum(1 for _, c in checks if c), len(checks)) if good else 'OPEN DATA CHECK FAILED: ' + ', '.join(nm for nm, c in checks if not c))
sys.exit(0 if good else 1)
