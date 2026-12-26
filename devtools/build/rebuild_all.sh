#!/usr/bin/env bash
# Rebuild everything under devtools/data and the fixtures from scratch.
#   needs: python3 with numpy, pyvalhalla, osmium (pip install --break-system-packages pyvalhalla osmium)
#          network access to GitHub for the PBF, the SRTM tile, tilemaker and the glyph zip (only if missing)
set -euo pipefail
DEVTOOLS="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DATA="$DEVTOOLS/data"
mkdir -p "$DATA"
export STAGENOTES_MOCK="http://${STAGENOTES_HOST:-127.0.0.1}:${STAGENOTES_PORT:-8787}"

if [ ! -s "$DATA/andorra.osm.pbf" ]; then
  curl -fsSL -o "$DATA/andorra.osm.pbf" https://raw.githubusercontent.com/graphhopper/graphhopper/master/core/files/andorra.osm.pbf
fi
if [ ! -s "$DATA/elevation/N42/N42E001.hgt" ]; then
  python3 -I "$DEVTOOLS/build/make_elevation.py" "$DATA/elevation"
fi
if [ ! -x "$DEVTOOLS/tilemaker/v3.0.0/build/tilemaker" ]; then
  mkdir -p "$DEVTOOLS/tilemaker/v3.0.0"
  curl -fsSL -o "$DEVTOOLS/tilemaker/tilemaker-ubuntu-22.04-v3.0.0.zip" https://github.com/systemed/tilemaker/releases/download/v3.0.0/tilemaker-ubuntu-22.04.zip
  python3 -I -c "import sys, zipfile; zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])" "$DEVTOOLS/tilemaker/tilemaker-ubuntu-22.04-v3.0.0.zip" "$DEVTOOLS/tilemaker/v3.0.0"
  chmod +x "$DEVTOOLS/tilemaker/v3.0.0/build/tilemaker"
fi
if [ ! -s "$DATA/fonts/Noto Sans Regular/0-255.pbf" ]; then
  bash "$DEVTOOLS/build/get_fonts.sh"
fi

bash "$DEVTOOLS/build/build_valhalla.sh"
bash "$DEVTOOLS/build/build_tiles.sh"

"$DEVTOOLS/stop.sh" || true
"$DEVTOOLS/start.sh"
python3 "$DEVTOOLS/build/make_fixtures.py"            # routes + trace_attributes
python3 "$DEVTOOLS/build/make_extra_nodes.py"         # synthetic hazards on those routes
sleep 1                                               # the server reloads extra_nodes.json on the next query
python3 "$DEVTOOLS/build/make_fixtures.py" --hazards  # again, now with the hazard queries
python3 "$DEVTOOLS/build/make_fixtures_readme.py"
python3 "$DEVTOOLS/test_mock.py"
