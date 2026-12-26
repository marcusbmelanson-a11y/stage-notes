"""Service worker check: the app shell must load with the network cut."""
import sys, json
sys.path.insert(0, '/home/claude/stagenotes/test')
from e2e_quick import *
with sync_playwright() as p:
    b, ctx, page, logs = launch(p)
    page.goto(BASE + '/app/index.html?sw=1'); wait_map(page)
    page.wait_for_function("navigator.serviceWorker.controller || navigator.serviceWorker.ready.then(() => true)", timeout=15000)
    page.wait_for_timeout(3000)
    page.reload(); wait_map(page)
    ctl = page.evaluate("!!navigator.serviceWorker.controller")
    keys = page.evaluate("caches.keys().then(async ks => { const out = {}; for (const k of ks) out[k] = (await (await caches.open(k)).keys()).length; return out; })")
    ctx.set_offline(True)
    page.reload()
    page.wait_for_timeout(4000)
    st = page.evaluate("() => ({ engine: !!window.SNEngine, map: !!window.__snMap, title: document.title, hint: (document.getElementById('sheetBody') || {}).innerText })")
    print(json.dumps({'controlled': ctl, 'caches': keys, 'offline': st}, indent=1))
    page.screenshot(path=OUT + '/60-offline.png')
    b.close()
