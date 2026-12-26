#!/usr/bin/env python3
"""Generate fixtures/route{1..5}.* from the running test-bed server (real Valhalla engine).

For every route:
    routeN.request.json            body the app POSTs to /route
    routeN.route.json              full /route response, verbatim
    routeN.attrs.request.json      body for /trace_attributes (edge_walk, the app's attribute filter)
    routeN.attrs.json              full /trace_attributes response, verbatim
    routeN.hazards.query.txt       Overpass query (1) for the route shape   (written by --hazards)
    routeN.hazards.json            its response                              (written by --hazards)
Multi-leg routes (a break_through in the middle) additionally get:
    routeN.attrs.naive.request.json / routeN.attrs.naive.error.json   leg shapes concatenated as they come
                                                                       (via point kept) -> HTTP 400, error 443
    routeN.attrs.walk_or_snap.request.json / .json                     same shape with shape_match=walk_or_snap
and routeN.attrs.request.json uses the shape with the via points removed (see README).

Also writes fixtures/summary.json (numbers used in the README).

Usage: python3 make_fixtures.py [--hazards]      (server must be running: devtools/start.sh)
"""
from __future__ import annotations

import collections
import json
import os
import math
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

DEVTOOLS = Path(__file__).resolve().parent.parent
FIXTURES = DEVTOOLS.parent / "fixtures"
BASE = os.environ.get("STAGENOTES_MOCK", "http://127.0.0.1:8787").rstrip("/")
_opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))

ATTRS = ["edge.names", "edge.length", "edge.speed", "edge.road_class", "edge.begin_shape_index", "edge.end_shape_index",
         "edge.surface", "edge.unpaved", "edge.bridge", "edge.tunnel", "edge.roundabout", "edge.speed_limit", "edge.use",
         "edge.way_id", "edge.lane_count", "edge.internal_intersection", "edge.weighted_grade", "edge.max_upward_grade",
         "edge.max_downward_grade", "edge.mean_elevation", "shape"]

ROUTES = [
    {"n": 1, "title": "Ordino to the Arcalís ski area up the CG-3",
     "points": [("Ordino (place node)", 42.55615, 1.53349, "break"),
                ("Vallnord: Sector Arcalis (ski area node)", 42.62871, 1.50061, "break")]},
    {"n": 2, "title": "Ordino to Canillo over the Coll d'Ordino (CS-340 / CS-240)",
     "points": [("Ordino (place node)", 42.55615, 1.53349, "break"),
                ("Coll d'Ordino (mountain_pass node, 1970 m)", 42.5556, 1.57187, "break_through"),
                ("Canillo (place node)", 42.56671, 1.59803, "break")]},
    {"n": 3, "title": "Sant Julià de Lòria, Fontaneda road (CS-140), Canòlich (CS-111), dirt track towards the Coll de la Gallina",
     "points": [("Sant Julià de Lòria (place node)", 42.46666, 1.49206, "break"),
                ("upper end of the CS-111 track (way 32722515)", 42.45774, 1.44804, "break")]},
    {"n": 4, "title": "Soldeu to Pas de la Casa over the Port d'Envalira pass road (not the tunnel)",
     "points": [("Soldeu (place node)", 42.57694, 1.66717, "break"),
                ("Port d'Envalira (mountain_pass node, 2408 m)", 42.54018, 1.71938, "break_through"),
                ("Pas de la Casa (town centre)", 42.5425, 1.7333, "break")]},
    {"n": 5, "title": "Urban: Santa Coloma to les Escaldes through Andorra la Vella (three roundabouts)",
     "points": [("Santa Coloma (place node)", 42.49837, 1.50596, "break"),
                ("les Escaldes (place node)", 42.509, 1.54041, "break")]},
]


def http(method, path, body=None, ctype="application/json"):
    data = body.encode("utf-8") if isinstance(body, str) else body
    req = urllib.request.Request(BASE + path, data=data, method=method, headers={"Content-Type": ctype} if data is not None else {})
    try:
        with _opener.open(req, timeout=120) as r:
            return r.status, r.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read()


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


def hav(a, b):
    r = 6371008.8
    p1, p2 = math.radians(a[0]), math.radians(b[0])
    h = math.sin((p2 - p1) / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(math.radians(b[1] - a[1]) / 2) ** 2
    return 2 * r * math.asin(math.sqrt(h))


def write(name, data):
    path = FIXTURES / name
    if isinstance(data, (dict, list)):
        path.write_text(json.dumps(data, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    elif isinstance(data, bytes):
        path.write_bytes(data)
    else:
        path.write_text(data, encoding="utf-8")
    return path


def attrs_body(shape, mode="edge_walk"):
    return {"encoded_polyline": shape, "shape_match": mode, "costing": "auto",
            "filters": {"attributes": ATTRS, "action": "include"}}


def trace(name_base, pts, mode="edge_walk", error_name=None):
    body = attrs_body(encode6(pts), mode)
    write(name_base + ".request.json", body)
    st, raw = http("POST", "/valhalla/trace_attributes", json.dumps(body))
    if st != 200:
        if error_name is None:
            raise SystemExit("%s: unexpected HTTP %d %s" % (name_base, st, raw[:300]))
        write(error_name, raw)
        return st, json.loads(raw)
    write(name_base + ".json", raw)
    return st, json.loads(raw)


def osm_maxspeed():
    import osmium

    out = {}
    for o in osmium.FileProcessor(str(DEVTOOLS / "data" / "andorra.osm.pbf"), osmium.osm.WAY):
        out[o.id] = {t.k: t.v for t in o.tags}
    return out


def build(route, way_tags):
    n = route["n"]
    base = "route%d" % n
    req = {"locations": [{"lat": la, "lon": lo, "type": t} for _, la, lo, t in route["points"]],
           "costing": "auto", "units": "kilometers", "directions_options": {"units": "kilometers", "language": "en-US"}}
    write(base + ".request.json", req)
    st, raw = http("POST", "/valhalla/route", json.dumps(req))
    if st != 200:
        raise SystemExit("%s: /route HTTP %d %s" % (base, st, raw[:300]))
    write(base + ".route.json", raw)
    trip = json.loads(raw)["trip"]
    legs = trip["legs"]
    leg_pts = [decode6(l["shape"]) for l in legs]
    naive = [p for i, lp in enumerate(leg_pts) for p in (lp if i == 0 else lp[1:])]       # join point kept once
    clean = []                                                                          # join points removed
    for i, lp in enumerate(leg_pts):
        a = 1 if i > 0 else 0
        b = len(lp) - 1 if i < len(leg_pts) - 1 else len(lp)
        clean.extend(lp[a:b])
    summary = {"n": n, "title": route["title"], "legs": len(legs),
               "locations": [{"label": lab, "lat": la, "lon": lo, "type": t} for lab, la, lo, t in route["points"]],
               "snapped": [{"lat": lp[0][0], "lon": lp[0][1]} for lp in leg_pts] + [{"lat": leg_pts[-1][-1][0], "lon": leg_pts[-1][-1][1]}],
               "length_km": trip["summary"]["length"], "time_s": trip["summary"]["time"],
               "leg_lengths_km": [l["summary"]["length"] for l in legs],
               "leg_shape_points": [len(lp) for lp in leg_pts],
               "maneuvers": sum(len(l["maneuvers"]) for l in legs),
               "maneuvers_per_leg": [len(l["maneuvers"]) for l in legs],
               "maneuver_types": dict(sorted(collections.Counter(m["type"] for l in legs for m in l["maneuvers"]).items()))}
    if len(legs) == 1:
        st, at = trace(base + ".attrs", leg_pts[0])
        summary["attrs_variant"] = "leg shape as returned"
    else:
        st_naive, err = trace(base + ".attrs.naive", naive, error_name=base + ".attrs.naive.error.json")
        summary["naive"] = {"http_status": st_naive, "error_code": err.get("error_code"), "error": err.get("error"), "shape_points": len(naive)}
        if st_naive == 200:
            raise SystemExit("%s: naive concatenation unexpectedly worked; review the README text" % base)
        st, at = trace(base + ".attrs", clean)
        summary["attrs_variant"] = "legs concatenated without the via vertices"
        _, snap = trace(base + ".attrs.walk_or_snap", naive, mode="walk_or_snap")
        diff_keys = set()
        for a, b in zip(at["edges"], snap["edges"]):
            diff_keys |= {k for k in set(a) | set(b) if a.get(k) != b.get(k)}
        summary["walk_or_snap"] = {"edges": len(snap["edges"]), "shape_points": len(decode6(snap["shape"])),
                                   "shape_equals_clean_shape": snap["shape"] == at["shape"],
                                   "edges_equal_clean": snap["edges"] == at["edges"], "differing_edge_keys": sorted(diff_keys)}
        joins = []
        for a, b in zip(leg_pts, leg_pts[1:]):
            via = a[-1]
            tail = sum(1 for p in reversed(a) if p == via and True) if a[-2] == via else 1
            head = 2 if b[1] == via else 1
            joins.append({"via": {"lat": via[0], "lon": via[1]}, "copies_at_end_of_leg": 2 if a[-2] == via else 1,
                          "copies_at_start_of_next_leg": head})
        summary["joins"] = joins
    sent = leg_pts[0] if len(legs) == 1 else clean
    got = decode6(at["shape"])
    edges = at["edges"]
    summary["edges"] = len(edges)
    summary["attrs_shape_points"] = len(got)
    summary["attrs_shape_identical_to_request"] = got == sent
    summary["edge_indexes_tile_returned_shape"] = (edges[0]["begin_shape_index"] == 0 and edges[-1]["end_shape_index"] == len(got) - 1
                                                 and all(a["end_shape_index"] == b["begin_shape_index"] for a, b in zip(edges, edges[1:])))
    summary["sum_edge_length_km"] = round(sum(e["length"] for e in edges), 3)
    worst = 0.0
    for e in edges:
        geo = sum(hav(got[i], got[i + 1]) for i in range(e["begin_shape_index"], e["end_shape_index"])) / 1000.0
        worst = max(worst, abs(geo - e["length"]))
    summary["max_abs_diff_edge_length_vs_shape_slice_km"] = round(worst, 4)
    summary["first_edge"] = {k: edges[0].get(k) for k in ("way_id", "length", "source_percent_along", "target_percent_along", "begin_shape_index", "end_shape_index")}
    summary["last_edge"] = {k: edges[-1].get(k) for k in ("way_id", "length", "source_percent_along", "target_percent_along", "begin_shape_index", "end_shape_index")}
    summary["surface"] = dict(collections.Counter(e.get("surface", "ABSENT") for e in edges).most_common())
    summary["road_class"] = dict(collections.Counter(e.get("road_class", "ABSENT") for e in edges).most_common())
    summary["use"] = dict(collections.Counter(e.get("use", "ABSENT") for e in edges).most_common())
    summary["unpaved_edges"] = sum(1 for e in edges if e.get("unpaved"))
    summary["tunnel_edges"] = sum(1 for e in edges if e.get("tunnel"))
    summary["bridge_edges"] = sum(1 for e in edges if e.get("bridge"))
    summary["roundabout_edges"] = sum(1 for e in edges if e.get("roundabout"))
    summary["internal_intersection_edges"] = sum(1 for e in edges if e.get("internal_intersection"))
    summary["lane_count"] = dict(collections.Counter(e.get("lane_count", "ABSENT") for e in edges).most_common())
    summary["speed_limit_values"] = dict(collections.Counter(str(e.get("speed_limit", "ABSENT")) for e in edges).most_common())
    with_tag_and_limit = with_tag_no_limit = no_tag_no_limit = no_tag_with_limit = 0
    for e in edges:
        has_tag = "maxspeed" in way_tags.get(e["way_id"], {})
        has_lim = "speed_limit" in e
        with_tag_and_limit += has_tag and has_lim
        with_tag_no_limit += has_tag and not has_lim
        no_tag_no_limit += (not has_tag) and (not has_lim)
        no_tag_with_limit += (not has_tag) and has_lim
    summary["speed_limit_vs_osm_maxspeed"] = {"maxspeed_tag_and_speed_limit": with_tag_and_limit, "maxspeed_tag_but_no_speed_limit": with_tag_no_limit,
                                              "no_tag_and_no_speed_limit": no_tag_no_limit, "no_tag_but_speed_limit": no_tag_with_limit}
    summary["speed_limit_zero_edges"] = sum(1 for e in edges if e.get("speed_limit") == 0)
    summary["mean_elevation_range_m"] = [min(e["mean_elevation"] for e in edges), max(e["mean_elevation"] for e in edges)]
    summary["weighted_grade_range"] = [min(e["weighted_grade"] for e in edges), max(e["weighted_grade"] for e in edges)]
    summary["max_upward_grade_max"] = max(e["max_upward_grade"] for e in edges)
    summary["max_downward_grade_min"] = min(e["max_downward_grade"] for e in edges)
    rb = []
    for li, l in enumerate(legs):
        ms = l["maneuvers"]
        for i, m in enumerate(ms):
            if m["type"] in (26, 27):
                rb.append({"leg": li + 1, "index": i, "type": m["type"], "roundabout_exit_count": m.get("roundabout_exit_count"),
                           "begin_shape_index": m["begin_shape_index"], "end_shape_index": m["end_shape_index"], "length_km": m["length"],
                           "instruction": m.get("instruction"), "prev_type": ms[i - 1]["type"] if i else None,
                           "next_type": ms[i + 1]["type"] if i + 1 < len(ms) else None})
    summary["roundabout_maneuvers"] = rb
    return summary, sent


def hazards_query(pts):
    coords = ",".join("%.6f,%.6f" % p for p in pts)
    return ("[out:json][timeout:40];\nnode(around:45,%s)->.n;\n(node.n[highway=speed_camera];node.n[traffic_calming];"
            "node.n[railway=level_crossing];node.n[barrier=cattle_grid];node.n[ford];);\nout body;\n" % coords)


def main():
    FIXTURES.mkdir(exist_ok=True)
    try:
        http("GET", "/health")
    except Exception as exc:  # noqa: BLE001
        raise SystemExit("server not reachable (%s); run devtools/start.sh first" % exc)
    way_tags = osm_maxspeed()
    summaries = []
    for route in ROUTES:
        summary, pts = build(route, way_tags)
        if "--hazards" in sys.argv:
            q = hazards_query(pts)
            write("route%d.hazards.query.txt" % route["n"], q)
            st, raw = http("POST", "/overpass/api/interpreter", "data=" + urllib.parse.quote(q), "application/x-www-form-urlencoded")
            if st != 200:
                raise SystemExit("hazards query failed: %d %s" % (st, raw[:200]))
            write("route%d.hazards.json" % route["n"], raw)
            summary["hazards"] = [{"id": e["id"], "tags": e["tags"]} for e in json.loads(raw)["elements"]]
        summaries.append(summary)
        print("route%d  %6.3f km  legs=%d  maneuvers=%d  edges=%d  shape_identical=%s  types=%s  surface=%s" % (
            route["n"], summary["length_km"], summary["legs"], summary["maneuvers"], summary["edges"],
            summary["attrs_shape_identical_to_request"], summary["maneuver_types"], summary["surface"]))
    st, raw = http("GET", "/valhalla/status")
    write("summary.json", {"generated_by": "devtools/build/make_fixtures.py", "valhalla_status": json.loads(raw), "routes": summaries})


if __name__ == "__main__":
    main()
