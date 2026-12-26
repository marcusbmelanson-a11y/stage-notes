#!/usr/bin/env bash
# Fetch prebuilt SDF glyph PBFs for "Noto Sans Regular", "Noto Sans Bold", "Noto Sans Italic"
# from the openmaptiles/fonts v2.0 GitHub release (noto-sans.zip, ~62 MB) and unpack them to
# devtools/data/fonts/<fontstack>/<start>-<end>.pbf  (256 ranges per stack, ~105 MB unpacked).
set -euo pipefail
DEVTOOLS="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT="$DEVTOOLS/data/fonts"
TMP="$DEVTOOLS/data/fonts_src"
URL="https://github.com/openmaptiles/fonts/releases/download/v2.0/noto-sans.zip"
mkdir -p "$OUT" "$TMP"
if [ ! -s "$TMP/noto-sans.zip" ]; then
  curl -fsSL -o "$TMP/noto-sans.zip" "$URL"
fi
python3 -I - "$TMP/noto-sans.zip" "$OUT" <<'PY'
import sys, zipfile, re
from pathlib import Path
src, out = sys.argv[1], Path(sys.argv[2])
ok = re.compile(r"^(Noto Sans (?:Regular|Bold|Italic))/(\d+-\d+\.pbf)$")
n = 0
with zipfile.ZipFile(src) as z:
    for info in z.infolist():
        m = ok.match(info.filename)          # only plain <stack>/<range>.pbf members, nothing else
        if not m:
            continue
        dst = out / m.group(1) / m.group(2)
        dst.parent.mkdir(parents=True, exist_ok=True)
        dst.write_bytes(z.read(info))
        n += 1
print("unpacked", n, "glyph ranges into", out)
PY
rm -rf "$TMP"
du -sh "$OUT"/*
