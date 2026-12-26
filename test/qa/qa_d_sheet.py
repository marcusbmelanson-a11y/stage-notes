"""QA scenario d: the full-height sheet. Summary numbers against each other and against the road book; ribbon scrub."""
import json, sys, re
sys.path.insert(0, '/home/claude/stagenotes/test/qa')
from qa_common import *

READ = """() => { const b = document.getElementById('sheetBody'); const D = window.__snDrive;
  const facts = {}; b.querySelectorAll('.facts div').forEach(d => { facts[d.querySelector('span').textContent] = d.querySelector('b').textContent; });
  const grades = {}; b.querySelectorAll('.grades div').forEach(d => { grades[d.querySelector('span').textContent] = +d.querySelector('b').textContent; });
  const rows = [...b.querySelectorAll('#book li')].map(li => ({ km: li.querySelector('.km').textContent, gap: li.querySelector('.gap').textContent, what: li.querySelector('.what').innerText.replace(/\\n/g, ' / '),
    g: (li.querySelector('.tile') || {}).dataset ? li.querySelector('.tile').dataset.g || null : null, cls: (li.querySelector('.tile') || {}).className, s: +li.dataset.s }));
  return { text: b.innerText, facts, grades, rows, big: [...b.querySelectorAll('.headline .big')].map(e => e.innerText.replace(/\\n/g, '')), status: (b.querySelector('.status') || {}).innerText,
    surface: (b.querySelector('.surface-key') || {}).innerText, detent: document.getElementById('sheet').dataset.detent }; }"""
ENGINE = """() => { const s = JSON.parse(localStorage.getItem('sn.session')); return s ? { poly: s.poly.length, maneuvers: s.maneuvers.length, edges: s.edges.length, hazards: s.hazards.length, distance: s.distance, duration: s.duration, bytes: localStorage.getItem('sn.session').length } : null; }"""

def check(name, d):
    rows, facts, grades = d['rows'], d['facts'], d['grades']
    res = {'route': name}
    corner_rows = [r for r in rows if r['g']]
    hairpin_rows = [r for r in rows if r['g'] == '7']
    res['corners: fact / status line / road book rows with a corner tile'] = [facts.get('Corners'), (re.match(r'(\d+) corner', d['status'] or '') or [None, None])[1], len(corner_rows)]
    res['grade bars sum'] = sum(grades.values())
    res['hairpins: bar H / road book rows'] = [grades.get('H'), len(hairpin_rows), len([r for r in rows if 'Hairpin' in r['what']])]
    by = {}
    for r in corner_rows: by[r['g']] = by.get(r['g'], 0) + 1
    res['grade bars'] = grades; res['road book rows by tile colour (7 = hairpin)'] = dict(sorted(by.items()))
    # what number the row says against the colour of its tile
    mism = [r for r in corner_rows if r['g'] != '7' and re.search(r'(Left|Right) (\d)', r['what']) and re.search(r'(Left|Right) (\d)', r['what']).group(2) != r['g']]
    res['rows whose spoken grade differs from the grade their tile is coloured and counted as'] = len(mism); res['examples'] = [r['what'] + ' tile g' + r['g'] for r in mism[:4]]
    res['bumps: fact / rows'] = [facts.get('Speed bumps'), len([r for r in rows if re.search(r'Bump|Dip|Rumble', r['what'])])]
    res['cameras: fact / rows'] = [facts.get('Cameras'), len([r for r in rows if 'camera' in r['what']])]
    res['rail: fact / rows'] = [facts.get('Rail crossings'), len([r for r in rows if 'Rail' in r['what']])]
    res['tunnels: fact / rows'] = [facts.get('Tunnels'), len([r for r in rows if 'Tunnel' in r['what']])]
    res['bridges: fact / rows'] = [facts.get('Bridges'), len([r for r in rows if 'Bridge' in r['what']])]
    res['roundabouts: fact / rows'] = [facts.get('Roundabouts'), len([r for r in rows if 'Roundabout' in r['what']])]
    res['other rows'] = sorted(set(r['what'] for r in rows if not r['g'] and not re.search(r'Bump|Dip|Rumble|camera|Rail|Tunnel|Bridge|Roundabout', r['what'])))
    res['headline'] = d['big']; res['last row'] = rows[-1] if rows else None; res['surface'] = d['surface']
    res['bad text'] = re.findall(r'NaN|undefined|null|Infinity|\[object', d['text'])
    res['dashes'] = re.findall(r'.{12}[\u2013\u2014].{12}', d['text'])
    # the gap column against the real gap between rows
    big = []
    for i in range(1, len(rows)):
        real = rows[i]['s'] - rows[i - 1]['s']
        if real > 1100: big.append({'row': rows[i]['what'], 'gap column says': rows[i]['gap'], 'real gap from the row before (m, start to start)': real})
    res['gaps over 1.1 km'] = big[:5]
    return res

out = []
with sync_playwright() as p:
    b, ctx, page, logs = launch(p, settings=SKIP)
    page.goto(APP); wait_map(page)
    for name, pts, view in [('Ordino to Arcalis', [ORDINO, ARCALIS], [1.515, 42.59, 11.3]), ('Santa Coloma to Escaldes (town)', [(42.4984, 1.5060), (42.5090, 1.5404)], [1.523, 42.504, 13]),
                            ('Sant Julia to the Coll de la Gallina track', [(42.46666, 1.49206), (42.45774, 1.44804)], [1.47, 42.46, 12.5]), ('Soldeu to Pas de la Casa', [(42.57694, 1.66717), PAS], [1.70, 42.56, 12])]:
        if page.locator('[data-act=clear]').count(): page.evaluate("document.querySelector('[data-act=clear]').click()"); page.wait_for_timeout(300)
        page.evaluate("(v) => window.__snMap.jumpTo({center: [v[0], v[1]], zoom: v[2]})", view); page.wait_for_timeout(500)
        build_route(page, pts)
        page.wait_for_timeout(600)
        d = page.evaluate(READ)
        r = check(name, d); r['stored'] = page.evaluate(ENGINE)
        out.append(r)
        if name.startswith('Ordino'):
            shot(page, 'd01-peek')
            got = set_detent(page, 'half'); shot(page, 'd02-half'); r['half detent'] = got
            # ribbon scrub at half height: where is the marker, is it visible above the sheet?
            rb = page.evaluate("(() => { const r = document.getElementById('ribbon').getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; })()")
            page.evaluate("""(rb) => { const c = document.getElementById('ribbon'); const ev = (t, x) => c.dispatchEvent(new PointerEvent(t, {clientX: x, clientY: rb[1] + 10, pointerId: 9, bubbles: true}));
              ev('pointerdown', rb[0] + rb[2] * 0.3); ev('pointermove', rb[0] + rb[2] * 0.5); }""", rb)
            page.wait_for_timeout(700)
            r['scrub'] = page.evaluate("""() => { const d = document.querySelector('.dot.maplibregl-marker'); const sh = document.getElementById('sheet').getBoundingClientRect(); const top = document.getElementById('top').getBoundingClientRect();
              if (!d) return { marker: false }; const m = d.getBoundingClientRect(); return { marker: true, markerY: Math.round(m.top + m.height / 2), markerX: Math.round(m.left + m.width / 2), sheetTop: Math.round(sh.top), topBarBottom: Math.round(top.bottom), hiddenUnderSheet: m.top + m.height / 2 > sh.top, zoom: window.__snMap.getZoom() }; }""")
            shot(page, 'd03-scrub-half')
            page.evaluate("""(rb) => { const c = document.getElementById('ribbon'); c.dispatchEvent(new PointerEvent('pointerup', {clientX: rb[0] + rb[2] * 0.5, clientY: rb[1] + 10, pointerId: 9, bubbles: true})); }""", rb)
            page.wait_for_timeout(300)
            r['scrub marker removed on release'] = page.evaluate("!document.querySelector('.dot.maplibregl-marker')")
            got = set_detent(page, 'full'); r['full detent'] = got; shot(page, 'd04-full')
            page.evaluate("document.getElementById('sheetBody').scrollTop = 560"); page.wait_for_timeout(300); shot(page, 'd05-full-roadbook')
            page.evaluate("document.getElementById('sheetBody').scrollTop = 0")
            # tap a road book row: the sheet folds and the map goes there
            page.evaluate("document.querySelectorAll('#book li')[20].click()"); page.wait_for_timeout(900)
            r['row tap'] = page.evaluate("({ detent: document.getElementById('sheet').dataset.detent, zoom: window.__snMap.getZoom() })")
            shot(page, 'd06-row-tap')
    out.append({'errors': page.evaluate("window.__errors"), 'logs': real_logs(logs)[:8]})
    b.close()
print(json.dumps(out, indent=1, ensure_ascii=False))
