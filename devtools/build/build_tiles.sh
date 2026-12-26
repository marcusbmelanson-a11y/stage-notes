#!/usr/bin/env bash
# Build OpenMapTiles-schema vector tiles (z0-14, gzip, .mbtiles) for the Andorra extract with tilemaker.
#   binary : tilemaker v3.0.0 prebuilt (GitHub release asset tilemaker-ubuntu-22.04.zip)
#   config : tilemaker/config-openmaptiles-andorra.json  (upstream config minus the 4 shapefile layers)
#   lua    : tilemaker/process-openmaptiles.lua          (upstream + process-openmaptiles.stage-notes.patch)
# Output: devtools/data/tiles/andorra.mbtiles, devtools/data/tiles/layers.json, devtools/data/tiles/build.log
set -euo pipefail
DEVTOOLS="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TM="$DEVTOOLS/tilemaker"
OUT="$DEVTOOLS/data/tiles"
mkdir -p "$OUT"
rm -f "$OUT/andorra.mbtiles"
"$TM/v3.0.0/build/tilemaker" \
  --input "$DEVTOOLS/data/andorra.osm.pbf" \
  --output "$OUT/andorra.mbtiles" \
  --config "$TM/config-openmaptiles-andorra.json" \
  --process "$TM/process-openmaptiles.lua" \
  > "$OUT/build.raw.log" 2>&1 || { tr '\r' '\n' < "$OUT/build.raw.log" | tail -n 30; exit 1; }
# the progress output uses carriage returns; keep a readable log
tr '\r' '\n' < "$OUT/build.raw.log" | grep -v -E "finalizing|^\s*$|Block [0-9]" > "$OUT/build.log" || true
rm -f "$OUT/build.raw.log"
tail -n 6 "$OUT/build.log"
python3 -I "$DEVTOOLS/build/inspect_tiles.py" "$OUT/andorra.mbtiles" --json "$OUT/layers.json" > "$OUT/layers.txt"
ls -la "$OUT"
