"""QA scenario d (ribbon): drag across the ribbon with a real pointer at half and full height. Where does the marker show?"""
import json, sys
sys.path.insert(0, '/home/claude/stagenotes/test/qa')
from qa_common import *

def drag_sheet(page, y_to):
    g = page.evaluate("(() => { const r = document.getElementById('sheetGrab').getBoundingClientRect(); return [r.left + r.width / 2, r.top + 12]; })()")
    page.mouse.move(g[0], g[1]); page.mouse.down(); page.mouse.move(g[0], (g[1] + y_to) / 2, steps=4); page.mouse.move(g[0], y_to, steps=4); page.mouse.up(); page.wait_for_timeout(450)
    return page.evaluate("document.getElementById('sheet').dataset.detent")

MARK = """() => { const d = document.querySelector('.dot.maplibregl-marker'); const sh = document.getElementById('sheet').getBoundingClientRect(); const top = document.getElementById('top').getBoundingClientRect();
  const c = window.__snMap.getCenter(), pc = window.__snMap.project(c);
  if (!d) return { marker: false }; const m = d.getBoundingClientRect();
  const el = document.elementFromPoint(m.left + m.width / 2, m.top + m.height / 2);
  return { marker: true, markerY: Math.round(m.top + m.height / 2), sheetTop: Math.round(sh.top), topBarBottom: Math.round(top.bottom), screenH: innerHeight,
    coveredBy: el ? (el.closest('#sheet') ? 'the sheet' : el.closest('#top') ? 'the top bar' : el.className || el.tagName) : null, zoom: +window.__snMap.getZoom().toFixed(1) }; }"""
out = {}
with sync_playwright() as p:
    for (w, h, tag) in [(393, 852, 'portrait'), (852, 393, 'landscape')]:
        b, ctx, page, logs = launch(p, w, h, settings=SKIP)
        page.goto(APP); wait_map(page)
        build_route(page, [ORDINO, ARCALIS]); page.wait_for_timeout(500)
        res = {}
        for det, y in [('half', h * 0.45), ('full', 30)]:
            got = drag_sheet(page, y)
            page.evaluate("document.getElementById('sheetBody').scrollTop = 0")
            rb = page.evaluate("(() => { const e = document.getElementById('ribbon'); if (!e) return null; const r = e.getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; })()")
            vis = rb and rb[1] > 0 and rb[1] + rb[3] < h
            if not vis:
                page.evaluate("document.getElementById('ribbon').scrollIntoView({block: 'center'})"); page.wait_for_timeout(200)
                rb = page.evaluate("(() => { const r = document.getElementById('ribbon').getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; })()")
            y0 = rb[1] + rb[3] / 2
            page.mouse.move(rb[0] + rb[2] * 0.2, y0); page.mouse.down(); page.mouse.move(rb[0] + rb[2] * 0.4, y0, steps=5); page.mouse.move(rb[0] + rb[2] * 0.6, y0, steps=5); page.wait_for_timeout(600)
            res[det] = {'detent': got, 'while dragging': page.evaluate(MARK)}
            shot(page, 'd10-scrub-%s-%s' % (tag, det))
            page.mouse.up(); page.wait_for_timeout(300)
            res[det]['marker gone after release'] = page.evaluate("!document.querySelector('.dot.maplibregl-marker')")
            res[det]['sheet scrolled during drag'] = page.evaluate("document.getElementById('sheetBody').scrollTop")
        res['errors'] = page.evaluate("window.__errors"); res['logs'] = real_logs(logs)[:5]
        out[tag] = res
        b.close()
print(json.dumps(out, indent=1))
