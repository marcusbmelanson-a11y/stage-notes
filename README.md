# Stage Notes

Spoken pace notes for any road. Stage Notes reads the shape of a route from OpenStreetMap and calls out
every corner before you reach it, rally style: which way it turns, how tight it is on a 1 to 6 scale,
whether it tightens or opens, and how far to the next one. It also calls speed bumps, speed cameras,
surface changes, tunnels and junction turns.

It is a web app. Open it in Safari on an iPhone (or Chrome on Android), then use Share, Add to Home Screen
to run it full screen like an app.

## What it does

- **Plan**: tap the map to set a start, a finish and stops in between, or search for a place.
  The route summary shows distance, time, weather, corners by grade, bumps, cameras, tunnels, bridges and surface.
- **Road book**: every call on the route, in order, with distances.
- **Layers**: speed bumps, speed cameras and unpaved roads on the map.
- **Drive**: live GPS, spoken calls timed to your speed, speed and speed limit, a straightened view of the road ahead.
  Leaves the route? It finds a new one and carries on. GPS lost? It says so.
- **Preview**: a simulated drive of the route with the calls, for the sofa.
- **Free roam**: no route at all. It predicts the road ahead and calls it.
- **Saved routes** keep their notes and their map tiles, so they work without a signal.

## Limits worth knowing

- Notes come from map geometry. They can be wrong or missing, and they describe the shape of the road,
  not grip, traffic, weather or the legal limit.
- A web app only runs while it is open on screen. Keep the phone awake and the app in front (it asks the phone
  to stay awake while driving).
- Sound: on an iPhone, calls mix with your music but follow the ring/silent switch. That can be changed in Settings.
- Speed limits, surfaces, bumps and cameras are only as complete as OpenStreetMap is in that area.
- Where a curve is drawn on the map with only a few widely spaced points, it is usually called one or two
  grades tighter than it is. The error leans that way on purpose.
- A corner that tightens is called by the grade of its entry ("Right 5 tightens"), and coloured and counted by
  its tightest part.
- iPhone, Home Screen app: iOS can leave a strip at the bottom of the screen that no web page can draw on
  (WebKit bugs 313800 and 237961). Stage Notes colours that strip like the panel above it and measures the page
  again after the keyboard closes or the app comes back, which restores the height on the iOS versions where
  that works.
- Something not working? Settings, About, "Show diagnostic log" puts errors, network answers and spoken calls
  on screen. In a browser, adding `?debug=1` to the address does the same.
- Free roam guesses which road you will follow. Before a turn-off it may call the corners of the through road,
  and it is weaker in town.

## Free services it uses (no keys, no accounts)

| What | Service |
| --- | --- |
| Map tiles | [OpenFreeMap](https://openfreemap.org) (OpenMapTiles schema) |
| Routing, surface, speed limits | [Valhalla](https://github.com/valhalla/valhalla), public server hosted by FOSSGIS. Fallback: OSRM demo server |
| Bumps, cameras, roads for free roam | [Overpass API](https://overpass-api.de) |
| Place search | [Photon](https://photon.komoot.io) by komoot. Fallback: the Open-Meteo place index (towns only) |
| Weather | [Open-Meteo](https://open-meteo.com) |

All map data is © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright).
These are shared community services: the app caches and debounces its requests. Please keep use personal.

## How the grading works

The route line is simplified to remove mapping noise, then every remaining vertex is read two ways: as one
sample of a smooth arc (radius from the spacing and the turn) or as a sharp kink that a car rounds off within
about a metre either side of the mapped line. The smaller radius wins. Neighbouring bends with no real straight
between them become one corner, and the grade comes from the radius a driver can actually hold through it,
so a 25 degree kink grades faster than a 120 degree bend of the same mapped radius.

| Grade | Driven radius | Feels like |
| --- | --- | --- |
| Hairpin | under 22 m and more than 140 degrees | walking pace turn-back |
| 1 | under 22 m | very tight |
| 2 | 22 to 40 m | tight |
| 3 | 40 to 70 m | medium |
| 4 | 70 to 120 m | open |
| 5 | 120 to 200 m | fast |
| 6 | 200 to 350 m | very fast |

## Files

Plain HTML, CSS and JavaScript. No build tools, no framework.

- `js/engine.js` corner detection, notes, call timing, route following, preview simulator (pure logic)
- `js/roam.js` free roam road prediction
- `js/app.js` the screens
- `js/api.js` the network calls
- `js/voice.js` recorded voice packs with the phone's own voice as fallback
- `js/mapstyle.js` the map style
- `sw.js` offline support

Third party: MapLibre GL JS (BSD 3-Clause, `vendor/`), Overpass typeface (SIL OFL 1.1, `fonts/`).
Voices: recorded once with the Kokoro-82M speech model through sherpa-onnx (both Apache-2.0), then shipped as
plain audio in `voice/`. Nothing is sent to a speech service while you drive.

## This repository

- Live app: https://marcusbmelanson-a11y.github.io/stage-notes/
- Branch `main` holds the source. Branch `gh-pages` holds the built site that GitHub Pages serves.
- `sh build.sh` copies `src/`, `vendor/` and the voice packs into `dist/`. Publishing means putting the contents
  of `dist/` on `gh-pages`.
- `sh test/run_all.sh` runs every check. The browser checks need the local test bed in `devtools/` (see its
  README). It is rebuilt from an OpenStreetMap extract and is not stored here.
- `QA-REPORT.md` lists what a review found, what was fixed and what is still unchecked on real hardware.
