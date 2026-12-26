#!/usr/bin/env python3
"""Build the Valhalla elevation tile for Andorra (N42E001.hgt) from CGIAR-CSI SRTM v4.1.

Source  : srtm_37_04.tif (5x5 degree tile, lon 0..5 E, lat 40..45 N, 3 arc-second = ~90 m,
          6001 x 6001 signed 16-bit, uncompressed GeoTIFF), fetched from GitHub:
          https://raw.githubusercontent.com/acasadoalonso/SGP-2D-Live-Tracking/<commit>/hgt/srtm_37_04.tif
Output  : <out>/N42/N42E001.hgt  (3601 x 3601 big-endian int16, the 1 arc-second layout that
          Valhalla's skadi requires). The 3" samples are bilinearly upsampled to the 1" grid.
          Valhalla itself interpolates bilinearly, so this is the same surface as the 90 m data,
          it does NOT add detail. Production Valhalla uses ~30 m data, so grades there are sharper.

Licence : CGIAR-CSI SRTM v4.1 is free for non-commercial use, must be cited and may not be
          redistributed without permission (see the readme.txt next to the source file).
          Keep it local to this test bed.

Usage   : python3 make_elevation.py <out_elevation_dir> [srtm_37_04.tif]
          Without the second argument the 72 MB source is downloaded from GitHub to a temporary
          folder (checked against SRC_SHA256) and deleted afterwards.
"""
import hashlib
import struct
import sys
import tempfile
import urllib.request
from pathlib import Path

import numpy as np

SRC_URL = ("https://raw.githubusercontent.com/acasadoalonso/SGP-2D-Live-Tracking/"
           "945f096e2a8273810bfc2d3e52fe993169c336e3/hgt/srtm_37_04.tif")
SRC_SHA256 = "8f23de145e4017bb17b1f0538b432b45a13626fd08810c341e64aea065f6e1dd"

# tile to cut out
LAT0, LON0 = 42, 1          # south-west corner of the 1x1 degree cell
SRC_NORTH, SRC_WEST = 45, 0  # pixel centre of (row 0, col 0) of srtm_37_04
SRC_STEP = 1200              # samples per degree in the source (3 arc-seconds)


def read_tiff_int16(path):
    """Minimal reader for a little-endian, uncompressed, single-band 16-bit strip TIFF."""
    data = Path(path).read_bytes()
    if data[:4] != b"II*\x00":
        raise SystemExit("not a little-endian classic TIFF")
    (ifd,) = struct.unpack_from("<I", data, 4)
    (n,) = struct.unpack_from("<H", data, ifd)
    tags = {}
    sizes = {1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 12: 8}
    fmts = {1: "B", 3: "H", 4: "I"}
    for i in range(n):
        tag, typ, cnt, val = struct.unpack_from("<HHI4s", data, ifd + 2 + 12 * i)
        if typ not in fmts:
            continue
        size = sizes[typ] * cnt
        if size <= 4:
            raw = val[:size]
        else:
            (off,) = struct.unpack("<I", val)
            raw = data[off:off + size]
        tags[tag] = struct.unpack("<%d%s" % (cnt, fmts[typ]), raw)
    width, height = tags[256][0], tags[257][0]
    bits, comp = tags[258][0], tags[259][0]
    sample_format = tags.get(339, (1,))[0]
    rows_per_strip = tags.get(278, (height,))[0]
    offsets, counts = tags[273], tags[279]
    if (bits, comp) != (16, 1):
        raise SystemExit("unsupported TIFF: bits=%s compression=%s" % (bits, comp))
    if sample_format != 2:
        raise SystemExit("unsupported TIFF sample format %s (want signed int)" % sample_format)
    out = np.empty((height, width), dtype="<i2")
    row = 0
    for off, cnt in zip(offsets, counts):
        nrows = min(rows_per_strip, height - row)
        if cnt != nrows * width * 2:
            raise SystemExit("unexpected strip size")
        out[row:row + nrows] = np.frombuffer(data, dtype="<i2", count=nrows * width, offset=off).reshape(nrows, width)
        row += nrows
    return out


def main():
    if len(sys.argv) not in (2, 3):
        raise SystemExit(__doc__)
    out_dir = Path(sys.argv[1])
    tmp = None
    if len(sys.argv) == 3:
        src = sys.argv[2]
    else:
        tmp = tempfile.TemporaryDirectory(prefix="srtm_")
        src = str(Path(tmp.name) / "srtm_37_04.tif")
        print("downloading", SRC_URL)
        urllib.request.urlretrieve(SRC_URL, src)        # goes through HTTPS_PROXY like any other download
    digest = hashlib.sha256(Path(src).read_bytes()).hexdigest()
    if digest != SRC_SHA256:
        raise SystemExit("unexpected source file (sha256 %s)" % digest)
    full = read_tiff_int16(src)
    print("source raster", full.shape, "min/max", int(full.min()), int(full.max()))
    r0 = (SRC_NORTH - (LAT0 + 1)) * SRC_STEP      # row of latitude LAT0+1 (north edge)
    c0 = (LON0 - SRC_WEST) * SRC_STEP             # col of longitude LON0 (west edge)
    cell = full[r0:r0 + SRC_STEP + 1, c0:c0 + SRC_STEP + 1].astype(np.float64)
    if cell.shape != (1201, 1201):
        raise SystemExit("cut-out has wrong shape %s" % (cell.shape,))
    voids = int((cell <= -32000).sum())
    print("3-arcsec cell", cell.shape, "min/max", cell.min(), cell.max(), "voids", voids)
    if voids:
        raise SystemExit("source has voids in this cell; fill them first")
    # bilinear upsample 1201 -> 3601 (factor 3, grid nodes coincide)
    src_idx = np.arange(1201)
    dst_idx = np.arange(3601) / 3.0
    tmp = np.empty((1201, 3601))
    for i in range(1201):
        tmp[i] = np.interp(dst_idx, src_idx, cell[i])
    up = np.empty((3601, 3601))
    for j in range(3601):
        up[:, j] = np.interp(dst_idx, src_idx, tmp[:, j])
    hgt = np.rint(up).astype(">i2")
    assert (hgt[::3, ::3] == cell.astype(">i2")).all()
    name = "%s%02d%s%03d" % ("N" if LAT0 >= 0 else "S", abs(LAT0), "E" if LON0 >= 0 else "W", abs(LON0))
    dst = out_dir / name[:3] / (name + ".hgt")
    dst.parent.mkdir(parents=True, exist_ok=True)
    dst.write_bytes(hgt.tobytes())
    print("wrote", dst, dst.stat().st_size, "bytes")

    def sample(lat, lon):
        r = (LAT0 + 1 - lat) * 3600
        c = (lon - LON0) * 3600
        return int(hgt[int(round(r)), int(round(c))])

    for label, lat, lon in [("Andorra la Vella", 42.5063, 1.5218), ("Ordino", 42.5562, 1.5332),
                            ("Port d'Envalira", 42.5400, 1.7195), ("Pas de la Casa", 42.5425, 1.7335),
                            ("Coma Pedrosa", 42.5917, 1.4442)]:
        print("  %-18s %5d m" % (label, sample(lat, lon)))


if __name__ == "__main__":
    main()
