#!/usr/bin/env python3
"""Measure how /trace_attributes (shape_match=edge_walk) behaves on route shapes from /route.

Answers, with numbers, the questions behind fixtures/README.md:
  A. single-leg routes: does edge_walk accept the leg shape, is the returned shape identical?
  B. routes with a break_through in the middle: which way of building one shape from the legs works?

Usage: python3 study_trace.py [N]        (server must be running; default N=300 per group)
Writes devtools/data/study_trace.json and prints a summary. Random seed is fixed.
"""
from __future__ import annotations

import collections
import json
import os
import math
import random
import sys
import urllib.error
import urllib.request
from pathlib import Path

DEVTOOLS = Path(__file__).resolve().parent.parent
BASE = os.environ.get("STAGENOTES_MOCK", "http://127.0.0.1:8787").rstrip("/")
_opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
ROADS = ("primary", "secondary", "tertiary", "unclassified", "residential", "primary_link", "secondary_link")


def post(path, obj):
    req = urllib.request.Request(BASE + path, data=json.dumps(obj).encode(), headers={"Content-Type": "application/json"})
    try:
        with _opener.open(req, timeout=120) as r:
            return r.status, json.loads(r.read())
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read())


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


def dedupe(pts):
    out = [pts[0]]
    for p in pts[1:]:
        if p != out[-1]:
            out.append(p)
    return out


def route(points):
    locs = [{"lat": la, "lon": lo, "type": "break" if i in (0, len(points) - 1) else "break_through"} for i, (la, lo) in enumerate(points)]
    return post("/valhalla/route", {"locations": locs, "costing": "auto", "units": "kilometers",
                                    "directions_options": {"units": "kilometers", "language": "en-US"}})


def trace(pts, mode="edge_walk"):
    return post("/valhalla/trace_attributes", {"encoded_polyline": encode6(pts), "shape_match": mode, "costing": "auto",
                                               "filters": {"attributes": ["edge.way_id", "edge.length", "edge.begin_shape_index",
                                                                          "edge.end_shape_index", "shape"], "action": "include"}})


def road_vertices():
    import osmium

    out = []
    for o in osmium.FileProcessor(str(DEVTOOLS / "data" / "andorra.osm.pbf")).with_locations():
        if o.is_way() and o.tags.get("highway") in ROADS:
            out.extend((round(n.lat, 6), round(n.lon, 6)) for n in o.nodes if n.location.valid())
    return out


def main():
    n = int(sys.argv[1]) if len(sys.argv) > 1 else 300
    verts = road_vertices()
    rnd = random.Random(20261226)
    exact = lambda: rnd.choice(verts)
    near = lambda: (lambda v: (round(v[0] + rnd.uniform(-3e-4, 3e-4), 6), round(v[1] + rnd.uniform(-3e-4, 3e-4), 6)))(rnd.choice(verts))
    report = {"n_per_group": n, "single_leg": {}, "multi_leg": {}}

    print("A. single-leg routes, trace_attributes(edge_walk) on the leg shape exactly as returned")
    for label, gen in (("endpoints anywhere (within ~30 m of a road)", near), ("endpoints exactly on OSM road nodes", exact)):
        c = collections.Counter()
        worst = 0.0
        while c["routes"] < n:
            st, r = route([gen(), gen()])
            if st != 200:
                c["route_error_%s" % r.get("error_code")] += 1
                continue
            pts = decode6(r["trip"]["legs"][0]["shape"])
            if len(pts) < 2:
                continue
            c["routes"] += 1
            c["leg_shape_has_repeated_points"] += len(dedupe(pts)) != len(pts)
            st, t = trace(pts)
            if st != 200:
                c["edge_walk_failed_%s" % t.get("error_code")] += 1
                continue
            c["edge_walk_ok"] += 1
            got = decode6(t["shape"])
            if got == pts:
                c["returned_shape_identical"] += 1
            elif len(got) == len(pts):
                moved = [hav(a, b) for a, b in zip(pts, got) if a != b]
                worst = max(worst, max(moved))
                c["same_point_count_but_end_point_moved"] += 1
                c["...of which only first/last point differs"] += all(a == b for a, b in zip(pts[1:-1], got[1:-1]))
            else:
                c["point_count_changed"] += 1
                c["...of which equal after removing repeated points"] += dedupe(got) == dedupe(pts)
            e = t["edges"]
            c["edge_indexes_tile_returned_shape"] += (e[0]["begin_shape_index"] == 0 and e[-1]["end_shape_index"] == len(got) - 1
                                                    and all(a["end_shape_index"] == b["begin_shape_index"] for a, b in zip(e, e[1:])))
        c = dict(c)
        c["max_end_point_displacement_m"] = round(worst, 2)
        report["single_leg"][label] = c
        print("  %s\n    %s" % (label, json.dumps(c)))

    print("B. A -> break_through V -> B, one trace_attributes call for the whole route")
    for label, gen_via in (("via anywhere (within ~30 m of a road)", near), ("via exactly on an OSM road node", exact)):
        c = collections.Counter()
        while c["routes"] < n:
            st, r = route([near(), gen_via(), near()])
            if st != 200:
                c["route_error_%s" % r.get("error_code")] += 1
                continue
            legs = [decode6(l["shape"]) for l in r["trip"]["legs"]]
            if len(legs) != 2 or min(len(l) for l in legs) < 2:
                continue
            c["routes"] += 1
            l0, l1 = legs
            c["via_point_repeated_inside_a_leg"] += (len(dedupe(l0)) != len(l0)) or (len(dedupe(l1)) != len(l1))
            variants = {
                "naive: leg1 + leg2 (via twice)": l0 + l1,
                "dedup: leg1 + leg2[1:] (via once)": l0 + l1[1:],
                "dedup all repeated points": dedupe(l0 + l1),
                "drop: leg1[:-1] + leg2[1:] (via removed)": l0[:-1] + l1[1:],
            }
            ref = None
            outcome = {}
            for name, pts in variants.items():
                st, t = trace(pts)
                outcome[name] = st == 200
                c[name + " | ok"] += st == 200
                if st == 200:
                    c[name + " | returned shape identical"] += decode6(t["shape"]) == pts
                    if name.startswith("drop"):
                        ref = t
            if ref is None:
                report.setdefault("drop_failures", []).append({
                    "locations": r["trip"]["locations"], "leg1_tail": l0[-3:], "leg2_head": l1[:3], "outcome": outcome,
                    "leg_maneuver_types": [[m["type"] for m in l["maneuvers"]] for l in r["trip"]["legs"]]})
            st0, t0 = trace(l0)
            st1, t1 = trace(l1)
            c["per leg, shapes as returned | both ok"] += st0 == 200 and st1 == 200
            st0, t0 = trace(dedupe(l0))
            st1, t1 = trace(dedupe(l1))
            c["per leg, repeated points removed | both ok"] += st0 == 200 and st1 == 200
            st, t = trace(l0 + l1[1:], "walk_or_snap")
            c["walk_or_snap on dedup | ok"] += st == 200
            if st == 200 and ref is not None:
                c["walk_or_snap on dedup | same way_id sequence as drop"] += [e["way_id"] for e in t["edges"]] == [e["way_id"] for e in ref["edges"]]
                c["walk_or_snap on dedup | same shape as drop"] += t["shape"] == ref["shape"]
        c = dict(c)
        report["multi_leg"][label] = c
        print("  %s" % label)
        for k, v in c.items():
            print("    %-62s %s" % (k, v))
    print("C. roundabout maneuvers (type 26 enter, 27 exit) in %d random single-leg routes" % n)
    c = collections.Counter()
    exits = collections.Counter()
    while c["routes"] < n:
        st, r = route([exact(), exact()])
        if st != 200:
            continue
        c["routes"] += 1
        ms = r["trip"]["legs"][0]["maneuvers"]
        for i, m in enumerate(ms):
            nxt = ms[i + 1]["type"] if i + 1 < len(ms) else None
            if m["type"] == 26:
                c["type 26"] += 1
                exits[str(m.get("roundabout_exit_count"))] += 1
                c["type 26 without roundabout_exit_count"] += "roundabout_exit_count" not in m
                c["type 26 followed by 27"] += nxt == 27
                c["type 26 followed by another 26"] += nxt == 26
                c["type 26 followed by something else"] += nxt not in (26, 27)
                c["type 26 begin_shape_index < end_shape_index"] += m["begin_shape_index"] < m["end_shape_index"]
                c["type 27 begins where the 26 ends"] += nxt == 27 and ms[i + 1]["begin_shape_index"] == m["end_shape_index"]
            elif m["type"] == 27:
                c["type 27"] += 1
                c["type 27 without a 26 right before"] += i == 0 or ms[i - 1]["type"] != 26
    c = dict(c)
    c["roundabout_exit_count values"] = dict(sorted(exits.items()))
    report["roundabouts"] = c
    for k, v in c.items():
        print("    %-48s %s" % (k, v))
    for f in report.get("drop_failures", []):
        print("  drop failed:", json.dumps(f))
    out = DEVTOOLS / "data" / "study_trace.json"
    out.write_text(json.dumps(report, indent=1))
    print("written", out)


if __name__ == "__main__":
    main()
