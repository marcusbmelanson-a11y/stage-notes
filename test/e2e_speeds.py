"""Corner speeds and the car profile on the plan screen; then a GPS drive started before the hazards have arrived:
they must still be spoken, nothing may be said twice, and speed must be worked out when the GPS gives none."""
import json, sys, time, subprocess, os, re
sys.path.insert(0, '/home/claude/stagenotes/test')
from e2e_quick import *
from e2e_drive import build_route

A, B = (42.5556, 1.5332), (42.5672, 1.5975)
js = r"""
const E = require('/home/claude/stagenotes/src/engine.js'); const { getRoute } = require('/home/claude/stagenotes/test/real.js');
(async () => { const { input } = await getRoute([[%f,%f],[%f,%f]]); const route = E.analyzeRoute(input, {});
  const sim = E.createSimulator(route, { start: 7620 }); const out = [];
  for (let i = 0; i < 88; i++) { const f = sim.step(1); out.push([f.lat, f.lon, f.heading, f.s]); }
  console.log(JSON.stringify({ pts: out, len: route.length })); })();
""" % (A[0], A[1], B[0], B[1])
env = dict(os.environ, NO_PROXY='127.0.0.1', no_proxy='127.0.0.1')
sim = json.loads(subprocess.check_output(['node', '-e', js], env=env))
pts = sim['pts']
VPIC = {'Results': [{'Specs': [{'Name': 'Make', 'Value': 'TESTMAKE'}, {'Name': 'Model', 'Value': 'WAGON 4DR BASE'}, {'Name': 'OL', 'Value': '470'}, {'Name': 'OH', 'Value': '150'}, {'Name': 'TWF', 'Value': '156'}, {'Name': 'TWR', 'Value': '157'}, {'Name': 'CW', 'Value': '1500'}]},
                    {'Specs': [{'Name': 'Make', 'Value': 'TESTMAKE'}, {'Name': 'Model', 'Value': 'WAGON 4DR TALL'}, {'Name': 'OL', 'Value': '470'}, {'Name': 'OH', 'Value': '175'}, {'Name': 'TWF', 'Value': '156'}, {'Name': 'TWR', 'Value': '157'}, {'Name': 'CW', 'Value': '1650'}]}]}
R = {}; checks = []
def check(name, cond, detail=''):
    checks.append((name, bool(cond)))
    if not cond: print('  FAIL: ' + name + ' ' + str(detail)[:500])

with sync_playwright() as p:
    b, ctx, page, logs = launch(p)
    held = []; stacks = []
    page.on('pageerror', lambda e: stacks.append(str(getattr(e, 'stack', e))[:700]))
    ctx.route(BASE + '/overpass/**', lambda route: held.append(route))          # hazards stay unanswered until released
    ctx.route('https://vpic.nhtsa.dot.gov/**', lambda route: route.fulfill(status=200, content_type='application/json', headers={'access-control-allow-origin': '*'}, body=json.dumps(VPIC)))
    ctx.add_init_script("try { if (!localStorage.getItem('sn.settings')) localStorage.setItem('sn.settings', JSON.stringify({soundChecked: true, seenNotice: true, voice: 'system'})); } catch (e) {}")
    ctx.add_init_script("try { if (!localStorage.getItem('sn.profile')) localStorage.setItem('sn.profile', JSON.stringify({road: 'dry'})); } catch (e) {}")
    ctx.set_geolocation({'latitude': pts[0][0], 'longitude': pts[0][1], 'accuracy': 5})
    page.goto(BASE + '/app/index.html'); wait_map(page)
    build_route(page, A, B)

    # 1. the plan: speeds in the road book, the profile line, the panel
    plan = page.evaluate("""() => ({ status: document.querySelector('#sheetBody .status').textContent, line: document.querySelector('.pf-line').innerText,
      chips: [...document.querySelectorAll('#book li')].filter(li => li.querySelector('.spd')).slice(0, 6).map(li => [li.querySelector('.what').innerText.replace(/\\n/g, ' '), +li.querySelector('.spd').textContent]),
      corners: document.querySelectorAll('#book .spd').length, cams: [...document.querySelectorAll('#book li')].filter(li => /camera/i.test(li.innerText)).length })""")
    R['plan'] = plan
    check('hazards still on their way', 'Checking' in plan['status'] and plan['cams'] == 0, plan['status'])
    check('every corner in the road book has an entry speed', plan['corners'] >= 30 and all(10 <= c[1] <= 80 and c[1] % 5 == 0 for c in plan['chips']), plan['chips'])
    ref = page.evaluate("""() => ({ rows: [...document.querySelectorAll('#book li')].filter(li => li.querySelector('.spt')).map(li => [+li.querySelector('.spd').textContent, +li.querySelector('.spt').textContent, li.querySelector('.spd').classList.contains('lim')]),
      key: (document.querySelector('.book-key') || {}).innerText || '' })""")
    R['reference speeds'] = [ref['rows'][:8], ref['key']]
    check('where the limit holds a corner, the speed of the bend alone is shown beside it', len(ref['rows']) >= 1 and all(f > v and lim and f % 5 == 0 for v, f, lim in ref['rows']) and 'reference' in ref['key'], [ref['rows'][:8], ref['key']])
    check('the sheet names tyres and road', 'all-season tyres' in plan['line'] and 'road' in plan['line'], plan['line'])
    page.locator('.pf-line').click(); page.wait_for_selector('#pfResult')
    res0 = page.evaluate("document.getElementById('pfResult').innerText")
    check('the panel explains the numbers', re.search(r'Grip about 0\.\d\d', res0) and 'g sideways' in res0 and 'never more than the posted limit' in res0, res0[:300])
    page.locator('[data-pfsw="theory"]').click(); page.wait_for_timeout(400)
    off = page.evaluate("({ n: document.querySelectorAll('#book .spt').length, key: !!document.querySelector('.book-key'), res: document.getElementById('pfResult').innerText, saved: JSON.parse(localStorage.getItem('sn.profile')).theory })")
    page.locator('[data-pfsw="theory"]').click(); page.wait_for_timeout(400)
    on = page.evaluate("document.querySelectorAll('#book .spt').length")
    check('the reference speed can be switched off and back on', off['n'] == 0 and not off['key'] and off['saved'] is False and 'dashed figure' not in off['res'] and 'dashed figure' in res0 and on == len(ref['rows']), [off['n'], off['key'], off['saved'], on])
    page.locator('[data-pf="car.year"]').fill('2016'); page.locator('[data-pf="car.make"]').fill('Testmake'); page.locator('[data-pf="car.model"]').fill('Wagon')
    page.locator('[data-pflook="car"]').click(); page.wait_for_selector('[data-pfpick="car"]')
    page.locator('[data-pfpick="car"]').select_option('1'); page.wait_for_timeout(400)
    note = page.evaluate("document.getElementById('pfNote-car').innerText")
    check('measurements looked up and applied', 'WAGON 4DR TALL' in note and re.search(r'Stability factor 1\.1\d', note), note)
    page.locator('[data-pf="tyres.kind"]').select_option('winter'); page.wait_for_timeout(300)
    page.locator('[data-pfseg="road"] [data-v="snow"]').click(); page.wait_for_timeout(300)
    page.locator('[data-pfseg="speak"] [data-v="always"]').click(); page.wait_for_timeout(300)
    res1 = page.evaluate("document.getElementById('pfResult').innerText")
    check('winter tyres on packed snow', 'winter, no studs tyres on a packed snow road' in res1 and 'set by hand' in res1 and '15% is kept in hand' in res1, res1[:400])
    page.screenshot(path=OUT + '/90-profile.png')
    page.locator('#panel [data-close]').click(); page.wait_for_timeout(700)
    snow = page.evaluate("""() => ({ line: document.querySelector('.pf-line').innerText, chips: [...document.querySelectorAll('#book li')].filter(li => li.querySelector('.spd')).slice(0, 6).map(li => +li.querySelector('.spd').textContent),
      saved: JSON.parse(localStorage.getItem('sn.profile')).tyres.kind })""")
    R['on snow'] = snow
    check('corner speeds drop on snow and the profile is kept', all(s <= d[1] for s, d in zip(snow['chips'], plan['chips'])) and sum(snow['chips']) < 0.75 * sum(c[1] for c in plan['chips']) and snow['saved'] == 'winter' and '2016 Testmake Wagon' in snow['line'], [snow, plan['chips']])
    page.screenshot(path=OUT + '/91-plan-speeds.png')

    # 2. drive before the hazards are known; they arrive on the way
    page.locator('[data-act=drive]').click()
    t0 = time.time(); n = 0
    def feed(pt):
        global n
        ctx.set_geolocation({'latitude': pt[0], 'longitude': pt[1], 'accuracy': 5})
        n += 1; wait = t0 + n * 1.0 - time.time()
        if wait > 0: page.wait_for_timeout(int(wait * 1000))
    for pt in pts[:9]: feed(pt)
    before = page.evaluate("({ notes: window.__snDrive.route.notes.length, hz: window.__snDrive.route.hazards.length, said: window.__spoken.map(x => x.text), held: 0 })")
    check('requests for hazards are waiting', len(held) >= 1 and before['hz'] == 0, [len(held), before['hz']])
    for r in held: r.continue_()
    held.clear()
    for pt in pts[9:14]: feed(pt)
    mid = page.evaluate("({ notes: window.__snDrive.route.notes.length, hz: window.__snDrive.route.hazards.length, v: window.__snDrive.v, s: window.__snDrive.s, onRoute: window.__snDrive.onRoute })")
    check('the drive takes the new notes on the way', mid['hz'] >= 2 and mid['notes'] > before['notes'] and mid['onRoute'], [before['notes'], mid])
    step = ((pts[13][3] - pts[9][3]) / 4.0)
    check('speed worked out from progress when the GPS gives none', abs(mid['v'] - step) < 0.35 * step + 1.5, [mid['v'], step])
    hud = None
    for pt in pts[14:]:
        feed(pt)
        if hud is None:
            h = page.evaluate("({ hidden: document.getElementById('callSpeed').hidden, text: document.getElementById('callSpeed').textContent, main: document.getElementById('callMain').textContent })")
            if not h['hidden']: hud = h; page.screenshot(path=OUT + '/92-drive-speed.png')
    end = page.evaluate("({ said: window.__spoken.map(x => x.text), s: window.__snDrive.s, cam: window.__snDrive.route.hazards.filter(h => h.type === 'camera').map(h => Math.round(h.s)) })")
    R['drive'] = {'from': round(pts[0][3]), 'to': round(end['s']), 'cameras at': end['cam'], 'said': end['said'], 'hud': hud}
    passed = [c for c in end['cam'] if pts[9][3] + 300 < c < end['s'] - 30]
    cams = [t for t in end['said'] if 'camera' in t.lower()]
    check('the camera on the way is announced', len(passed) >= 1 and len(cams) >= 1, [passed, cams, end['said']])
    corners = [t for t in end['said'] if re.search(r'(Left|Right|Hairpin|Square) ', t)]
    dup = [t for i, t in enumerate(end['said'][1:]) if t == end['said'][i] and re.search(r'(Left|Right) \d', t)]
    check('nothing is called twice after the notes change', not dup and len(corners) >= 3, [dup, end['said']])
    check('corner speed shown on the drive screen', hud and int(hud['text']) % 5 == 0, hud)
    check('corner speed spoken when asked for', any(re.search(r'at \d+', t) for t in end['said']), end['said'])
    # the drive screen on a dry road: the reference speed sits beside the limit-held one, and is never the one spoken
    p2 = ctx.new_page(); p2.on('pageerror', lambda e: stacks.append(str(getattr(e, 'stack', e))[:700]))
    p2.goto(BASE + '/app/index.html'); wait_map(p2)
    p2.evaluate("localStorage.setItem('sn.profile', JSON.stringify(Object.assign(JSON.parse(localStorage.getItem('sn.profile') || '{}'), {road: 'dry', theory: true, speak: 'always', tyres: {kind: 'all_season', tread: 'good', old: false}})))")
    p2.reload(); wait_map(p2); build_route(p2, A, B)
    p2.locator('[data-act=preview]').click(); p2.wait_for_timeout(1500)
    for i in range(3): p2.locator('#btnPace').click()
    seen = None
    for i in range(70):
        seen = p2.evaluate("(() => { const f = document.getElementById('callFree'), s = document.getElementById('callSpeed'); return f && !f.hidden && !s.hidden ? [+s.textContent, +f.textContent] : null; })()")
        if seen: break
        p2.wait_for_timeout(500)
    if seen: p2.screenshot(path=OUT + '/92-drive-reference.png')
    p2.wait_for_timeout(6000)
    said2 = p2.evaluate("window.__spoken.map(x => x.text)")
    top = max([f for _, f, _ in ref['rows']] or [0]); spoke = [int(m.group(1)) for t in said2 for m in [re.search(r'[Aa]t (\d+)', t)] if m]
    R['drive screen'] = [seen, spoke[:8]]
    check('the drive screen shows the reference speed beside the limit-held one', seen and seen[1] > seen[0], seen)
    check('spoken speeds keep to the limit-held figure', len(spoke) >= 1 and max(spoke) <= 80, [spoke, top])
    errs = [l for l in logs if l[0] in ('pageerror',)]
    check('no script errors', not errs, stacks[:2])
    b.close()

good = all(c for _, c in checks)
print(json.dumps(R, indent=1, default=str)[:3800])
print('%d of %d speed and hazard checks passed' % (sum(1 for _, c in checks if c), len(checks)) if good else 'SPEED AND HAZARD CHECK FAILED: ' + ', '.join(nm for nm, c in checks if not c))
sys.exit(0 if good else 1)
