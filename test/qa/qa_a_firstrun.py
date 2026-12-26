"""QA scenario a: first run. Notice, empty state, From my location, search, pick a result."""
import json, sys
sys.path.insert(0, '/home/claude/stagenotes/test/qa')
from qa_common import *

out = {}
with sync_playwright() as p:
    b, ctx, page, logs = launch(p, view=False)       # nothing stored at all: a true first visit
    page.goto(APP); wait_map(page)
    out['notice_shown'] = page.locator('#okNotice').count() == 1
    out['notice_text'] = page.evaluate("document.getElementById('panel').innerText")
    shot(page, 'a01-notice')
    # the notice is modal: a tap on the scrim must not close it, a tap on the map must not add a point
    page.mouse.click(196, 120); page.wait_for_timeout(200)
    out['notice_still_there_after_scrim_tap'] = page.locator('#okNotice').count() == 1
    out['notice_close_button'] = page.locator('#panel [data-close]').count()
    view0 = page.evaluate("(() => { const c = window.__snMap.getCenter(); return [c.lat, c.lng, window.__snMap.getZoom()]; })()")
    page.locator('#okNotice').click(); page.wait_for_timeout(1800)
    view1 = page.evaluate("(() => { const c = window.__snMap.getCenter(); return [c.lat, c.lng, window.__snMap.getZoom()]; })()")
    out['view_before'] = view0; out['view_after_understood'] = view1
    out['empty_text'] = sheet_text(page)
    out['toast_after_notice'] = toast_text(page)
    shot(page, 'a02-empty')
    out['settings_saved'] = page.evaluate("localStorage.getItem('sn.settings')")
    # From my location
    page.locator('[data-act=fromhere]').click(); page.wait_for_timeout(1500)
    out['after_fromhere_sheet'] = sheet_text(page); out['after_fromhere_toast'] = toast_text(page)
    out['points'] = page.evaluate("JSON.parse(localStorage.getItem('sn.session') || 'null')")
    shot(page, 'a03-from-here')
    # search
    page.locator('#q').click(); page.keyboard.type('can', delay=40); page.wait_for_timeout(1200)
    out['results_can'] = page.evaluate("[...document.querySelectorAll('#results li')].map(li => li.innerText.replace(/\\n/g, ' | '))")
    shot(page, 'a04-search-can')
    page.keyboard.type('illo', delay=40); page.wait_for_timeout(1200)
    out['results_canillo'] = page.evaluate("[...document.querySelectorAll('#results li')].map(li => li.innerText.replace(/\\n/g, ' | '))")
    shot(page, 'a05-search-canillo')
    page.locator('#results button').first.click()
    wait_route(page)
    out['after_pick_sheet'] = sheet_text(page)[:400]
    out['q_value_after_pick'] = page.evaluate("document.getElementById('q').value")
    page.wait_for_timeout(800)
    shot(page, 'a06-route-from-search')
    out['session_name'] = page.evaluate("(JSON.parse(localStorage.getItem('sn.session') || '{}')).name")
    # a query with no match, and a two-letter query
    page.locator('#q').click(); page.keyboard.type('zzzzqq', delay=30); page.wait_for_timeout(1200)
    out['results_nomatch'] = page.evaluate("[...document.querySelectorAll('#results li')].map(li => li.innerText)")
    shot(page, 'a07-search-nomatch')
    for _ in range(6): page.keyboard.press('Backspace')
    page.wait_for_timeout(600)
    out['results_hidden_when_cleared'] = page.evaluate("document.getElementById('results').hidden")
    out['errors'] = page.evaluate("window.__errors")
    out['logs'] = real_logs(logs)[:10]
    b.close()
print(json.dumps(out, indent=1, ensure_ascii=False))
