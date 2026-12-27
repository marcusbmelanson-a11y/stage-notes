"""QA helpers on top of test/e2e_quick.py: launch with config overrides, settings, optional geolocation, fetch delays."""
import json, os, sys, time, subprocess
sys.path.insert(0, '/home/claude/stagenotes/test')
from playwright.sync_api import sync_playwright  # noqa: F401

OUT = os.environ.get('SN_SHOTS', '/home/claude/stagenotes/test/qa/shots')
os.makedirs(OUT, exist_ok=True)
BASE = 'http://127.0.0.1:8787'
APP = BASE + '/app/index.html'
CFG = {
    'valhalla': BASE + '/valhalla', 'osrm': BASE + '/osrm-missing',
    'overpass': [BASE + '/overpass/api/interpreter'], 'photon': BASE + '/photon', 'meteo': BASE + '/meteo',
    'tiles': BASE + '/tiles/planet', 'glyphs': BASE + '/tiles/fonts/{fontstack}/{range}.pbf',
}
DEAD = 'http://127.0.0.1:9'   # closed port: connection refused at once
SKIP = {'soundChecked': True, 'seenNotice': True, 'voice': 'system'}

ORDINO = (42.5556, 1.5332); ARCALIS = (42.6230, 1.4990); CANILLO = (42.5665, 1.5980)
ANDORRA = (42.5063, 1.5218); PAS = (42.5425, 1.7338); SANTJULIA = (42.4637, 1.4913)


def init_script(cfg=None, settings=None, view=True, speech_ms=None, extra=''):
    c = dict(CFG); c.update(cfg or {})
    s = "window.SN_CONFIG = %s;\n" % json.dumps(c)
    s += "window.SN_CONFIG.aircraft = false;\n"
    s += "window.SN_CONFIG.brief = false;\n"
    if view:
        s += "try { if (!localStorage.getItem('sn.view')) localStorage.setItem('sn.view', JSON.stringify({lat: 42.578, lon: 1.515, zoom: 11.6})); } catch (e) {}\n"
    if settings is not None:
        s += "try { if (!localStorage.getItem('sn.settings')) localStorage.setItem('sn.settings', JSON.stringify(%s)); } catch (e) {}\n" % json.dumps(settings)
    dur = "Math.min(1500, 250 + u.text.length * 35)" if speech_ms is None else str(speech_ms)
    s += """
window.__spoken = []; window.__errors = [];
window.addEventListener('error', (e) => window.__errors.push('error: ' + e.message));
window.addEventListener('unhandledrejection', (e) => window.__errors.push('unhandledrejection: ' + (e.reason && (e.reason.stack || e.reason.message) || e.reason)));
(function () {
  const rec = { speaking: false, pending: false, getVoices: () => [{ name: 'Stub', lang: 'en-US', voiceURI: 'stub', default: true }], cancel() { window.__cancels = (window.__cancels || 0) + 1; }, pause() {}, resume() {},
    addEventListener() {}, removeEventListener() {},
    speak(u) { if (u.text && u.text.trim()) window.__spoken.push({ t: Date.now(), text: u.text, s: window.__snDrive ? window.__snDrive.s : null, kind: window.__snDrive ? window.__snDrive.kind : null, rate: u.rate, volume: u.volume });
      setTimeout(() => { if (u.onstart) u.onstart({}); }, 0); setTimeout(() => { if (u.onend) u.onend({}); }, %s); } };
  try { Object.defineProperty(window, 'speechSynthesis', { value: rec, configurable: true }); } catch (e) { window.speechSynthesis = rec; }
  window.SpeechSynthesisUtterance = function (text) { this.text = text; };
})();
""" % dur
    return s + extra


def launch(p, w=393, h=852, dark=False, geo=ORDINO, cfg=None, settings=None, view=True, speech_ms=None, extra='', dsf=2, reduced_motion=None):
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', headless=True,
                          args=['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-webgl', '--no-sandbox',
                                '--autoplay-policy=no-user-gesture-required', '--no-proxy-server'])
    kw = dict(viewport={'width': w, 'height': h}, device_scale_factor=dsf, is_mobile=True, has_touch=True,
              user_agent='Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1',
              color_scheme='dark' if dark else 'light')
    if reduced_motion: kw['reduced_motion'] = reduced_motion
    if geo is not None:
        kw['geolocation'] = {'latitude': geo[0], 'longitude': geo[1], 'accuracy': 5}; kw['permissions'] = ['geolocation']
    ctx = b.new_context(**kw)
    ctx.add_init_script(init_script(cfg, settings, view, speech_ms, extra))
    page = ctx.new_page()
    logs = []
    page.on('console', lambda m: logs.append(('console.' + m.type, m.text)) if m.type in ('error', 'warning') else None)
    page.on('pageerror', lambda e: logs.append(('pageerror', str(e))))
    page.on('requestfailed', lambda r: logs.append(('requestfailed', r.url + ' ' + str(r.failure))))
    return b, ctx, page, logs


def real_logs(logs):
    """Console noise that is harmless in this sandbox is left out."""
    skip = ('GL Driver', 'GPU stall', 'accounts.google.com', 'ReadPixels', 'voice/voice-', 'WebGL', 'swiftshader')
    return [l for l in logs if not any(k in l[1] for k in skip)]


def wait_map(page, timeout=25000):
    page.wait_for_function("window.__snMap && window.__snMap.loaded()", timeout=timeout)
    page.wait_for_timeout(500)


def click_map(page, lat, lon):
    """A real tap on the map canvas at a coordinate (must be in view and not under the sheet or the top bar)."""
    pt = page.evaluate("([la, lo]) => { const m = window.__snMap, r = m.getCanvas().getBoundingClientRect(), p = m.project([lo, la]); return [r.left + p.x, r.top + p.y]; }", [lat, lon])
    page.mouse.click(pt[0], pt[1])
    return pt


def synth_click(page, lat, lon):
    """Synthetic click events on the canvas (works even where another element covers the point)."""
    page.evaluate("""([la, lo]) => { const m = window.__snMap, c = m.getCanvas(), r = c.getBoundingClientRect(), p = m.project([lo, la]);
      const o = { bubbles: true, cancelable: true, clientX: r.left + p.x, clientY: r.top + p.y, button: 0 };
      for (const t of ['mousedown', 'mouseup', 'click']) c.dispatchEvent(new MouseEvent(t, o)); }""", [lat, lon])


def wait_route(page, timeout=25000, settle=True):
    page.wait_for_function("document.querySelector('[data-act=drive]')", timeout=timeout)
    if settle:
        page.wait_for_function("!/Checking|Reading/.test((document.querySelector('.status') || {}).textContent || '')", timeout=timeout)
        page.wait_for_timeout(300)


def build_route(page, pts, settle=True):
    if page.locator('#okNotice').count(): page.locator('#okNotice').click(); page.wait_for_timeout(200)
    for pt in pts:
        synth_click(page, pt[0], pt[1]); page.wait_for_timeout(350)
    wait_route(page, settle=settle)


def set_detent(page, d):
    """Drag the sheet handle like a finger would (pointer events on the handle)."""
    h = page.evaluate("document.getElementById('app').clientHeight")
    target = {'full': 60, 'half': h - int(h * 0.5), 'peek': h - 60}[d]
    page.evaluate("""(y1) => { const g = document.getElementById('sheetGrab'); const r = g.getBoundingClientRect(); const y0 = r.top + 10;
      const ev = (t, y) => g.dispatchEvent(new PointerEvent(t, {clientX: r.left + r.width / 2, clientY: y, pointerId: 7, bubbles: true}));
      ev('pointerdown', y0); ev('pointermove', (y0 + y1) / 2); ev('pointermove', y1); ev('pointerup', y1); }""", target)
    page.wait_for_timeout(450)
    return page.evaluate("document.getElementById('sheet').dataset.detent")


def sheet_text(page): return page.evaluate("document.getElementById('sheetBody').innerText")
def toast_text(page): return page.evaluate("(() => { const t = document.getElementById('toast'); return t.classList.contains('show') ? t.innerText : ''; })()")
def spoken(page): return page.evaluate("window.__spoken.map(x => x.text)")
def drive_state(page):
    return page.evaluate("""() => { const D = window.__snDrive; return { kind: D.kind, s: D.s, v: D.v, onRoute: D.onRoute, acquired: D.acquired, finished: D.finished, len: D.route ? D.route.length : null,
      banner: document.getElementById('banner').hidden ? '' : document.getElementById('banner').textContent, call: document.getElementById('callMain').textContent, sub: document.getElementById('callSub').textContent,
      dist: document.getElementById('callDist').innerText, mode: document.getElementById('app').dataset.mode, speed: document.getElementById('speedVal').textContent, unit: document.getElementById('speedUnit').textContent,
      progress: document.getElementById('progressText').textContent, limit: document.getElementById('limit').hidden ? '' : document.getElementById('limitVal').textContent, then: document.getElementById('then').innerText }; }""")


def shot(page, name, full=False):
    path = os.path.join(OUT, name if name.endswith('.png') else name + '.png')
    page.screenshot(path=path, full_page=full)
    return path


def node_json(js, *args):
    env = dict(os.environ, NO_PROXY='127.0.0.1', no_proxy='127.0.0.1')
    return json.loads(subprocess.check_output(['node', '-e', js] + [str(a) for a in args], env=env))


def route_points(points, start=0, secs=60, step=1.0, pace=1.0):
    """Positions along a real route (from the mock router), one every `step` seconds of a simulated drive."""
    js = r"""
const E = require('/home/claude/stagenotes/src/engine.js');
(async () => {
  const pts = JSON.parse(process.argv[1]);
  const locations = pts.map((p, i) => ({ lat: p[0], lon: p[1], type: (i === 0 || i === pts.length - 1) ? 'break' : 'break_through' }));
  const r = await fetch('http://127.0.0.1:8787/valhalla/route?json=' + encodeURIComponent(JSON.stringify({ locations, costing: 'auto', units: 'kilometers' })));
  const route = E.analyzeRoute(E.fromValhalla(await r.json(), null), {});
  const sim = E.createSimulator(route, { start: +process.argv[2], pace: +process.argv[5] }); const out = [];
  for (let i = 0; i < +process.argv[3]; i++) { const f = sim.step(+process.argv[4]); out.push([f.lat, f.lon, f.heading, f.s, f.speed]); if (f.done) break; }
  console.log(JSON.stringify({ length: route.length, pts: out }));
})();
"""
    return node_json(js, json.dumps([list(p) for p in points]), start, secs, step, pace)


class Feeder:
    """Feeds GPS positions to the page at a fixed real-time rate."""
    def __init__(self, ctx, page, step=1.0):
        self.ctx, self.page, self.step, self.t0, self.n = ctx, page, step, time.time(), 0

    def rebase(self): self.t0 = time.time() - self.n * self.step

    def feed(self, lat, lon, acc=5):
        self.ctx.set_geolocation({'latitude': lat, 'longitude': lon, 'accuracy': acc})
        self.n += 1
        wait = self.t0 + self.n * self.step - time.time()
        if wait > 0: self.page.wait_for_timeout(int(wait * 1000))
