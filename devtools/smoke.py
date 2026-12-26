#!/usr/bin/env python3
"""Smoke test of the whole test bed in headless Chrome.

Opens devtools/smoke/index.html (served at /devtools-smoke/), which builds a MapLibre map from the
PRODUCTION URLs (TileJSON https://tiles.openfreemap.org/planet, glyphs https://tiles.openfreemap.org/fonts/...).
e2e_base redirects those to the mock server. Passes when the map reaches `idle`, roads and place labels
were rendered, and the other redirected services, geolocation and the speech stub answer from inside the page.

    devtools/start.sh && python3 devtools/smoke.py        # writes devtools/smoke/smoke.png, exit code 0/1
"""
from __future__ import annotations

import json
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from e2e_base import MOCK, fixture_route_points, launch, shot, webgl_info  # noqa: E402

OUT = Path(__file__).resolve().parent / "smoke"
failures = []


def check(name, cond, detail=""):
    print(("  ok   " if cond else "  FAIL ") + name + ("" if cond else " :: " + str(detail)[:500]))
    if not cond:
        failures.append(name)


IN_PAGE = """async () => {
  const out = {};
  const j = async (url, init) => { const r = await fetch(url, init); return { status: r.status, body: await r.json().catch(() => null) }; };
  const route = { locations: [{ lat: 42.55615, lon: 1.53349, type: "break" }, { lat: 42.62871, lon: 1.50061, type: "break" }],
                  costing: "auto", units: "kilometers", directions_options: { units: "kilometers", language: "en-US" } };
  out.route = await j("https://valhalla1.openstreetmap.de/route", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(route) });
  out.routeGet = await j("https://valhalla1.openstreetmap.de/route?json=" + encodeURIComponent(JSON.stringify(route)));
  const shape = out.route.body.trip.legs[0].shape;
  out.attrs = await j("https://valhalla1.openstreetmap.de/trace_attributes", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ encoded_polyline: shape, shape_match: "edge_walk", costing: "auto",
                             filters: { attributes: ["edge.length", "edge.way_id", "edge.begin_shape_index", "edge.end_shape_index", "shape"], action: "include" } }) });
  const q = "[out:json][timeout:25];(node[highway=speed_camera](42.43,1.40,42.66,1.79);node[traffic_calming](42.43,1.40,42.66,1.79););out body;";
  for (const [name, url] of [["overpass", "https://overpass-api.de/api/interpreter"], ["overpassCoffee", "https://overpass.private.coffee/api/interpreter"],
                              ["overpassMailru", "https://maps.mail.ru/osm/tools/overpass/api/interpreter"]]) {
    out[name] = await j(url, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8" }, body: "data=" + encodeURIComponent(q) });
  }
  out.overpassGet = await j("https://overpass-api.de/api/interpreter?data=" + encodeURIComponent(q));
  out.photon = await j("https://photon.komoot.io/api/?q=ordino&limit=3&lat=42.5&lon=1.52&lang=en");
  out.meteo = await j("https://api.open-meteo.com/v1/forecast?latitude=42.5063&longitude=1.5218&current=temperature_2m,weather_code,is_day&timezone=auto");
  out.tilejson = await j("https://tiles.openfreemap.org/planet");
  try { await fetch("https://example.com/"); out.external = "reached"; } catch (e) { out.external = "blocked"; }
  out.position = await new Promise((res) => navigator.geolocation.getCurrentPosition(
      (p) => res({ lat: p.coords.latitude, lon: p.coords.longitude, acc: p.coords.accuracy, heading: p.coords.heading, speed: p.coords.speed }),
      (e) => res({ error: e.message }), { enableHighAccuracy: true, timeout: 5000, maximumAge: 0 }));
  return out;
}"""

SPEAK = """() => new Promise((resolve) => {
  const events = [];
  const say = (text) => { const u = new SpeechSynthesisUtterance(text); u.lang = "en-US"; u.rate = 1.2;
                          u.onstart = () => events.push("start:" + text); u.onend = () => { events.push("end:" + text); if (text === "two") resolve(events); };
                          speechSynthesis.speak(u); };
  say("left four tightens"); say("two");
})"""


def main():
    t0 = time.time()
    with launch(geolocation=(42.5063, 1.5218)) as h:
        page = h.page
        page.goto(MOCK + "/devtools-smoke/index.html")
        info = {"ua": page.evaluate("navigator.userAgent"), "viewport": page.viewport_size, "dpr": page.evaluate("devicePixelRatio"),
                "touch": page.evaluate("navigator.maxTouchPoints"), "mobile": page.evaluate("matchMedia('(pointer: coarse)').matches")}
        gl = webgl_info(page)
        print("phone:", json.dumps(info))
        print("webgl:", json.dumps(gl))
        check("phone emulation (393x852 @3x, touch, iPhone UA)", info["viewport"] == {"width": 393, "height": 852} and info["dpr"] == 3
              and info["touch"] > 0 and "iPhone" in info["ua"], info)
        check("WebGL context available", gl["webgl2"] or gl["webgl"], gl)
        try:
            page.wait_for_function("() => window.__smoke && window.__smoke.idle", timeout=90000)
        except Exception as exc:  # noqa: BLE001
            check("map reached idle", False, exc)
        smoke = page.evaluate("() => window.__smoke")
        print("map:", json.dumps(smoke, ensure_ascii=False))
        check("map reached idle", smoke.get("idle") is True, smoke)
        check("roads rendered (queryRenderedFeatures on 'transportation' > 0)", (smoke.get("roads") or 0) > 0, smoke.get("roads"))
        check("place labels rendered with Noto Sans Regular glyphs", len(smoke.get("places") or []) > 0 and "Andorra la Vella" in smoke["places"], smoke.get("places"))
        check("no MapLibre errors", smoke.get("errors") == [], smoke.get("errors"))
        png = shot(page, OUT / "smoke.png")
        print("screenshot:", png)
        tiles = [r for r in h.requests if "/tiles/planet/" in r["mock"]]
        glyphs = [r for r in h.requests if "/tiles/fonts/" in r["mock"]]
        check("TileJSON, tiles and glyphs came through the redirect", any(r["mock"] == "/tiles/planet" for r in h.requests)
              and len(tiles) > 0 and len(glyphs) > 0 and all(r["status"] in (200, 204) for r in tiles + glyphs),
              [(r["mock"], r["status"]) for r in h.requests][:12])
        print("redirected for the map: %d tiles, %d glyph ranges" % (len(tiles), len(glyphs)))

        res = page.evaluate(IN_PAGE)
        check("valhalla /route via redirect (POST and GET ?json=)", res["route"]["status"] == 200 and res["routeGet"]["status"] == 200
              and abs(res["route"]["body"]["trip"]["summary"]["length"] - 14.357) < 0.01, res["route"]["status"])
        check("valhalla /trace_attributes via redirect", res["attrs"]["status"] == 200 and len(res["attrs"]["body"]["edges"]) == 40, res["attrs"]["status"])
        for name in ("overpass", "overpassCoffee", "overpassMailru", "overpassGet"):
            body = res[name]["body"] or {}
            check("%s via redirect" % name, res[name]["status"] == 200 and body.get("generator") == "stage-notes-mock" and len(body.get("elements", [])) >= 7,
                  (res[name]["status"], str(body)[:120]))
        check("photon via redirect", res["photon"]["status"] == 200 and res["photon"]["body"]["features"][0]["properties"]["name"] == "Ordino", res["photon"])
        check("open-meteo via redirect", res["meteo"]["status"] == 200 and res["meteo"]["body"]["current"]["weather_code"] == 71, res["meteo"])
        check("TileJSON advertises the public host (so tiles get redirected too)",
              res["tilejson"]["body"]["tiles"] == ["https://tiles.openfreemap.org/planet/{z}/{x}/{y}.pbf"], res["tilejson"]["body"].get("tiles"))
        check("other external hosts are blocked and recorded", res["external"] == "blocked" and any("example.com" in b["url"] for b in h.blocked), h.blocked)
        check("geolocation granted, initial position", abs(res["position"].get("lat", 0) - 42.5063) < 1e-6 and abs(res["position"].get("lon", 0) - 1.5218) < 1e-6, res["position"])
        h.set_position(42.5403, 1.7194, accuracy=4, heading=135.0, speed=12.5)
        pos = page.evaluate("""() => new Promise((res) => navigator.geolocation.getCurrentPosition((p) => res({lat: p.coords.latitude, lon: p.coords.longitude,
                               heading: p.coords.heading, speed: p.coords.speed, acc: p.coords.accuracy}), (e) => res({error: e.message}), {maximumAge: 0}))""")
        check("set_position with heading and speed", abs(pos.get("lat", 0) - 42.5403) < 1e-6 and pos.get("heading") == 135 and pos.get("speed") == 12.5, pos)
        page.evaluate("() => { window.__fixes = []; navigator.geolocation.watchPosition((p) => window.__fixes.push([p.coords.latitude, p.coords.longitude, p.coords.speed])); }")
        covered = h.drive_along(fixture_route_points(5), speed_kmh=60, step_s=1.0, time_factor=20, max_steps=12)
        fixes = page.evaluate("() => window.__fixes")
        check("drive_along feeds watchPosition (%d fixes, %.0f m)" % (len(fixes), covered), len(fixes) >= 8 and covered > 150, fixes[:3])

        events = page.evaluate(SPEAK)
        spoken = h.spoken()
        check("speech stub records text and fires onstart/onend in order", events == ["start:left four tightens", "end:left four tightens", "start:two", "end:two"]
              and [s["text"] for s in spoken] == ["left four tightens", "two"] and all(s["t"] > 1e12 and s["ended"] for s in spoken), (events, spoken))
        errs = [e for e in h.errors() if "example.com" not in e["text"] and "ERR_BLOCKED_BY_CLIENT" not in e["text"]]
        check("no console errors / page errors", errs == [], errs)
    print("\n%s in %.1f s" % ("SMOKE OK" if not failures else "SMOKE FAILED: " + ", ".join(failures), time.time() - t0))
    sys.exit(1 if failures else 0)


if __name__ == "__main__":
    main()
