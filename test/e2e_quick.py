"""Quick end-to-end smoke run of the built app against the local mock services.
Usage: python3 test/e2e_quick.py [outdir]
"""
import json, sys, time, os
from playwright.sync_api import sync_playwright

OUT = os.environ.get('SN_SHOTS', '/home/claude/stagenotes/scratch/shots')
os.makedirs(OUT, exist_ok=True)
BASE = 'http://127.0.0.1:8787'
CFG = {
    'valhalla': BASE + '/valhalla', 'osrm': BASE + '/osrm-missing',
    'overpass': [BASE + '/overpass/api/interpreter'], 'photon': BASE + '/photon', 'meteo': BASE + '/meteo',
    'tiles': BASE + '/tiles/planet', 'glyphs': BASE + '/tiles/fonts/{fontstack}/{range}.pbf',
}
INIT = """
window.SN_CONFIG = %s;
window.SN_CONFIG.brief = false;      // tests start drives directly; the rundown has its own test
window.SN_CONFIG.aircraft = false;   // no aircraft feed in the test bed; the Lookout test turns it back on
try { if (!localStorage.getItem('sn.view')) localStorage.setItem('sn.view', JSON.stringify({lat: 42.578, lon: 1.515, zoom: 11.6})); } catch (e) {}
window.__spoken = [];
(function () {
  const rec = { speaking: false, pending: false, getVoices: () => [{ name: 'Stub', lang: 'en-US', voiceURI: 'stub', default: true }], cancel() {}, pause() {}, resume() {},
    addEventListener() {}, removeEventListener() {},
    speak(u) { if (u.text && u.text.trim()) window.__spoken.push({ t: Date.now(), text: u.text }); setTimeout(() => { if (u.onstart) u.onstart({}); }, 0); setTimeout(() => { if (u.onend) u.onend({}); }, Math.min(1500, 250 + u.text.length * 35)); } };
  try { Object.defineProperty(window, 'speechSynthesis', { value: rec, configurable: true }); } catch (e) { window.speechSynthesis = rec; }
  window.SpeechSynthesisUtterance = function (text) { this.text = text; };
})();
""" % json.dumps(CFG)

def launch(p, w=393, h=852, dark=False):
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', headless=True,
                          args=['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-webgl', '--no-sandbox', '--autoplay-policy=no-user-gesture-required', '--no-proxy-server'])
    ctx = b.new_context(viewport={'width': w, 'height': h}, device_scale_factor=2, is_mobile=True, has_touch=True,
                        user_agent='Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1',
                        color_scheme='dark' if dark else 'light', geolocation={'latitude': 42.5556, 'longitude': 1.5332}, permissions=['geolocation'])
    ctx.add_init_script(INIT)
    page = ctx.new_page()
    logs = []
    page.on('console', lambda m: logs.append(('console.' + m.type, m.text)) if m.type in ('error', 'warning') else None)
    page.on('pageerror', lambda e: logs.append(('pageerror', str(e))))
    page.on('requestfailed', lambda r: logs.append(('requestfailed', r.url + ' ' + str(r.failure))))
    return b, ctx, page, logs

def wait_map(page, timeout=20000):
    page.wait_for_function("window.__snMap && window.__snMap.loaded()", timeout=timeout)
    page.wait_for_timeout(600)

def tap_map(page, lat, lon):
    pt = page.evaluate("([la, lo]) => { const p = window.__snMap.project([lo, la]); return [p.x, p.y]; }", [lat, lon])
    page.touchscreen.tap(pt[0], pt[1])

if __name__ == '__main__':
    with sync_playwright() as p:
        b, ctx, page, logs = launch(p)
        page.goto(BASE + '/app/index.html')
        wait_map(page)
        page.screenshot(path=OUT + '/01-first-run.png')
        if page.locator('#okNotice').count():
            page.locator('#okNotice').click()
        page.wait_for_timeout(300)
        page.screenshot(path=OUT + '/02-empty.png')
        # Ordino to Arcalis ski area
        tap_map(page, 42.5556, 1.5332); page.wait_for_timeout(400)
        tap_map(page, 42.6230, 1.4990)
        try:
            page.wait_for_function("document.querySelector('[data-act=drive]')", timeout=20000)
        except Exception as e:
            print('route did not appear:', e)
        page.wait_for_timeout(2500)
        page.screenshot(path=OUT + '/03-route.png')
        info = page.evaluate("""() => { const r = window.__snMap && document.querySelector('#sheetBody'); return { text: r ? r.innerText.slice(0, 600) : null }; }""")
        print(json.dumps(info, indent=1))
        # open the sheet fully
        page.evaluate("document.getElementById('sheetGrab').dispatchEvent(new PointerEvent('pointerdown', {clientY: 500, pointerId: 1, bubbles: true})); document.getElementById('sheetGrab').dispatchEvent(new PointerEvent('pointerup', {clientY: 500, pointerId: 1, bubbles: true}));")
        page.wait_for_timeout(500)
        page.screenshot(path=OUT + '/04-sheet-half.png')
        print('LOGS:')
        for l in logs[:40]: print('  ', l)
        b.close()
