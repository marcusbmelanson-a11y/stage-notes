#!/usr/bin/env bash
# Build Valhalla routing tiles for the Andorra extract (with elevation when the .hgt tile exists).
# Needs: pip install --break-system-packages pyvalhalla   (bundles the valhalla_build_* tools)
# Output: devtools/data/valhalla/{valhalla.json,tiles/,build.log}
#
# Not built (not needed for /route and /trace_attributes with costing=auto):
#   - admin db    : the country boundary relations in this small extract are incomplete,
#                   valhalla_build_admins inserts 0 areas. Valhalla then assumes drive-on-right.
#   - timezone db : no time-dependent routing in the test bed.
set -euo pipefail
DEVTOOLS="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DATA="$DEVTOOLS/data"
PBF="$DATA/andorra.osm.pbf"
ELEV="$DATA/elevation"
OUT="$DATA/valhalla"

[ -f "$PBF" ] || { echo "missing $PBF" >&2; exit 1; }
rm -rf "$OUT"
mkdir -p "$OUT/tiles"

ELEV_ARGS=()
if [ -f "$ELEV/N42/N42E001.hgt" ] || [ -f "$ELEV/N42/N42E001.hgt.gz" ]; then
  ELEV_ARGS=(--additional-data-elevation "$ELEV/")
  echo "elevation: $ELEV"
else
  echo "elevation: none (weighted_grade will be 0, mean_elevation 32768). Run build/make_elevation.py first."
fi

valhalla_build_config \
  --mjolnir-tile-dir "$OUT/tiles" \
  --mjolnir-concurrency 2 \
  "${ELEV_ARGS[@]}" \
  > "$OUT/valhalla.build.json"

# Tidy the config: drop paths that do not exist here, choose logging per use.
python3 -I - "$OUT" "$DEVTOOLS" <<'PY'
import json, sys
out, devtools = sys.argv[1], sys.argv[2]
cfg = json.load(open(out + "/valhalla.build.json"))
for key in ("tile_extract", "traffic_extract", "admin", "timezone", "landmarks", "transit_dir", "transit_feeds_dir"):
    cfg["mjolnir"].pop(key, None)
cfg["mjolnir"]["data_processing"]["use_admin_db"] = False
cfg["logging"] = {"type": "std_out", "color": False}
json.dump(cfg, open(out + "/valhalla.build.json", "w"), indent=2)
# runtime config used by server.py: same thing, logging goes to a file
cfg["logging"] = {"type": "file", "color": False, "file_name": devtools + "/valhalla.log", "reopen_interval": 300}
json.dump(cfg, open(out + "/valhalla.json", "w"), indent=2)
PY

valhalla_build_tiles -c "$OUT/valhalla.build.json" "$PBF" > "$OUT/build.log" 2>&1 || { tail -n 40 "$OUT/build.log"; exit 1; }
grep -E "Node Count|Directed Edge Count|EdgeInfo Count|Adding elevation|shortcuts superseding|\[ERROR\]" "$OUT/build.log" || true

echo "tiles:"
find "$OUT/tiles" -name '*.gph' -printf '%s %p\n'
python3 -c "import valhalla; print('pyvalhalla', valhalla.__version__)"
