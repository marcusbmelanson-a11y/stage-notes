# Stage Notes fixtures

Real responses of the Valhalla routing engine (version 3.9.3, via pyvalhalla) for five routes in Andorra,
recorded through the local test bed (`devtools/server.py`). The map data is the 2013 Andorra extract from the
GraphHopper repository, so roads, names and tags are those of May 2013. Elevation is real (SRTM 90 m).

Regenerate with `python3 devtools/build/make_fixtures.py --hazards && python3 devtools/build/make_fixtures_readme.py`
(the server must be running). Numbers in this file come from `summary.json`, written by the same script.

## Files

| file | content |
|---|---|
| `routeN.request.json` | body the app POSTs to `/route` |
| `routeN.route.json` | full `/route` response, byte for byte |
| `routeN.attrs.request.json` | body for `/trace_attributes` (`shape_match: edge_walk`, the app's attribute filter) |
| `routeN.attrs.json` | full `/trace_attributes` response, byte for byte |
| `routeN.hazards.query.txt`, `routeN.hazards.json` | Overpass query (1) for the same shape and its response (synthetic `mock=yes` nodes included) |
| `routeN.attrs.naive.request.json`, `routeN.attrs.naive.error.json` | routes 2 and 4 only: the leg shapes joined as they come (via point kept once). Valhalla answers HTTP 400, error 443 |
| `routeN.attrs.walk_or_snap.request.json`, `routeN.attrs.walk_or_snap.json` | routes 2 and 4 only: the same naive shape with `shape_match: walk_or_snap` (map matching fallback) |
| `summary.json` | machine readable version of the tables below |

**Read this first for routes 2 and 4 (a `break_through` in the middle).** `edge_walk` rejects the plain concatenation
of the leg shapes, because the via point that ends one leg and starts the next is not a vertex of the road geometry.
`routeN.attrs.request.json` therefore uses `leg1.shape[:-1] + leg2.shape[1:]` (both copies of the via point removed).
Details and measured success rates are in the section "Building one shape from several legs".

## Routes

| # | route | length | legs | maneuvers | edges | maneuver `type` values | `surface` values |
|---|---|---|---|---|---|---|---|
| 1 | Ordino to the Arcalís ski area up the CG-3 | 14.357 km | 1 | 6 | 40 | 3, 6, 15, 26, 27 | paved_smooth |
| 2 | Ordino to Canillo over the Coll d'Ordino (CS-340 / CS-240) | 18.927 km | 2 | 9 | 32 | 2, 3, 5, 9, 15, 26, 27 | paved_smooth |
| 3 | Sant Julià de Lòria, Fontaneda road (CS-140), Canòlich (CS-111), dirt track towards the Coll de la Gallina | 12.082 km | 1 | 10 | 19 | 3, 4, 9, 10, 15, 16, 17, 27 | paved_smooth, dirt |
| 4 | Soldeu to Pas de la Casa over the Port d'Envalira pass road (not the tunnel) | 13.839 km | 2 | 10 | 44 | 1, 2, 4, 6, 11, 15, 16, 24, 26, 27 | paved_smooth |
| 5 | Urban: Santa Coloma to les Escaldes through Andorra la Vella (three roundabouts) | 3.708 km | 1 | 12 | 46 | 2, 5, 10, 15, 24, 26, 27 | paved_smooth |

### route1: Ordino to the Arcalís ski area up the CG-3

- location 1 (`break`): Ordino (place node), 42.55615, 1.53349
- location 2 (`break`): Vallnord: Sector Arcalis (ski area node), 42.62871, 1.50061
- snapped start 42.556104, 1.533047; snapped end 42.629729, 1.499768
- length 14.357 km, time 710 s; legs 1 (14.357 km); shape points per leg 527
- maneuvers 6 (per leg 6); types: 3 (StartLeft) x1, 6 (DestinationLeft) x1, 15 (Left) x1, 26 (RoundaboutEnter) x2, 27 (RoundaboutExit) x1
- edges 40; `road_class`: primary x35, secondary x3, residential x2; `use`: road x39, turn_channel x1
- `surface`: paved_smooth x40; unpaved edges 0, tunnel 1, bridge 5, roundabout 3, internal_intersection 0; `lane_count`: 1 x40
- `speed_limit`: ABSENT x40
- `mean_elevation` 1292 to 2084 m; `weighted_grade` -3.3 to 10.0; steepest `max_upward_grade` 24, `max_downward_grade` -11
- hazard nodes within 45 m (Overpass query 1): traffic_calming=bump (id 9000000000005); traffic_calming=dip (id 9000000000006); highway=speed_camera, maxspeed=60 (id 9000000000007); barrier=cattle_grid (id 9000000000008)

### route2: Ordino to Canillo over the Coll d'Ordino (CS-340 / CS-240)

- location 1 (`break`): Ordino (place node), 42.55615, 1.53349
- location 2 (`break_through`): Coll d'Ordino (mountain_pass node, 1970 m), 42.55560, 1.57187
- location 3 (`break`): Canillo (place node), 42.56671, 1.59803
- snapped start 42.556104, 1.533047; snapped end 42.566758, 1.598025
- length 18.927 km, time 1167 s; legs 2 (9.868, 9.059 km); shape points per leg 456, 407
- maneuvers 9 (per leg 5, 4); types: 2 (StartRight) x1, 3 (StartLeft) x1, 5 (DestinationRight) x2, 9 (SlightRight) x1, 15 (Left) x2, 26 (RoundaboutEnter) x1, 27 (RoundaboutExit) x1
- edges 32; `road_class`: secondary x27, residential x4, service_other x1; `use`: road x31, service_road x1
- `surface`: paved_smooth x32; unpaved edges 0, tunnel 0, bridge 2, roundabout 4, internal_intersection 0; `lane_count`: 1 x32
- `speed_limit`: ABSENT x32
- `mean_elevation` 1296 to 1984 m; `weighted_grade` -6.7 to 11.7; steepest `max_upward_grade` 48, `max_downward_grade` -36
- hazard nodes within 45 m (Overpass query 1): traffic_calming=choker (id 9000000000009)
- via point snapped to 42.555802, 1.571446; it appears 1 time(s) at the end of leg 1 and 1 time(s) at the start of leg 2
- naive concatenation (862 points): HTTP 400, error_code 443; `attrs.json` uses 861 points; walk_or_snap returns 32 edges, same shape as `attrs.json`: yes, differing edge keys: source_percent_along

### route3: Sant Julià de Lòria, Fontaneda road (CS-140), Canòlich (CS-111), dirt track towards the Coll de la Gallina

- location 1 (`break`): Sant Julià de Lòria (place node), 42.46666, 1.49206
- location 2 (`break`): upper end of the CS-111 track (way 32722515), 42.45774, 1.44804
- snapped start 42.466610, 1.492019; snapped end 42.457741, 1.448039
- length 12.082 km, time 2776 s; legs 1 (12.082 km); shape points per leg 484
- maneuvers 10 (per leg 10); types: 3 (StartLeft) x1, 4 (Destination) x1, 9 (SlightRight) x1, 10 (Right) x1, 15 (Left) x3, 16 (SlightLeft) x1, 17 (RampStraight) x1, 27 (RoundaboutExit) x1
- edges 19; `road_class`: secondary x11, primary x7, service_other x1; `use`: road x15, ramp x3, track x1
- `surface`: paved_smooth x18, dirt x1; unpaved edges 1, tunnel 0, bridge 1, roundabout 1, internal_intersection 0; `lane_count`: 1 x19
- `speed_limit`: ABSENT x12, 60 x4, 30 x2, 70 x1
- `mean_elevation` 902 to 1648 m; `weighted_grade` -6.7 to 11.7; steepest `max_upward_grade` 40, `max_downward_grade` -28
- hazard nodes within 45 m (Overpass query 1): traffic_calming=bump (id 9000000000010); ford=yes (id 9000000000011)

### route4: Soldeu to Pas de la Casa over the Port d'Envalira pass road (not the tunnel)

- location 1 (`break`): Soldeu (place node), 42.57694, 1.66717
- location 2 (`break_through`): Port d'Envalira (mountain_pass node, 2408 m), 42.54018, 1.71938
- location 3 (`break`): Pas de la Casa (town centre), 42.54250, 1.73330
- snapped start 42.577049, 1.667309; snapped end 42.542281, 1.733304
- length 13.839 km, time 759 s; legs 2 (9.268, 4.570 km); shape points per leg 260, 161
- maneuvers 10 (per leg 6, 4); types: 1 (Start) x1, 2 (StartRight) x1, 4 (Destination) x1, 6 (DestinationLeft) x1, 11 (SharpRight) x1, 15 (Left) x1, 16 (SlightLeft) x1, 24 (StayLeft) x1, 26 (RoundaboutEnter) x1, 27 (RoundaboutExit) x1
- edges 44; `road_class`: primary x41, residential x2, tertiary x1; `use`: road x44
- `surface`: paved_smooth x44; unpaved edges 0, tunnel 0, bridge 0, roundabout 4, internal_intersection 0; `lane_count`: 1 x44
- `speed_limit`: 90 x19, 30 x11, 50 x5, 60 x5, ABSENT x4
- `mean_elevation` 1836 to 2408 m; `weighted_grade` -8.3 to 11.7; steepest `max_upward_grade` 20, `max_downward_grade` -24
- hazard nodes within 45 m (Overpass query 1): railway=level_crossing (id 9000000000012)
- via point snapped to 42.540176, 1.719381; it appears 1 time(s) at the end of leg 1 and 2 time(s) at the start of leg 2
- naive concatenation (420 points): HTTP 400, error_code 443; `attrs.json` uses 419 points; walk_or_snap returns 44 edges, same shape as `attrs.json`: yes, differing edge keys: none

### route5: Urban: Santa Coloma to les Escaldes through Andorra la Vella (three roundabouts)

- location 1 (`break`): Santa Coloma (place node), 42.49837, 1.50596
- location 2 (`break`): les Escaldes (place node), 42.50900, 1.54041
- snapped start 42.498820, 1.505550; snapped end 42.509031, 1.540812
- length 3.708 km, time 231 s; legs 1 (3.708 km); shape points per leg 128
- maneuvers 12 (per leg 12); types: 2 (StartRight) x1, 5 (DestinationRight) x1, 10 (Right) x2, 15 (Left) x1, 24 (StayLeft) x1, 26 (RoundaboutEnter) x3, 27 (RoundaboutExit) x3
- edges 46; `road_class`: secondary x23, primary x23; `use`: road x46
- `surface`: paved_smooth x46; unpaved edges 0, tunnel 1, bridge 1, roundabout 8, internal_intersection 1; `lane_count`: 1 x46
- `speed_limit`: ABSENT x39, 50 x7
- `mean_elevation` 984 to 1060 m; `weighted_grade` -3.3 to 6.7; steepest `max_upward_grade` 12, `max_downward_grade` -9
- hazard nodes within 45 m (Overpass query 1): traffic_calming=bump (id 9000000000001); traffic_calming=bump (id 9000000000002); highway=speed_camera, maxspeed=50 (id 9000000000003); traffic_calming=chicane (id 9000000000004)

## What `/route` and `/trace_attributes` really return

Checked on these fixtures, on the Valhalla 3.9.3 source (`src/thor/route_matcher.cc`, `src/thor/triplegbuilder.cc`,
`src/tyr/trace_serializer.cc`) and on random routes (`devtools/build/study_trace.py`, numbers below).

**(i) Is the returned `shape` identical to the shape that was sent?** In all five fixtures yes, point for point.
It is not guaranteed: Valhalla rebuilds the shape from the matched edges and re-snaps the first and last point.
In 300 random single-leg routes with endpoints anywhere (within ~30 m of a road): identical 278, same point count but first or last point moved 20 (at most 0.11 m), point count changed 2.
In 300 random single-leg routes with endpoints exactly on OSM road nodes: identical 283, same point count but first or last point moved 5 (at most 4.02 m), point count changed 12.
`edge_walk` accepted every one of those single-leg shapes.
Always index into the `shape` of the response, never into your own copy.

**(ii) Are `begin_shape_index` / `end_shape_index` relative to the returned shape?** Yes. They index the `shape` in the
same response; edge k ends where edge k+1 begins, the first edge starts at 0 and the last ends at the last point
(true for all fixtures and all random routes).

**(iii) `edge.length`** is in kilometres (response `units` is `kilometers`; send `units: miles` to change it), three
decimals, and it is trimmed for the partial first and last edge: stored edge length in whole metres times the used
fraction. Example route1: the last edge (way 206377994) is 3525 m long, the route uses 6.5 % of it, `length` is 0.227.
The first and last edge also carry `source_percent_along` / `target_percent_along` (not requested, they come with `edge.length`).
Sum of edge lengths vs route length: route1 14.356 vs 14.357; route2 18.927 vs 18.927; route3 12.082 vs 12.082; route4 13.838 vs 13.839; route5 3.708 vs 3.708.

**(iv) `speed_limit` without an OSM `maxspeed`:** the key is absent, never 0. Over all fixture edges: 127 edges on ways with
no `maxspeed` tag have no `speed_limit` key, 54 edges on ways with the tag have a numeric `speed_limit` (km/h), 0 exceptions, 0 edges with value 0.
`maxspeed=none` would give the string `"unlimited"`. A multi-value tag (`90;30;90;30;90;30` on way 61736208, route4) gives 90.
`edge.speed` is always present (Valhalla's routing speed, not the legal limit).

**(v) Roundabouts in `/route` maneuvers.** Normal case: a type 26 maneuver ("Enter the roundabout and take the 2nd exit")
with `roundabout_exit_count`, covering only the part driven inside the roundabout (10 to 45 m here), directly followed by a
type 27 maneuver ("Exit the roundabout onto ...") whose `begin_shape_index` equals the 26's `end_shape_index` and which
carries the whole road after the exit up to the next maneuver. Exceptions that occur in these fixtures:
a 26 followed by another 26 with no 27 between them (route1, two linked mini roundabouts in Ordino), and a 27 with no 26
before it (route3, the roundabout is entered over a `ramp` edge, the maneuver before is type 17).
In 300 random routes with 1944 type 26 maneuvers: 1908 were followed by a 27 (always starting at the 26's `end_shape_index`), 25 by another 26,
11 by something else (for example the destination inside the roundabout); 6 had no `roundabout_exit_count` ("Enter the roundabout.");
23 of 1931 type 27 maneuvers had no 26 right before (for example a route that starts inside a roundabout). Exit counts seen: 1, 2, 3, 4, 5.
All roundabout maneuvers of the fixtures:

| route | leg | maneuver | type | exit count | begin | end | km | previous type | next type | instruction |
|---|---|---|---|---|---|---|---|---|---|---|
| route1 | 1 | 1 | 26 | 1 | 6 | 9 | 0.010 | 3 | 26 | Enter the roundabout and take the 1st exit. |
| route1 | 1 | 2 | 26 | 1 | 9 | 13 | 0.021 | 26 | 27 | Enter the roundabout and take the 1st exit onto Travessia d'Ordino/CG-3. |
| route1 | 1 | 3 | 27 |  | 13 | 503 | 13.872 | 26 | 15 | Exit the roundabout onto Travessia d'Ordino/CG-3. Continue on CG-3. |
| route2 | 1 | 1 | 26 | 2 | 6 | 16 | 0.036 | 3 | 27 | Enter the roundabout and take the 2nd exit onto Carretera Coll d'Ordino/CS-340. |
| route2 | 1 | 2 | 27 |  | 16 | 31 | 0.217 | 26 | 15 | Exit the roundabout onto Carretera Coll d'Ordino/CS-340. |
| route3 | 1 | 5 | 27 |  | 23 | 24 | 0.070 | 17 | 9 | Exit the roundabout. |
| route4 | 1 | 3 | 26 | 2 | 68 | 75 | 0.042 | 24 | 27 | Enter the roundabout and take the 2nd exit onto Port d'Envalira/CG-2. |
| route4 | 1 | 4 | 27 |  | 75 | 259 | 5.436 | 26 | 4 | Exit the roundabout onto Port d'Envalira/CG-2. |
| route5 | 1 | 3 | 26 | 2 | 34 | 43 | 0.037 | 15 | 27 | Enter the roundabout and take the 2nd exit. |
| route5 | 1 | 4 | 27 |  | 43 | 52 | 0.282 | 26 | 26 | Exit the roundabout. |
| route5 | 1 | 5 | 26 | 2 | 52 | 60 | 0.030 | 27 | 27 | Enter the roundabout and take the 2nd exit onto Avinguda Prat de la Creu/CG3a. |
| route5 | 1 | 6 | 27 |  | 60 | 82 | 0.926 | 26 | 24 | Exit the roundabout onto Avinguda Prat de la Creu/CG3a. |
| route5 | 1 | 8 | 26 | 1 | 103 | 111 | 0.017 | 24 | 27 | Enter the roundabout and take the 1st exit onto Carrer Josep Viladomat. |
| route5 | 1 | 9 | 27 |  | 111 | 121 | 0.405 | 26 | 10 | Exit the roundabout onto Carrer Josep Viladomat. |

In `trace_attributes` the edges inside a roundabout have `roundabout: true`; the count of such edges is in the route sections above.

**(vi) Legs and shape indexes with a `break_through` in the middle** (routes 2 and 4):

- `trip.legs` has one entry per pair of consecutive locations, each with its own `shape`, `summary` and `maneuvers`.
- Maneuver `begin_shape_index` / `end_shape_index` restart at 0 in every leg and index that leg's shape.
- Leg 1 ends with a destination maneuver (type 4, 5 or 6, zero length) and leg 2 starts with a start maneuver (type 1, 2 or 3),
  although the car does not stop. Filter them out for pace notes.
- The last point of leg 1 equals the first point of leg 2: it is the via location snapped onto the road, an extra point that
  is not part of the road geometry. When the via lies exactly on a road node the same coordinate can appear twice inside a leg
  (route4: leg 2 starts with the same point twice).
- `trip.locations` echoes the three locations with `original_index`; `trip.summary` covers the whole route.
- With `type: through` or `via` instead of `break_through` there is a single leg and no extra start or destination maneuvers,
  but the via point is still inserted into the shape, so `edge_walk` rejects that shape as well.

## Building one shape from several legs

Since Valhalla 3.6.0 (October 2025) `edge_walk` checks every shape point against the stored geometry of the edge it walks,
so one extra or missing point gives HTTP 400 with `error_code` 443 ("Exact route match algorithm failed to find path").
The public server's version is shown at `https://valhalla1.openstreetmap.de/status`.

Measured on 300 random `A, break_through V, B` routes per group (`devtools/build/study_trace.py`):

| way of building the shape, then `edge_walk` | via anywhere (within ~30 m of a road) | via exactly on an OSM road node |
|---|---|---|
| `leg1 + leg2` (via twice) | 0 of 300 | 1 of 300 |
| `leg1 + leg2[1:]` (via once) | 0 of 300 | 2 of 300 |
| all repeated consecutive points removed | 42 of 300 | 273 of 300 |
| `leg1[:-1] + leg2[1:]` (via removed) | 300 of 300 | 297 of 300 |
| one request per leg, shapes as returned | 288 of 300 | 250 of 300 |
| one request per leg, repeated points removed | 299 of 300 | 295 of 300 |
| `walk_or_snap` on `leg1 + leg2[1:]`: answers | 300 of 300 | 300 of 300 |
| `walk_or_snap`: same way sequence as the exact walk | 267 of 300 | 272 of 300 |

Recommended order for the app:

1. Join the legs without the via points: all points of leg 1 except the last, all points of each middle leg except the
   first and last, all points of the final leg except the first. Send that with `shape_match: edge_walk`.
2. On error 443 remove every repeated consecutive point from the plain concatenation and try `edge_walk` again
   (covers a via that sits exactly on an intersection).
3. If that fails too, send the same shape with `shape_match: walk_or_snap`. It always answered here, but about one answer
   in ten followed a slightly different sequence of ways than the exact walk, so treat it as a fallback only.
4. In every case use the `shape` of the response for all edge indexes.

A single-leg route needs none of this: its leg shape can be sent as it is.

## Other things worth knowing

- `surface` values are Valhalla's classes (`paved_smooth`, `paved`, `paved_rough`, `compacted`, `dirt`, `gravel`, `path`, `impassable`),
  not OSM `surface` tags. Only `paved_smooth` and `dirt` occur in these routes; `unpaved` is true only on the dirt track of route3.
- `road_class` and `use` are separate: the track of route3 is `road_class: service_other`, `use: track`.
- `lane_count` is 1 on every edge of these fixtures (lanes per direction; very few ways in this extract have a `lanes` tag).
- `max_upward_grade` / `max_downward_grade` are whole percent; `weighted_grade` comes in steps of 1.667; `mean_elevation` is in metres.
  Without elevation data Valhalla would send 32768 for the two max grades and leave `mean_elevation` out.
- Valhalla limits for one trace on a default server: 16000 shape points and 200 km. The public server may differ.
- Maneuver type numbers used above: 1 Start, 2 StartRight, 3 StartLeft, 4 Destination, 5 DestinationRight, 6 DestinationLeft, 9 SlightRight, 10 Right, 11 SharpRight, 15 Left, 16 SlightLeft, 17 RampStraight, 24 StayLeft, 26 RoundaboutEnter, 27 RoundaboutExit.
