"""Preview-drive smoke test: build a route, start the preview, speed it up, collect what was said."""
import json, sys
sys.path.insert(0, '/home/claude/stagenotes/test')
from e2e_quick import *

def build_route(page, a, b):
    if page.locator('#okNotice').count(): page.locator('#okNotice').click()
    page.wait_for_timeout(200)
    for pt in (a, b):
        page.evaluate("""([la, lo]) => { const m = window.__snMap, c = m.getCanvas(), r = c.getBoundingClientRect(), p = m.project([lo, la]);
          const o = { bubbles: true, cancelable: true, clientX: r.left + p.x, clientY: r.top + p.y, button: 0 };
          for (const t of ['mousedown', 'mouseup', 'click']) c.dispatchEvent(new MouseEvent(t, o)); }""", list(pt)); page.wait_for_timeout(400)
    page.wait_for_function("document.querySelector('[data-act=drive]')", timeout=25000)
    page.wait_for_timeout(2500)

if __name__ == '__main__':
    land = len(sys.argv) > 1 and sys.argv[1] == 'land'
    dark = len(sys.argv) > 2 and sys.argv[2] == 'dark'
    with sync_playwright() as p:
        b, ctx, page, logs = launch(p, 852 if land else 393, 393 if land else 852, dark)
        page.goto(BASE + '/app/index.html'); wait_map(page)
        build_route(page, (42.5556, 1.5332), (42.6230, 1.4990))
        page.evaluate("localStorage.setItem('sn.settings', JSON.stringify(Object.assign(JSON.parse(localStorage.getItem('sn.settings') || '{}'), {soundChecked: true, seenNotice: true, voice: 'system'})))")
        page.reload(); wait_map(page)
        page.locator('[data-act=preview]').click()
        page.wait_for_timeout(5000)
        tag = ('land' if land else 'port') + ('-dark' if dark else '')
        page.screenshot(path=OUT + '/10-preview-start-%s.png' % tag)
        for i in range(3): page.locator('#btnPace').click()   # 8x
        page.wait_for_timeout(9000)
        page.screenshot(path=OUT + '/11-preview-mid-%s.png' % tag)
        page.wait_for_timeout(12000)
        page.screenshot(path=OUT + '/12-preview-later-%s.png' % tag)
        st = page.evaluate("() => ({ s: window.__snDrive.s, v: window.__snDrive.v, kind: window.__snDrive.kind, len: window.__snDrive.route && window.__snDrive.route.length, spoken: window.__spoken.map(x => x.text), call: document.getElementById('callMain').textContent, sub: document.getElementById('callSub').textContent })")
        print(json.dumps(st, indent=1)[:2500])
        page.locator('#btnEnd').click(); page.wait_for_timeout(800)
        page.screenshot(path=OUT + '/13-after-end-%s.png' % tag)
        print('LOGS:'); [print('  ', l) for l in logs[:20]]
        b.close()
