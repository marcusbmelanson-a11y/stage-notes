#!/usr/bin/env python3
"""Create devtools/extra_nodes.json: synthetic hazard nodes placed on the fixture routes.

The 2013 Andorra extract has 7 speed cameras and no traffic calming, level crossings,
cattle grids or fords, so the Overpass mock also serves the nodes in extra_nodes.json
"as if they were in the OSM data". Coordinates are interpolated on the route shapes in
fixtures/routeN.route.json (run make_fixtures.py first). Speed cameras are moved ~12 m to
the side of the road, everything else sits exactly on the route line.

Usage: python3 make_extra_nodes.py        (rewrites devtools/extra_nodes.json and
                                           devtools/extra_nodes.md, a table for the README)
"""
from __future__ import annotations

import json
import math
from pathlib import Path

DEVTOOLS = Path(__file__).resolve().parent.parent
FIXTURES = DEVTOOLS.parent / "fixtures"
FIRST_ID = 9_000_000_000_001

# (route number, kilometres along the route, tags, sideways offset in metres: + = right of travel)
PLAN = [
    (5, 0.600, {"traffic_calming": "bump"}, 0),
    (5, 0.645, {"traffic_calming": "bump"}, 0),                      # 45 m after the previous one
    (5, 1.500, {"highway": "speed_camera", "maxspeed": "50"}, 12),
    (5, 2.600, {"traffic_calming": "chicane"}, 0),
    (1, 0.500, {"traffic_calming": "bump"}, 0),
    (1, 5.200, {"traffic_calming": "dip"}, 0),
    (1, 8.000, {"highway": "speed_camera", "maxspeed": "60"}, -12),
    (1, 12.400, {"barrier": "cattle_grid"}, 0),
    (2, 3.100, {"traffic_calming": "choker"}, 0),
    (3, 7.600, {"traffic_calming": "bump"}, 0),
    (3, 10.800, {"ford": "yes"}, 0),                                 # on the dirt track section
    (4, 2.500, {"railway": "level_crossing"}, 0),
]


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


def hav(a, b):
    r = 6371008.8
    p1, p2 = math.radians(a[0]), math.radians(b[0])
    h = math.sin((p2 - p1) / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(math.radians(b[1] - a[1]) / 2) ** 2
    return 2 * r * math.asin(math.sqrt(h))


def route_points(n):
    trip = json.loads((FIXTURES / ("route%d.route.json" % n)).read_text())["trip"]
    pts = []
    for leg in trip["legs"]:
        for p in decode6(leg["shape"]):
            if not pts or pts[-1] != p:
                pts.append(p)
    return pts, trip["summary"]["length"]


def point_at(pts, metres, side_m):
    run = 0.0
    for a, b in zip(pts, pts[1:]):
        seg = hav(a, b)
        if seg > 0 and run + seg >= metres:
            t = (metres - run) / seg
            lat, lon = a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t
            if side_m:
                north = (b[0] - a[0]) * 111194.9
                east = (b[1] - a[1]) * 111194.9 * math.cos(math.radians(lat))
                norm = math.hypot(north, east)
                # unit vector to the right of travel: (east, north) rotated clockwise
                r_east, r_north = north / norm, -east / norm
                lat += side_m * r_north / 111194.9
                lon += side_m * r_east / (111194.9 * math.cos(math.radians(lat)))
            return round(lat, 7), round(lon, 7)
        run += seg
    raise SystemExit("route is shorter than %.0f m" % metres)


def dist_to_line(p, pts):
    best = math.inf
    for a, b in zip(pts, pts[1:]):
        kx = 111194.9 * math.cos(math.radians(p[0]))
        ax, ay = (a[1] - p[1]) * kx, (a[0] - p[0]) * 111194.9
        bx, by = (b[1] - p[1]) * kx, (b[0] - p[0]) * 111194.9
        dx, dy = bx - ax, by - ay
        d2 = dx * dx + dy * dy
        t = 0.0 if d2 == 0 else max(0.0, min(1.0, -(ax * dx + ay * dy) / d2))
        best = min(best, math.hypot(ax + t * dx, ay + t * dy))
    return best


def main():
    routes = {}
    nodes, rows = [], []
    for i, (n, km, tags, side) in enumerate(PLAN):
        if n not in routes:
            routes[n] = route_points(n)
        pts, length = routes[n]
        if km >= length:
            raise SystemExit("route%d is only %.3f km long, cannot place a node at %.3f km" % (n, length, km))
        lat, lon = point_at(pts, km * 1000.0, side)
        full = dict(tags)
        full["mock"] = "yes"
        full["note"] = "synthetic Stage Notes test node, not in OpenStreetMap"
        nid = FIRST_ID + i
        off = dist_to_line((lat, lon), pts)
        nodes.append({"id": nid, "lat": lat, "lon": lon, "tags": full})
        main_tag = ", ".join("%s=%s" % kv for kv in tags.items())
        rows.append((nid, main_tag, n, km, lat, lon, off))
    (DEVTOOLS / "extra_nodes.json").write_text(json.dumps(nodes, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
    lines = ["| id | tags (plus `mock=yes`) | route | km along | lat, lon | offset from route line |", "|---|---|---|---|---|---|"]
    for nid, tag, n, km, lat, lon, off in rows:
        lines.append("| %d | `%s` | route%d | %.3f | %.7f, %.7f | %.1f m |" % (nid, tag, n, km, lat, lon, off))
    (DEVTOOLS / "extra_nodes.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
    print("\n".join(lines))
    a, b = nodes[0], nodes[1]
    print("distance between the two neighbouring bumps: %.1f m" % hav((a["lat"], a["lon"]), (b["lat"], b["lon"])))


if __name__ == "__main__":
    main()
