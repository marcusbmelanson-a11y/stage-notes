#!/usr/bin/env python3
"""Write fixtures/README.md from fixtures/summary.json and devtools/data/study_trace.json.

Usage: python3 make_fixtures_readme.py     (after make_fixtures.py --hazards and study_trace.py)
"""
from __future__ import annotations

import json
from pathlib import Path

DEVTOOLS = Path(__file__).resolve().parent.parent
FIXTURES = DEVTOOLS.parent / "fixtures"

TYPE_NAMES = {0: "None", 1: "Start", 2: "StartRight", 3: "StartLeft", 4: "Destination", 5: "DestinationRight",
              6: "DestinationLeft", 7: "Becomes", 8: "Continue", 9: "SlightRight", 10: "Right", 11: "SharpRight",
              12: "UturnRight", 13: "UturnLeft", 14: "SharpLeft", 15: "Left", 16: "SlightLeft", 17: "RampStraight",
              18: "RampRight", 19: "RampLeft", 20: "ExitRight", 21: "ExitLeft", 22: "StayStraight", 23: "StayRight",
              24: "StayLeft", 25: "Merge", 26: "RoundaboutEnter", 27: "RoundaboutExit", 28: "FerryEnter", 29: "FerryExit",
              37: "MergeRight", 38: "MergeLeft"}


def counts(d):
    return ", ".join("%s x%s" % (k, v) for k, v in d.items())


def types(d):
    return ", ".join("%s (%s) x%s" % (k, TYPE_NAMES.get(int(k), "?"), v) for k, v in sorted(d.items(), key=lambda kv: int(kv[0])))


def main():
    summary = json.loads((FIXTURES / "summary.json").read_text(encoding="utf-8"))
    routes = summary["routes"]
    study_path = DEVTOOLS / "data" / "study_trace.json"
    study = json.loads(study_path.read_text()) if study_path.exists() else None
    version = summary["valhalla_status"].get("version", "?")
    out = []
    w = out.append
    w("# Stage Notes fixtures")
    w("")
    w("Real responses of the Valhalla routing engine (version %s, via pyvalhalla) for five routes in Andorra," % version)
    w("recorded through the local test bed (`devtools/server.py`). The map data is the 2013 Andorra extract from the")
    w("GraphHopper repository, so roads, names and tags are those of May 2013. Elevation is real (SRTM 90 m).")
    w("")
    w("Regenerate with `python3 devtools/build/make_fixtures.py --hazards && python3 devtools/build/make_fixtures_readme.py`")
    w("(the server must be running). Numbers in this file come from `summary.json`, written by the same script.")
    w("")
    w("## Files")
    w("")
    w("| file | content |")
    w("|---|---|")
    w("| `routeN.request.json` | body the app POSTs to `/route` |")
    w("| `routeN.route.json` | full `/route` response, byte for byte |")
    w("| `routeN.attrs.request.json` | body for `/trace_attributes` (`shape_match: edge_walk`, the app's attribute filter) |")
    w("| `routeN.attrs.json` | full `/trace_attributes` response, byte for byte |")
    w("| `routeN.hazards.query.txt`, `routeN.hazards.json` | Overpass query (1) for the same shape and its response (synthetic `mock=yes` nodes included) |")
    w("| `routeN.attrs.naive.request.json`, `routeN.attrs.naive.error.json` | routes 2 and 4 only: the leg shapes joined as they come (via point kept once). Valhalla answers HTTP 400, error 443 |")
    w("| `routeN.attrs.walk_or_snap.request.json`, `routeN.attrs.walk_or_snap.json` | routes 2 and 4 only: the same naive shape with `shape_match: walk_or_snap` (map matching fallback) |")
    w("| `summary.json` | machine readable version of the tables below |")
    w("")
    w("**Read this first for routes 2 and 4 (a `break_through` in the middle).** `edge_walk` rejects the plain concatenation")
    w("of the leg shapes, because the via point that ends one leg and starts the next is not a vertex of the road geometry.")
    w("`routeN.attrs.request.json` therefore uses `leg1.shape[:-1] + leg2.shape[1:]` (both copies of the via point removed).")
    w("Details and measured success rates are in the section \"Building one shape from several legs\".")
    w("")
    w("## Routes")
    w("")
    w("| # | route | length | legs | maneuvers | edges | maneuver `type` values | `surface` values |")
    w("|---|---|---|---|---|---|---|---|")
    for r in routes:
        w("| %d | %s | %.3f km | %d | %d | %d | %s | %s |" % (
            r["n"], r["title"], r["length_km"], r["legs"], r["maneuvers"], r["edges"],
            ", ".join(str(k) for k in sorted(int(k) for k in r["maneuver_types"])), ", ".join(r["surface"])))
    w("")
    for r in routes:
        w("### route%d: %s" % (r["n"], r["title"]))
        w("")
        for i, loc in enumerate(r["locations"]):
            w("- location %d (`%s`): %s, %.5f, %.5f" % (i + 1, loc["type"], loc["label"], loc["lat"], loc["lon"]))
        w("- snapped start %.6f, %.6f; snapped end %.6f, %.6f" % (r["snapped"][0]["lat"], r["snapped"][0]["lon"], r["snapped"][-1]["lat"], r["snapped"][-1]["lon"]))
        w("- length %.3f km, time %.0f s; legs %d (%s km); shape points per leg %s" % (
            r["length_km"], r["time_s"], r["legs"], ", ".join("%.3f" % x for x in r["leg_lengths_km"]), ", ".join(str(x) for x in r["leg_shape_points"])))
        w("- maneuvers %d (per leg %s); types: %s" % (r["maneuvers"], ", ".join(str(x) for x in r["maneuvers_per_leg"]), types(r["maneuver_types"])))
        w("- edges %d; `road_class`: %s; `use`: %s" % (r["edges"], counts(r["road_class"]), counts(r["use"])))
        w("- `surface`: %s; unpaved edges %d, tunnel %d, bridge %d, roundabout %d, internal_intersection %d; `lane_count`: %s" % (
            counts(r["surface"]), r["unpaved_edges"], r["tunnel_edges"], r["bridge_edges"], r["roundabout_edges"],
            r["internal_intersection_edges"], counts(r["lane_count"])))
        w("- `speed_limit`: %s" % counts(r["speed_limit_values"]))
        w("- `mean_elevation` %d to %d m; `weighted_grade` %.1f to %.1f; steepest `max_upward_grade` %d, `max_downward_grade` %d" % (
            r["mean_elevation_range_m"][0], r["mean_elevation_range_m"][1], r["weighted_grade_range"][0], r["weighted_grade_range"][1],
            r["max_upward_grade_max"], r["max_downward_grade_min"]))
        if r.get("hazards") is not None:
            hz = ["%s (id %d)" % (", ".join("%s=%s" % (k, v) for k, v in h["tags"].items() if k not in ("mock", "note")), h["id"]) for h in r["hazards"]]
            w("- hazard nodes within 45 m (Overpass query 1): %s" % ("; ".join(hz) if hz else "none"))
        if r["legs"] > 1:
            j = r["joins"][0]
            w("- via point snapped to %.6f, %.6f; it appears %d time(s) at the end of leg 1 and %d time(s) at the start of leg 2" % (
                j["via"]["lat"], j["via"]["lon"], j["copies_at_end_of_leg"], j["copies_at_start_of_next_leg"]))
            w("- naive concatenation (%d points): HTTP %d, error_code %d; `attrs.json` uses %d points; walk_or_snap returns %d edges, same shape as `attrs.json`: %s, differing edge keys: %s" % (
                r["naive"]["shape_points"], r["naive"]["http_status"], r["naive"]["error_code"], r["attrs_shape_points"],
                r["walk_or_snap"]["edges"], "yes" if r["walk_or_snap"]["shape_equals_clean_shape"] else "no",
                ", ".join(r["walk_or_snap"]["differing_edge_keys"]) or "none"))
        w("")

    w("## What `/route` and `/trace_attributes` really return")
    w("")
    w("Checked on these fixtures, on the Valhalla %s source (`src/thor/route_matcher.cc`, `src/thor/triplegbuilder.cc`," % version)
    w("`src/tyr/trace_serializer.cc`) and on random routes (`devtools/build/study_trace.py`, numbers below).")
    w("")
    w("**(i) Is the returned `shape` identical to the shape that was sent?** In all five fixtures yes, point for point.")
    w("It is not guaranteed: Valhalla rebuilds the shape from the matched edges and re-snaps the first and last point.")
    if study:
        for label, c in study["single_leg"].items():
            w("In %d random single-leg routes with %s: identical %d, same point count but first or last point moved %d (at most %.2f m), point count changed %d." % (
                c["routes"], label, c.get("returned_shape_identical", 0), c.get("same_point_count_but_end_point_moved", 0),
                c.get("max_end_point_displacement_m", 0.0), c.get("point_count_changed", 0)))
        w("`edge_walk` accepted every one of those single-leg shapes.")
    w("Always index into the `shape` of the response, never into your own copy.")
    w("")
    w("**(ii) Are `begin_shape_index` / `end_shape_index` relative to the returned shape?** Yes. They index the `shape` in the")
    w("same response; edge k ends where edge k+1 begins, the first edge starts at 0 and the last ends at the last point")
    w("(true for all fixtures and all random routes).")
    w("")
    w("**(iii) `edge.length`** is in kilometres (response `units` is `kilometers`; send `units: miles` to change it), three")
    w("decimals, and it is trimmed for the partial first and last edge: stored edge length in whole metres times the used")
    w("fraction. Example route1: the last edge (way 206377994) is 3525 m long, the route uses 6.5 % of it, `length` is 0.227.")
    w("The first and last edge also carry `source_percent_along` / `target_percent_along` (not requested, they come with `edge.length`).")
    w("Sum of edge lengths vs route length: %s." % "; ".join("route%d %.3f vs %.3f" % (r["n"], r["sum_edge_length_km"], r["length_km"]) for r in routes))
    w("")
    tag_and = sum(r["speed_limit_vs_osm_maxspeed"]["maxspeed_tag_and_speed_limit"] for r in routes)
    notag = sum(r["speed_limit_vs_osm_maxspeed"]["no_tag_and_no_speed_limit"] for r in routes)
    odd = sum(r["speed_limit_vs_osm_maxspeed"]["maxspeed_tag_but_no_speed_limit"] + r["speed_limit_vs_osm_maxspeed"]["no_tag_but_speed_limit"] for r in routes)
    zero = sum(r["speed_limit_zero_edges"] for r in routes)
    w("**(iv) `speed_limit` without an OSM `maxspeed`:** the key is absent, never 0. Over all fixture edges: %d edges on ways with" % notag)
    w("no `maxspeed` tag have no `speed_limit` key, %d edges on ways with the tag have a numeric `speed_limit` (km/h), %d exceptions, %d edges with value 0." % (tag_and, odd, zero))
    w("`maxspeed=none` would give the string `\"unlimited\"`. A multi-value tag (`90;30;90;30;90;30` on way 61736208, route4) gives 90.")
    w("`edge.speed` is always present (Valhalla's routing speed, not the legal limit).")
    w("")
    w("**(v) Roundabouts in `/route` maneuvers.** Normal case: a type 26 maneuver (\"Enter the roundabout and take the 2nd exit\")")
    w("with `roundabout_exit_count`, covering only the part driven inside the roundabout (10 to 45 m here), directly followed by a")
    w("type 27 maneuver (\"Exit the roundabout onto ...\") whose `begin_shape_index` equals the 26's `end_shape_index` and which")
    w("carries the whole road after the exit up to the next maneuver. Exceptions that occur in these fixtures:")
    w("a 26 followed by another 26 with no 27 between them (route1, two linked mini roundabouts in Ordino), and a 27 with no 26")
    w("before it (route3, the roundabout is entered over a `ramp` edge, the maneuver before is type 17).")
    rb = (study or {}).get("roundabouts")
    if rb:
        w("In %d random routes with %d type 26 maneuvers: %d were followed by a 27 (always starting at the 26's `end_shape_index`), %d by another 26," % (
            rb["routes"], rb["type 26"], rb["type 26 followed by 27"], rb["type 26 followed by another 26"]))
        w("%d by something else (for example the destination inside the roundabout); %d had no `roundabout_exit_count` (\"Enter the roundabout.\");" % (
            rb["type 26 followed by something else"], rb["type 26 without roundabout_exit_count"]))
        w("%d of %d type 27 maneuvers had no 26 right before (for example a route that starts inside a roundabout). Exit counts seen: %s." % (
            rb["type 27 without a 26 right before"], rb["type 27"], ", ".join(k for k in rb["roundabout_exit_count values"] if k != "None")))
    w("All roundabout maneuvers of the fixtures:")
    w("")
    w("| route | leg | maneuver | type | exit count | begin | end | km | previous type | next type | instruction |")
    w("|---|---|---|---|---|---|---|---|---|---|---|")
    for r in routes:
        for m in r["roundabout_maneuvers"]:
            w("| route%d | %d | %d | %d | %s | %d | %d | %.3f | %s | %s | %s |" % (
                r["n"], m["leg"], m["index"], m["type"], "" if m["roundabout_exit_count"] is None else m["roundabout_exit_count"],
                m["begin_shape_index"], m["end_shape_index"], m["length_km"], m["prev_type"], m["next_type"], m["instruction"]))
    w("")
    w("In `trace_attributes` the edges inside a roundabout have `roundabout: true`; the count of such edges is in the route sections above.")
    w("")
    w("**(vi) Legs and shape indexes with a `break_through` in the middle** (routes 2 and 4):")
    w("")
    w("- `trip.legs` has one entry per pair of consecutive locations, each with its own `shape`, `summary` and `maneuvers`.")
    w("- Maneuver `begin_shape_index` / `end_shape_index` restart at 0 in every leg and index that leg's shape.")
    w("- Leg 1 ends with a destination maneuver (type 4, 5 or 6, zero length) and leg 2 starts with a start maneuver (type 1, 2 or 3),")
    w("  although the car does not stop. Filter them out for pace notes.")
    w("- The last point of leg 1 equals the first point of leg 2: it is the via location snapped onto the road, an extra point that")
    w("  is not part of the road geometry. When the via lies exactly on a road node the same coordinate can appear twice inside a leg")
    w("  (route4: leg 2 starts with the same point twice).")
    w("- `trip.locations` echoes the three locations with `original_index`; `trip.summary` covers the whole route.")
    w("- With `type: through` or `via` instead of `break_through` there is a single leg and no extra start or destination maneuvers,")
    w("  but the via point is still inserted into the shape, so `edge_walk` rejects that shape as well.")
    w("")
    w("## Building one shape from several legs")
    w("")
    w("Since Valhalla 3.6.0 (October 2025) `edge_walk` checks every shape point against the stored geometry of the edge it walks,")
    w("so one extra or missing point gives HTTP 400 with `error_code` 443 (\"Exact route match algorithm failed to find path\").")
    w("The public server's version is shown at `https://valhalla1.openstreetmap.de/status`.")
    w("")
    if study:
        w("Measured on %d random `A, break_through V, B` routes per group (`devtools/build/study_trace.py`):" % study["n_per_group"])
        w("")
        groups = list(study["multi_leg"].items())
        w("| way of building the shape, then `edge_walk` | " + " | ".join(g[0] for g in groups) + " |")
        w("|---|" + "---|" * len(groups))
        rows = [("`leg1 + leg2` (via twice)", "naive: leg1 + leg2 (via twice) | ok"),
                ("`leg1 + leg2[1:]` (via once)", "dedup: leg1 + leg2[1:] (via once) | ok"),
                ("all repeated consecutive points removed", "dedup all repeated points | ok"),
                ("`leg1[:-1] + leg2[1:]` (via removed)", "drop: leg1[:-1] + leg2[1:] (via removed) | ok"),
                ("one request per leg, shapes as returned", "per leg, shapes as returned | both ok"),
                ("one request per leg, repeated points removed", "per leg, repeated points removed | both ok"),
                ("`walk_or_snap` on `leg1 + leg2[1:]`: answers", "walk_or_snap on dedup | ok"),
                ("`walk_or_snap`: same way sequence as the exact walk", "walk_or_snap on dedup | same way_id sequence as drop")]
        for label, key in rows:
            w("| %s | " % label + " | ".join("%d of %d" % (g[1].get(key, 0), g[1]["routes"]) for g in groups) + " |")
        w("")
    w("Recommended order for the app:")
    w("")
    w("1. Join the legs without the via points: all points of leg 1 except the last, all points of each middle leg except the")
    w("   first and last, all points of the final leg except the first. Send that with `shape_match: edge_walk`.")
    w("2. On error 443 remove every repeated consecutive point from the plain concatenation and try `edge_walk` again")
    w("   (covers a via that sits exactly on an intersection).")
    w("3. If that fails too, send the same shape with `shape_match: walk_or_snap`. It always answered here, but about one answer")
    w("   in ten followed a slightly different sequence of ways than the exact walk, so treat it as a fallback only.")
    w("4. In every case use the `shape` of the response for all edge indexes.")
    w("")
    w("A single-leg route needs none of this: its leg shape can be sent as it is.")
    w("")
    w("## Other things worth knowing")
    w("")
    w("- `surface` values are Valhalla's classes (`paved_smooth`, `paved`, `paved_rough`, `compacted`, `dirt`, `gravel`, `path`, `impassable`),")
    w("  not OSM `surface` tags. Only `paved_smooth` and `dirt` occur in these routes; `unpaved` is true only on the dirt track of route3.")
    w("- `road_class` and `use` are separate: the track of route3 is `road_class: service_other`, `use: track`.")
    w("- `lane_count` is 1 on every edge of these fixtures (lanes per direction; very few ways in this extract have a `lanes` tag).")
    w("- `max_upward_grade` / `max_downward_grade` are whole percent; `weighted_grade` comes in steps of 1.667; `mean_elevation` is in metres.")
    w("  Without elevation data Valhalla would send 32768 for the two max grades and leave `mean_elevation` out.")
    w("- Valhalla limits for one trace on a default server: 16000 shape points and 200 km. The public server may differ.")
    w("- Maneuver type numbers used above: %s." % ", ".join("%d %s" % (k, v) for k, v in sorted(TYPE_NAMES.items()) if k in
                                                           {int(t) for r in routes for t in r["maneuver_types"]}))
    (FIXTURES / "README.md").write_text("\n".join(out) + "\n", encoding="utf-8")
    print("wrote", FIXTURES / "README.md", len(out), "lines")


if __name__ == "__main__":
    main()
