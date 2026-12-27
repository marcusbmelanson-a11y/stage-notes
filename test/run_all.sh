#!/bin/sh
# Run every automated check. Needs the local mock services (devtools/start.sh) for the browser tests.
cd "$(dirname "$0")/.." || exit 1
export NO_PROXY=127.0.0.1 no_proxy=127.0.0.1
fail=0
run() { echo "---- $1"; shift; "$@" > /tmp/sn-test.out 2>&1; code=$?; tail -n "${TAILN:-2}" /tmp/sn-test.out; [ $code -ne 0 ] && { echo "FAILED ($code)"; fail=1; }; }
./build.sh > /dev/null
run "engine, synthetic roads" node test/engine.test.js
run "engine, recorded real routes" node test/fixtures.test.js
run "free roam, synthetic networks" node test/roam.test.js
run "network layer fallbacks" node test/api.test.js
run "lookout: signatures, grouping, aircraft, memory" node test/lookout.test.js
run "profile, corner speeds, call timing" node test/speeds.test.js
run "open data: reading, matching, rundown" node test/area.test.js
if curl -s -m 3 --noproxy '*' http://127.0.0.1:8787/health > /dev/null; then
  run "free roam, real roads" node test/roam.real.test.js
  TAILN=4 run "browser: plan screen" python3 test/e2e_plan.py
  TAILN=12 run "browser: preview drive" python3 test/e2e_drive.py port
  TAILN=14 run "browser: drive with GPS, reroute, signal loss" python3 test/e2e_gps.py
  TAILN=12 run "browser: free roam" python3 test/e2e_roam.py 8000 60
  TAILN=1 run "browser: lap that ends where it starts" python3 test/e2e_loop.py
  TAILN=1 run "browser: no map (WebGL off)" python3 test/e2e_nomap.py
  TAILN=1 run "browser: iPhone Home Screen quirks" python3 test/e2e_ios.py
  TAILN=1 run "browser: Lookout scanner" python3 test/e2e_lookout.py
  TAILN=1 run "browser: corner speeds, profile, hazards mid-drive" python3 test/e2e_speeds.py
  TAILN=1 run "browser: open data, layers, rundown" python3 test/e2e_area.py
  TAILN=1 run "browser: music and apps" python3 test/e2e_music.py
else
  echo "mock services not running: browser tests skipped (devtools/start.sh)"
fi
[ $fail -eq 0 ] && echo "ALL OK" || echo "SOME CHECKS FAILED"
exit $fail
