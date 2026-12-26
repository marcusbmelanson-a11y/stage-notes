"""QA scenario b: a route with stops; remove a point, reverse, undo, clear and the undo toast."""
import json, sys
sys.path.insert(0, '/home/claude/stagenotes/test/qa')
from qa_common import *

def info(page):
    return page.evaluate("""() => { const b = document.getElementById('sheetBody');
      const pts = [...b.querySelectorAll('.pt')].map(e => e.innerText.replace(/\\n/g, ' '));
      const big = [...b.querySelectorAll('.headline .big')].map(e => e.innerText.replace(/\\n/g, ''));
      const st = (b.querySelector('.status') || {}).innerText;
      const sess = JSON.parse(localStorage.getItem('sn.session') || 'null');
      const tools = [...b.querySelectorAll('.pt-tools button')].map(e => { const r = e.getBoundingClientRect(); return e.dataset.act + '@' + Math.round(r.left) + '-' + Math.round(r.right); });
      return { pts, big, status: st, markers: document.querySelectorAll('.wpwrap').length, markerLabels: [...document.querySelectorAll('.wp b')].map(e => e.textContent).join(''),
        sessionPoints: sess ? sess.points.length : 0, legEnds: sess ? sess.legEnds : null, tools, w: innerWidth,
        book: [...b.querySelectorAll('#book li')].length, checkpoints: [...b.querySelectorAll('#book li')].filter(li => /Checkpoint/.test(li.innerText)).length }; }""")

out = {}
with sync_playwright() as p:
    b, ctx, page, logs = launch(p, settings=SKIP)
    page.goto(APP); wait_map(page)
    page.evaluate("window.__snMap.jumpTo({center: [1.56, 42.56], zoom: 11.5})"); page.wait_for_timeout(600)
    # Ordino -> Coll d'Ordino (stop) -> Canillo -> Pas de la Casa side (Soldeu) as 4 points
    COLL = (42.5556, 1.5719); SOLDEU = (42.5769, 1.6672)
    build_route(page, [ORDINO, COLL])
    out['2 points'] = info(page)
    synth_click(page, *CANILLO); page.wait_for_timeout(400); wait_route(page)
    out['3 points'] = info(page)
    synth_click(page, *SOLDEU); page.wait_for_timeout(400); wait_route(page)
    out['4 points'] = info(page); shot(page, 'b01-four-points')
    page.wait_for_timeout(500)
    # reverse
    page.evaluate("document.querySelector('[data-act=reverse]').click()"); page.wait_for_timeout(400); wait_route(page)
    out['reversed'] = info(page); shot(page, 'b02-reversed')
    # remove the second point (first stop)
    page.evaluate("document.querySelector('[data-del=\"1\"]').click()"); page.wait_for_timeout(400); wait_route(page)
    out['removed stop 1'] = info(page)
    # undo = remove the last point
    page.evaluate("document.querySelector('[data-act=undo]').click()"); page.wait_for_timeout(400); wait_route(page)
    out['after undo'] = info(page)
    # clear, then undo from the toast
    page.evaluate("document.querySelector('[data-act=clear]').click()"); page.wait_for_timeout(300)
    out['cleared'] = info(page); out['cleared_toast'] = toast_text(page); shot(page, 'b03-cleared-toast')
    out['session_after_clear'] = page.evaluate("localStorage.getItem('sn.session')")
    page.locator('#toast button').click(); page.wait_for_timeout(500); wait_route(page)
    out['undo clear'] = info(page)
    # clear again and let the toast time out: is the undo gone, is the map clean
    page.evaluate("document.querySelector('[data-act=clear]').click()"); page.wait_for_timeout(3800)
    out['toast_after_timeout'] = toast_text(page)
    out['route_features_after_clear'] = page.evaluate("window.__snMap.querySourceFeatures('route').length")
    # 12 point limit
    for i in range(13):
        synth_click(page, 42.53 + i * 0.004, 1.52 + i * 0.004); page.wait_for_timeout(120)
    page.wait_for_timeout(300)
    out['13 taps'] = {'markers': page.evaluate("document.querySelectorAll('.wpwrap').length"), 'toast': toast_text(page)}
    page.wait_for_timeout(4000)
    out['13 taps result'] = info(page); shot(page, 'b04-twelve-points')
    out['errors'] = page.evaluate("window.__errors"); out['logs'] = real_logs(logs)[:8]
    b.close()
print(json.dumps(out, indent=1, ensure_ascii=False))
