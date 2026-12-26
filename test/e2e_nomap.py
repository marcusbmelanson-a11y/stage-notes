"""A browser that cannot draw the map (no WebGL): routes from search, summary, preview drive and calls still work."""
import json, sys, os
sys.path.insert(0, '/home/claude/stagenotes/test')
from e2e_quick import *

ok = True
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', headless=True,
                          args=['--disable-gpu', '--disable-webgl', '--disable-3d-apis', '--no-sandbox', '--autoplay-policy=no-user-gesture-required', '--no-proxy-server'])
    ctx = b.new_context(viewport={'width': 393, 'height': 852}, device_scale_factor=2, is_mobile=True, has_touch=True)
    ctx.add_init_script(INIT)
    page = ctx.new_page()
    logs = []
    page.on('console', lambda m: logs.append(('console.' + m.type, m.text)) if m.type in ('error',) else None)
    page.on('pageerror', lambda e: logs.append(('pageerror', str(e))))
    page.goto(BASE + '/app/index.html?debug=1'); page.wait_for_timeout(1500)
    gl = page.evaluate("!!document.createElement('canvas').getContext('webgl')")
    note = page.evaluate("(document.querySelector('.nomap-note') || {}).innerText || ''")
    if page.locator('#okNotice').count(): page.locator('#okNotice').click()
    page.wait_for_timeout(300)
    hint = page.evaluate("document.getElementById('sheetBody').innerText.slice(0, 120)")
    page.screenshot(path=OUT + '/70-nomap-empty.png')
    for q in ('Ordino', 'Canillo'):
        page.locator('#q').fill(q); page.wait_for_timeout(1500)
        page.locator('#results [data-i="0"]').click(); page.wait_for_timeout(700)
    page.wait_for_function("document.querySelector('[data-act=drive]')", timeout=25000)
    page.wait_for_timeout(3000)
    sheet = page.evaluate("document.getElementById('sheetBody').innerText.slice(0, 160)")
    page.screenshot(path=OUT + '/71-nomap-route.png')
    page.evaluate("localStorage.setItem('sn.settings', JSON.stringify(Object.assign(JSON.parse(localStorage.getItem('sn.settings') || '{}'), {soundChecked: true, seenNotice: true, voice: 'system'})))")
    page.reload(); page.wait_for_timeout(1500)
    page.locator('[data-act=preview]').click(); page.wait_for_timeout(1500)
    for i in range(3): page.locator('#btnPace').click()
    page.wait_for_timeout(12000)
    st = page.evaluate("() => ({ kind: window.__snDrive.kind, s: Math.round(window.__snDrive.s), call: document.getElementById('callMain').textContent, spoken: window.__spoken.map(x => x.text).slice(0, 6), dbg: (window.SNDebug ? window.SNDebug.lines.slice(-8) : []) })")
    page.screenshot(path=OUT + '/72-nomap-preview.png')
    page.locator('#btnEnd').click(); page.wait_for_timeout(500)
    mode = page.evaluate("document.getElementById('app').dataset.mode")
    errs = [l for l in logs if 'WebGL' not in l[1] and 'webgl' not in l[1]]
    print(json.dumps({'webgl': gl, 'note': note[:60], 'hint': hint, 'sheet': sheet, 'preview': st, 'mode after end': mode, 'errors': errs[:8], 'webgl messages': len(logs) - len(errs)}, indent=1))
    ok = (not gl) and note and 'Search for the start' in hint and 'corners' in sheet and st['kind'] == 'preview' and st['s'] > 300 and len(st['spoken']) >= 3 and mode == 'plan' and not errs
    b.close()
print('map-less check passed' if ok else 'MAP-LESS CHECK FAILED')
sys.exit(0 if ok else 1)
