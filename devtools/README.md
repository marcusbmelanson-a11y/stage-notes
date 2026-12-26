# Stage Notes offline test bed

One local server that stands in for every public service the app calls, backed by real OpenStreetMap data
for Andorra (mountain roads, hairpins), plus a headless-Chrome harness that redirects the production hosts to it.

| production | here |
|---|---|
| `https://valhalla1.openstreetmap.de/<p>` | `http://127.0.0.1:8787/valhalla/<p>` (real Valhalla 3.9.3 through pyvalhalla) |
| `https://overpass-api.de/api/interpreter`, `https://overpass.private.coffee/api/interpreter`, `https://maps.mail.ru/osm/tools/overpass/api/interpreter` | `http://127.0.0.1:8787/overpass/api/interpreter` (Overpass QL subset over the PBF) |
| `https://photon.komoot.io/api/` | `http://127.0.0.1:8787/photon/api/` (geocoder over the PBF) |
| `https://api.open-meteo.com/v1/forecast` | `http://127.0.0.1:8787/meteo/v1/forecast` (canned weather) |
| `https://tiles.openfreemap.org/planet` and `/fonts/...` | `http://127.0.0.1:8787/tiles/planet` and `/tiles/fonts/...` (tilemaker tiles, Noto Sans glyphs) |

## Start, stop, check

```bash
devtools/start.sh                 # idempotent; starts server.py with nohup if /health is silent, waits, prints the URLs
devtools/stop.sh                  # stops the server that start.sh launched (devtools/server.pid)
python3 devtools/test_mock.py     # 144 checks of every endpoint, including Overpass against brute force
python3 devtools/smoke.py         # headless Chrome: MapLibre map from the production URLs, all redirects, GPS, speech
```

The server needs about one second to boot and logs one line per request to `devtools/server.log`
(rotated to `server.log.1` at 20 MB on start). Valhalla's own log is `devtools/valhalla.log`, stdout/stderr go to `devtools/server.out`.
Environment: `STAGENOTES_HOST`, `STAGENOTES_PORT`, `STAGENOTES_PYTHON` for `start.sh`; `STAGENOTES_MOCK` (base URL, default
`http://127.0.0.1:8787`) for the Python scripts and the harness; `STAGENOTES_STATIC_CACHE_CONTROL` for the server;
`STAGENOTES_CHROME`, `STAGENOTES_CHROME_ARGS` for the harness.
Python packages used: `pyvalhalla`, `osmium`, `numpy`, `playwright` (all installed for the system Python 3.13).

Two ways to point the app at the test bed: give the app the mock URLs directly (they mirror the production paths, see the table
above), or leave the production URLs in place and load the app through `e2e_base.py`, which redirects them.

## Layout

```
devtools/
  server.py            the mock server            start.sh, stop.sh
  test_mock.py         endpoint self-test         smoke.py + smoke/   browser smoke test, page, screenshot
  e2e_base.py          Playwright helper          extra_nodes.json    synthetic hazard nodes (hot reloaded)
  build/               scripts that built data/ and ../fixtures (rebuild_all.sh runs them in order)
  tilemaker/           tilemaker v3.0.0 binary, config and Lua profile (with a small patch)
  data/andorra.osm.pbf           OSM extract (GraphHopper repository, data of 2013-05-28)
  data/valhalla/                 routing tiles + valhalla.json
  data/elevation/N42/N42E001.hgt elevation tile used for the Valhalla build
  data/tiles/andorra.mbtiles     vector tiles z0-14; layers.txt / layers.json list every layer and attribute
  data/fonts/<fontstack>/        glyph ranges for Noto Sans Regular, Bold, Italic
../fixtures/           recorded Valhalla and Overpass responses for five routes (see its README)
```

## Endpoints

Every response has `Access-Control-Allow-Origin: *`. `OPTIONS` on any path answers 204 with
`Access-Control-Allow-Methods: GET, POST, HEAD, OPTIONS` and `Access-Control-Allow-Headers: Content-Type`.

### Valhalla: `/valhalla/<action>`

`route`, `trace_attributes`, `status`, and also `locate`, `height`, `trace_route`, `isochrone`, `sources_to_targets`,
`optimized_route`, `expansion`, `centroid`. Requests are accepted like the public server does: `GET ?json=<url-encoded JSON>`
or `POST` with the JSON as body (any content type); other query parameters are merged into the JSON document.
The Actor's JSON is returned verbatim with HTTP 200. Errors use Valhalla's own shape and status:

```json
{"error_code":171,"error":"No suitable edges near location","status_code":400,"status":"Bad Request"}
```

Unknown action: 404 with error 106. Other methods than GET/POST: 405 with error 101.

Build facts: pyvalhalla 3.9.3 (bundled Valhalla 3.9.3), default config from `valhalla_build_config`, `costing: auto` and all other
costings available. Elevation is built in from CGIAR-CSI SRTM v4.1 (90 m, resampled to the 1 arc-second grid Valhalla wants),
so `weighted_grade`, `max_upward_grade`, `max_downward_grade` and `mean_elevation` are real. No admin database (the country
boundary relations in this small extract are incomplete) and no timezone database: Valhalla assumes driving on the right, which is
correct for Andorra, and there is no time-dependent routing.

Both request bodies of the app work on this data. One thing differs from what the app expects:
**`trace_attributes` with `edge_walk` rejects the concatenated shape of a route that has a `break_through` in the middle**
(HTTP 400, error 443). `fixtures/README.md` explains why, shows measured success rates and gives the recipe
(join the legs without the via points, and always index into the `shape` of the response).

### Overpass: `/overpass/api/interpreter`

Query as `GET ?data=<query>`, as `POST` body `data=<url-encoded query>` (form encoded) or as raw query text. Answer:

```json
{"version":0.6,"generator":"stage-notes-mock","osm3s":{"timestamp_osm_base":"2013-05-28T18:59:04Z","copyright":"..."},
 "elements":[{"type":"node","id":1,"lat":42.5,"lon":1.5,"tags":{"highway":"speed_camera"}},
             {"type":"way","id":6179675,"bounds":{"minlat":42.5060388,"minlon":1.5318342,"maxlat":42.5064841,"maxlon":1.5339364},
              "nodes":[52688728,52688859],"geometry":[{"lat":42.5060388,"lon":1.5318342},{"lat":42.5061665,"lon":1.5324233}],
              "tags":{"highway":"primary","ref":"CG-1"}}]}
```

Nodes come first, then ways, each sorted by id. `tags` is left out for untagged elements, as the real API does.
`bounds` and `geometry` appear on ways only with `geom`.

Supported subset (whitespace, newlines and `//` or `/* */` comments are free):

| part | supported |
|---|---|
| settings | `[out:json]` (required), `[timeout:N]`, `[maxsize:N]` (both ignored), `[bbox:S,W,N,E]` |
| statements | `node...;` and `way...;` with any mix, in any order, of the filters below |
| spatial filters | `(around:R,lat,lon)`, `(around:R,lat1,lon1,lat2,lon2,...)` (distance to the polyline's segments, metres), `(S,W,N,E)`, `(id)`, `(id:1,2,3)` |
| tag filters | `[k]`, `[!k]`, `[k=v]`, `[k!=v]`, `[k~"regex"]`, `[k!~"regex"]`, `[~"keyregex"~"valueregex"]`, optional `,i`; keys and values bare, `"double"` or `'single'` quoted |
| sets | `->.name`, `node.name[...]`, `way.a.b`, `.name;` inside a union, default set `_` |
| unions | `( statement; statement; ... );` also nested, with `->.name` |
| output | `out;`, `out body;`, `out body geom;`, `out geom;`, also `ids`, `skel`, `tags`, `bb`, `center`, `qt`, `asc`, a number as limit, `.name out ...;` |

Semantics follow the real API where it matters: `node(around:...)` returns every node in range, tagged or not;
`way(around:...)` and `way(S,W,N,E)` test the segments of the way, not only its vertices; regular expressions are searched
(use `^...$` to anchor); distances use Overpass's sphere of 10 000 km per quarter meridian.
Anything else (`rel`, `nwr`, `area`, recursion `>` `<`, `(poly:...)`, `(around.set:R)`, `out meta`, `out count`, `[out:xml]`, `[date:...]`,
Overpass Turbo macros) answers HTTP 400 with a plain text line that names the unsupported part, for example
`Error: line 1: unsupported: 'rel' statements (only node and way are implemented) (near '(1);out;')`.
A typical query runs in 5 to 20 ms. The real API's rate limits (HTTP 429 and 504) are not simulated; use `Harness.fail_next`.

### Real and synthetic hazard nodes

Hazard-type nodes that really exist in the Andorra extract: `highway=speed_camera` 7, `traffic_calming` 0 (no value at all),
`railway=level_crossing` 0, `barrier=cattle_grid` 0, `ford` 0. `GET /mock/info` reports these counts.

Because of that the server also loads `devtools/extra_nodes.json`, a JSON list of `{"id","lat","lon","tags"}` that is treated as if
it were in the OSM data. The file is re-read whenever it changes (no restart). The twelve nodes created by
`build/make_extra_nodes.py` sit exactly on the fixture routes (cameras 12 m to the side), have ids above 9e12 and carry `mock=yes`:

| id | tags (plus `mock=yes`) | route | km along | lat, lon | offset from route line |
|---|---|---|---|---|---|
| 9000000000001 | `traffic_calming=bump` | route5 | 0.600 | 42.5017165, 1.5116996 | 0.0 m |
| 9000000000002 | `traffic_calming=bump` | route5 | 0.645 | 42.5020000, 1.5120913 | 0.0 m |
| 9000000000003 | `highway=speed_camera, maxspeed=50` | route5 | 1.500 | 42.5055004, 1.5201026 | 12.0 m |
| 9000000000004 | `traffic_calming=chicane` | route5 | 2.600 | 42.5094855, 1.5318741 | 0.0 m |
| 9000000000005 | `traffic_calming=bump` | route1 | 0.500 | 42.5591468, 1.5320279 | 0.0 m |
| 9000000000006 | `traffic_calming=dip` | route1 | 5.200 | 42.5944910, 1.5268553 | 0.0 m |
| 9000000000007 | `highway=speed_camera, maxspeed=60` | route1 | 8.000 | 42.6160452, 1.5382710 | 12.0 m |
| 9000000000008 | `barrier=cattle_grid` | route1 | 12.400 | 42.6320616, 1.5112306 | 0.0 m |
| 9000000000009 | `traffic_calming=choker` | route2 | 3.100 | 42.5557522, 1.5461004 | 0.0 m |
| 9000000000010 | `traffic_calming=bump` | route3 | 7.600 | 42.4496890, 1.4712774 | 0.0 m |
| 9000000000011 | `ford=yes` | route3 | 10.800 | 42.4551281, 1.4510982 | 0.0 m |
| 9000000000012 | `railway=level_crossing` | route4 | 2.500 | 42.5601690, 1.6849348 | 0.0 m |

The two bumps on route5 are 45 m apart. The ford is on the dirt track part of route3. Synthetic nodes exist only in the Overpass
mock; Valhalla and the map tiles do not know them.

### Photon: `/photon/api/` (also `/photon/api`) and `/photon/reverse`

Parameters `q`, `limit` (default 15, at most 50), `lat`, `lon` (bias: nearer results first among equal matches), `lang` (ignored).
Matching ignores case and accents ("sant julia" finds "Sant Julià de Lòria") and looks for the query as a substring of the name
or road ref; several words may also be spread over name, city and country ("soldeu andorra"). Order: places (towns, villages,
hamlets...), then named roads (one entry per name and town, with `extent`), then named points of interest.

```json
{"type":"FeatureCollection","features":[{"type":"Feature","geometry":{"type":"Point","coordinates":[1.667167,42.5769444]},
 "properties":{"osm_id":64954538,"osm_type":"N","osm_key":"place","osm_value":"village","name":"Soldeu","type":"city","city":"Canillo","country":"Andorra","countrycode":"AD"}}]}
```

`city` and `state` are approximations (nearest town or village, nearest parish seat) and are left out when they would repeat the
name. Missing `q` answers 400 `{"message": ...}`. The 2013 data has no place node for Pas de la Casa.

### Open-Meteo: `/meteo/v1/forecast`

Needs `latitude` and `longitude`; returns exactly the variables listed in `current=` plus `time` and `interval`, with `current_units`.
Canned values: `temperature_2m` -3.4, `apparent_temperature` -8.1, `precipitation` 0.0, `weather_code` 71, `wind_speed_10m` 13.2,
`wind_gusts_10m` 27.0, `is_day` 1, and also `relative_humidity_2m`, `dew_point_2m`, `rain`, `showers`, `snowfall`, `snow_depth`,
`cloud_cover`, `pressure_msl`, `surface_pressure`, `wind_direction_10m`, `visibility`. The time is fixed at 2026-12-26T09:00 GMT;
like the real API the answer is in GMT unless `timezone=auto` (or `Europe/Andorra`) is sent, which gives `"timezone":"Europe/Andorra"`
and `"time":"2026-12-26T10:00"` (other time zone names answer 400). `temperature_unit`, `wind_speed_unit`, `precipitation_unit` and
`timeformat=unixtime` are honoured.
Unknown variables, `hourly=` and `daily=` answer 400 `{"error":true,"reason":...}`.
Other weather: `GET /mock/weather?scenario=NAME` switches the default (`snow`, `clear`, `rain`, `fog`, `ice`, `storm`, `night`),
or add `&mock_scenario=NAME` to one request.

### Vector tiles and glyphs: `/tiles/...`

- `/tiles/planet` is the TileJSON (`tilejson` 3.0.0, `minzoom` 0, `maxzoom` 14, `bounds` 1.422104, 42.43509, 1.780386, 42.65717,
  `vector_layers`). Its `tiles` entry is `http://127.0.0.1:8787/tiles/planet/{z}/{x}/{y}.pbf`. When the request carries
  `X-Forwarded-Host` (and optionally `X-Forwarded-Proto`), as the harness sends, or `?public=1`, it becomes
  `https://tiles.openfreemap.org/planet/{z}/{x}/{y}.pbf` so that tile requests are redirected too.
- `/tiles/planet/{z}/{x}/{y}.pbf` (XYZ addressing, the TMS flip of MBTiles is handled) returns `application/x-protobuf` with
  `Content-Encoding: gzip`; a missing tile is 204. A path with a version segment (`/tiles/planet/<anything>/{z}/{x}/{y}.pbf`)
  works as well, because the real OpenFreeMap TileJSON points at such a path.
- `/tiles/fonts/{fontstack}/{range}.pbf` for `Noto Sans Regular`, `Noto Sans Bold`, `Noto Sans Italic` (all 256 ranges each, from the
  openmaptiles/fonts v2.0 release). A comma separated stack is answered with the first font that exists; unknown fonts give 404.

Tiles were built with tilemaker v3.0.0 (prebuilt `tilemaker-ubuntu-22.04.zip`; no asset of that kind was found on the v3.1.0 and
v3.2.0 releases, the newest source release is 3.2.0) from its own
`config-openmaptiles.json` and `process-openmaptiles.lua`. Changes, all in `devtools/tilemaker/`:
the four layers that need shapefiles from other hosts were removed (`ocean`, `urban_areas`, `ice_shelf`, `glacier`; Andorra is landlocked),
and `process-openmaptiles.stage-notes.patch` makes the profile closer to what OpenFreeMap serves: names are also written as `name`,
`name_en`, `name_de`, `name_int` (upstream writes only `name:latin`), `ramp=1` is written for link roads (upstream reads an undefined
variable) and `oneway=-1` is written.

| source-layer | zooms | geometry | attributes (values) |
|---|---|---|---|
| `transportation` | z7-14 | LineString | class (primary, secondary, tertiary, minor, service, track, path, miniature, primary_construction); surface (paved, unpaved; from z12); brunnel (bridge, tunnel); oneway (1, -1); ramp (1); access (yes, private, no, permissive, designated); toll (true, false); layer (-1 to 3); expressway; bicycle; foot; horse; mtb_scale |
| `transportation_name` | z12-14 | LineString | class; subclass (residential, unclassified, living_street, footway, ...); name, name:latin, name_en, name_de, name_int; ref (39 values such as CG-2, CS-340); ref_length; network (road) |
| `place` | z3-14 | Point | class (country, town, village, hamlet, locality, neighbourhood); name, name:latin, name_en, name_de, name_int; rank (3, 7, 10); capital (2) |
| `water` | z10-14 | Polygon | class (lake, river) |
| `water_name` | z14 | Point, LineString | class; name keys |
| `waterway` | z8-14 | LineString | class (river, stream, canal, ditch, drain); brunnel (tunnel); intermittent (0); name keys |
| `landcover` | z6-14 | Polygon | class (wood, grass, wetland, farmland); subclass (forest, wood, grassland, meadow, park, farm, farmland) |
| `landuse` | z8-14 | Polygon | class (residential, industrial, commercial, hospital, cemetery, pitch, theme_park) |
| `building` | z13-14 | Polygon | render_height (3.66), render_min_height (0) |
| `park` | z11-14 | Polygon | class (national_park, nature_reserve); name keys |
| `boundary` | z0-14 | LineString | admin_level (2, 7, 8); disputed (0) |
| `poi` | z12-14 | Point | class (32 values); subclass (66 values); rank; name keys; indoor; layer |
| `mountain_peak` | z11-14 | Point | class (peak); ele; ele_ft; rank; name keys |
| `aeroway`, `aerodrome_label`, `housenumber` | z10-14 | | class; iata, icao; housenumber |

Not present, although OpenFreeMap has them: ocean polygons in `water`; `subclass`, `network` and `service` on `transportation`;
`name:nonlatin`. Roads start at z7 (primary) here. `python3 devtools/build/inspect_tiles.py` prints the full list.

### Static files and helpers

| path | serves |
|---|---|
| `/app/...` | `../dist/` (`/app/` gives `index.html`; a missing file is a 404 with an empty body, the reason is in the `X-Stage-Notes` header) |
| `/devtools-smoke/...` | `devtools/smoke/` |
| `/vendor/...` | `../vendor/` (read only, for the smoke page) |
| `/fixtures/...` | `../fixtures/` |
| `/health` | `{"ok":true}` |
| `/mock/info` | versions, data statistics, hazard counts, extra nodes, fonts, mounts |
| `/mock/weather?scenario=NAME` | read or switch the weather scenario |

Static answers carry `Cache-Control: no-store` and the right MIME type (html, js, mjs, css, json, webmanifest, png, jpg, svg, mp3,
wav, woff2, pbf, wasm, ...), support `HEAD` and single `Range` requests, and never leave their directory.

Side effect of `no-store` worth knowing: when a page calls `fetch()` on such a file and never reads the body, Chrome keeps the
request open, so Playwright's `wait_for_load_state("networkidle")` never returns (measured here; `no-cache` or an empty body do not
have this effect). That is why static 404s have no body. If the app probes static files without reading them, wait for an app
condition instead of `networkidle`, or start the server with `STAGENOTES_STATIC_CACHE_CONTROL=no-cache`.

## Browser harness: `e2e_base.py`

```python
import sys; sys.path.insert(0, "/home/claude/stagenotes/devtools")
from e2e_base import launch, shot, fixture_route_points

with launch(geolocation=(42.55610, 1.53305)) as h:        # start of fixture route1 (Ordino)
    page = h.page                                         # 393x852, DPR 3, touch, iPhone UA, GPS allowed
    page.goto(h.app_url)                                  # http://127.0.0.1:8787/app/index.html
    page.wait_for_load_state("networkidle")
    h.drive_along(fixture_route_points(1), speed_kmh=60, max_steps=30)   # GPS fixes with heading and speed
    print("spoken:", h.spoken_texts())                    # texts passed to speechSynthesis.speak()
    print("routing calls:", [(r["method"], r["mock"], r["status"]) for r in h.calls("/valhalla/")])
    print("blocked hosts:", {b["url"].split("/")[2] for b in h.blocked})
    print("errors:", h.errors())                          # console errors and uncaught exceptions
    h.fail_next("overpass-api.de", status=504)            # next call to that mirror fails: test the fallback
    h.set_weather("rain")                                 # canned Open-Meteo scenario (server wide; reset on close)
    shot(page, "/home/claude/stagenotes/devtools/smoke/app.png")
```

`launch(...)` starts the installed Chrome (`/usr/bin/google-chrome`, headless, no browser download) and returns a `Harness`:

- `h.page`, `h.context`, `h.browser`; `h.app_url`; options: `geolocation`, `accuracy`, `viewport`, `device_scale_factor`,
  `service_workers` ("block" by default, see limitations), `speech`, `speech_ms_per_char`, `locale`, `timezone_id`, `extra_args`,
  `redirect`, `block_external`.
- Redirects (`route.fetch` + `route.fulfill`): the five production services above, including all three Overpass mirrors.
  Every redirected call is recorded in `h.requests` (`method`, `url`, `mock`, `status`, `ms`, `post`); `h.calls(prefix)` filters them.
  Requests to any other external host are aborted and listed in `h.blocked`.
- `h.set_position(lat, lon, accuracy=5, heading=None, speed=None)` and `h.drive_along(points, speed_kmh, step_s, time_factor, ...)`.
- `capture_console(page)` returns the list that `h.console` uses; `h.errors()` filters errors and page errors.
- `stub_speech(page_or_context, ms_per_char=0, min_ms=20)` replaces `window.speechSynthesis` before any page script runs.
  `window.__spoken` holds `{text, t, ms, lang, rate, pitch, volume, voice, started, ended, duration, canceled}` per utterance,
  `window.__speechLog` every speak/cancel/pause/resume call; `onstart` fires on the next tick, `onend` 20 ms later
  (set `ms_per_char=60` for roughly real durations). `launch()` installs it by default.
- `shot(page, path, css_scale=False)` saves a PNG (1179x2556 device pixels, or 393x852 with `css_scale=True`).
- `webgl_info(page)`, `decode_polyline6(s)`, `fixture_route_points(n)`, `h.fail_next(...)`, `h.set_latency(...)`, `h.set_weather(...)`.

WebGL: headless Chrome 159 gives MapLibre a WebGL2 context here, rendered in software
(`ANGLE (Mesa, Vulkan 1.4.354 (llvmpipe ...))`). The one flag that matters is `--enable-unsafe-swiftshader` (headless Chrome needs it
for software WebGL); Playwright 1.63 and this sandbox's Chrome launcher add it on their own, and the harness passes it explicitly
together with `--ignore-gpu-blocklist`. `--use-angle=swiftshader` was tested too: WebGL also works with it, but the sandbox launcher
strips that flag (it would move all drawing to SwiftShader), so the harness does not pass it. On another machine add it with
`STAGENOTES_CHROME_ARGS="--use-angle=swiftshader"` if `webgl_info` reports no context. The smoke map is idle after about one second.

`smoke.py` uses the helper on `smoke/index.html` (background + `transportation` lines + `place` labels in Noto Sans Regular, source
`https://tiles.openfreemap.org/planet`, centre 42.5063, 1.5218, zoom 13), waits for `idle`, saves `smoke/smoke.png` and asserts that
roads and labels rendered, then checks every redirect, GPS and the speech stub from inside the page.

## Rebuilding the data

`devtools/build/rebuild_all.sh` fetches what is missing from GitHub, rebuilds the Valhalla and vector tiles, restarts the server and
regenerates the fixtures. Single steps: `make_elevation.py`, `build_valhalla.sh`, `build_tiles.sh`, `get_fonts.sh`,
`make_fixtures.py [--hazards]`, `make_extra_nodes.py`, `make_fixtures_readme.py`, `study_trace.py` (random-route study behind the
numbers in `fixtures/README.md`), `inspect_tiles.py`.

Sources: PBF `graphhopper/graphhopper` `core/files/andorra.osm.pbf`; elevation `srtm_37_04.tif` (CGIAR-CSI SRTM v4.1) from
`acasadoalonso/SGP-2D-Live-Tracking` on GitHub; tilemaker v3.0.0 release asset `tilemaker-ubuntu-22.04.zip`; glyphs
`openmaptiles/fonts` release v2.0 `noto-sans.zip`.

## Known limitations

- The OSM data is from May 2013: 69 644 nodes, 2 725 ways. Roads opened or renamed later are missing, few ways have `surface`,
  `maxspeed` or `lanes`, and there is no place node for Pas de la Casa. Tunnels, the old Envalira pass road and the main valleys are there.
- Only Andorra is covered (bounds above). Locations outside give Valhalla error 171, empty Overpass results and 204 tiles.
- Valhalla here is 3.9.3 with default settings; the public server may run another version, other limits and has admin data.
  Elevation is 90 m SRTM, production uses finer data, so grades are smoother here. The SRTM file is CGIAR-CSI v4.1:
  free for non-commercial use, cite it, do not redistribute it.
- Overpass: subset only (table above), no relations, no rate limiting, no `out meta`.
- Photon: substring search instead of Photon's ranking, approximate `city`/`state`, `lang` ignored. The real service rejects
  languages it does not support; that is not simulated.
- Open-Meteo: `current` only, fixed values and time.
- Tiles: tilemaker's OpenMapTiles approximation, not the exact OpenFreeMap schema (differences listed above); only three font stacks.
- Harness: service workers are blocked by default because requests made by a service worker bypass Playwright page routing. With
  `service_workers="allow"` such requests reach the real hosts and fail offline. Chrome itself tries `accounts.google.com` at start;
  the sandbox proxy rejects that, which is harmless. Speech is a stub: nothing is synthesised.
- The server is a development tool: single process, no TLS, binds to 127.0.0.1 only.
