"""Free roam smoke test: feed GPS positions along a real road (no planned route) and collect the calls."""
import json, sys, time, subprocess
sys.path.insert(0, '/home/claude/stagenotes/test')
from e2e_quick import *

# positions every second along fixture route 1 at about 13 m/s, produced by the engine in Node
js = r"""
const E = require('/home/claude/stagenotes/src/engine.js');
const r = JSON.parse(require('fs').readFileSync('/home/claude/stagenotes/fixtures/route1.route.json'));
const input = E.fromValhalla(r, null); const route = E.analyzeRoute(input, {});
const sim = E.createSimulator(route, { start: +process.argv[1] || 0 }); const out = [];
for (let i = 0; i < (+process.argv[2] || 90); i++) { const f = sim.step(1); out.push([f.lat, f.lon]); if (f.done) break; }
console.log(JSON.stringify(out));
"""
start = sys.argv[1] if len(sys.argv) > 1 else '8000'
secs = sys.argv[2] if len(sys.argv) > 2 else '75'
pts = json.loads(subprocess.check_output(['node', '-e', js, start, secs]))

with sync_playwright() as p:
    b, ctx, page, logs = launch(p)
    ctx.set_geolocation({'latitude': pts[0][0], 'longitude': pts[0][1], 'accuracy': 5})
    page.goto(BASE + '/app/index.html'); wait_map(page)
    page.evaluate("localStorage.setItem('sn.settings', JSON.stringify({soundChecked: true, seenNotice: true, voice: 'system'}))")
    page.reload(); wait_map(page)
    page.locator('[data-act=roam]').click()
    t0 = time.time()
    for i, pt in enumerate(pts):
        ctx.set_geolocation({'latitude': pt[0], 'longitude': pt[1], 'accuracy': 5})
        wait = t0 + (i + 1) * 1.0 - time.time()
        if wait > 0: page.wait_for_timeout(int(wait * 1000))
        if i in (12, 40, len(pts) - 2):
            page.screenshot(path=OUT + '/20-roam-%02d.png' % i)
    st = page.evaluate("() => ({ kind: window.__snDrive.kind, s: window.__snDrive.s, onRoute: window.__snDrive.onRoute, dbg: window.__snDrive.roam && window.__snDrive.roam.debug(), spoken: window.__spoken.map(x => x.text), banner: document.getElementById('banner').textContent, call: document.getElementById('callMain').textContent })")
    print(json.dumps(st, indent=1))
    page.locator('#btnEnd').click(); page.wait_for_timeout(500)
    page.screenshot(path=OUT + '/21-roam-after.png')
    print('LOGS:'); [print('  ', l) for l in logs[:15]]
    b.close()
