#!/usr/bin/env python3
"""Self-test for the Stage Notes test-bed server (run ./start.sh first).

    python3 devtools/test_mock.py            # all checks, exit code 1 on any failure
    python3 devtools/test_mock.py -v         # also print passing checks

Checks every endpoint, the exact request bodies the app sends, the Overpass subset against an
independent brute-force evaluation of the PBF, error shapes, CORS and concurrent load.
"""
from __future__ import annotations

import concurrent.futures
import gzip
import json
import os
import math
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

DEVTOOLS = Path(__file__).resolve().parent
sys.path.insert(0, str(DEVTOOLS / "build"))
BASE = os.environ.get("STAGENOTES_MOCK", "http://127.0.0.1:8787").rstrip("/")
VERBOSE = "-v" in sys.argv
_opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
_results = {"pass": 0, "fail": 0}


def http(method, path, body=None, headers=None, timeout=60):
    """Return (status, headers, bytes). Never raises on HTTP errors."""
    data = body.encode("utf-8") if isinstance(body, str) else body
    req = urllib.request.Request(BASE + path, data=data, method=method, headers=headers or {})
    try:
        with _opener.open(req, timeout=timeout) as r:
            return r.status, r.headers, r.read()
    except urllib.error.HTTPError as e:
        return e.code, e.headers, e.read()


def get_json(path, **kw):
    st, hd, body = http("GET", path, **kw)
    return st, hd, json.loads(body)


def post_json(path, obj, ctype="application/json"):
    st, hd, body = http("POST", path, json.dumps(obj), {"Content-Type": ctype})
    return st, hd, json.loads(body)


def check(name, cond, detail=""):
    if cond:
        _results["pass"] += 1
        if VERBOSE:
            print("  ok   " + name)
    else:
        _results["fail"] += 1
        print("  FAIL " + name + ((" :: " + str(detail)[:400]) if detail != "" else ""))
    return cond


# ---- polyline6 ------------------------------------------------------------------------
def decode6(s):
    out, idx, lat, lon = [], 0, 0, 0
    while idx < len(s):
        for k in (0, 1):
            shift = result = 0
            while True:
                b = ord(s[idx]) - 63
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


def encode6(pts):
    out, plat, plon = [], 0, 0
    for la, lo in pts:
        ila, ilo = int(round(la * 1e6)), int(round(lo * 1e6))
        for d in (ila - plat, ilo - plon):
            v = ~(d << 1) if d < 0 else (d << 1)
            while v >= 0x20:
                out.append(chr((0x20 | (v & 0x1F)) + 63))
                v >>= 5
            out.append(chr(v + 63))
        plat, plon = ila, ilo
    return "".join(out)


# ---- independent geometry (great-circle, 3D vectors) for the Overpass cross-check --------
R_OVERPASS = 2.0e7 / math.pi          # Overpass: 10 000 km per quarter meridian


def _vec(lat, lon):
    la, lo = math.radians(lat), math.radians(lon)
    return (math.cos(la) * math.cos(lo), math.cos(la) * math.sin(lo), math.sin(la))


def _ang(u, v):
    cx = (u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0])
    return math.atan2(math.sqrt(cx[0] ** 2 + cx[1] ** 2 + cx[2] ** 2), u[0] * v[0] + u[1] * v[1] + u[2] * v[2])


def gc_point_segment_m(p, a, b):
    P, A, B = _vec(*p), _vec(*a), _vec(*b)
    n = (A[1] * B[2] - A[2] * B[1], A[2] * B[0] - A[0] * B[2], A[0] * B[1] - A[1] * B[0])
    ln = math.sqrt(n[0] ** 2 + n[1] ** 2 + n[2] ** 2)
    if ln < 1e-15:
        return _ang(P, A) * R_OVERPASS
    n = (n[0] / ln, n[1] / ln, n[2] / ln)
    dot = P[0] * n[0] + P[1] * n[1] + P[2] * n[2]
    c = (P[0] - dot * n[0], P[1] - dot * n[1], P[2] - dot * n[2])
    lc = math.sqrt(c[0] ** 2 + c[1] ** 2 + c[2] ** 2) or 1.0
    c = (c[0] / lc, c[1] / lc, c[2] / lc)
    if abs(_ang(A, c) + _ang(c, B) - _ang(A, B)) < 1e-9:
        return abs(math.asin(max(-1.0, min(1.0, dot)))) * R_OVERPASS
    return min(_ang(P, A), _ang(P, B)) * R_OVERPASS


def gc_point_polyline_m(p, line):
    if len(line) == 1:
        return _ang(_vec(*p), _vec(*line[0])) * R_OVERPASS
    return min(gc_point_segment_m(p, line[i], line[i + 1]) for i in range(len(line) - 1))


def load_pbf():
    import osmium

    nodes, ways = {}, {}
    for o in osmium.FileProcessor(str(DEVTOOLS / "data" / "andorra.osm.pbf")):
        if o.is_node():
            nodes[o.id] = (o.lat, o.lon, {t.k: t.v for t in o.tags})
        elif o.is_way():
            ways[o.id] = ([n.ref for n in o.nodes], {t.k: t.v for t in o.tags})
    return nodes, ways


def overpass(query, how="form"):
    if how == "get":
        return http("GET", "/overpass/api/interpreter?data=" + urllib.parse.quote(query))
    if how == "form":
        return http("POST", "/overpass/api/interpreter", "data=" + urllib.parse.quote(query),
                    {"Content-Type": "application/x-www-form-urlencoded; charset=UTF-8"})
    return http("POST", "/overpass/api/interpreter", query, {"Content-Type": "text/plain"})


ATTRS = ["edge.names", "edge.length", "edge.speed", "edge.road_class", "edge.begin_shape_index", "edge.end_shape_index",
         "edge.surface", "edge.unpaved", "edge.bridge", "edge.tunnel", "edge.roundabout", "edge.speed_limit", "edge.use",
         "edge.way_id", "edge.lane_count", "edge.internal_intersection", "edge.weighted_grade", "edge.max_upward_grade",
         "edge.max_downward_grade", "edge.mean_elevation", "shape"]


def app_route_body(points):
    locs = []
    for i, (la, lo) in enumerate(points):
        locs.append({"lat": la, "lon": lo, "type": "break" if i in (0, len(points) - 1) else "break_through"})
    return {"locations": locs, "costing": "auto", "units": "kilometers",
            "directions_options": {"units": "kilometers", "language": "en-US"}}


def app_attrs_body(shape):
    return {"encoded_polyline": shape, "shape_match": "edge_walk", "costing": "auto",
            "filters": {"attributes": ATTRS, "action": "include"}}


# ======================================================================================
def test_basics():
    print("basics / CORS")
    st, hd, d = get_json("/health")
    check("/health", st == 200 and d == {"ok": True}, d)
    check("/health CORS header", hd.get("Access-Control-Allow-Origin") == "*")
    st, hd, info = get_json("/mock/info")
    check("/mock/info", st == 200 and info["osm"]["nodes"] > 60000 and info["valhalla"]["pyvalhalla"], info)
    for path in ("/valhalla/route", "/overpass/api/interpreter", "/photon/api/", "/meteo/v1/forecast", "/tiles/planet", "/app/x"):
        st, hd, body = http("OPTIONS", path, headers={"Origin": "http://example.test", "Access-Control-Request-Method": "POST",
                                                      "Access-Control-Request-Headers": "content-type"})
        check("OPTIONS %s" % path, st == 204 and hd.get("Access-Control-Allow-Origin") == "*"
              and "content-type" in (hd.get("Access-Control-Allow-Headers") or "").lower()
              and "POST" in (hd.get("Access-Control-Allow-Methods") or ""), (st, dict(hd)))
    st, hd, body = http("GET", "/nope")
    check("404 has CORS header", st == 404 and hd.get("Access-Control-Allow-Origin") == "*", st)
    return info


def test_valhalla():
    print("valhalla")
    st, hd, d = get_json("/valhalla/status")
    check("status", st == 200 and "version" in d and "trace_attributes" in d["available_actions"], d)
    a, b, via = (42.57694, 1.66717), (42.5425, 1.7333), (42.54018, 1.71938)
    body = app_route_body([a, b])
    st, hd, r1 = post_json("/valhalla/route", body)
    check("route POST application/json", st == 200 and r1["trip"]["status"] == 0 and r1["trip"]["units"] == "kilometers", st)
    check("route content-type + CORS", "application/json" in hd.get("Content-Type", "") and hd.get("Access-Control-Allow-Origin") == "*", dict(hd))
    st, _, r2 = get_json("/valhalla/route?json=" + urllib.parse.quote(json.dumps(body)))
    check("route GET ?json= gives the same result", st == 200 and r2 == r1)
    st, _, r3 = post_json("/valhalla/route", body, ctype="text/plain;charset=UTF-8")
    check("route POST text/plain gives the same result", st == 200 and r3 == r1)
    leg = r1["trip"]["legs"][0]
    pts = decode6(leg["shape"])
    check("single leg, maneuver indexes inside shape", len(r1["trip"]["legs"]) == 1 and leg["maneuvers"][-1]["end_shape_index"] == len(pts) - 1)
    st, _, at = post_json("/valhalla/trace_attributes", app_attrs_body(leg["shape"]))
    ok = check("trace_attributes (app body) on single-leg shape", st == 200 and len(at.get("edges", [])) > 10, at if st != 200 else "")
    if ok:
        check("returned shape identical to input", at["shape"] == leg["shape"])
        e0, e1 = at["edges"][0], at["edges"][-1]
        need = {"length", "speed", "road_class", "begin_shape_index", "end_shape_index", "surface", "unpaved", "bridge", "tunnel",
                "roundabout", "use", "way_id", "lane_count", "internal_intersection", "weighted_grade", "max_upward_grade",
                "max_downward_grade", "mean_elevation"}
        check("edge attribute keys present", need <= set(e0), sorted(need - set(e0)))
        check("edges tile the shape", e0["begin_shape_index"] == 0 and e1["end_shape_index"] == len(pts) - 1
              and all(x["end_shape_index"] == y["begin_shape_index"] for x, y in zip(at["edges"], at["edges"][1:])))
        check("sum(edge.length) ~ route length (km, trimmed)", abs(sum(e["length"] for e in at["edges"]) - r1["trip"]["summary"]["length"]) < 0.02)
        check("real elevation present", all(500 < e["mean_elevation"] < 3200 for e in at["edges"]), [e["mean_elevation"] for e in at["edges"]][:5])
        check("speed_limit absent or positive number", all(("speed_limit" not in e) or e["speed_limit"] > 0 for e in at["edges"]))
    # multi-leg (break_through)
    st, _, rm = post_json("/valhalla/route", app_route_body([a, via, b]))
    legs = rm["trip"]["legs"]
    check("break_through gives 2 legs", st == 200 and len(legs) == 2, st)
    p0, p1 = decode6(legs[0]["shape"]), decode6(legs[1]["shape"])
    check("leg shapes share the via point", p0[-1] == p1[0])
    check("maneuver indexes restart per leg", legs[1]["maneuvers"][0]["begin_shape_index"] == 0 and legs[0]["maneuvers"][-1]["end_shape_index"] == len(p0) - 1)
    st, hd, err = post_json("/valhalla/trace_attributes", app_attrs_body(encode6(p0 + p1[1:])))
    check("naive concatenated multi-leg shape + edge_walk -> HTTP 400 error 443", st == 400 and err.get("error_code") == 443, (st, err))
    st, _, good = post_json("/valhalla/trace_attributes", app_attrs_body(encode6(p0[:-1] + p1[1:])))
    check("concatenation without the via vertex + edge_walk -> 200, shape identical", st == 200 and decode6(good["shape"]) == p0[:-1] + p1[1:], st)
    st, _, snap = post_json("/valhalla/trace_attributes", dict(app_attrs_body(encode6(p0 + p1[1:])), shape_match="walk_or_snap"))
    check("walk_or_snap on naive concatenation -> 200", st == 200 and len(snap["edges"]) == len(good["edges"]), st)
    # errors
    cases = [
        ("POST", "/valhalla/route", '{"locations":[{"lat":48.85,"lon":2.35},{"lat":42.5,"lon":1.5}],"costing":"auto"}', 400, 171),
        ("POST", "/valhalla/route", '{"locations":[{"lat":48.85,', 400, 100),
        ("GET", "/valhalla/route", None, 400, 110),
        ("POST", "/valhalla/route", '{"locations":[{"lat":42.55,"lon":1.53},{"lat":42.5,"lon":1.5}],"costing":"hovercraft"}', 400, 125),
        ("GET", "/valhalla/nope", None, 404, 106),
        ("DELETE", "/valhalla/route", None, 405, 101),
        ("POST", "/valhalla/trace_attributes", '{"encoded_polyline":"","shape_match":"edge_walk","costing":"auto"}', 400, 114),
    ]
    for method, path, body_, want_status, want_code in cases:
        st, hd, raw = http(method, path, body_)
        try:
            e = json.loads(raw)
        except ValueError:
            e = {}
        check("error %s %s -> %d / error_code %d" % (method, path, want_status, want_code),
              st == want_status and e.get("error_code") == want_code and e.get("status_code") == want_status
              and set(e) == {"error_code", "error", "status_code", "status"} and hd.get("Access-Control-Allow-Origin") == "*", (st, raw[:200]))
    return pts


def test_overpass(route_pts, info):
    print("overpass")
    nodes, ways = load_pbf()
    extra = {}
    extra_file = DEVTOOLS / "extra_nodes.json"
    if extra_file.exists():
        for e in json.loads(extra_file.read_text()):
            extra[e["id"]] = (e["lat"], e["lon"], e["tags"])
    allnodes = dict(nodes)
    allnodes.update(extra)
    hazard = lambda t: (t.get("highway") == "speed_camera" or "traffic_calming" in t or t.get("railway") == "level_crossing"
                        or t.get("barrier") == "cattle_grid" or "ford" in t)

    def q_hazards(pts, radius=45):
        coords = ",".join("%.6f,%.6f" % p for p in pts)
        return ("[out:json][timeout:40];\nnode(around:%s,%s)->.n;\n(node.n[highway=speed_camera];node.n[traffic_calming];"
                "node.n[railway=level_crossing];node.n[barrier=cattle_grid];node.n[ford];);\nout body;" % (radius, coords))

    def expect_hazards(pts, radius):
        sure, band = set(), set()
        for nid, (la, lo, tags) in allnodes.items():
            if not hazard(tags):
                continue
            d = gc_point_polyline_m((la, lo), pts)
            if abs(d - radius) < 0.2:
                band.add(nid)
            elif d < radius:
                sure.add(nid)
        return sure, band

    # (1) hazards along a route: all three transports must agree with brute force
    for label, pts, radius in (("fixture route, 45 m", route_pts, 45), ("fixture route, 400 m", route_pts, 400),
                               ("CG-1/CG-2 valley line, 150 m", [(42.4667, 1.4921), (42.5069, 1.5213), (42.5360, 1.5837), (42.5667, 1.5980)], 150)):
        sure, band = expect_hazards(pts, radius)
        got_all = []
        for how in ("form", "raw", "get"):
            if how == "get" and len(pts) > 150:
                continue
            st, hd, body = overpass(q_hazards(pts, radius), how)
            d = json.loads(body) if st == 200 else {}
            ids = {e["id"] for e in d.get("elements", [])}
            got_all.append(ids)
            check("q1 %s via %s matches brute force (%d hazards)" % (label, how, len(sure)), st == 200 and sure <= ids <= (sure | band),
                  (st, sorted(ids ^ sure)[:10]))
        check("q1 %s: transports agree" % label, all(g == got_all[0] for g in got_all))
    st, hd, body = overpass(q_hazards(route_pts))
    d = json.loads(body)
    check("q1 envelope", d.get("version") == 0.6 and d.get("generator") == "stage-notes-mock" and isinstance(d.get("elements"), list), list(d))
    check("q1 content-type json + CORS", "application/json" in hd.get("Content-Type", "") and hd.get("Access-Control-Allow-Origin") == "*")
    check("q1 node element shape", all(set(e) == {"type", "id", "lat", "lon", "tags"} and e["type"] == "node" for e in d["elements"]), d["elements"][:1])

    # .n really holds every node (tagged or not) within the radius
    st, _, body = overpass("[out:json];node(around:30,42.5063,1.5218);out skel;")
    got = {e["id"] for e in json.loads(body)["elements"]}
    want = {nid for nid, (la, lo, _) in allnodes.items() if gc_point_polyline_m((la, lo), [(42.5063, 1.5218)]) < 29.8}
    edge = {nid for nid, (la, lo, _) in allnodes.items() if abs(gc_point_polyline_m((la, lo), [(42.5063, 1.5218)]) - 30) <= 0.2}
    check("node(around:R,lat,lon) returns untagged nodes too (%d)" % len(want), want <= got <= (want | edge) and len(want) > 3, (len(got), len(want)))

    # (2) bbox overlay
    box = (42.49, 1.48, 42.56, 1.60)
    q2 = "[out:json][timeout:25];\n(node[highway=speed_camera](%s,%s,%s,%s);node[traffic_calming](%s,%s,%s,%s););\nout body;" % (box * 2)
    st, _, body = overpass(q2)
    got = {e["id"] for e in json.loads(body)["elements"]}
    want = {nid for nid, (la, lo, t) in allnodes.items()
            if (t.get("highway") == "speed_camera" or "traffic_calming" in t) and box[0] <= la <= box[2] and box[1] <= lo <= box[3]}
    check("q2 bbox overlay matches brute force (%d)" % len(want), st == 200 and got == want and len(want) > 0, sorted(got ^ want)[:10])
    variants = [
        '[out:json][timeout:25];(node(%s,%s,%s,%s)[highway=speed_camera];node(%s,%s,%s,%s)["traffic_calming"];);out body;' % (box * 2),
        "[out:json]\n[timeout:25]\n;\n(\n  node [ \"highway\" = \"speed_camera\" ] ( %s , %s , %s , %s ) ;\n  node\n[traffic_calming]\n(%s,%s,%s,%s);\n)\n;\nout   body ;\n" % (box * 2),
        "[out:json];node(%s,%s,%s,%s)->.all;(node.all[highway~\"^speed_\"];node.all[~\"^traffic_calming$\"~\".\"];)->.r;.r out body;" % box,
        "/* comment */[out:json][bbox:%s,%s,%s,%s];(node['highway'='speed_camera'];node[traffic_calming];); // trailing\nout;" % box,
    ]
    for i, q in enumerate(variants):
        st, _, body = overpass(q)
        ids = {e["id"] for e in json.loads(body)["elements"]} if st == 200 else body[:200]
        check("q2 syntax variant %d gives the same set" % (i + 1), st == 200 and ids == want, ids if st != 200 else sorted(ids ^ want)[:10])

    # (3) roads around a point
    rx = "^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street|service|track|motorway_link|trunk_link|primary_link|secondary_link|tertiary_link)$"
    for lat, lon, radius in ((42.5063, 1.5218, 1500), (42.5403, 1.7194, 700), (42.4538, 1.4631, 1500)):
        q3 = '[out:json][timeout:25];\nway(around:%s,%s,%s)[highway~"%s"];\nout body geom;' % (radius, lat, lon, rx)
        st, _, body = overpass(q3)
        d = json.loads(body)
        got = {e["id"] for e in d["elements"]}
        sure, band = set(), set()
        for wid, (refs, tags) in ways.items():
            if not re.search(rx, tags.get("highway", "")):
                continue
            line = [(nodes[r][0], nodes[r][1]) for r in refs if r in nodes]
            dist = gc_point_polyline_m((lat, lon), line)
            if abs(dist - radius) < 0.5:
                band.add(wid)
            elif dist < radius:
                sure.add(wid)
        check("q3 ways around (%s,%s) r=%s match brute force (%d)" % (lat, lon, radius, len(sure)),
              st == 200 and sure <= got <= (sure | band) and len(sure) > 5, sorted(got ^ sure)[:10])
        ok = True
        for e in d["elements"]:
            refs, tags = ways[e["id"]]
            ok &= (e["type"] == "way" and e["nodes"] == refs and e["tags"] == tags and len(e["geometry"]) == len(refs)
                   and all(abs(g["lat"] - nodes[r][0]) < 1e-6 and abs(g["lon"] - nodes[r][1]) < 1e-6 for g, r in zip(e["geometry"], refs)))
        check("q3 way elements: nodes, geometry and tags equal the PBF", ok)
    st, _, body = overpass('[out:json];way[highway~"%s"](around:700,42.5403,1.7194);out geom;' % rx)
    check("q3 filter order swapped + 'out geom;' same result", st == 200 and {e["id"] for e in json.loads(body)["elements"]} ==
          {e["id"] for e in json.loads(overpass('[out:json];way(around:700,42.5403,1.7194)[highway~"%s"];out body geom;' % rx)[2])["elements"]})
    st, _, body = overpass("[out:json];way[highway=primary](42.50,1.51,42.51,1.53);out body;")
    d = json.loads(body)
    check("'out body;' on ways has nodes+tags but no geometry", st == 200 and d["elements"] and all("geometry" not in e and "nodes" in e for e in d["elements"]))
    # ways crossing a tiny box with no vertex inside are still found
    wid, (refs, tags) = next((w, v) for w, v in ways.items() if v[1].get("highway") == "primary" and len(v[0]) == 2
                             and gc_point_polyline_m(nodes[v[0][0]][:2], [nodes[v[0][1]][:2]]) > 40)
    (la1, lo1, _), (la2, lo2, _) = nodes[refs[0]], nodes[refs[1]]
    mla, mlo = (la1 + la2) / 2, (lo1 + lo2) / 2
    st, _, body = overpass("[out:json];way(%f,%f,%f,%f);out ids;" % (mla - 2e-5, mlo - 2e-5, mla + 2e-5, mlo + 2e-5))
    check("way(bbox) finds a way that only crosses the box", st == 200 and wid in {e["id"] for e in json.loads(body)["elements"]})
    # polyline around, every node (not only hazards), against brute force
    line = route_pts[60:100]
    st, _, body = overpass("[out:json];node(around:45,%s);out ids;" % ",".join("%.6f,%.6f" % p for p in line))
    got = {e["id"] for e in json.loads(body)["elements"]}
    s_, n_ = min(p[0] for p in line) - 0.002, max(p[0] for p in line) + 0.002
    w_, e_ = min(p[1] for p in line) - 0.003, max(p[1] for p in line) + 0.003
    sure, band = set(), set()
    for nid, (la, lo, _) in allnodes.items():
        if s_ <= la <= n_ and w_ <= lo <= e_:
            dist = gc_point_polyline_m((la, lo), line)
            if abs(dist - 45) < 0.2:
                band.add(nid)
            elif dist < 45:
                sure.add(nid)
    check("node(around:45,<40-point polyline>) all nodes match brute force (%d)" % len(sure),
          st == 200 and sure <= got <= (sure | band) and len(sure) > 30, (len(got), len(sure), sorted(got ^ sure)[:6]))
    # polyline around for ways, against a sampled brute force
    qa, qb, radius = (42.5063, 1.5218), (42.5075, 1.5290), 25
    st, _, body = overpass("[out:json];way(around:%d,%f,%f,%f,%f)[highway];out ids;" % (radius, qa[0], qa[1], qb[0], qb[1]))
    got = {e["id"] for e in json.loads(body)["elements"]}
    samples = [(qa[0] + (qb[0] - qa[0]) * k / 300.0, qa[1] + (qb[1] - qa[1]) * k / 300.0) for k in range(301)]
    sure, band = set(), set()
    for wid, (refs, tags) in ways.items():
        if "highway" not in tags:
            continue
        wline = [(nodes[r][0], nodes[r][1]) for r in refs if r in nodes]
        if (max(p[0] for p in wline) < 42.5058 or min(p[0] for p in wline) > 42.5080
                or max(p[1] for p in wline) < 1.5210 or min(p[1] for p in wline) > 1.5298):
            continue
        dist = min(min(gc_point_polyline_m(sp, wline) for sp in samples), min(gc_point_polyline_m(wp, [qa, qb]) for wp in wline))
        if abs(dist - radius) < 2.5:
            band.add(wid)
        elif dist < radius:
            sure.add(wid)
    check("way(around:R,polyline) matches sampled brute force (%d)" % len(sure), st == 200 and sure <= got <= (sure | band) and len(sure) > 3,
          (len(got), len(sure), sorted(got ^ sure)[:6]))

    # other supported bits
    cam = next(nid for nid, (_, _, t) in nodes.items() if t.get("highway") == "speed_camera")
    st, _, body = overpass("[out:json];node(%d);out;" % cam)
    check("node(id); out;", st == 200 and [e["id"] for e in json.loads(body)["elements"]] == [cam])
    st, _, body = overpass("[out:json];node[highway=speed_camera][!name];out ids;")
    want = {nid for nid, (_, _, t) in allnodes.items() if t.get("highway") == "speed_camera" and "name" not in t}
    check("[k=v][!k]", st == 200 and {e["id"] for e in json.loads(body)["elements"]} == want)
    st, _, body = overpass('[out:json];node[highway=speed_camera][name!~"Tunel",i];out ids;')
    want = {nid for nid, (_, _, t) in allnodes.items() if t.get("highway") == "speed_camera" and not re.search("tunel", t.get("name", ""), re.I)}
    check("[k!~re,i]", st == 200 and {e["id"] for e in json.loads(body)["elements"]} == want)
    st, _, body = overpass("[out:json];node[place=town];out 3;")
    check("out N limit", st == 200 and len(json.loads(body)["elements"]) == 3)

    # unsupported -> 400 text/plain naming the part
    bad = [
        ("[out:json];rel(1);out;", "rel"), ("[out:json];nwr(42.5,1.5,42.6,1.6);out;", "nwr"),
        ('[out:json];node(poly:"42.5 1.5 42.6 1.5 42.6 1.6");out;', "poly"), ("[out:xml];node(1);out;", "out:xml"),
        ("node(1);out;", "out:xml"), ("[out:json];node[highway=speed_camera];out meta;", "meta"),
        ("[out:json];node(42.5,1.5,42.6,1.6);>;out;", "recurse"), ("[out:json];node({{bbox}});out;", "macro"),
        ("[out:json];way(around.a:10);out;", "around.<set>"), ("[out:json];area[name=Andorra];out;", "area"),
        ("[out:json][date:\"2020-01-01T00:00:00Z\"];node(1);out;", "date"), ("[out:json];node(1);out count;", "count"),
        ("[out:json];node[highway=speed_camera]", "';'"), ("[out:json];node(42.6,1.5,42.5,1.6);out;", "south"),
        ('[out:json];node[name~"("];out;', "regular expression"),
    ]
    for q, word in bad:
        st, hd, body = overpass(q)
        text = body.decode("utf-8", "replace")
        check("unsupported %r -> 400 naming %r" % (q[:45], word), st == 400 and word in text and "text/plain" in hd.get("Content-Type", ""), (st, text[:160]))
    st, _, body = http("POST", "/overpass/api/interpreter", "")
    check("empty query -> 400", st == 400)

    # extra (synthetic) nodes
    if extra:
        st, _, body = overpass('[out:json];node[mock=yes];out body;')
        d = json.loads(body)
        check("extra_nodes.json nodes are served (%d)" % len(extra), {e["id"] for e in d["elements"]} == set(extra), len(d["elements"]))
        check("extra node ids > 9e12 and tagged mock=yes", all(e["id"] > 9e12 and e["tags"].get("mock") == "yes" for e in d["elements"]))
        check("/mock/info reports them", info["extra_nodes"]["count"] == len(extra) and not info["extra_nodes"]["problems"], info["extra_nodes"])
    else:
        print("  note: extra_nodes.json not present yet, synthetic-node checks skipped")


def test_photon():
    print("photon")
    st, hd, d = get_json("/photon/api/?q=ordino&limit=5&lang=en")
    f = d["features"]
    check("q=ordino: FeatureCollection, place first", st == 200 and d["type"] == "FeatureCollection" and f and f[0]["properties"]["name"] == "Ordino"
          and f[0]["properties"]["osm_key"] == "place", f[:1])
    p = f[0]
    check("feature shape", p["type"] == "Feature" and p["geometry"]["type"] == "Point" and len(p["geometry"]["coordinates"]) == 2
          and abs(p["geometry"]["coordinates"][0] - 1.5335) < 0.01 and abs(p["geometry"]["coordinates"][1] - 42.556) < 0.01
          and {"osm_id", "osm_type", "osm_key", "osm_value", "name", "country", "countrycode", "type"} <= set(p["properties"])
          and p["properties"]["countrycode"] == "AD" and p["properties"]["osm_type"] == "N", p)
    check("limit honoured", len(f) <= 5)
    kinds = [x["properties"]["osm_key"] == "place" for x in f]
    check("places come before roads/POIs", kinds == sorted(kinds, reverse=True), kinds)
    st, _, d2 = get_json("/photon/api?q=ORDINO&limit=5")
    check("no trailing slash + case-insensitive", st == 200 and [x["properties"]["osm_id"] for x in d2["features"]] == [x["properties"]["osm_id"] for x in f])
    st, _, d3 = get_json("/photon/api/?q=" + urllib.parse.quote("sant julia de loria"))
    check("accent-insensitive (Sant Julià de Lòria)", st == 200 and d3["features"] and d3["features"][0]["properties"]["name"] == "Sant Julià de Lòria", d3["features"][:1])
    st, _, d4 = get_json("/photon/api/?q=" + urllib.parse.quote("avinguda meritxell") + "&lat=42.5083&lon=1.5273")
    check("road result (osm_type W, type street)", st == 200 and d4["features"] and d4["features"][0]["properties"]["osm_type"] == "W"
          and d4["features"][0]["properties"]["type"] == "street", d4["features"][:1])
    st, _, d5 = get_json("/photon/api/?q=zzzzqqq")
    check("no hit -> empty FeatureCollection", st == 200 and d5 == {"type": "FeatureCollection", "features": []}, d5)
    st, _, d6 = get_json("/photon/api/")
    check("missing q -> 400", st == 400 and "message" in d6)
    st, _, d7 = get_json("/photon/reverse?lat=42.5403&lon=1.7195")
    check("reverse", st == 200 and d7["features"] and "Envalira" in d7["features"][0]["properties"]["name"], d7["features"][:1])


def test_meteo():
    print("meteo")
    cur = "temperature_2m,apparent_temperature,precipitation,weather_code,wind_speed_10m,wind_gusts_10m,is_day"
    st, hd, d = get_json("/meteo/v1/forecast?latitude=42.5063&longitude=1.5218&current=%s&timezone=auto" % cur)
    check("current= honoured exactly", st == 200 and list(d["current"]) == ["time", "interval"] + cur.split(",")
          and set(d["current_units"]) == set(d["current"]), d)
    check("canned default values", d["current"]["temperature_2m"] == -3.4 and d["current"]["weather_code"] == 71 and d["current"]["is_day"] == 1
          and d["timezone"] == "Europe/Andorra" and d["current"]["time"] == "2026-12-26T10:00" and d["current_units"]["wind_speed_10m"] == "km/h", d)
    st, _, d = get_json("/meteo/v1/forecast?latitude=42.5&longitude=1.5&current=weather_code")
    check("only the requested variable", st == 200 and list(d["current"]) == ["time", "interval", "weather_code"] and d["timezone"] == "GMT", d)
    st, _, d = get_json("/meteo/v1/forecast?latitude=42.5&longitude=1.5&current=temperature_2m&mock_scenario=rain&temperature_unit=fahrenheit")
    check("scenario + unit conversion", st == 200 and d["current"]["temperature_2m"] == 47.5 and d["current_units"]["temperature_2m"] == "°F", d)
    st, _, d = get_json("/meteo/v1/forecast?latitude=42.5&longitude=1.5&current=bogus_variable")
    check("unknown variable -> 400 {error:true,reason}", st == 400 and d.get("error") is True and "reason" in d, d)
    st, _, d = get_json("/meteo/v1/forecast?current=temperature_2m")
    check("missing coordinates -> 400", st == 400 and d.get("error") is True)


def test_tiles():
    print("tiles / glyphs")
    from inspect_tiles import decode_tile

    st, hd, tj = get_json("/tiles/planet")
    check("TileJSON", st == 200 and tj["tilejson"] == "3.0.0" and tj["tiles"] == [BASE + "/tiles/planet/{z}/{x}/{y}.pbf"]
          and tj["minzoom"] == 0 and tj["maxzoom"] == 14 and len(tj["bounds"]) == 4, {k: v for k, v in tj.items() if k != "vector_layers"})
    layer_ids = {l["id"] for l in tj["vector_layers"]}
    check("vector_layers list the OpenMapTiles layers", {"transportation", "transportation_name", "place", "water", "landcover", "landuse",
                                                        "building", "park", "boundary", "waterway"} <= layer_ids, sorted(layer_ids))
    st, _, tj2 = get_json("/tiles/planet", headers={"X-Forwarded-Host": "tiles.openfreemap.org", "X-Forwarded-Proto": "https"})
    check("X-Forwarded-Host rewrites the tiles URL", tj2["tiles"] == ["https://tiles.openfreemap.org/planet/{z}/{x}/{y}.pbf"], tj2["tiles"])
    st, _, tj3 = get_json("/tiles/planet?public=1")
    check("?public=1 rewrites the tiles URL", tj3["tiles"] == ["https://tiles.openfreemap.org/planet/{z}/{x}/{y}.pbf"])
    lat, lon, z = 42.5063, 1.5218, 14
    n = 2 ** z
    x = int((lon + 180) / 360 * n)
    y = int((1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * n)
    st, hd, raw = http("GET", "/tiles/planet/%d/%d/%d.pbf" % (z, x, y), headers={"Accept-Encoding": "identity"})
    check("z14 tile over Andorra la Vella", st == 200 and hd.get("Content-Type") == "application/x-protobuf" and hd.get("Content-Encoding") == "gzip"
          and raw[:2] == b"\x1f\x8b", (st, dict(hd), len(raw)))
    layers = decode_tile(raw)
    tr = layers.get("transportation", [])
    check("tile decodes; transportation has class (XYZ, not TMS, addressing)", len(tr) > 20 and all("class" in f["props"] for f in tr), (list(layers), len(tr)))
    names = {f["props"].get("name") for f in layers.get("place", [])} | {f["props"].get("name") for f in layers.get("transportation_name", [])}
    check("tile really is Andorra la Vella", bool({"Andorra la Vella", "Avinguda Meritxell", "Avinguda de Tarragona"} & names), sorted(x for x in names if x)[:8])
    st, _, raw2 = http("GET", "/tiles/planet/20260101_000000_pt/%d/%d/%d.pbf" % (z, x, y))
    check("versioned tile path also works", st == 200 and raw2 == raw)
    st, hd, raw = http("GET", "/tiles/planet/14/100/100.pbf")
    check("missing tile -> 204", st == 204 and raw == b"" and hd.get("Access-Control-Allow-Origin") == "*", st)
    st, hd, raw = http("GET", "/tiles/planet/0/0/0.pbf")
    check("z0 tile", st == 200 and gzip.decompress(raw) is not None)
    for stack, want in (("Noto Sans Regular", 200), ("Noto Sans Bold", 200), ("Noto Sans Italic", 200),
                        ("Noto Sans Regular,Noto Sans Bold", 200), ("Open Sans Regular,Noto Sans Bold", 200), ("Open Sans Regular", 404)):
        st, hd, raw = http("GET", "/tiles/fonts/%s/0-255.pbf" % urllib.parse.quote(stack))
        ok = st == want and (st != 200 or (hd.get("Content-Type") == "application/x-protobuf" and len(raw) > 20000
                                           and stack.split(",")[0 if "Open" not in stack else 1].encode() in raw[:200]))
        check("glyphs %r -> %d" % (stack, want), ok, (st, len(raw)))
    st, _, raw = http("GET", "/tiles/fonts/Noto%20Sans%20Regular/65280-65535.pbf")
    check("last glyph range exists", st == 200)


def test_static():
    print("static")
    st, hd, raw = http("GET", "/vendor/maplibre-gl.js")
    check("/vendor/maplibre-gl.js", st == 200 and hd.get("Content-Type", "").startswith("text/javascript") and hd.get("Cache-Control") == "no-store"
          and len(raw) > 500000, (st, dict(hd)))
    st, hd, raw = http("GET", "/vendor/maplibre-gl.css")
    check("css mime", st == 200 and hd.get("Content-Type", "").startswith("text/css"))
    st, hd, part = http("GET", "/vendor/maplibre-gl.css", headers={"Range": "bytes=10-19"})
    check("Range request -> 206", st == 206 and part == raw[10:20] and hd.get("Content-Range") == "bytes 10-19/%d" % len(raw), (st, hd.get("Content-Range")))
    for path in ("/app/../devtools/server.py", "/app/%2e%2e/devtools/server.py", "/vendor/..%2f..%2f..%2fetc/passwd", "/app//etc/passwd"):
        st, _, raw = http("GET", path)
        check("no path traversal: %s" % path, st in (301, 404) and b"import" not in raw and b"root:" not in raw, st)
    dist = DEVTOOLS.parent / "dist"
    st, hd, raw = http("GET", "/app/index.html")
    if (dist / "index.html").exists():
        check("/app/index.html served from dist", st == 200 and hd.get("Content-Type", "").startswith("text/html") and hd.get("Cache-Control") == "no-store")
    else:
        check("/app/index.html -> 404 while dist/ has no index.html", st == 404)
    st, hd, raw = http("GET", "/devtools-smoke/index.html")
    if (DEVTOOLS / "smoke" / "index.html").exists():
        check("/devtools-smoke/index.html", st == 200 and hd.get("Content-Type", "").startswith("text/html"))
    mime = {"a.json": "application/json", "a.webmanifest": "application/manifest+json", "a.png": "image/png", "a.svg": "image/svg+xml",
            "a.mp3": "audio/mpeg", "a.woff2": "font/woff2", "a.pbf": "application/x-protobuf", "a.html": "text/html", "a.js": "text/javascript", "a.css": "text/css"}
    for name, want in mime.items():                 # same handler as /app/, files live in devtools/smoke/mime/
        st, hd, raw = http("GET", "/devtools-smoke/mime/" + name)
        check("static %s -> %s, no-store" % (name, want), st == 200 and hd.get("Content-Type", "").startswith(want)
              and hd.get("Cache-Control") == "no-store" and raw == (DEVTOOLS / "smoke" / "mime" / name).read_bytes(), (st, hd.get("Content-Type")))
    st, hd, raw = http("HEAD", "/devtools-smoke/mime/a.mp3")
    check("HEAD on a static file", st == 200 and raw == b"" and int(hd.get("Content-Length", 0)) > 100)


def test_load():
    print("concurrency")
    body = json.dumps(app_route_body([(42.55615, 1.53349), (42.62871, 1.50061)]))
    jobs = []
    for i in range(12):
        jobs += [("POST", "/valhalla/route", body), ("GET", "/tiles/planet/14/8261/6059.pbf", None),
                 ("GET", "/photon/api/?q=canillo", None), ("GET", "/overpass/api/interpreter?data=" + urllib.parse.quote(
                     "[out:json];way(around:800,42.5063,1.5218)[highway];out geom;"), None),
                 ("GET", "/tiles/fonts/Noto%20Sans%20Regular/0-255.pbf", None)]
    t0 = time.time()
    with concurrent.futures.ThreadPoolExecutor(max_workers=24) as ex:
        res = list(ex.map(lambda j: http(j[0], j[1], j[2])[0], jobs))
    check("%d mixed requests on 24 threads all answer 200/204 (%.1fs)" % (len(jobs), time.time() - t0),
          all(s in (200, 204) for s in res), sorted(set(res)))
    st, _, d = get_json("/health")
    check("still healthy afterwards", st == 200 and d == {"ok": True})


def main():
    try:
        http("GET", "/health", timeout=3)
    except Exception as exc:  # noqa: BLE001
        sys.exit("server not reachable at %s (%s). Run devtools/start.sh first." % (BASE, exc))
    info = test_basics()
    pts = test_valhalla()
    test_overpass(pts, info)
    test_photon()
    test_meteo()
    test_tiles()
    test_static()
    test_load()
    print("\n%d passed, %d failed" % (_results["pass"], _results["fail"]))
    sys.exit(1 if _results["fail"] else 0)


if __name__ == "__main__":
    main()
