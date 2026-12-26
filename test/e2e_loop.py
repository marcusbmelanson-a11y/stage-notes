"""A route that ends where it starts (out and back): the drive must not end at once, and must end after the lap."""
import json, sys, time, subprocess, os
sys.path.insert(0, '/home/claude/stagenotes/test')
from e2e_quick import *
from e2e_drive import build_route

A, FAR = (42.5556, 1.5332), (42.6230, 1.4990)
js = r"""
const E = require('/home/claude/stagenotes/src/engine.js'); const { getRoute } = require('/home/claude/stagenotes/test/real.js');
(async () => { const { input } = await getRoute([[%f,%f],[%f,%f]]); const route = E.analyzeRoute(input, {});
  const p = route.pointAt(520), a = route.pointAt(0); console.log(JSON.stringify([[a.lat, a.lon], [p.lat, p.lon]])); })();
""" % (A[0], A[1], FAR[0], FAR[1])
env = dict(os.environ, NO_PROXY='127.0.0.1', no_proxy='127.0.0.1')
a, bpt = json.loads(subprocess.check_output(['node', '-e', js], env=env))

def taps(page, pts):
    if page.locator('#okNotice').count(): page.locator('#okNotice').click()
    page.wait_for_timeout(200)
    for pt in pts:
        page.evaluate("""([la, lo]) => { const m = window.__snMap, c = m.getCanvas(), r = c.getBoundingClientRect(), p = m.project([lo, la]);
          const o = { bubbles: true, cancelable: true, clientX: r.left + p.x, clientY: r.top + p.y, button: 0 };
          for (const t of ['mousedown', 'mouseup', 'click']) c.dispatchEvent(new MouseEvent(t, o)); }""", list(pt)); page.wait_for_timeout(500)
    page.wait_for_function("document.querySelector('[data-act=drive]')", timeout=25000)
    page.wait_for_timeout(2500)

ok = True
with sync_playwright() as p:
    b, ctx, page, logs = launch(p)
    ctx.set_geolocation({'latitude': a[0], 'longitude': a[1], 'accuracy': 6})
    page.goto(BASE + '/app/index.html'); wait_map(page)
    page.evaluate("([la, lo]) => window.__snMap.jumpTo({center: [lo, la], zoom: 15.5})", a); page.wait_for_timeout(1200)
    taps(page, [a, bpt, (a[0] + 0.00002, a[1] + 0.00002)])
    page.evaluate("localStorage.setItem('sn.settings', JSON.stringify(Object.assign(JSON.parse(localStorage.getItem('sn.settings') || '{}'), {soundChecked: true, seenNotice: true, voice: 'system'})))")
    page.reload(); wait_map(page)
    info = page.evaluate("() => { const r = window.__snDrive, s = document.getElementById('sheetBody').innerText; return s.slice(0, 60); }")
    # 1. preview: starts on the start line, which is also the finish line
    page.locator('[data-act=preview]').click(); page.wait_for_timeout(1500)
    st0 = page.evaluate("() => ({ kind: window.__snDrive.kind, s: Math.round(window.__snDrive.s), len: Math.round(window.__snDrive.route.length), finished: window.__snDrive.finished })")
    for i in range(3): page.locator('#btnPace').click()
    t0 = time.time(); smax = 0
    while time.time() - t0 < 90:
        st = page.evaluate("() => ({ kind: window.__snDrive.kind, s: window.__snDrive.s, mode: document.getElementById('app').dataset.mode })")
        if st['kind']: smax = max(smax, st['s'])
        if st['mode'] == 'plan': break
        page.wait_for_timeout(500)
    spoken = page.evaluate("window.__spoken.map(x => x.text)")
    r1 = {'route': info, 'just after start': st0, 'furthest s': round(smax), 'ended by itself': st['mode'] == 'plan', 'seconds': round(time.time() - t0), 'said finish': any('Finish' in t for t in spoken), 'calls': len(spoken)}
    ok = ok and st0['kind'] == 'preview' and st0['s'] < 200 and not st0['finished'] and r1['ended by itself'] and smax > st0['len'] - 60
    # 2. real drive, parked on the start line with a wandering position
    page.wait_for_timeout(600)
    page.locator('[data-act=drive]').click()
    import random; random.seed(4)
    for i in range(7):
        ctx.set_geolocation({'latitude': a[0] + random.gauss(0, 4) / 111320.0, 'longitude': a[1] + random.gauss(0, 4) / 82000.0, 'accuracy': 8})
        page.wait_for_timeout(1000)
    st2 = page.evaluate("() => ({ kind: window.__snDrive.kind, s: Math.round(window.__snDrive.s), onRoute: window.__snDrive.onRoute, finished: window.__snDrive.finished, banner: document.getElementById('banner').textContent, mode: document.getElementById('app').dataset.mode })")
    ok = ok and st2['kind'] == 'drive' and st2['s'] < 60 and not st2['finished'] and st2['onRoute']
    page.screenshot(path=OUT + '/60-loop-parked.png')
    page.locator('#btnEnd').click(); page.wait_for_timeout(500)
    print(json.dumps({'preview': r1, 'parked at the start of the lap': st2}, indent=1))
    print('LOGS:'); [print('  ', l) for l in logs if 'GL Driver' not in l[1]][:10]
    b.close()
print('loop check passed' if ok else 'LOOP CHECK FAILED')
sys.exit(0 if ok else 1)
