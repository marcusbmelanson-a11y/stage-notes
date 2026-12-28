# Review notes (26 Dec 2026)

The independent review agent stopped before writing its report. Its tests are in `test/qa/`. They were run
afterwards and every finding below was fixed or accepted. Run them with `node test/qa/<name>.test.js` and
`python3 test/qa/qa_*.py` (the browser ones need `devtools/start.sh`).

## Fixed

| Finding | Where | Fix |
| --- | --- | --- |
| On a lap that ends where it starts, the first GPS fix often landed on the finish and the drive ended at once | `engine.js` matcher, `app.js` tick | First fix takes the earliest pass of the route. The drive ends only after real progress along the route |
| With no heading (standing still, poor GPS) the match jumped between stacked hairpin legs and between the two directions of an out-and-back | `engine.js` matcher | Being further along than the speed allows now costs half a metre per metre. A jump of more than 80 m needs three fixes that agree. The match never steps backwards on noise |
| A camera warning could pull a later corner into the same call while a nearer corner was still uncalled | `engine.js` scheduler | A far warning that jumps the queue is spoken alone. Everything else is spoken strictly in road order |
| A short two-point bend was graded up to two grades too fast when corners 150 m or 400 m away turned the same way | `engine.js` detectCorners | A leg counts as a chord of a vertex's arc only if it stays within 2.5 m of that arc (`chordSag`) |
| Dragging the ribbon moved the map under the sheet, so the looked-at point was hidden | `app.js` scrubRibbon | The point is placed in the open part of the map. A full sheet drops to half while scrubbing |
| Road book showed "1000" for gaps longer than 1 km | `app.js` bookRows | Real distance is shown above 1 km |
| `setPointerCapture` could throw | `app.js` | Wrapped |

## Accepted, documented in the README

- Curves mapped with a few widely spaced points are called one or two grades tighter than they are
  (130 tighter against 19 faster in the coarse sampling test).
- A corner that tightens is called by its entry grade and coloured by its tightest part.
- Six of 5840 synthetic single arcs break "bigger radius never grades tighter", all at very coarse sampling.

## Checked on the live site (26 Dec 2026, build 2331852720 and later)

Run from a cloud test browser against https://marcusbmelanson-a11y.github.io/stage-notes/?debug=1 . That browser has
no WebGL, so this ran in the map-less mode: everything except drawing the map.

- Place search: Photon was unreachable from that browser, the Open-Meteo fallback answered (added because of this).
- Route Ordino to Canillo: Valhalla route 200 in 0.5 s, trace_attributes 200 in 0.15 s (276 edges, 2 tunnels,
  6 bridges, 19 roundabouts, speed limits), 16.1 km, 60 corners.
- Hazards: the first Overpass mirror was unreachable, the second answered 504, the third answered after 10 s with
  9 hazards (7 cameras). Mirrors are now asked in turn with a head start instead of one after another, and a
  fourth mirror was added.
- Weather: Open-Meteo answered 429 to that shared address, and the app carried on without weather.
- Sound check and preview drive: calls came out in road order with the speed limit sign shown.

## First report from a real iPhone (26 Dec 2026)

A screenshot from the owner's iPhone, running as a Home Screen app in the night colours: map, route colours,
markers, place search (Photon), routing and weather all worked. Two problems showed:

- A light strip at the bottom of the screen, about a status bar high. This is the iOS standalone viewport bug
  (WebKit 313800, 237961): the page ends short and only the page background paints the strip. The night colours
  were set on `#app` only, so the strip showed the day background. Now the theme is set on the root element, the
  page background is the panel colour, and the page is measured again (hide `#app`, reflow, show) after the
  keyboard closes, on return to the app, on resize and at start. Whether that wins the height back depends on the
  iOS version; the colour fix does not.
- With long place names the reverse, undo and clear buttons were pushed out of view. They now stay at the right
  and the place names scroll beside them.

## Still not checked on real hardware

- iPhone audio (silent switch, Bluetooth), GPS and keep-awake.
- The map itself on the live site (tiles and fonts from OpenFreeMap). The tile index, a tile and the style were
  checked separately, and the same style runs against a local copy of the same tile schema in the tests.

## Test status after the fixes

`sh test/run_all.sh`: engine 80/80, recorded routes 45/45, free roam 67/67, real-road free roam, plan screen,
preview drive, GPS drive with reroute and signal loss, free roam drive, lap that ends where it starts: all pass.
`test/qa`: matcher 35/35, scheduler 18/18, neighbour test ok, engine properties 16/21 (the five left are the
accepted items above).

## Lookout (26 Dec 2026)

Checked here, with a stand-in for the Bluetooth extension and stand-in aircraft feeds:

- Rules (30 checks): each signature, the watch that borrows the TASER company ID, grouping by shared movement and
  by arrival, the Canadian registration-to-address rule against all 49 Canadian C-F and C-G rows that carry both,
  aircraft matching and distance, the distance span, the memory of places.
- Browser (27 checks): the Safari page under its own name with every shared file found, the first-run notice kept,
  the feed fallback when the first feed fails, no aircraft alert without a live position, the hint when the
  extension is installed but not allowed for the site, gear, vehicle, aircraft and remembered-place alerts in
  text and voice, a clean stop, the Home Screen app's explanation and hand-over link, a full route and a
  points-only route opening in the Safari page, markup in a handed-over name staying plain text, and an aircraft
  alert during a GPS drive in the Home Screen app.

Not checked on real hardware:

- the extension itself: whether it reports each device repeatedly (needed for "closing" and "receding" and for
  grouping by movement; grouping by arrival works either way), and its exact error texts
- whether the "Open in Safari" link leaves the Home Screen app on every iOS version (the copy-link button is the
  fallback)
- real equipment: every signature comes from RF Sentinel's published rules, none was confirmed against a device here

## Corner speeds, open data, music (27 Dec 2026)

Found and fixed:

- Hazards were listed but never spoken when a drive was started before they had loaded: the plan was rebuilt
  with them, the drive kept the old notes. The drive now takes the new notes from where it is, without repeating
  a call. Checked by holding the hazard answer back, starting a drive, releasing it: the camera was called.
- A route restored from the last session never asked for the weather, so its corner speeds assumed a dry road.
- The two flight feeds taken over from RF Sentinel refuse web pages (seen from the live site). The app now asks
  OpenSky and leaves a feed alone for an hour once it has refused.

Checked here: profile, speeds and timing (37 checks), open data (24), and in the browser corner speeds, profile
panel and hazards arriving mid-drive (15), open data, layers and rundown (14), music and apps (14), with the
publishers and Spotify answered locally. From the live site a service check page confirmed which services a web
page may read: Edmonton open data, the 511 copy, vehicle specifications and Open-Meteo yes; 511 Alberta itself,
adsb.lol, adsb.fi and adsb.one no; OpenSky timed out from the test browser.

Not checked on real hardware or against the real service:

- Spotify: the sign-in and the calls follow Spotify's documentation as of December 2026, but were only run
  against a stand-in. The first real connection will show whether anything differs.
- OpenSky from a phone connection.
- Whether the Shortcut link opens the Shortcuts app from the Home Screen app.
- Corner speeds against a real car: the numbers come from typical grip figures and map geometry.
- The steps for making the Shortcut and its Automation were written from Apple's documentation, not run on a phone.

Found on the live site with a route along Gateway Boulevard in Edmonton, and fixed:

- The enforcement history listed one site several times (once per limit and position it was recorded with).
  Sites are now merged: 742 at most, not thousands.
- A camera drawn on the map at an official red light camera was called twice. The official record wins.
- When no weather report could be had, the plan assumed a dry road. It now uses the last report for up to three
  hours, and otherwise plans for the worse case of the season (packed snow in a northern winter, wet otherwise)
  and says so.
- When every map data mirror was busy, bumps and cameras stayed missing until the route was rebuilt. They are now
  asked for again after 15 and 45 seconds.

Seen on the live site after that: 69 red light cameras read, three of them facing a northbound drive on Gateway
Boulevard (34 Avenue, Whitemud Drive, 63 Avenue), one road report, corner speeds for a packed snow road at -3 C.

## Reference speeds and the Shortcut steps (27 Dec 2026)

Added: where the posted limit holds a corner's planned speed, the speed of the bend alone (same share of grip, no
limit applied) is shown beside it as a dashed figure, in the road book, on the drive screen and in the rundown.
The voice, the call timing and the learning keep to the limit-held speed. Checked: unit checks that the reference
speed is never below the planned one and that call timing follows the limit-held speed; in the browser, the figure
in the road book, its switch, the drive screen, and that no spoken speed passes the limit.

A ready-made Shortcut file could not be supplied: an iPhone only imports shortcut files signed by a Mac or by
iCloud. The free signing service found refuses uploads from other web pages, and this workspace may not reach it.

## Lookout on a real phone (28 Dec 2026)

First report from an iPhone: the extension was installed and its own app scanned, but listening did not start on the
Lookout page, which showed an error. The exact words were not reported. Read against the extension's developer kit
(github.com/wklm/beacio-sdk, 2.2.6), the page's instructions were too thin: the extension must be allowed in Settings
and then enabled for the website from Safari's page menu, and a reload is needed after that. Changed:

- The panel now tells four states apart from the marks the extension leaves (none, installed, live, another
  browser) and gives the steps for each in the phone's own words.
- A refusal is shown exactly as the extension worded it, with the matching fix. The second, bare scan call that
  could hide the first refusal is gone, except for a build that does not know the options.
- Listening also works through the extension's own handle (navigator.beacio) where the standard object is absent.
- A fold-out of details (build, page, extension marks, Bluetooth object, last message) can be copied and sent.
- The screen is kept awake while the page listens.

Checked in the browser with stand-ins for each state: 35 checks. Still not run on a phone: the extension itself.

