"""QA scenario c: the three map layers on and off at several zooms."""
import json, sys
sys.path.insert(0, '/home/claude/stagenotes/test/qa')
from qa_common import *

STATE = """() => { const m = window.__snMap; const n = document.getElementById('layerNote');
  const vis = (id) => m.getLayoutProperty(id, 'visibility') || 'visible';
  return { zoom: +m.getZoom().toFixed(1), note: n.hidden ? '' : n.textContent,
    pressed: ['lyBumps', 'lyCameras', 'lySurface'].map(i => document.getElementById(i).getAttribute('aria-pressed')).join(','),
    loading: ['lyBumps', 'lyCameras'].map(i => document.getElementById(i).classList.contains('loading')).join(','),
    ovlSource: (m.getSource('ovl')._data && m.getSource('ovl')._data.features ? m.getSource('ovl')._data.features.length : (m.getSource('ovl').serialize().data.features || []).length),
    bumpDrawn: m.queryRenderedFeatures({ layers: ['ovl-bump'] }).length, camDrawn: m.queryRenderedFeatures({ layers: ['ovl-camera'] }).length,
    unpavedDrawn: m.queryRenderedFeatures({ layers: ['road-unpaved'] }).length,
    visibility: { bump: vis('ovl-bump'), camera: vis('ovl-camera'), unpaved: vis('road-unpaved') } }; }"""
out = []
with sync_playwright() as p:
    b, ctx, page, logs = launch(p, settings=SKIP)
    reqs = []
    page.on('request', lambda r: reqs.append(r.post_data or '') if '/overpass/' in r.url else None)
    page.goto(APP); wait_map(page)
    def go(center, zoom, wait=1800):
        page.evaluate("([c, z]) => window.__snMap.jumpTo({center: c, zoom: z})", [center, zoom]); page.wait_for_timeout(wait)
    def step(label, shotname=None):
        s = page.evaluate(STATE); s['step'] = label; out.append(s)
        if shotname: shot(page, shotname)
    # Santa Coloma / Andorra la Vella: the mock has two bumps, a camera and a chicane on the main road here
    TOWN = [1.5119, 42.5019]
    go(TOWN, 15.5); step('town z15.5, all layers off')
    page.locator('#lyBumps').click(); page.wait_for_timeout(1800); step('bumps on at z15.5', 'c01-bumps-z15')
    page.locator('#lyCameras').click(); page.wait_for_timeout(1800); step('bumps + cameras on at z15.5')
    go([1.5201, 42.5055], 15.0); step('camera spot z15', 'c02-camera-z15')
    go([1.5201, 42.5055], 12.0); step('z12: bumps too far, cameras ok', 'c03-z12')
    go([1.5201, 42.5055], 9.0); step('z9: both too far', 'c04-z9')
    go([1.5201, 42.5055], 13.0); step('back to z13')
    page.locator('#lyBumps').click(); page.wait_for_timeout(1200); step('bumps off at z13 (cameras still on)')
    page.locator('#lyCameras').click(); page.wait_for_timeout(600); step('all off again')
    # unpaved: the dirt track above Sant Julia (fixture route 3 ends on it)
    go([1.4510, 42.4551], 14.0); page.locator('#lySurface').click(); page.wait_for_timeout(1500); step('unpaved on at z14 over the dirt track', 'c05-unpaved-z14')
    for z in (12.0, 11.0, 10.0, 8.5, 7.0):
        go([1.4510, 42.4551], z, 1500); step('unpaved on at z%s' % z, 'c06-unpaved-z%d' % int(z) if z in (11.0, 7.0) else None)
    page.locator('#lySurface').click(); page.wait_for_timeout(500); step('unpaved off')
    # an area with nothing mapped
    go([1.60, 42.62], 14.0); page.locator('#lyBumps').click(); page.wait_for_timeout(2000); step('bumps on where none are mapped', 'c07-none')
    # move repeatedly: how many Overpass requests does panning cost?
    n0 = len(reqs)
    for i in range(6):
        go([1.60 + i * 0.003, 42.62], 14.0, 900)
    out.append({'overpass requests for 6 small pans (0.003 deg each)': len(reqs) - n0})
    out.append({'overpass queries': [q[:160] for q in reqs[:3]], 'errors': page.evaluate("window.__errors"), 'logs': real_logs(logs)[:6]})
    b.close()
print(json.dumps(out, indent=1))
