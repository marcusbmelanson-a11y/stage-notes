"""Real drive mode with simulated GPS: follow the route, leave it, lose the signal."""
import json, sys, time, subprocess, os
sys.path.insert(0, '/home/claude/stagenotes/test')
from e2e_quick import *
from e2e_drive import build_route

A, B = (42.5556, 1.5332), (42.6230, 1.4990)
js = r"""
const E = require('/home/claude/stagenotes/src/engine.js'); const { getRoute } = require('/home/claude/stagenotes/test/real.js');
(async () => { const { input } = await getRoute([[%f,%f],[%f,%f]]); const route = E.analyzeRoute(input, {});
  const sim = E.createSimulator(route, { start: 2500 }); const out = [];
  for (let i = 0; i < 70; i++) { const f = sim.step(1); out.push([f.lat, f.lon, f.heading, f.s]); }
  console.log(JSON.stringify(out)); })();
""" % (A[0], A[1], B[0], B[1])
env = dict(os.environ, NO_PROXY='127.0.0.1', no_proxy='127.0.0.1')
pts = json.loads(subprocess.check_output(['node', '-e', js], env=env))

with sync_playwright() as p:
    b, ctx, page, logs = launch(p)
    ctx.set_geolocation({'latitude': pts[0][0], 'longitude': pts[0][1], 'accuracy': 5})
    page.goto(BASE + '/app/index.html'); wait_map(page)
    build_route(page, A, B)
    page.evaluate("localStorage.setItem('sn.settings', JSON.stringify({soundChecked: true, seenNotice: true, voice: 'system'}))")
    page.reload(); wait_map(page)
    page.locator('[data-act=drive]').click()
    t0 = time.time()
    def feed(i, lat, lon):
        ctx.set_geolocation({'latitude': lat, 'longitude': lon, 'accuracy': 5})
        wait = t0 + (i + 1) * 1.0 - time.time()
        if wait > 0: page.wait_for_timeout(int(wait * 1000))
    n = 0
    for pt in pts[:25]: feed(n, pt[0], pt[1]); n += 1
    page.screenshot(path=OUT + '/50-drive-on-route.png')
    st1 = page.evaluate("() => ({ s: window.__snDrive.s, onRoute: window.__snDrive.onRoute, banner: document.getElementById('banner').textContent })")
    # leave the route: drift 25 m further sideways every second for 8 s
    import math
    for k in range(1, 9):
        pt = pts[25 + k]; brg = math.radians(pt[2] + 90)
        d = 25 * k
        feed(n, pt[0] + d * math.cos(brg) / 111320.0, pt[1] + d * math.sin(brg) / (111320.0 * math.cos(math.radians(pt[0])))); n += 1
    page.wait_for_timeout(2500)
    page.screenshot(path=OUT + '/51-drive-off-route.png')
    st2 = page.evaluate("() => ({ s: window.__snDrive.s, onRoute: window.__snDrive.onRoute, banner: document.getElementById('banner').textContent, len: window.__snDrive.route.length })")
    # signal lost for 9 s, then back on the (new) route
    t_lost = time.time(); page.wait_for_timeout(9000)
    st3 = page.evaluate("() => ({ banner: document.getElementById('banner').textContent })")
    t0 = time.time() - n  # re-anchor the clock
    newpts = page.evaluate("() => { const r = window.__snDrive.route, out = []; for (let s = 30; s < 400; s += 14) { const p = r.pointAt(s); out.push([p.lat, p.lon]); } return out; }")
    for pt in newpts[:14]: feed(n, pt[0], pt[1]); n += 1
    st4 = page.evaluate("() => ({ s: window.__snDrive.s, onRoute: window.__snDrive.onRoute, banner: document.getElementById('banner').textContent, spoken: window.__spoken.map(x => x.text) })")
    page.screenshot(path=OUT + '/52-drive-rejoined.png')
    print(json.dumps({'on_route': st1, 'off_route': st2, 'lost': st3, 'after': st4}, indent=1))
    page.locator('#btnEnd').click(); page.wait_for_timeout(600)
    st5 = page.evaluate("() => ({ mode: document.getElementById('app').dataset.mode, sheet: document.getElementById('sheetBody').innerText.slice(0, 80) })")
    print(json.dumps(st5))
    print('LOGS:'); [print('  ', l) for l in logs if 'GL Driver' not in l[1]][:15]
    b.close()
