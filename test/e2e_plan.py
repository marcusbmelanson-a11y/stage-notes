"""Planning-screen walk-through: search, layers, settings, road book, saved routes."""
import json, sys
sys.path.insert(0, '/home/claude/stagenotes/test')
from e2e_quick import *
from e2e_drive import build_route

with sync_playwright() as p:
    b, ctx, page, logs = launch(p, dark=(len(sys.argv) > 1 and sys.argv[1] == 'dark'))
    page.goto(BASE + '/app/index.html'); wait_map(page)
    page.locator('#okNotice').click(); page.wait_for_timeout(300)
    page.screenshot(path=OUT + '/30-empty.png')
    # search
    page.locator('#q').click(); page.keyboard.type('canillo', delay=30); page.wait_for_timeout(1500)
    page.screenshot(path=OUT + '/31-search.png')
    page.locator('#results button').first.click(); page.wait_for_timeout(1200)
    page.screenshot(path=OUT + '/32-after-pick.png')
    page.locator('[data-act=clear]').click(); page.wait_for_timeout(300)
    # layers around Ordino
    page.evaluate("window.__snMap.jumpTo({center: [1.5332, 42.5556], zoom: 14})"); page.wait_for_timeout(500)
    for id in ('lyBumps', 'lyCameras', 'lySurface'): page.locator('#' + id).click()
    page.wait_for_timeout(2500)
    page.screenshot(path=OUT + '/33-layers.png')
    print('overlay features:', page.evaluate("window.__snMap.querySourceFeatures('ovl').length"), 'note:', page.evaluate("document.getElementById('layerNote').hidden ? '' : document.getElementById('layerNote').textContent"))
    for id in ('lyBumps', 'lyCameras', 'lySurface'): page.locator('#' + id).click()
    # route 2-ish: Ordino to Canillo over the Coll d'Ordino, with a stop on the pass
    page.evaluate("window.__snMap.jumpTo({center: [1.56, 42.56], zoom: 12})"); page.wait_for_timeout(400)
    build_route(page, (42.5556, 1.5332), (42.5665, 1.5980))
    page.screenshot(path=OUT + '/34-route2.png')
    # full sheet + road book
    page.evaluate("""() => { const g = document.getElementById('sheetGrab'); const ev = (t, y) => g.dispatchEvent(new PointerEvent(t, {clientY: y, pointerId: 1, bubbles: true}));
      ev('pointerdown', 700); ev('pointermove', 300); ev('pointermove', 100); ev('pointerup', 100); }""")
    page.wait_for_timeout(500)
    page.screenshot(path=OUT + '/35-sheet-full.png')
    page.evaluate("document.getElementById('sheetBody').scrollTop = 620"); page.wait_for_timeout(300)
    page.screenshot(path=OUT + '/36-roadbook.png')
    page.evaluate("document.getElementById('sheetBody').scrollTop = 0")
    page.locator('[data-act=save]').click(); page.wait_for_timeout(400)
    page.screenshot(path=OUT + '/37-saved-toast.png')
    page.locator('#sheetGrab').click(); page.wait_for_timeout(400)
    page.locator('#btnRoutes').click(); page.wait_for_timeout(400)
    page.screenshot(path=OUT + '/38-routes.png')
    page.locator('[data-close]').click(); page.wait_for_timeout(200)
    page.locator('#btnSettings').click(); page.wait_for_timeout(400)
    page.screenshot(path=OUT + '/39-settings.png')
    page.evaluate("document.querySelector('.panel-body').scrollTop = 700"); page.wait_for_timeout(200)
    page.screenshot(path=OUT + '/40-settings-2.png')
    page.evaluate("document.querySelector('.panel-body').scrollTop = 1500"); page.wait_for_timeout(200)
    page.screenshot(path=OUT + '/41-settings-3.png')
    print('LOGS:'); [print('  ', l) for l in logs if 'GL Driver' not in l[1]][:15]
    b.close()
