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
| Police aircraft positions (Lookout) | [adsb.lol](https://www.adsb.lol), then [adsb.fi](https://adsb.fi): open ADS-B feeds. The position is sent rounded to about a kilometre |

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

## Lookout (the scanner layer)

Lookout listens for the Bluetooth broadcasts of equipment that police and other services carry, and watches open
flight-tracking feeds for police aircraft. It is an extra layer beside a radar detector, not a replacement for one.

What it recognises, by what a device says about itself (never by its hardware address, which an iPhone hides):

- Axon and TASER gear (body cameras, holster sensors, handles), Motorola Solutions radios and accessories,
  push-to-talk buttons, Zebra and Brother mobile printers, Dräger screening devices, Zoll and Stryker medical gear
- Flock plate readers and their batteries, Raven audio sensors
- drones that broadcast Remote ID, with the serial number when it is sent
- camera glasses (off by default)
- a possible patrol vehicle: two or more different kinds of gear that arrive together or whose signals rise and
  fall together. A radio and a printer alone are not enough.
- police aircraft within 5, 10 or 25 km, from a list of 1,404 law-enforcement aircraft (51 of them Canadian,
  counting the two Edmonton Police Service helicopters added here)
- places where gear was recognised on two different days, announced when you come back within 400 m

Where it runs:

- `lookout/` is the same app as a plain Safari page. Scanning needs Safari with the free WebBLE extension (shown as
  "beacio" or "ioswebble" on the App Store), because Safari on iPhone has no Bluetooth access of its own. Open the
  page, tap Start listening, and keep it in front with the screen on.
- The Home Screen app cannot scan: iOS does not run Safari extensions inside Home Screen apps, and it pauses
  Safari whenever another app is in front. It does watch for police aircraft, which needs no extension, and
  announces them during a drive. Its Lookout button hands the current route to the Safari page.
- Safari and the Home Screen app keep separate storage, so saved routes and remembered sightings do not carry over.

Limits:

- Bluetooth only, at tens of metres. Distance is shown as a span because signal strength gives it only loosely,
  and direction is only "closing" or "receding".
- No Wi-Fi scanning, no hardware-address lists, no fake cell tower detection, no radar or laser: an iPhone gives a
  web page none of these. No link to a radar detector. No make or model of car.
- It can be wrong both ways. Shops, couriers, schools and hospitals use some of the same equipment, and much police
  equipment broadcasts nothing.
- Aircraft appear only if they broadcast their position and a volunteer receiver hears them.

Privacy: Lookout only listens. Nothing it hears leaves the phone. The only request it makes is to the aircraft feed,
with the position rounded to two decimal places (about a kilometre). Sightings are kept on the phone and can be
erased from the panel.

## Files

Plain HTML, CSS and JavaScript. No build tools, no framework.

- `js/engine.js` corner detection, notes, call timing, route following, preview simulator (pure logic)
- `js/roam.js` free roam road prediction
- `js/app.js` the screens
- `js/api.js` the network calls
- `js/voice.js` recorded voice packs with the phone's own voice as fallback
- `js/mapstyle.js` the map style
- `sw.js` offline support
- `js/lookout.js` Lookout rules: signatures, vehicle grouping, aircraft matching, memory (pure logic)
- `js/lookoutui.js` the Lookout scan, alerts and panel
- `data/le-aircraft.tsv` the police and government aircraft list

Third party: MapLibre GL JS (BSD 3-Clause, `vendor/`), Overpass typeface (SIL OFL 1.1, `fonts/`).
Voices: recorded once with the Kokoro-82M speech model through sherpa-onnx (both Apache-2.0), then shipped as
plain audio in `voice/`. Nothing is sent to a speech service while you drive.

Licence: GNU General Public License, version 3 (`LICENSE`). The Lookout signature rules, the vehicle grouping and
the aircraft list are adapted from [RF Sentinel](https://github.com/CIS-C0/RFSentinel), which is GPL-3.0, so the app
as a whole is shared on the same terms. The third-party parts above keep their own licences.

## This repository

- Live app: https://marcusbmelanson-a11y.github.io/stage-notes/
- Branch `main` holds the source. Branch `gh-pages` holds the built site that GitHub Pages serves.
- `sh build.sh` copies `src/`, `vendor/` and the voice packs into `dist/`. Publishing means putting the contents
  of `dist/` on `gh-pages`.
- `sh test/run_all.sh` runs every check. The browser checks need the local test bed in `devtools/` (see its
  README). It is rebuilt from an OpenStreetMap extract and is not stored here.
- `QA-REPORT.md` lists what a review found, what was fixed and what is still unchecked on real hardware.
