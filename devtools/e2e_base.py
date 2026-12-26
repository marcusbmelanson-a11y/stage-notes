#!/usr/bin/env python3
"""Headless, phone-like Chrome for Stage Notes end-to-end tests, wired to the offline test bed.

    from e2e_base import launch, shot

    with launch(geolocation=(42.5563, 1.5333)) as h:      # devtools/start.sh must be running
        page = h.page                                      # 393x852 @3x, touch, iPhone UA, geolocation granted
        page.goto(h.app_url)                               # http://127.0.0.1:8787/app/index.html
        h.set_position(42.5570, 1.5340, heading=10, speed=8.3)
        print(h.spoken_texts(), h.errors(), [r["mock"] for r in h.requests])
        shot(page, "out/home.png")

What it does:
  * starts the installed Chrome (executable_path=/usr/bin/google-chrome, headless) through Python Playwright
  * redirects the production hosts to the mock server (route.fetch + route.fulfill), see REDIRECTS
  * blocks every other external host (recorded in h.blocked) so nothing hangs on the sandbox proxy
  * captures console messages and page errors (h.console, h.page_errors)
  * replaces window.speechSynthesis with a recorder (window.__spoken)
"""
from __future__ import annotations

import json
import math
import os
import time
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import sync_playwright

DEVTOOLS = Path(__file__).resolve().parent
FIXTURES = DEVTOOLS.parent / "fixtures"
MOCK = os.environ.get("STAGENOTES_MOCK", "http://127.0.0.1:8787").rstrip("/")
CHROME = os.environ.get("STAGENOTES_CHROME", "/usr/bin/google-chrome")
APP_URL = MOCK + "/app/index.html"

IPHONE_UA = ("Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 "
             "(KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1")

# Flags for WebGL in headless Chrome (MapLibre needs it).
#   --enable-unsafe-swiftshader : from Chrome 137 on, software WebGL in headless needs this opt-in
#   --ignore-gpu-blocklist      : keep WebGL on even if the (virtual) GPU is on Chrome's blocklist
# In this sandbox the Chrome launcher itself renders WebGL through Mesa llvmpipe (lavapipe) and removes
# a caller's --use-angle=swiftshader, so that flag is not passed here. On another machine add it with
# STAGENOTES_CHROME_ARGS="--use-angle=swiftshader" if WebGL does not come up.
CHROME_ARGS = [
    "--enable-unsafe-swiftshader",
    "--ignore-gpu-blocklist",
    "--autoplay-policy=no-user-gesture-required",   # let the app play audio clips without a tap
    "--disable-background-timer-throttling",
    "--disable-renderer-backgrounding",
]

# (production host, path prefix on that host, mount on the mock server)
REDIRECTS = [
    ("valhalla1.openstreetmap.de", "", "/valhalla"),
    ("overpass-api.de", "", "/overpass"),
    ("overpass.private.coffee", "", "/overpass"),
    ("maps.mail.ru", "/osm/tools/overpass", "/overpass"),
    ("photon.komoot.io", "", "/photon"),
    ("api.open-meteo.com", "", "/meteo"),
    ("tiles.openfreemap.org", "", "/tiles"),
]
_HOP_HEADERS = {"content-encoding", "content-length", "transfer-encoding", "connection", "keep-alive"}


def mock_url_for(url: str) -> str | None:
    """Production URL -> mock URL, or None when the host is not one of the mocked services."""
    parts = urlsplit(url)
    if parts.scheme not in ("http", "https"):
        return None
    host = (parts.hostname or "").lower()
    for prod_host, prefix, mount in REDIRECTS:
        if host == prod_host and (parts.path == prefix or parts.path.startswith(prefix + "/")):
            rest = parts.path[len(prefix):] or "/"
            return MOCK + mount + rest + (("?" + parts.query) if parts.query else "")
    return None


def capture_console(page) -> list:
    """Collect console messages and uncaught page errors of `page` into one list (returned, filled live).

    Entries: {"type": "log|warning|error|pageerror|...", "text": str, "url": str, "t": seconds}
    """
    out: list = []
    t0 = time.time()

    def on_console(msg):
        loc = msg.location or {}
        out.append({"type": msg.type, "text": msg.text, "url": "%s:%s" % (loc.get("url", ""), loc.get("lineNumber", "")),
                    "t": round(time.time() - t0, 3)})

    def on_error(err):
        out.append({"type": "pageerror", "text": str(err), "url": "", "t": round(time.time() - t0, 3)})

    page.on("console", on_console)
    page.on("pageerror", on_error)
    return out


_SPEECH_STUB = r"""
(() => {
  const cfg = __CFG__;
  const spoken = [];            // every utterance handed to speak(), in call order
  const log = [];               // every call: speak / cancel / pause / resume
  window.__spoken = spoken;
  window.__speechLog = log;
  const voices = [
    ["Mock English (US)", "en-US", true], ["Mock English (UK)", "en-GB", false], ["Mock Català", "ca-ES", false],
    ["Mock Español", "es-ES", false], ["Mock Français", "fr-FR", false], ["Mock Deutsch", "de-DE", false],
  ].map(([name, lang, def]) => Object.freeze({ name, lang, default: def, localService: true, voiceURI: "mock:" + lang }));
  const target = new EventTarget();
  let queue = [], current = null, paused = false, timer = null;

  const fire = (utt, type, extra) => {
    let ev;
    const init = Object.assign({ utterance: utt, charIndex: 0, elapsedTime: 0, name: "" }, extra || {});
    try {
      ev = type === "error" && window.SpeechSynthesisErrorEvent ? new SpeechSynthesisErrorEvent(type, init)
                                                              : new SpeechSynthesisEvent(type, init);
    } catch (e) { ev = new Event(type); Object.assign(ev, init); }
    try {
      if (typeof utt.dispatchEvent === "function") utt.dispatchEvent(ev);
      else if (typeof utt["on" + type] === "function") utt["on" + type](ev);
    } catch (e) { console.error("speech stub: handler for '" + type + "' threw", e); }
  };
  const finish = (utt) => {
    if (current !== utt) return;
    const entry = utt.__entry;
    entry.ended = Date.now();
    current = null; timer = null;
    fire(utt, "end", { elapsedTime: entry.ended - entry.started });
    next();
  };
  const next = () => {
    if (current || paused || !queue.length) return;
    const utt = current = queue.shift();
    setTimeout(() => {                      // like the real API: never calls back inside speak()
      if (current !== utt) return;
      utt.__entry.started = Date.now();
      fire(utt, "start");
      const ms = cfg.minMs + cfg.msPerChar * utt.__entry.text.length;
      utt.__entry.duration = ms;
      timer = setTimeout(() => finish(utt), ms);
    }, 0);
  };
  const synth = {
    get speaking() { return !!current; },
    get pending() { return queue.length > 0; },
    get paused() { return paused; },
    onvoiceschanged: null,
    getVoices() { return voices.slice(); },
    speak(utt) {
      const entry = { text: String(utt && utt.text != null ? utt.text : ""), t: Date.now(), ms: Math.round(performance.now()),
                      lang: (utt && utt.lang) || "", rate: utt && utt.rate, pitch: utt && utt.pitch, volume: utt && utt.volume,
                      voice: utt && utt.voice ? utt.voice.name : null, started: null, ended: null, duration: null, canceled: false };
      spoken.push(entry);
      log.push({ call: "speak", t: entry.t, text: entry.text });
      try { Object.defineProperty(utt, "__entry", { value: entry, configurable: true }); } catch (e) { utt.__entry = entry; }
      queue.push(utt);
      next();
    },
    cancel() {
      log.push({ call: "cancel", t: Date.now(), dropped: (current ? 1 : 0) + queue.length });
      const cur = current, all = (current ? [current] : []).concat(queue);
      queue = []; current = null; paused = false;
      if (timer) { clearTimeout(timer); timer = null; }
      for (const utt of all) {
        utt.__entry.canceled = true;
        setTimeout(() => fire(utt, "error", { error: utt === cur ? "interrupted" : "canceled" }), 0);
      }
    },
    pause() {
      log.push({ call: "pause", t: Date.now() });
      if (paused) return;
      paused = true;
      if (current && timer) { clearTimeout(timer); timer = null; fire(current, "pause"); }
    },
    resume() {
      log.push({ call: "resume", t: Date.now() });
      if (!paused) return;
      paused = false;
      if (current && current.__entry.started) { const utt = current; fire(utt, "resume"); timer = setTimeout(() => finish(utt), cfg.minMs); }
      else next();
    },
    addEventListener: (...a) => target.addEventListener(...a),
    removeEventListener: (...a) => target.removeEventListener(...a),
    dispatchEvent: (...a) => target.dispatchEvent(...a),
  };
  Object.defineProperty(window, "speechSynthesis", { configurable: true, enumerable: true, get: () => synth });
  if (typeof window.SpeechSynthesisUtterance !== "function") {
    window.SpeechSynthesisUtterance = class extends EventTarget {
      constructor(text) { super(); this.text = text || ""; this.lang = ""; this.rate = 1; this.pitch = 1; this.volume = 1; this.voice = null; }
    };
  }
  setTimeout(() => {
    const ev = new Event("voiceschanged");
    if (typeof synth.onvoiceschanged === "function") { try { synth.onvoiceschanged(ev); } catch (e) { console.error(e); } }
    target.dispatchEvent(ev);
  }, 0);
})();
"""


def stub_speech(page_or_context, ms_per_char: float = 0, min_ms: float = 20) -> None:
    """Replace window.speechSynthesis with a recorder before any page script runs.

    Every utterance passed to speak() is stored in window.__spoken as
    {text, t (epoch ms), ms (performance.now), lang, rate, pitch, volume, voice, started, ended, duration, canceled};
    onstart fires on the next tick and onend `min_ms + ms_per_char * len(text)` milliseconds later
    (20 ms by default, so queues drain fast; pass ms_per_char=60 for roughly real speech timing).
    cancel() marks the affected entries canceled and fires an error event ("interrupted"/"canceled") like Chrome.
    Works for a Page (call before goto) or a BrowserContext (all its pages).
    """
    page_or_context.add_init_script(_SPEECH_STUB.replace("__CFG__", json.dumps({"msPerChar": ms_per_char, "minMs": min_ms})))


def shot(page, path, css_scale: bool = False, full_page: bool = False) -> str:
    """Save a PNG screenshot (device pixels: 1179x2556 for the default phone; css_scale=True gives 393x852)."""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    page.screenshot(path=str(path), full_page=full_page, scale="css" if css_scale else "device")
    return str(path)


def webgl_info(page) -> dict:
    """{'webgl2': bool, 'webgl': bool, 'renderer': str} for the page (MapLibre needs WebGL)."""
    return page.evaluate("""() => {
      const out = { webgl2: false, webgl: false, renderer: null };
      for (const kind of ["webgl2", "webgl"]) {
        const gl = document.createElement("canvas").getContext(kind);
        if (!gl) continue;
        out[kind] = true;
        if (!out.renderer) {
          const ext = gl.getExtension("WEBGL_debug_renderer_info");
          out.renderer = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
        }
      }
      return out;
    }""")


def decode_polyline6(encoded: str) -> list:
    """Valhalla shape string -> [(lat, lon), ...]"""
    out, idx, lat, lon = [], 0, 0, 0
    while idx < len(encoded):
        for k in (0, 1):
            shift = result = 0
            while True:
                b = ord(encoded[idx]) - 63
                idx += 1
                result |= (b & 0x1F) << shift
                shift += 5
                if b < 0x20:
                    break
            d = ~(result >> 1) if result & 1 else (result >> 1)
            if k == 0:
                lat += d
            else:
                lon += d
        out.append((lat / 1e6, lon / 1e6))
    return out


def fixture_route_points(n: int) -> list:
    """All points of fixtures/route<n>.route.json as [(lat, lon), ...] (leg joins not repeated)."""
    trip = json.loads((FIXTURES / ("route%d.route.json" % n)).read_text(encoding="utf-8"))["trip"]
    pts: list = []
    for leg in trip["legs"]:
        for p in decode_polyline6(leg["shape"]):
            if not pts or pts[-1] != p:
                pts.append(p)
    return pts


def _dist_m(a, b):
    kx = 111194.9 * math.cos(math.radians((a[0] + b[0]) / 2))
    return math.hypot((b[1] - a[1]) * kx, (b[0] - a[0]) * 111194.9)


def _bearing(a, b):
    kx = math.cos(math.radians((a[0] + b[0]) / 2))
    return (math.degrees(math.atan2((b[1] - a[1]) * kx, b[0] - a[0])) + 360.0) % 360.0


class Harness:
    """One browser + one phone-like context + one page. Use as a context manager or call close()."""

    def __init__(self, geolocation=(42.5063, 1.5218), accuracy=5.0, viewport=(393, 852), device_scale_factor=3,
                 headless=True, redirect=True, block_external=True, service_workers="block", speech=True,
                 speech_ms_per_char=0, locale="en-US", timezone_id="Europe/Andorra", user_agent=IPHONE_UA,
                 extra_args=(), color_scheme="light"):
        self.app_url = APP_URL
        self.mock = MOCK
        self.requests: list = []        # redirected calls: {"method","url","mock","status","ms","post"}
        self.blocked: list = []         # external URLs that were refused: {"method","url","type"}
        self.page_errors: list = []
        self._failures: list = []       # [host substring, status, body, remaining or None]
        self._latency: dict = {}        # host substring -> seconds
        self._cdp = None
        self._pw = sync_playwright().start()
        try:
            args = list(CHROME_ARGS) + list(extra_args) + os.environ.get("STAGENOTES_CHROME_ARGS", "").split()
            self.browser = self._pw.chromium.launch(executable_path=CHROME, headless=headless, args=args)
            self.context = self.browser.new_context(
                viewport={"width": viewport[0], "height": viewport[1]}, device_scale_factor=device_scale_factor,
                is_mobile=True, has_touch=True, user_agent=user_agent, locale=locale, timezone_id=timezone_id,
                geolocation={"latitude": geolocation[0], "longitude": geolocation[1], "accuracy": accuracy},
                permissions=["geolocation"], service_workers=service_workers, color_scheme=color_scheme)
            self.context.set_default_timeout(30000)
            if redirect or block_external:
                self._redirect, self._block = redirect, block_external
                self.context.route(self._needs_handling, self._handle)
            if speech:
                stub_speech(self.context, ms_per_char=speech_ms_per_char)
            self.page = self.context.new_page()
            self.console = capture_console(self.page)
        except Exception:
            self.close()
            raise

    # -- context manager ----------------------------------------------------------------
    def __enter__(self):
        return self

    def __exit__(self, *exc):
        self.close()

    def close(self):
        if getattr(self, "_weather_changed", False):       # the scenario is global on the server: put it back
            try:
                self._weather_changed = False
                self.set_weather("snow")
                self._weather_changed = False
            except Exception:  # noqa: BLE001
                pass
        for closer in (lambda: self.context.close(), lambda: self.browser.close(), lambda: self._pw.stop()):
            try:
                closer()
            except Exception:  # noqa: BLE001
                pass

    # -- network ------------------------------------------------------------------------
    def _needs_handling(self, url: str) -> bool:
        return url.startswith(("http://", "https://")) and not url.startswith(self.mock + "/")

    def _handle(self, route, request):
        url = request.url
        target = mock_url_for(url) if self._redirect else None
        host = urlsplit(url).hostname or ""
        if target is None:
            if self._block and host not in ("127.0.0.1", "localhost", "[::1]"):
                self.blocked.append({"method": request.method, "url": url, "type": request.resource_type})
                route.abort("blockedbyclient")
            else:
                route.continue_()
            return
        t0 = time.time()
        entry = {"method": request.method, "url": url, "mock": target[len(self.mock):], "status": None, "ms": None,
                 "post": request.post_data}
        self.requests.append(entry)
        for key, seconds in self._latency.items():
            if key in url:
                time.sleep(seconds)
        for failure in self._failures:
            key, status, body, remaining = failure
            if key in url and (remaining is None or remaining > 0):
                if remaining is not None:
                    failure[3] = remaining - 1
                entry["status"], entry["ms"], entry["injected"] = status, round((time.time() - t0) * 1000, 1), True
                if status == 0:
                    route.abort("connectionfailed")
                else:
                    route.fulfill(status=status, headers={"Access-Control-Allow-Origin": "*", "Content-Type": "text/plain"}, body=body)
                return
        headers = {k: v for k, v in request.headers.items() if k.lower() not in ("host", "content-length")}
        headers["X-Forwarded-Host"] = host
        headers["X-Forwarded-Proto"] = urlsplit(url).scheme
        try:
            resp = route.fetch(url=target, headers=headers, timeout=120000)
        except Exception as exc:  # noqa: BLE001  (mock server down, request cancelled by the page, ...)
            entry["status"], entry["error"] = -1, str(exc).split("\n")[0]
            try:
                route.abort("failed")
            except Exception:  # noqa: BLE001
                pass
            return
        out_headers = {k: v for k, v in resp.headers.items() if k.lower() not in _HOP_HEADERS}
        entry["status"], entry["ms"] = resp.status, round((time.time() - t0) * 1000, 1)
        try:
            route.fulfill(status=resp.status, headers=out_headers, body=resp.body())
        except Exception as exc:  # noqa: BLE001  (page navigated away meanwhile)
            entry["error"] = str(exc).split("\n")[0]

    def fail_next(self, url_part: str, status: int = 503, times: int | None = 1, body: str = "mock failure"):
        """Answer the next `times` redirected requests whose URL contains `url_part` with `status`
        (0 = connection error) instead of asking the mock. times=None: until clear_failures()."""
        self._failures.append([url_part, status, body, times])

    def clear_failures(self):
        self._failures.clear()

    def set_latency(self, url_part: str, seconds: float):
        """Delay redirected requests whose URL contains `url_part` (0 removes the delay)."""
        if seconds:
            self._latency[url_part] = seconds
        else:
            self._latency.pop(url_part, None)

    def calls(self, mock_prefix: str) -> list:
        """Redirected requests whose mock path starts with e.g. '/valhalla/route'."""
        return [r for r in self.requests if r["mock"].startswith(mock_prefix)]

    # -- geolocation --------------------------------------------------------------------
    def set_position(self, lat, lon, accuracy=5.0, heading=None, speed=None, altitude=None):
        """Move the simulated GPS fix. heading in degrees (0 = north), speed in m/s."""
        if heading is None and speed is None and altitude is None:
            self.context.set_geolocation({"latitude": lat, "longitude": lon, "accuracy": accuracy})
            return
        if self._cdp is None:
            self._cdp = self.context.new_cdp_session(self.page)
        params = {"latitude": lat, "longitude": lon, "accuracy": accuracy}
        if heading is not None:
            params["heading"] = heading
        if speed is not None:
            params["speed"] = speed
        if altitude is not None:
            params["altitude"] = altitude
            params["altitudeAccuracy"] = 10
        self._cdp.send("Emulation.setGeolocationOverride", params)

    def drive_along(self, points, speed_kmh=50.0, step_s=1.0, time_factor=10.0, start_m=0.0, max_steps=None, on_step=None):
        """Feed GPS fixes along a polyline [(lat, lon), ...] as if driving at `speed_kmh`.

        One fix every `step_s` simulated seconds; real waiting time is step_s / time_factor.
        on_step(distance_m, lat, lon) is called after each fix; return False from it to stop.
        Returns the distance covered in metres."""
        speed = speed_kmh / 3.6
        cum = [0.0]
        for a, b in zip(points, points[1:]):
            cum.append(cum[-1] + _dist_m(a, b))
        dist, seg, steps = start_m, 0, 0
        while dist <= cum[-1] and (max_steps is None or steps < max_steps):
            while seg < len(points) - 2 and cum[seg + 1] < dist:
                seg += 1
            a, b = points[seg], points[seg + 1]
            span = cum[seg + 1] - cum[seg]
            t = 0.0 if span <= 0 else min(1.0, (dist - cum[seg]) / span)
            lat, lon = a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t
            self.set_position(lat, lon, heading=_bearing(a, b), speed=speed)
            self.page.wait_for_timeout(1000.0 * step_s / time_factor)
            steps += 1
            if on_step is not None and on_step(dist, lat, lon) is False:
                break
            dist += speed * step_s
        return min(dist, cum[-1])

    # -- speech, console ----------------------------------------------------------------
    def spoken(self) -> list:
        """window.__spoken of the page (see stub_speech)."""
        return self.page.evaluate("() => window.__spoken || []")

    def spoken_texts(self) -> list:
        return [s["text"] for s in self.spoken()]

    def errors(self) -> list:
        """Console errors and uncaught exceptions seen so far."""
        return [c for c in self.console if c["type"] in ("error", "pageerror")]

    def set_weather(self, scenario: str):
        """Switch the canned weather of the mock: snow (default), clear, rain, fog, ice, storm, night.
        The setting lives in the server, so it applies to every client; close() switches back to snow."""
        import urllib.request

        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        self._weather_changed = scenario != "snow"
        return json.loads(opener.open(self.mock + "/mock/weather?scenario=" + scenario, timeout=10).read())


def launch(**kwargs) -> Harness:
    """Start Chrome and return a Harness (its .page is the phone-like page). See Harness.__init__ for options."""
    return Harness(**kwargs)


if __name__ == "__main__":
    with launch() as h:
        h.page.goto(MOCK + "/health")
        print(json.dumps({"user_agent": h.page.evaluate("navigator.userAgent"), "viewport": h.page.viewport_size,
                          "dpr": h.page.evaluate("devicePixelRatio"), "touch": h.page.evaluate("navigator.maxTouchPoints"),
                          "webgl": webgl_info(h.page)}, indent=1))
