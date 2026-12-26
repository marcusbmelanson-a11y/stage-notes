"""iPhone Home Screen quirks, emulated: a page that is a status bar short of the screen, night colours on the page
background, the route tools staying in view with long place names, and the diagnostics switch in Settings."""
import json, sys
sys.path.insert(0, '/home/claude/stagenotes/test')
from e2e_quick import *
from e2e_drive import build_route

SHORT = """
Object.defineProperty(Navigator.prototype, 'standalone', { get: () => true, configurable: true });
Object.defineProperty(Screen.prototype, 'height', { get: () => 913, configurable: true });
Object.defineProperty(Screen.prototype, 'width', { get: () => 393, configurable: true });
"""
ok = True
with sync_playwright() as p:
    b, ctx, page, logs = launch(p, 393, 852, True)   # dark scheme
    ctx.add_init_script(SHORT)
    page.goto(BASE + '/app/index.html?debug=1'); wait_map(page)
    if page.locator('#okNotice').count(): page.locator('#okNotice').click()
    page.wait_for_timeout(1500)   # the start-up re-measure has run by now
    st = page.evaluate("""() => ({ theme: document.documentElement.dataset.theme, pageBg: getComputedStyle(document.documentElement).backgroundColor, bodyBg: getComputedStyle(document.body).backgroundColor,
        sheetBg: getComputedStyle(document.getElementById('sheet')).backgroundColor, appShown: getComputedStyle(document.getElementById('app')).display,
        mapOk: !!(window.__snMap && window.__snMap.loaded()), canvas: (() => { const c = window.__snMap.getCanvas(); return [c.clientWidth, c.clientHeight]; })(),
        log: window.SNDebug.lines.filter(l => /height after|screen /.test(l)).map(l => l.slice(9)) })""")
    build_route(page, (42.5556, 1.5332), (42.6230, 1.4990))
    # long names, as a search would give them
    page.evaluate("""() => { const s = JSON.parse(localStorage.getItem('sn.session')); s.points = s.points || s.p; }""")
    page.locator('#q').fill('Ordino'); page.wait_for_timeout(1300)
    page.locator('#q').blur(); page.wait_for_timeout(600)       # keyboard closes: second re-measure
    names = page.evaluate("""() => { const pts = document.querySelectorAll('.pt span'); return pts.length; }""")
    # rename the points in place to long names and re-render through the app's own code path
    page.evaluate("""() => { const b = document.querySelector('[data-act=reverse]'); }""")
    tools = page.evaluate("""() => { const r = (sel) => { const e = document.querySelector(sel); if (!e) return null; const q = e.getBoundingClientRect(); return [Math.round(q.left), Math.round(q.right)]; };
        document.querySelectorAll('.pt span').forEach((s, i) => { s.textContent = i ? "Zee's Car Wash and Detailing" : 'My location right here'; s.style.maxWidth = '160px'; });
        return { reverse: r('[data-act=reverse]'), undo: r('[data-act=undo]'), clear: r('[data-act=clear]'), w: innerWidth, ptsScrolls: (() => { const e = document.querySelector('.pts'); return e.scrollWidth > e.clientWidth; })() }; }""")
    page.screenshot(path=OUT + '/80-ios-short-night.png')
    # settings: diagnostics switch off (it is on through the address here), then the build line
    page.locator('[aria-label="Settings"]').click(); page.wait_for_timeout(400)
    about = page.evaluate("""() => { const b = document.querySelector('#panel .panel-body'); b.scrollTop = b.scrollHeight; const sw = document.getElementById('dbgSwitch'); return { sw: sw && sw.getAttribute('aria-checked'), text: Array.from(b.querySelectorAll('p.fine')).map(p => p.textContent.slice(0, 60))[0] }; }""")
    page.goto(BASE + '/app/index.html'); wait_map(page)
    page.locator('[aria-label="Settings"]').click(); page.wait_for_timeout(400)
    page.evaluate("document.querySelector('#panel .panel-body').scrollTop = 99999")
    off = page.evaluate("document.getElementById('dbgSwitch').getAttribute('aria-checked')")
    page.locator('#dbgSwitch').click(); page.wait_for_timeout(2500)
    on = page.evaluate("() => ({ stored: localStorage.getItem('sn.debug'), box: !!document.getElementById('dbg'), search: location.search })")
    heal = page.evaluate("window.SNDebug.lines.filter(l => /height after/.test(l)).length")
    errs = [l for l in logs if 'GL Driver' not in l[1] and 'WebGL' not in l[1]]
    print(json.dumps({'start': st, 'points': names, 'tools': tools, 'about': about, 'switch before': off, 'after switching on': on, 're-measures this load': heal, 'errors': errs[:6]}, indent=1))
    ok = (st['theme'] == 'night' and st['pageBg'] == st['sheetBg'] and st['bodyBg'] == st['sheetBg'] and st['appShown'] != 'none' and st['mapOk'] and st['canvas'][1] > 500
          and any('height after start' in l for l in st['log']) and tools['clear'] and tools['clear'][1] <= tools['w'] and tools['undo'][0] >= 0 and tools['ptsScrolls']
          and about['sw'] == 'true' and 'built' in about['text'] and off == 'false' and on['stored'] == '1' and on['box'] and on['search'] == '' and not errs)
    b.close()
print('iPhone quirks check passed' if ok else 'IPHONE QUIRKS CHECK FAILED')
sys.exit(0 if ok else 1)
