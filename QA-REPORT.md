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

## Still not checked on real hardware

- iPhone audio (silent switch, Bluetooth), GPS and keep-awake.
- The app against the live public services from its real web address. The request and response formats of
  Valhalla (route, trace_attributes, errors), OSRM, Overpass, Photon, Open-Meteo and OpenFreeMap were checked by
  hand from a browser on 26 Dec 2026 and match what the code expects.

## Test status after the fixes

`sh test/run_all.sh`: engine 80/80, recorded routes 45/45, free roam 67/67, real-road free roam, plan screen,
preview drive, GPS drive with reroute and signal loss, free roam drive, lap that ends where it starts: all pass.
`test/qa`: matcher 35/35, scheduler 18/18, neighbour test ok, engine properties 16/21 (the five left are the
accepted items above).
