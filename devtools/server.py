#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Stage Notes offline test bed.

One local HTTP server (default 127.0.0.1:8787) that stands in for the public services the
app calls in production, backed by REAL OpenStreetMap data for Andorra:

  /valhalla/route, /valhalla/trace_attributes, /valhalla/status, ...   real Valhalla (pyvalhalla Actor)
  /overpass/api/interpreter                                           Overpass QL subset over the PBF
  /photon/api/ , /photon/reverse                                      Photon-style geocoder over the PBF
  /meteo/v1/forecast                                                  canned Open-Meteo "current" weather
  /tiles/planet , /tiles/planet/{z}/{x}/{y}.pbf                       OpenMapTiles-schema vector tiles
  /tiles/fonts/{fontstack}/{range}.pbf                                glyphs (Noto Sans Regular/Bold/Italic)
  /app/...                                                            static files from ../dist
  /devtools-smoke/..., /vendor/..., /fixtures/...                     static helpers (read-only)
  /health , /mock/info , /mock/weather                                test-bed helpers

Every response carries Access-Control-Allow-Origin: * and OPTIONS preflights are answered.
Each request is logged on one line to devtools/server.log.

Run:  python3 server.py [--host 127.0.0.1] [--port 8787]     (normally via ./start.sh)
"""
from __future__ import annotations

import argparse
import calendar
import json
import math
import os
import posixpath
import queue
import re
import signal
import sqlite3
import sys
import threading
import time
import traceback
import unicodedata
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlsplit

import numpy as np

DEVTOOLS = Path(__file__).resolve().parent
PROJECT = DEVTOOLS.parent
DATA = DEVTOOLS / "data"
PBF_PATH = DATA / "andorra.osm.pbf"
VALHALLA_CONFIG = DATA / "valhalla" / "valhalla.json"
MBTILES_PATH = DATA / "tiles" / "andorra.mbtiles"
FONTS_DIR = DATA / "fonts"
EXTRA_NODES_PATH = DEVTOOLS / "extra_nodes.json"
LOG_PATH = DEVTOOLS / "server.log"
PID_PATH = DEVTOOLS / "server.pid"

# URL prefix -> directory (read-only static mounts)
STATIC_MOUNTS = {
    "/app/": PROJECT / "dist",
    "/devtools-smoke/": DEVTOOLS / "smoke",
    "/vendor/": PROJECT / "vendor",
    "/fixtures/": PROJECT / "fixtures",
}

MIME = {
    ".html": "text/html; charset=utf-8", ".htm": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8", ".geojson": "application/geo+json; charset=utf-8",
    ".map": "application/json; charset=utf-8",
    ".webmanifest": "application/manifest+json; charset=utf-8",
    ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif",
    ".webp": "image/webp", ".ico": "image/x-icon", ".svg": "image/svg+xml",
    ".mp3": "audio/mpeg", ".wav": "audio/wav", ".ogg": "audio/ogg", ".m4a": "audio/mp4",
    ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf",
    ".pbf": "application/x-protobuf", ".mvt": "application/vnd.mapbox-vector-tile",
    ".wasm": "application/wasm", ".txt": "text/plain; charset=utf-8", ".md": "text/markdown; charset=utf-8",
    ".xml": "application/xml; charset=utf-8",
}

# Cache-Control of the static mounts. "no-store" keeps a rebuilt app from being served stale. Side effect in
# Chrome: a fetch() of such a file whose body the page never reads stays "in flight" for Playwright
# (networkidle). Set STAGENOTES_STATIC_CACHE_CONTROL=no-cache before start.sh if that gets in the way.
STATIC_CACHE_CONTROL = os.environ.get("STAGENOTES_STATIC_CACHE_CONTROL", "no-store")

JSON_CT = "application/json; charset=utf-8"
TEXT_CT = "text/plain; charset=utf-8"


# --------------------------------------------------------------------------------------
# logging
# --------------------------------------------------------------------------------------
_log_lock = threading.Lock()
_log_file = None


def log_line(text: str) -> None:
    global _log_file
    stamp = time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime()) + ".%03dZ" % int((time.time() % 1) * 1000)
    with _log_lock:
        if _log_file is None:
            _log_file = open(LOG_PATH, "a", encoding="utf-8", buffering=1)
        _log_file.write(stamp + " " + text.replace("\n", "\\n") + "\n")


# --------------------------------------------------------------------------------------
# geometry helpers (metres). Overpass itself uses 10 000 km per quarter meridian.
# --------------------------------------------------------------------------------------
M_PER_DEG = 1.0e7 / 90.0


def haversine_m(lat1, lon1, lat2, lon2):
    r = 6371008.8
    p1, p2 = math.radians(lat1), math.radians(lat2)
    a = math.sin((p2 - p1) / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(math.radians(lon2 - lon1) / 2) ** 2
    return 2 * r * math.asin(min(1.0, math.sqrt(a)))


def _xy(lat, lon, lat0, lon0):
    """Local equirectangular projection around (lat0, lon0); works on scalars and numpy arrays."""
    kx = M_PER_DEG * math.cos(math.radians(lat0))
    return (lon - lon0) * kx, (lat - lat0) * M_PER_DEG


def dist_points_to_segment(plat, plon, lat1, lon1, lat2, lon2):
    """Distance in metres from points (arrays) to the segment (lat1,lon1)-(lat2,lon2)."""
    lat0, lon0 = (lat1 + lat2) / 2.0, (lon1 + lon2) / 2.0
    px, py = _xy(plat, plon, lat0, lon0)
    ax, ay = _xy(lat1, lon1, lat0, lon0)
    bx, by = _xy(lat2, lon2, lat0, lon0)
    dx, dy = bx - ax, by - ay
    d2 = dx * dx + dy * dy
    if d2 <= 0.0:
        return np.hypot(px - ax, py - ay)
    t = np.clip(((px - ax) * dx + (py - ay) * dy) / d2, 0.0, 1.0)
    return np.hypot(px - (ax + t * dx), py - (ay + t * dy))


def dist_point_to_polyline(lat, lon, wlat, wlon):
    """Distance in metres from one point to a polyline given as numpy arrays."""
    px, py = 0.0, 0.0
    x, y = _xy(wlat, wlon, lat, lon)
    if len(x) == 1:
        return float(math.hypot(x[0], y[0]))
    ax, ay, bx, by = x[:-1], y[:-1], x[1:], y[1:]
    dx, dy = bx - ax, by - ay
    d2 = dx * dx + dy * dy
    safe = np.where(d2 > 0, d2, 1.0)
    t = np.clip(((px - ax) * dx + (py - ay) * dy) / safe, 0.0, 1.0)
    t = np.where(d2 > 0, t, 0.0)
    return float(np.min(np.hypot(px - (ax + t * dx), py - (ay + t * dy))))


def _seg_seg_min_dist(ax, ay, bx, by, cx, cy, dx, dy):
    """Min distance between every segment A-B (arrays, shape m) and every segment C-D (shape n)."""
    ax, ay, bx, by = (v[:, None] for v in (ax, ay, bx, by))
    cx, cy, dx, dy = (v[None, :] for v in (cx, cy, dx, dy))

    def pt_seg(px, py, x1, y1, x2, y2):
        ex, ey = x2 - x1, y2 - y1
        l2 = ex * ex + ey * ey
        t = np.clip(((px - x1) * ex + (py - y1) * ey) / np.where(l2 > 0, l2, 1.0), 0.0, 1.0)
        t = np.where(l2 > 0, t, 0.0)
        return np.hypot(px - (x1 + t * ex), py - (y1 + t * ey))

    d = np.minimum(np.minimum(pt_seg(ax, ay, cx, cy, dx, dy), pt_seg(bx, by, cx, cy, dx, dy)),
                   np.minimum(pt_seg(cx, cy, ax, ay, bx, by), pt_seg(dx, dy, ax, ay, bx, by)))

    def orient(x1, y1, x2, y2, x3, y3):
        return (x2 - x1) * (y3 - y1) - (y2 - y1) * (x3 - x1)

    o1, o2 = orient(ax, ay, bx, by, cx, cy), orient(ax, ay, bx, by, dx, dy)
    o3, o4 = orient(cx, cy, dx, dy, ax, ay), orient(cx, cy, dx, dy, bx, by)
    crossing = (o1 * o2 < 0) & (o3 * o4 < 0)
    return np.where(crossing, 0.0, d)


def polyline_polyline_dist(alat, alon, blat, blon):
    """Min distance in metres between two polylines (numpy arrays, at least one point each)."""
    lat0, lon0 = float(np.mean(alat)), float(np.mean(alon))
    ax, ay = _xy(alat, alon, lat0, lon0)
    bx, by = _xy(blat, blon, lat0, lon0)
    if len(ax) == 1:
        ax, ay = np.repeat(ax, 2), np.repeat(ay, 2)
    if len(bx) == 1:
        bx, by = np.repeat(bx, 2), np.repeat(by, 2)
    best = math.inf
    step = max(1, 200000 // max(1, len(bx)))            # bound the broadcast size
    for i in range(0, len(ax) - 1, step):
        j = min(len(ax) - 1, i + step)
        d = _seg_seg_min_dist(ax[i:j], ay[i:j], ax[i + 1:j + 1], ay[i + 1:j + 1], bx[:-1], by[:-1], bx[1:], by[1:])
        best = min(best, float(d.min()))
        if best <= 0.0:
            break
    return best


def polyline_hits_bbox(wlat, wlon, s, w, n, e):
    """True if any vertex is inside the box or any segment crosses it."""
    inside = (wlat >= s) & (wlat <= n) & (wlon >= w) & (wlon <= e)
    if inside.any():
        return True
    if len(wlat) < 2:
        return False
    y1, y2, x1, x2 = wlat[:-1], wlat[1:], wlon[:-1], wlon[1:]
    maybe = ~(((y1 < s) & (y2 < s)) | ((y1 > n) & (y2 > n)) | ((x1 < w) & (x2 < w)) | ((x1 > e) & (x2 > e)))
    if not maybe.any():
        return False
    y1, y2, x1, x2 = y1[maybe], y2[maybe], x1[maybe], x2[maybe]

    def crosses(px, py, qx, qy):
        o1 = (x2 - x1) * (py - y1) - (y2 - y1) * (px - x1)
        o2 = (x2 - x1) * (qy - y1) - (y2 - y1) * (qx - x1)
        o3 = (qx - px) * (y1 - py) - (qy - py) * (x1 - px)
        o4 = (qx - px) * (y2 - py) - (qy - py) * (x2 - px)
        return ((o1 * o2 <= 0) & (o3 * o4 <= 0)).any()

    return bool(crosses(w, s, e, n) or crosses(w, n, e, s))


# --------------------------------------------------------------------------------------
# OSM data
# --------------------------------------------------------------------------------------
class NodeView:
    """Immutable snapshot of all nodes (PBF + extra_nodes.json) with a grid index."""

    CELL = 0.002  # degrees

    def __init__(self, ids, lat, lon, tags_by_id):
        order = np.argsort(ids, kind="stable")
        self.ids, self.lat, self.lon = ids[order], lat[order], lon[order]
        self.tags_by_index = {}
        pos = np.searchsorted(self.ids, np.fromiter(tags_by_id.keys(), dtype=np.int64, count=len(tags_by_id)))
        for p, tags in zip(pos.tolist(), tags_by_id.values()):
            self.tags_by_index[p] = tags
        self.tagged_idx = np.array(sorted(self.tags_by_index), dtype=np.int64)
        self.all_idx = np.arange(len(self.ids), dtype=np.int64)
        self.lat0, self.lon0 = float(self.lat.min()), float(self.lon.min())
        ci = np.floor((self.lat - self.lat0) / self.CELL).astype(np.int64)
        cj = np.floor((self.lon - self.lon0) / self.CELL).astype(np.int64)
        self.ni, self.nj = int(ci.max()) + 1, int(cj.max()) + 1
        key = ci * self.nj + cj
        srt = np.argsort(key, kind="stable")
        uniq, start = np.unique(key[srt], return_index=True)
        bounds = list(start.tolist()) + [len(srt)]
        self.cells = {int(k): srt[bounds[i]:bounds[i + 1]] for i, k in enumerate(uniq.tolist())}

    def index_of(self, node_ids):
        """Indexes for node ids; -1 where the id is unknown."""
        arr = np.asarray(node_ids, dtype=np.int64)
        pos = np.searchsorted(self.ids, arr)
        pos[pos >= len(self.ids)] = 0
        return np.where(self.ids[pos] == arr, pos, -1)

    def candidates(self, s, w, n, e, radius):
        """Node indexes in the grid cells touched by the box grown by `radius` metres."""
        dlat = radius / M_PER_DEG
        dlon = radius / (M_PER_DEG * max(0.01, math.cos(math.radians((s + n) / 2.0))))
        i0 = max(0, int(math.floor((s - dlat - self.lat0) / self.CELL)))
        i1 = min(self.ni - 1, int(math.floor((n + dlat - self.lat0) / self.CELL)))
        j0 = max(0, int(math.floor((w - dlon - self.lon0) / self.CELL)))
        j1 = min(self.nj - 1, int(math.floor((e + dlon - self.lon0) / self.CELL)))
        if i1 < i0 or j1 < j0:
            return None
        if (i1 - i0 + 1) * (j1 - j0 + 1) > 4000:
            return self.all_idx
        parts = []
        for i in range(i0, i1 + 1):
            base = i * self.nj
            for j in range(j0, j1 + 1):
                c = self.cells.get(base + j)
                if c is not None:
                    parts.append(c)
        if not parts:
            return None
        return parts[0] if len(parts) == 1 else np.concatenate(parts)

    def around(self, radius, coords):
        """Sorted indexes of nodes within `radius` metres of the point / polyline `coords`."""
        if len(coords) == 1:
            segs = [(coords[0], coords[0])]
        else:
            segs = list(zip(coords[:-1], coords[1:]))
        hits = []
        for (la1, lo1), (la2, lo2) in segs:
            cand = self.candidates(min(la1, la2), min(lo1, lo2), max(la1, la2), max(lo1, lo2), radius)
            if cand is None:
                continue
            d = dist_points_to_segment(self.lat[cand], self.lon[cand], la1, lo1, la2, lo2)
            sel = cand[d <= radius]
            if len(sel):
                hits.append(sel)
        if not hits:
            return np.empty(0, dtype=np.int64)
        return np.unique(np.concatenate(hits))


class OsmData:
    def __init__(self, pbf_path: Path):
        import osmium

        t0 = time.time()
        reader = osmium.io.Reader(str(pbf_path))
        header = reader.header()
        self.timestamp = header.get("osmosis_replication_timestamp") or header.get("timestamp") or ""
        reader.close()
        ids, lats, lons = [], [], []
        self.base_tags = {}
        raw_ways = []
        for obj in osmium.FileProcessor(str(pbf_path)):
            if obj.is_node():
                if not obj.location.valid():
                    continue
                ids.append(obj.id)
                lats.append(obj.lat)
                lons.append(obj.lon)
                if len(obj.tags):
                    self.base_tags[obj.id] = {t.k: t.v for t in obj.tags}
            elif obj.is_way():
                raw_ways.append((obj.id, [n.ref for n in obj.nodes], {t.k: t.v for t in obj.tags}))
        self.base_ids = np.array(ids, dtype=np.int64)
        self.base_lat = np.array(lats, dtype=np.float64)
        self.base_lon = np.array(lons, dtype=np.float64)
        self.base_id_set = set(ids)
        base = NodeView(self.base_ids, self.base_lat, self.base_lon, {})
        self.ways = []
        self.ways_missing_nodes = 0
        for wid, refs, tags in raw_ways:
            idx = base.index_of(refs) if refs else np.empty(0, dtype=np.int64)
            ok = idx >= 0
            if not ok.all():
                self.ways_missing_nodes += 1
                refs = [r for r, keep in zip(refs, ok.tolist()) if keep]
                idx = idx[ok]
            if len(idx) == 0:
                continue
            wlat, wlon = base.lat[idx], base.lon[idx]
            self.ways.append({"id": wid, "refs": refs, "tags": tags, "lat": wlat, "lon": wlon,
                              "bbox": (float(wlat.min()), float(wlon.min()), float(wlat.max()), float(wlon.max()))})
        self.ways.sort(key=lambda w: w["id"])
        self.way_tagged = [i for i, w in enumerate(self.ways) if w["tags"]]
        self._extra_lock = threading.Lock()
        self._extra_sig = None
        self.extra_nodes = []
        self.extra_problems = []
        self.nodes = None
        self.refresh_extra(force=True)
        self.load_seconds = time.time() - t0

    # -- extra (synthetic) nodes -------------------------------------------------------
    def refresh_extra(self, force=False):
        """(Re)load extra_nodes.json when it changed; cheap enough to call per request."""
        try:
            st = EXTRA_NODES_PATH.stat()
            sig = (st.st_mtime_ns, st.st_size)
        except OSError:
            sig = None
        if not force and sig == self._extra_sig:
            return
        with self._extra_lock:
            if not force and sig == self._extra_sig:
                return
            extra, problems = [], []
            if sig is not None:
                try:
                    raw = json.loads(EXTRA_NODES_PATH.read_text(encoding="utf-8"))
                    if not isinstance(raw, list):
                        raise ValueError("top level must be a JSON list")
                    seen = set()
                    for i, item in enumerate(raw):
                        try:
                            nid, lat, lon = int(item["id"]), float(item["lat"]), float(item["lon"])
                            tags = {str(k): str(v) for k, v in dict(item.get("tags") or {}).items()}
                        except Exception as exc:  # noqa: BLE001
                            problems.append("entry %d ignored: %s" % (i, exc))
                            continue
                        if nid in seen or nid in self.base_id_set:
                            problems.append("entry %d ignored: id %d already exists" % (i, nid))
                            continue
                        if not (-90 <= lat <= 90 and -180 <= lon <= 180):
                            problems.append("entry %d ignored: coordinate out of range" % i)
                            continue
                        seen.add(nid)
                        extra.append({"id": nid, "lat": lat, "lon": lon, "tags": tags})
                except Exception as exc:  # noqa: BLE001
                    problems.append("extra_nodes.json not loaded: %s" % exc)
                    extra = []
            ids = np.concatenate([self.base_ids, np.array([e["id"] for e in extra], dtype=np.int64)])
            lat = np.concatenate([self.base_lat, np.array([e["lat"] for e in extra], dtype=np.float64)])
            lon = np.concatenate([self.base_lon, np.array([e["lon"] for e in extra], dtype=np.float64)])
            tags = dict(self.base_tags)
            for e in extra:
                tags[e["id"]] = e["tags"]
            self.nodes = NodeView(ids, lat, lon, tags)
            self.extra_nodes, self.extra_problems, self._extra_sig = extra, problems, sig
            log_line("extra_nodes: %d loaded%s" % (len(extra), ("; " + "; ".join(problems)) if problems else ""))


# --------------------------------------------------------------------------------------
# Overpass QL subset
# --------------------------------------------------------------------------------------
class OverpassError(Exception):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


SUPPORTED_NOTE = ("Supported subset: [out:json] settings; node/way statements with (around:R,lat,lon[,lat,lon...]), "
                  "(S,W,N,E), (id) filters and tag filters [k], [!k], [k=v], [k!=v], [k~\"re\"], [k!~\"re\"]; "
                  "named sets (->.name, node.name[...]); unions ( ... ); out [ids|skel|body|tags] [geom|bb|center] [qt|asc] [N].")

_BARE = re.compile(r"[^\s\[\]\(\)=!~,;\"']+")
_NUM = re.compile(r"[+-]?(?:\d+\.?\d*(?:[eE][+-]?\d+)?|\.\d+(?:[eE][+-]?\d+)?)")
_NAME = re.compile(r"[A-Za-z_][A-Za-z0-9_]*")
_OUT_WORD = re.compile(r"out\b")
_DIGITS = re.compile(r"\d+")
_UNSUPPORTED_TYPES = {"rel", "relation", "nwr", "nw", "nr", "wr", "area", "derived", "is_in", "foreach", "for",
                      "if", "complete", "retro", "compare", "convert", "make", "timeline", "local", "map_to_area"}


class TagFilter:
    """One [..] clause. op in: has, nothas, eq, ne, re, nre, keyre"""

    def __init__(self, op, key, value=None, icase=False):
        self.op, self.key, self.value = op, key, value
        self.positive = op in ("has", "eq", "re", "keyre")
        if op in ("re", "nre", "keyre"):
            flags = re.IGNORECASE if icase else 0
            try:
                self.rx = re.compile(value, flags)
                self.krx = re.compile(key, flags) if op == "keyre" else None
            except re.error as exc:
                raise OverpassError("invalid regular expression in tag filter [%s~%s]: %s" % (key, value, exc))

    def match(self, tags):
        op = self.op
        if op == "has":
            return self.key in tags
        if op == "nothas":
            return self.key not in tags
        if op == "eq":
            return tags.get(self.key) == self.value
        if op == "ne":
            return tags.get(self.key) != self.value
        if op == "re":
            v = tags.get(self.key)
            return v is not None and self.rx.search(v) is not None
        if op == "nre":
            v = tags.get(self.key)
            return v is None or self.rx.search(v) is None
        return any(self.krx.search(k) and self.rx.search(v) for k, v in tags.items())


class QLParser:
    def __init__(self, text):
        self.s, self.i, self.n = text, 0, len(text)

    # -- low level ---------------------------------------------------------------------
    def fail(self, what):
        line = self.s.count("\n", 0, self.i) + 1
        near = self.s[self.i:self.i + 40].replace("\n", " ")
        raise OverpassError("line %d: %s (near '%s')" % (line, what, near))

    def ws(self):
        s, n = self.s, self.n
        while self.i < n:
            c = s[self.i]
            if c.isspace():
                self.i += 1
            elif s.startswith("//", self.i):
                j = s.find("\n", self.i)
                self.i = n if j < 0 else j + 1
            elif s.startswith("/*", self.i):
                j = s.find("*/", self.i + 2)
                if j < 0:
                    self.fail("unterminated comment")
                self.i = j + 2
            else:
                break

    def peek(self):
        self.ws()
        return self.s[self.i] if self.i < self.n else ""

    def eat(self, tok):
        self.ws()
        if self.s.startswith(tok, self.i):
            self.i += len(tok)
            return True
        return False

    def expect(self, tok):
        if not self.eat(tok):
            self.fail("parse error: expected '%s'" % tok)

    def regex(self, rx):
        self.ws()
        m = rx.match(self.s, self.i)
        if not m:
            return None
        self.i = m.end()
        return m.group(0)

    def number(self, what="number"):
        tok = self.regex(_NUM)
        if tok is None:
            self.fail("parse error: expected %s" % what)
        return float(tok)

    def string(self, what="string"):
        """Quoted string (with backslash escapes) or bare token."""
        c = self.peek()
        if c in "\"'":
            self.i += 1
            out = []
            while True:
                if self.i >= self.n:
                    self.fail("unterminated string")
                ch = self.s[self.i]
                self.i += 1
                if ch == c:
                    return "".join(out)
                if ch == "\\" and self.i < self.n:
                    nxt = self.s[self.i]
                    self.i += 1
                    if nxt == "n":
                        out.append("\n")
                    elif nxt == "t":
                        out.append("\t")
                    elif nxt == "u" and re.match(r"[0-9a-fA-F]{4}", self.s[self.i:self.i + 4] or ""):
                        out.append(chr(int(self.s[self.i:self.i + 4], 16)))
                        self.i += 4
                    else:
                        out.append(nxt)      # \" \\ \' and, as in Overpass, any other escaped char
                else:
                    out.append(ch)
        tok = self.regex(_BARE)
        if tok is None:
            self.fail("parse error: expected %s" % what)
        return tok

    def set_name(self):
        name = self.regex(_NAME)
        if name is None:
            self.fail("parse error: expected a set name after '.'")
        return name

    # -- grammar -----------------------------------------------------------------------
    def parse(self):
        settings = {}
        if self.peek() == "[":
            while self.eat("["):
                end = self.s.find("]", self.i)
                if end < 0:
                    self.fail("parse error: unterminated setting")
                body = self.s[self.i:end].strip()
                self.i = end + 1
                key, _, val = body.partition(":")
                settings[key.strip().lower()] = val.strip()
            self.expect(";")
        fmt = settings.get("out", "xml")
        if fmt != "json":
            raise OverpassError("unsupported output format [out:%s]: this mock only produces [out:json]" % fmt)
        for key in settings:
            if key not in ("out", "timeout", "maxsize", "bbox"):
                raise OverpassError("unsupported setting [%s:...]" % key)
        if "bbox" in settings:
            try:
                box = [float(v) for v in settings["bbox"].split(",")]
                assert len(box) == 4
            except Exception:  # noqa: BLE001
                raise OverpassError("invalid global [bbox:south,west,north,east] setting")
            settings["bbox"] = box
        statements = []
        while self.peek():
            statements.append(self.statement(top=True))
        return settings, statements

    def into(self):
        if self.eat("->"):
            self.expect(".")
            return self.set_name()
        return None

    def statement(self, top):
        c = self.peek()
        if c == "(":
            self.i += 1
            members = []
            while self.peek() != ")":
                if not self.peek():
                    self.fail("parse error: union is not closed with ')'")
                members.append(self.statement(top=False))
            self.i += 1
            st = {"kind": "union", "members": members, "into": self.into()}
            self.expect(";")
            return st
        if c == ".":
            self.i += 1
            name = self.set_name()
            if self.regex(_OUT_WORD) is not None:           # .name out ...;
                return self.out_statement(name)
            st = {"kind": "item", "name": name, "into": self.into()}
            self.expect(";")
            return st
        if c in "<>":
            self.fail("unsupported: recurse statements (>, <, >>, <<)")
        if c == "{":
            self.fail("unsupported: Overpass Turbo macros such as {{bbox}}")
        word = self.regex(_NAME)
        if word is None:
            self.fail("parse error: unexpected input")
        if word == "out":
            return self.out_statement("_")
        if word in ("node", "way"):
            return self.query(word)
        if word in _UNSUPPORTED_TYPES:
            self.fail("unsupported: '%s' statements (only node and way are implemented)" % word)
        self.fail("unsupported or unknown statement '%s'" % word)

    def query(self, typ):
        st = {"kind": "query", "type": typ, "inputs": [], "tags": [], "around": [], "bbox": [], "ids": None, "into": None}
        while True:
            c = self.peek()
            if c == ".":
                self.i += 1
                st["inputs"].append(self.set_name())
            elif c == "[":
                self.i += 1
                st["tags"].append(self.tag_filter())
                self.expect("]")
            elif c == "(":
                self.i += 1
                self.paren_filter(st)
                self.expect(")")
            else:
                break
        st["into"] = self.into()
        self.expect(";")
        return st

    def tag_filter(self):
        if self.eat("~"):                                   # [~"keyregex"~"valueregex"]
            key = self.string("key regex")
            self.expect("~")
            val = self.string("value regex")
            icase = self._icase()
            return TagFilter("keyre", key, val, icase)
        if self.peek() == "!":
            self.i += 1
            return TagFilter("nothas", self.string("tag key"))
        key = self.string("tag key")
        if self.eat("!="):
            return TagFilter("ne", key, self.string("tag value"))
        if self.eat("!~"):
            val = self.string("regular expression")
            return TagFilter("nre", key, val, self._icase())
        if self.eat("="):
            return TagFilter("eq", key, self.string("tag value"))
        if self.eat("~"):
            val = self.string("regular expression")
            return TagFilter("re", key, val, self._icase())
        return TagFilter("has", key)

    def _icase(self):
        if self.eat(","):
            flag = self.regex(_NAME)
            if flag != "i":
                self.fail("unsupported regular expression flag (only ',i')")
            return True
        return False

    def paren_filter(self, st):
        if self.peek() == "{":
            self.fail("unsupported: Overpass Turbo macros such as {{bbox}}")
        word = self.regex(_NAME)
        if word == "around":
            if self.eat("."):
                self.fail("unsupported: (around.<set>:R), only (around:R,lat,lon[,lat,lon...]) is implemented")
            self.expect(":")
            radius = self.number("radius")
            nums = []
            while self.eat(","):
                nums.append(self.number("coordinate"))
            if not nums:
                self.fail("unsupported: (around:R) without coordinates (relative to the default set)")
            if len(nums) % 2:
                self.fail("around: coordinates must come in lat,lon pairs")
            coords = [(nums[k], nums[k + 1]) for k in range(0, len(nums), 2)]
            for la, lo in coords:
                if not (-90.0 <= la <= 90.0 and -180.0 <= lo <= 180.0):
                    self.fail("around: coordinate out of range (%s,%s); order is lat,lon" % (la, lo))
            st["around"].append((radius, coords))
            return
        if word == "id":
            self.expect(":")
            ids = [int(self.number("id"))]
            while self.eat(","):
                ids.append(int(self.number("id")))
            st["ids"] = set(ids) if st["ids"] is None else (st["ids"] & set(ids))
            return
        if word is not None:
            self.fail("unsupported filter (%s...)" % word)
        first = self.number("bounding box or id")
        if self.peek() == ")":
            st["ids"] = {int(first)} if st["ids"] is None else (st["ids"] & {int(first)})
            return
        box = [first]
        for _ in range(3):
            self.expect(",")
            box.append(self.number("bounding box value"))
        s, w, n, e = box
        if not (-90.0 <= s <= 90.0 and -90.0 <= n <= 90.0 and -180.0 <= w <= 180.0 and -180.0 <= e <= 180.0):
            self.fail("bounding box out of range; order is (south,west,north,east)")
        if s > n:
            self.fail("bounding box has south > north; order is (south,west,north,east)")
        st["bbox"].append((s, w, n, e))

    def out_statement(self, source):
        st = {"kind": "out", "from": source, "verbosity": "body", "geom": False, "bb": False, "center": False, "limit": None}
        while self.peek() and self.peek() != ";":
            num = self.regex(_DIGITS)
            if num is not None:
                st["limit"] = int(num)
                continue
            word = self.regex(_NAME)
            if word is None:
                self.fail("parse error in out statement")
            if word in ("ids", "skel", "body", "tags"):
                st["verbosity"] = word
            elif word == "geom":
                if self.peek() == "(":
                    self.fail("unsupported: out geom(bbox)")
                st["geom"] = True
            elif word in ("bb", "center"):
                st[word] = True
            elif word in ("qt", "asc"):
                pass
            else:
                self.fail("unsupported out mode '%s'" % word)
        self.expect(";")
        return st


class OverpassEngine:
    def __init__(self, data: OsmData):
        self.data = data

    def run(self, query: str):
        settings, statements = QLParser(query).parse()
        self.data.refresh_extra()
        ctx = {"nodes": self.data.nodes, "sets": {}, "elements": [], "gbbox": settings.get("bbox")}
        for st in statements:
            self.execute(st, ctx)
        return {
            "version": 0.6,
            "generator": "stage-notes-mock",
            "osm3s": {"timestamp_osm_base": self.data.timestamp,
                      "copyright": "The data included in this document is from www.openstreetmap.org. "
                                   "The data is made available under ODbL."},
            "elements": ctx["elements"],
        }

    # sets are pairs (sorted numpy array of node indexes, sorted list of way indexes)
    def execute(self, st, ctx):
        kind = st["kind"]
        empty = (np.empty(0, dtype=np.int64), [])
        if kind == "query":
            res = self.query(st, ctx)
            ctx["sets"][st["into"] or "_"] = res
            return res
        if kind == "union":
            nodes, ways = [], set()
            for member in st["members"]:
                if member["kind"] == "out":
                    raise OverpassError("unsupported: out statement inside a union")
                n_idx, w_idx = self.execute(member, ctx)
                nodes.append(n_idx)
                ways.update(w_idx)
            res = (np.unique(np.concatenate(nodes)) if nodes else empty[0], sorted(ways))
            ctx["sets"][st["into"] or "_"] = res
            return res
        if kind == "item":
            res = ctx["sets"].get(st["name"], empty)
            if st["into"]:
                ctx["sets"][st["into"]] = res
            return res
        self.emit(st, ctx)
        return empty

    def query(self, st, ctx):
        nv, ways = ctx["nodes"], self.data.ways
        boxes = list(st["bbox"])
        if ctx["gbbox"]:
            boxes.append(tuple(ctx["gbbox"]))
        if st["type"] == "node":
            if st["inputs"]:
                idx = None
                for name in st["inputs"]:
                    part = ctx["sets"].get(name, (np.empty(0, dtype=np.int64), []))[0]
                    idx = part if idx is None else np.intersect1d(idx, part, assume_unique=True)
            else:
                idx = nv.all_idx
            if st["ids"] is not None and len(idx):
                idx = idx[np.isin(nv.ids[idx], np.fromiter(st["ids"], dtype=np.int64, count=len(st["ids"])))]
            if st["tags"] and len(idx):
                pool = idx
                if any(f.positive for f in st["tags"]):
                    pool = np.intersect1d(idx, nv.tagged_idx, assume_unique=True)
                tags_of, flt, none = nv.tags_by_index, st["tags"], {}
                keep = [i for i in pool.tolist() if all(f.match(tags_of.get(i, none)) for f in flt)]
                idx = np.array(keep, dtype=np.int64)
            for s, w, n, e in boxes:
                if len(idx):
                    la, lo = nv.lat[idx], nv.lon[idx]
                    idx = idx[(la >= s) & (la <= n) & (lo >= w) & (lo <= e)]
            for radius, coords in st["around"]:
                if len(idx):
                    if len(idx) > 2000:
                        idx = np.intersect1d(idx, nv.around(radius, coords), assume_unique=True)
                    else:                    # few candidates left: measure them directly
                        best = np.full(len(idx), np.inf)
                        segs = [(coords[0], coords[0])] if len(coords) == 1 else list(zip(coords[:-1], coords[1:]))
                        for (la1, lo1), (la2, lo2) in segs:
                            best = np.minimum(best, dist_points_to_segment(nv.lat[idx], nv.lon[idx], la1, lo1, la2, lo2))
                        idx = idx[best <= radius]
            return (idx, [])
        # ways
        if st["inputs"]:
            cand = None
            for name in st["inputs"]:
                part = set(ctx["sets"].get(name, (None, []))[1])
                cand = part if cand is None else (cand & part)
            cand = sorted(cand)
        else:
            cand = range(len(ways))
        out = []
        ids, flt = st["ids"], st["tags"]
        arounds = [(r, np.array([c[0] for c in coords]), np.array([c[1] for c in coords])) for r, coords in st["around"]]
        for wi in cand:
            way = ways[wi]
            if ids is not None and way["id"] not in ids:
                continue
            if flt and not all(f.match(way["tags"]) for f in flt):
                continue
            ws, ww, wn, we = way["bbox"]
            ok = True
            for s, w, n, e in boxes:
                if wn < s or ws > n or we < w or ww > e or not polyline_hits_bbox(way["lat"], way["lon"], s, w, n, e):
                    ok = False
                    break
            if not ok:
                continue
            for radius, qlat, qlon in arounds:
                dlat = radius / M_PER_DEG
                dlon = radius / (M_PER_DEG * max(0.01, math.cos(math.radians((ws + wn) / 2.0))))
                if (qlat.max() < ws - dlat or qlat.min() > wn + dlat or qlon.max() < ww - dlon or qlon.min() > we + dlon):
                    ok = False
                    break
                if len(qlat) == 1:
                    d = dist_point_to_polyline(float(qlat[0]), float(qlon[0]), way["lat"], way["lon"])
                else:
                    d = polyline_polyline_dist(way["lat"], way["lon"], qlat, qlon)
                if d > radius:
                    ok = False
                    break
            if ok:
                out.append(wi)
        return (np.empty(0, dtype=np.int64), out)

    def emit(self, st, ctx):
        nv, ways = ctx["nodes"], self.data.ways
        n_idx, w_idx = ctx["sets"].get(st["from"], (np.empty(0, dtype=np.int64), []))
        verb, limit = st["verbosity"], st["limit"]
        out = ctx["elements"]
        count = 0
        for i in n_idx.tolist():                      # node indexes are already in id order
            if limit is not None and count >= limit:
                return
            el = {"type": "node", "id": int(nv.ids[i])}
            if verb != "ids" and verb != "tags":
                el["lat"] = round(float(nv.lat[i]), 7)
                el["lon"] = round(float(nv.lon[i]), 7)
            if verb in ("body", "tags"):
                tags = nv.tags_by_index.get(i)
                if tags:
                    el["tags"] = tags
            out.append(el)
            count += 1
        for wi in w_idx:
            if limit is not None and count >= limit:
                return
            way = ways[wi]
            el = {"type": "way", "id": way["id"]}
            s, w, n, e = way["bbox"]
            if st["geom"] or st["bb"]:
                el["bounds"] = {"minlat": round(s, 7), "minlon": round(w, 7), "maxlat": round(n, 7), "maxlon": round(e, 7)}
            if st["center"] and not st["geom"]:
                el["center"] = {"lat": round((s + n) / 2.0, 7), "lon": round((w + e) / 2.0, 7)}
            if verb in ("skel", "body"):
                el["nodes"] = way["refs"]
            if st["geom"]:
                el["geometry"] = [{"lat": round(la, 7), "lon": round(lo, 7)}
                                  for la, lo in zip(way["lat"].tolist(), way["lon"].tolist())]
            if verb in ("body", "tags") and way["tags"]:
                el["tags"] = way["tags"]
            out.append(el)
            count += 1


# --------------------------------------------------------------------------------------
# Photon-style geocoder
# --------------------------------------------------------------------------------------
def fold(text: str) -> str:
    text = unicodedata.normalize("NFKD", text)
    text = "".join(ch for ch in text if not unicodedata.combining(ch)).casefold()
    text = text.replace("\u2019", "'").replace("\u02bc", "'").replace("`", "'")
    return re.sub(r"[\s,;\-_/]+", " ", text).strip()


class Geocoder:
    PLACE_TYPE = {"city": "city", "town": "city", "village": "city", "municipality": "city",
                  "hamlet": "locality", "isolated_dwelling": "locality", "locality": "locality",
                  "suburb": "district", "quarter": "district", "neighbourhood": "district",
                  "country": "country", "state": "state", "region": "state", "county": "county"}
    PLACE_RANK = {"country": 0, "city": 1, "town": 2, "village": 3, "suburb": 4, "quarter": 5,
                  "neighbourhood": 5, "hamlet": 6, "isolated_dwelling": 7, "locality": 8}
    POI_KEYS = ("mountain_pass", "natural", "tourism", "amenity", "shop", "leisure", "sport", "historic",
                "aerialway", "railway", "man_made")

    def __init__(self, data: OsmData):
        base = data.base_tags
        coords = dict(zip(data.base_ids.tolist(), zip(data.base_lat.tolist(), data.base_lon.tolist())))
        self.entries = []
        self.towns, self.settlements = [], []
        named_nodes = []
        for nid, tags in base.items():
            name = tags.get("name")
            if not name:
                continue
            lat, lon = coords[nid]
            named_nodes.append((nid, tags, name, lat, lon))
        for nid, tags, name, lat, lon in named_nodes:
            place = tags.get("place")
            if place in ("town", "city"):
                self.towns.append((name, lat, lon))
            if place in ("town", "city", "village"):
                self.settlements.append((name, lat, lon))
        for nid, tags, name, lat, lon in named_nodes:
            place = tags.get("place")
            if place:
                props = {"osm_id": nid, "osm_type": "N", "osm_key": "place", "osm_value": place, "name": name,
                         "type": self.PLACE_TYPE.get(place, "locality")}
                if place != "country":
                    self._locate(props, lat, lon, own=name,
                                 level="town" if place in ("town", "city") else "village" if place == "village" else "other")
                self._add(0, self.PLACE_RANK.get(place, 9), name, [name], lat, lon, props)
                continue
            for key in self.POI_KEYS:
                if key in tags:
                    props = {"osm_id": nid, "osm_type": "N", "osm_key": key, "osm_value": tags[key], "name": name, "type": "house"}
                    self._locate(props, lat, lon, own=name)
                    self._add(2, 0, name, [name], lat, lon, props)
                    break
        groups = {}
        for way in data.ways:
            tags = way["tags"]
            hw = tags.get("highway")
            if not hw or hw in ("construction", "proposed"):
                continue
            name, ref = tags.get("name"), tags.get("ref")
            label = name or ref
            if not label:
                continue
            mid = len(way["lat"]) // 2
            lat, lon = float(way["lat"][mid]), float(way["lon"][mid])
            city = self._nearest(self.settlements, lat, lon)
            g = groups.setdefault((fold(label), city), {"label": label, "refs": set(), "ways": [], "city": city})
            g["ways"].append(way)
            if ref and name:
                g["refs"].add(ref)
        for (_, city), g in groups.items():
            rep = max(g["ways"], key=lambda w: len(w["lat"]))
            mid = len(rep["lat"]) // 2
            lat, lon = float(rep["lat"][mid]), float(rep["lon"][mid])
            s = min(w["bbox"][0] for w in g["ways"])
            w_ = min(w["bbox"][1] for w in g["ways"])
            n = max(w["bbox"][2] for w in g["ways"])
            e = max(w["bbox"][3] for w in g["ways"])
            props = {"osm_id": rep["id"], "osm_type": "W", "osm_key": "highway", "osm_value": rep["tags"]["highway"],
                     "name": g["label"], "type": "street", "extent": [round(w_, 7), round(n, 7), round(e, 7), round(s, 7)]}
            self._locate(props, lat, lon, own=g["label"])
            self._add(1, 0, g["label"], [g["label"]] + sorted(g["refs"]), lat, lon, props)
        for way in data.ways:                        # named non-road ways (lifts, lakes, buildings...) as POIs
            tags = way["tags"]
            name = tags.get("name")
            if not name or "highway" in tags:
                continue
            for key in self.POI_KEYS + ("piste:type", "building", "landuse", "waterway"):
                if key in tags:
                    s, w_, n, e = way["bbox"]
                    lat, lon = (s + n) / 2.0, (w_ + e) / 2.0
                    props = {"osm_id": way["id"], "osm_type": "W", "osm_key": key, "osm_value": tags[key], "name": name,
                             "type": "house", "extent": [round(w_, 7), round(n, 7), round(e, 7), round(s, 7)]}
                    self._locate(props, lat, lon, own=name)
                    self._add(2, 1, name, [name], lat, lon, props)
                    break
        self.road_ways = [w for w in data.ways if w["tags"].get("highway") and (w["tags"].get("name") or w["tags"].get("ref"))]

    def _nearest(self, places, lat, lon):
        best, best_d = None, math.inf
        for name, la, lo in places:
            d = haversine_m(lat, lon, la, lo)
            if d < best_d:
                best, best_d = name, d
        return best

    def _locate(self, props, lat, lon, own, level="other"):
        """Add city / state without repeating a name. Approximation: the parish is taken to be the
        nearest place=town (the seven parish seats), the city the nearest town or village."""
        parish = self._nearest(self.towns, lat, lon)
        if level == "town":
            city = None
        elif level == "village":
            city = parish
        else:
            city = self._nearest(self.settlements, lat, lon)
        if city and city != own:
            props["city"] = city
        if parish and parish != own and parish != props.get("city"):
            props["state"] = parish
        props["country"] = "Andorra"
        props["countrycode"] = "AD"

    def _add(self, tier, rank, name, texts, lat, lon, props):
        full = fold(" ".join([name, props.get("city", ""), props.get("state", ""), "Andorra AD"]))
        self.entries.append({"tier": tier, "rank": rank, "name": name, "texts": [fold(t) for t in texts], "full": full,
                             "lat": lat, "lon": lon, "props": props})

    @staticmethod
    def _feature(entry):
        return {"type": "Feature", "geometry": {"type": "Point", "coordinates": [round(entry["lon"], 7), round(entry["lat"], 7)]},
                "properties": entry["props"]}

    def search(self, q, limit=15, lat=None, lon=None):
        fq = fold(q)
        if not fq:
            return []
        tokens = fq.split()
        found = []
        for e in self.entries:
            best = None
            for k, t in enumerate(e["texts"]):
                p = t.find(fq)
                if p < 0:
                    continue
                r = 0 if t == fq else 1 if p == 0 else 2 if t[p - 1] == " " else 3
                if k:
                    r += 0.5                         # texts[1:] are road refs: just below a name match
                best = r if best is None else min(best, r)
            if best is None and len(tokens) > 1:
                if all(tok in e["full"] for tok in tokens) and any(tok in t for tok in tokens for t in e["texts"]):
                    best = 4
            if best is None:
                continue
            dist = haversine_m(lat, lon, e["lat"], e["lon"]) if lat is not None and lon is not None else 0.0
            found.append(((e["tier"], best, e["rank"], dist, e["name"]), e))
        found.sort(key=lambda item: item[0])
        return [self._feature(e) for _, e in found[:limit]]

    def reverse(self, lat, lon, limit=1):
        best = []
        for way in self.road_ways:
            s, w, n, e = way["bbox"]
            if lat < s - 0.003 or lat > n + 0.003 or lon < w - 0.004 or lon > e + 0.004:
                continue
            d = dist_point_to_polyline(lat, lon, way["lat"], way["lon"])
            if d <= 150.0:
                best.append((d, way))
        feats = []
        for d, way in sorted(best, key=lambda x: x[0]):
            label = way["tags"].get("name") or way["tags"].get("ref")
            if any(f["properties"]["name"] == label for f in feats):
                continue
            props = {"osm_id": way["id"], "osm_type": "W", "osm_key": "highway", "osm_value": way["tags"]["highway"],
                     "name": label, "type": "street"}
            self._locate(props, lat, lon, own=label)
            mid = len(way["lat"]) // 2
            feats.append({"type": "Feature", "geometry": {"type": "Point", "coordinates": [round(float(way["lon"][mid]), 7), round(float(way["lat"][mid]), 7)]},
                          "properties": props})
            if len(feats) >= limit:
                return feats
        places = [e for e in self.entries if e["tier"] == 0 and e["props"]["osm_value"] != "country"]
        places.sort(key=lambda e: haversine_m(lat, lon, e["lat"], e["lon"]))
        for e in places[:max(0, limit - len(feats))]:
            feats.append(self._feature(e))
        return feats


# --------------------------------------------------------------------------------------
# Open-Meteo style weather (canned)
# --------------------------------------------------------------------------------------
WEATHER_UNITS = {
    "temperature_2m": "°C", "apparent_temperature": "°C", "dew_point_2m": "°C", "relative_humidity_2m": "%",
    "precipitation": "mm", "rain": "mm", "showers": "mm", "snowfall": "cm", "snow_depth": "m",
    "weather_code": "wmo code", "cloud_cover": "%", "pressure_msl": "hPa", "surface_pressure": "hPa",
    "wind_speed_10m": "km/h", "wind_gusts_10m": "km/h", "wind_direction_10m": "°", "visibility": "m", "is_day": "",
}
WEATHER_BASE = {
    "temperature_2m": -3.4, "apparent_temperature": -8.1, "dew_point_2m": -5.4, "relative_humidity_2m": 86,
    "precipitation": 0.0, "rain": 0.0, "showers": 0.0, "snowfall": 0.21, "snow_depth": 0.35,
    "weather_code": 71, "cloud_cover": 100, "pressure_msl": 1012.4, "surface_pressure": 897.3,
    "wind_speed_10m": 13.2, "wind_gusts_10m": 27.0, "wind_direction_10m": 315, "visibility": 4200.0, "is_day": 1,
}
WEATHER_SCENARIOS = {
    "snow": {},
    "clear": {"temperature_2m": 14.2, "apparent_temperature": 13.1, "dew_point_2m": 2.0, "relative_humidity_2m": 44,
              "snowfall": 0.0, "snow_depth": 0.0, "weather_code": 0, "cloud_cover": 5, "pressure_msl": 1024.1,
              "wind_speed_10m": 6.5, "wind_gusts_10m": 14.0, "wind_direction_10m": 200, "visibility": 48000.0},
    "rain": {"temperature_2m": 8.6, "apparent_temperature": 6.0, "dew_point_2m": 7.4, "relative_humidity_2m": 92,
             "precipitation": 2.4, "rain": 2.4, "snowfall": 0.0, "snow_depth": 0.0, "weather_code": 63,
             "wind_speed_10m": 18.4, "wind_gusts_10m": 41.0, "wind_direction_10m": 240, "visibility": 6000.0},
    "fog": {"temperature_2m": 3.1, "apparent_temperature": 1.2, "dew_point_2m": 3.0, "relative_humidity_2m": 99,
            "snowfall": 0.0, "snow_depth": 0.0, "weather_code": 45, "wind_speed_10m": 3.2, "wind_gusts_10m": 7.0,
            "visibility": 150.0},
    "ice": {"temperature_2m": -0.6, "apparent_temperature": -4.9, "dew_point_2m": -1.0, "relative_humidity_2m": 97,
            "precipitation": 0.6, "rain": 0.6, "snowfall": 0.0, "snow_depth": 0.02, "weather_code": 66,
            "wind_speed_10m": 11.0, "wind_gusts_10m": 22.0, "visibility": 3000.0},
    "storm": {"temperature_2m": 16.8, "apparent_temperature": 15.9, "dew_point_2m": 14.9, "relative_humidity_2m": 88,
              "precipitation": 7.8, "rain": 0.0, "showers": 7.8, "snowfall": 0.0, "snow_depth": 0.0, "weather_code": 95,
              "wind_speed_10m": 34.5, "wind_gusts_10m": 72.0, "wind_direction_10m": 180, "visibility": 2500.0},
    "night": {"temperature_2m": 1.5, "apparent_temperature": -1.8, "dew_point_2m": -2.2, "relative_humidity_2m": 76,
              "snowfall": 0.0, "snow_depth": 0.0, "weather_code": 1, "cloud_cover": 20, "wind_speed_10m": 7.9,
              "wind_gusts_10m": 15.5, "visibility": 30000.0, "is_day": 0},
}
WEATHER_STATE = {"scenario": "snow"}
WEATHER_TIME_UTC = (2026, 12, 26, 9, 0)        # canned "now": 2026-12-26T09:00 GMT = 10:00 Europe/Andorra


def meteo_forecast(params):
    """Return (status, payload). Mirrors the Open-Meteo /v1/forecast response for current=..."""
    def one(name, default=None):
        vals = params.get(name)
        return vals[-1] if vals else default

    def bad(reason):
        return 400, {"error": True, "reason": reason}

    try:
        lat, lon = float(one("latitude")), float(one("longitude"))
    except (TypeError, ValueError):
        return bad("Parameter 'latitude' and 'longitude' must be given as single numbers (stage-notes mock: one location only)")
    if not (-90 <= lat <= 90):
        return bad("Latitude must be in range of -90 to 90°. Given: %s." % lat)
    if not (-180 <= lon <= 180):
        return bad("Longitude must be in range of -180 to 180°. Given: %s." % lon)
    hourly = [v.strip() for chunk in params.get("hourly", []) for v in chunk.split(",") if v.strip()]
    if any(v not in ("rain", "snowfall", "precipitation") for v in hourly):
        return bad("stage-notes mock: hourly only knows rain, snowfall and precipitation")
    for block in ("daily", "minutely_15"):
        if one(block):
            return bad("stage-notes mock: '%s' is not implemented, only current=... and hourly=rain,snowfall" % block)
    scenario = one("mock_scenario") or WEATHER_STATE["scenario"]
    if scenario not in WEATHER_SCENARIOS:
        return bad("stage-notes mock: unknown weather scenario '%s' (have: %s)" % (scenario, ", ".join(WEATHER_SCENARIOS)))
    values = dict(WEATHER_BASE)
    values.update(WEATHER_SCENARIOS[scenario])
    units = dict(WEATHER_UNITS)
    t_unit, w_unit, p_unit = one("temperature_unit", "celsius"), one("wind_speed_unit", "kmh"), one("precipitation_unit", "mm")
    if t_unit == "fahrenheit":
        for k in ("temperature_2m", "apparent_temperature", "dew_point_2m"):
            values[k] = round(values[k] * 9 / 5 + 32, 1)
            units[k] = "°F"
    elif t_unit != "celsius":
        return bad("Cannot initialize TemperatureUnit from invalid String value %s for key temperature_unit" % t_unit)
    wind = {"kmh": (1.0, "km/h"), "ms": (1 / 3.6, "m/s"), "mph": (0.621371, "mp/h"), "kn": (0.539957, "kn")}
    if w_unit not in wind:
        return bad("Cannot initialize WindspeedUnit from invalid String value %s for key wind_speed_unit" % w_unit)
    for k in ("wind_speed_10m", "wind_gusts_10m"):
        values[k] = round(values[k] * wind[w_unit][0], 1)
        units[k] = wind[w_unit][1]
    if p_unit == "inch":
        for k in ("precipitation", "rain", "showers", "snowfall"):
            values[k] = round(values[k] / (2.54 if k == "snowfall" else 25.4), 3)
            units[k] = "inch"
    elif p_unit != "mm":
        return bad("Cannot initialize PrecipitationUnit from invalid String value %s for key precipitation_unit" % p_unit)
    tz = one("timezone", "GMT")
    y, mo, d, h, mi = WEATHER_TIME_UTC
    if tz in ("auto", "Europe/Andorra", "Europe/Madrid", "Europe/Paris", "CET"):
        tz_name, abbr, offset = ("Europe/Andorra" if tz == "auto" else tz), "GMT+1", 3600
    elif tz in ("GMT", "UTC"):
        tz_name, abbr, offset = "GMT", "GMT", 0
    else:
        return bad("stage-notes mock: timezone '%s' is not implemented (use auto, GMT or Europe/Andorra)" % tz)
    epoch = calendar.timegm((y, mo, d, h, mi, 0, 0, 0, 0))
    if one("timeformat", "iso8601") == "unixtime":
        now, time_unit = epoch, "unixtime"
    else:
        now, time_unit = time.strftime("%Y-%m-%dT%H:%M", time.gmtime(epoch + offset)), "iso8601"
    out = {"latitude": round(lat, 4), "longitude": round(lon, 4), "generationtime_ms": 0.05,
           "utc_offset_seconds": offset, "timezone": tz_name, "timezone_abbreviation": abbr, "elevation": 1023.0}
    wanted = []
    for chunk in params.get("current", []):
        wanted.extend(v.strip() for v in chunk.split(",") if v.strip())
    if wanted:
        for name in wanted:
            if name not in values:
                return bad("Cannot initialize WeatherVariable from invalid String value %s for key current" % name)
        out["current_units"] = {"time": time_unit, "interval": "seconds"}
        out["current"] = {"time": now, "interval": 900}
        for name in wanted:
            out["current_units"][name] = units[name]
            out["current"][name] = values[name]
    if hourly:
        # the last hours as the app asks for them: the same hourly amount all the way, as the scenario has it now
        try:
            hours = max(1, min(48, int(one("past_hours", "12")) + int(one("forecast_hours", "1"))))
        except ValueError:
            return bad("stage-notes mock: past_hours and forecast_hours must be whole numbers")
        stamps = [time.strftime("%Y-%m-%dT%H:00", time.gmtime(epoch + offset - 3600 * (hours - 1 - i))) for i in range(hours)]
        out["hourly_units"] = {"time": "iso8601"}
        out["hourly"] = {"time": stamps}
        for name in hourly:
            out["hourly_units"][name] = units[name]
            out["hourly"][name] = [values[name]] * hours
    return 200, out


# --------------------------------------------------------------------------------------
# Valhalla
# --------------------------------------------------------------------------------------
VALHALLA_ACTIONS = {
    "route": "route", "locate": "locate", "height": "height", "sources_to_targets": "matrix",
    "optimized_route": "optimized_route", "isochrone": "isochrone", "trace_route": "trace_route",
    "trace_attributes": "trace_attributes", "transit_available": "transit_available",
    "expansion": "expansion", "centroid": "centroid", "status": "status",
}


class ValhallaPool:
    def __init__(self, config_path: Path, size: int = 2):
        import valhalla

        self.error_type = valhalla.ValhallaError
        self.version = valhalla.__version__
        self.pool = queue.Queue()
        for _ in range(size):
            self.pool.put(valhalla.Actor(str(config_path)))

    def call(self, action, request_json: str) -> str:
        actor = self.pool.get()
        try:
            method = getattr(actor, VALHALLA_ACTIONS[action])
            if action == "status" and not request_json:
                return method()
            return method(request_json)
        finally:
            self.pool.put(actor)


def valhalla_error(code, message, http_code, http_message):
    return {"error_code": code, "error": message, "status_code": http_code, "status": http_message}


# --------------------------------------------------------------------------------------
# vector tiles + glyphs
# --------------------------------------------------------------------------------------
class TileStore:
    """All tiles of the (small) .mbtiles file, loaded into memory at start."""

    def __init__(self, path: Path):
        self.path = path
        db = sqlite3.connect("file:%s?mode=ro" % path, uri=True)
        self.meta = dict(db.execute("select name, value from metadata"))
        self.tiles = {}
        for z, x, tms_y, blob in db.execute("select zoom_level, tile_column, tile_row, tile_data from tiles"):
            self.tiles[(z, x, (1 << z) - 1 - tms_y)] = bytes(blob)      # MBTiles rows are TMS (flipped)
        db.close()
        self.count = len(self.tiles)
        self.gzip = any(v[:2] == b"\x1f\x8b" for v in self.tiles.values())
        self.minzoom = int(self.meta.get("minzoom", 0))
        self.maxzoom = int(self.meta.get("maxzoom", 14))
        self.bounds = [float(v) for v in self.meta.get("bounds", "-180,-85.0511,180,85.0511").split(",")]
        try:
            self.vector_layers = json.loads(self.meta.get("json", "{}")).get("vector_layers", [])
        except ValueError:
            self.vector_layers = []

    def tile(self, z, x, y):
        """Tile bytes for XYZ coordinates (as used in URLs), or None."""
        return self.tiles.get((z, x, y))

    def tilejson(self, base_url):
        w, s, e, n = self.bounds
        return {
            "tilejson": "3.0.0",
            "name": "Stage Notes test bed (Andorra)",
            "description": self.meta.get("description", ""),
            "attribution": "<a href=\"https://www.openstreetmap.org/copyright\" target=\"_blank\">&copy; OpenStreetMap contributors</a> (2013 extract, tilemaker OpenMapTiles schema)",
            "scheme": "xyz",
            "format": "pbf",
            "tiles": [base_url + "/planet/{z}/{x}/{y}.pbf"],
            "minzoom": self.minzoom,
            "maxzoom": self.maxzoom,
            "bounds": self.bounds,
            "center": [round((w + e) / 2, 5), round((s + n) / 2, 5), 10],
            "vector_layers": self.vector_layers,
        }


# --------------------------------------------------------------------------------------
# application state
# --------------------------------------------------------------------------------------
class App:
    def __init__(self):
        t0 = time.time()
        self.started = time.time()
        self.osm = OsmData(PBF_PATH)
        self.overpass = OverpassEngine(self.osm)
        self.geocoder = Geocoder(self.osm)
        self.valhalla = ValhallaPool(VALHALLA_CONFIG, size=max(2, min(4, os.cpu_count() or 2)))
        self.tiles = TileStore(MBTILES_PATH)
        self.fonts = sorted(p.name for p in FONTS_DIR.iterdir() if p.is_dir()) if FONTS_DIR.is_dir() else []
        self.boot_seconds = time.time() - t0

    def info(self):
        nv = self.osm.nodes
        hazards = {"highway=speed_camera": 0, "traffic_calming": {}, "railway=level_crossing": 0,
                   "barrier=cattle_grid": 0, "ford": {}}
        for tags in self.osm.base_tags.values():
            if tags.get("highway") == "speed_camera":
                hazards["highway=speed_camera"] += 1
            if "traffic_calming" in tags:
                hazards["traffic_calming"][tags["traffic_calming"]] = hazards["traffic_calming"].get(tags["traffic_calming"], 0) + 1
            if tags.get("railway") == "level_crossing":
                hazards["railway=level_crossing"] += 1
            if tags.get("barrier") == "cattle_grid":
                hazards["barrier=cattle_grid"] += 1
            if "ford" in tags:
                hazards["ford"][tags["ford"]] = hazards["ford"].get(tags["ford"], 0) + 1
        return {
            "ok": True,
            "uptime_s": round(time.time() - self.started, 1),
            "valhalla": {"pyvalhalla": self.valhalla.version, "config": str(VALHALLA_CONFIG)},
            "osm": {"pbf": str(PBF_PATH), "timestamp": self.osm.timestamp, "nodes": int(len(self.osm.base_ids)),
                    "tagged_nodes": len(self.osm.base_tags), "ways": len(self.osm.ways),
                    "ways_with_missing_nodes": self.osm.ways_missing_nodes,
                    "real_hazard_nodes": hazards},
            "extra_nodes": {"file": str(EXTRA_NODES_PATH), "count": len(self.osm.extra_nodes), "problems": self.osm.extra_problems,
                            "total_nodes_served": int(len(nv.ids))},
            "geocoder": {"entries": len(self.geocoder.entries)},
            "tiles": {"mbtiles": str(MBTILES_PATH), "tiles": self.tiles.count, "minzoom": self.tiles.minzoom,
                      "maxzoom": self.tiles.maxzoom, "bounds": self.tiles.bounds, "gzip": self.tiles.gzip,
                      "layers": [l.get("id") for l in self.tiles.vector_layers]},
            "fonts": self.fonts,
            "weather_scenario": WEATHER_STATE["scenario"],
            "weather_scenarios": list(WEATHER_SCENARIOS),
            "static_mounts": {k: str(v) for k, v in STATIC_MOUNTS.items()},
        }


APP: App = None  # set in main()

_TILE_RE = re.compile(r"^/tiles/planet/(?:[^/]+/)?(\d+)/(\d+)/(\d+)(?:\.pbf|\.mvt)?$")
_FONT_RE = re.compile(r"^/tiles/fonts/(.+)/(\d+-\d+)\.pbf$")
_HOST_RE = re.compile(r"^[A-Za-z0-9.\-]+(?::\d+)?$")


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "StageNotesMock/1.0"
    timeout = 120                                   # idle keep-alive connections are dropped after this

    # ---- plumbing ------------------------------------------------------------------
    def log_message(self, fmt, *args):              # silence the default stderr access log
        pass

    def _begin(self):
        self._t0 = time.time()
        self._note = ""
        self._status = 0
        self._bytes = 0
        parts = urlsplit(self.path)
        self.url_path = unquote(parts.path) or "/"
        self.query = parse_qs(parts.query, keep_blank_values=True)
        self.raw_query = parts.query

    def _finish_log(self):
        ms = (time.time() - self._t0) * 1000.0
        target = self.path if len(self.path) <= 300 else self.path[:300] + "...(%d chars)" % len(self.path)
        log_line('%s "%s %s" %d %db %.1fms%s' % (self.client_address[0], self.command, target, self._status, self._bytes, ms,
                                                 (" " + self._note) if self._note else ""))

    def _body(self):
        if getattr(self, "_body_cache", None) is not None:
            return self._body_cache
        data = b""
        if (self.headers.get("Transfer-Encoding") or "").lower() == "chunked":
            while True:
                size = int(self.rfile.readline().split(b";")[0].strip() or b"0", 16)
                if size == 0:
                    while self.rfile.readline().strip():
                        pass
                    break
                data += self.rfile.read(size)
                self.rfile.readline()
        else:
            length = int(self.headers.get("Content-Length") or 0)
            if length > 0:
                data = self.rfile.read(length)
        self._body_cache = data
        return data

    def send_bytes(self, status, body=b"", ctype=None, headers=None):
        self._status, self._bytes = status, len(body)
        self.send_response(status)
        self.send_header("Access-Control-Allow-Origin", "*")
        if ctype:
            self.send_header("Content-Type", ctype)
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if self.command != "HEAD" and body:
            self.wfile.write(body)

    def send_json(self, status, obj, ctype=JSON_CT, headers=None):
        self.send_bytes(status, json.dumps(obj, ensure_ascii=False, separators=(",", ":")).encode("utf-8"), ctype, headers)

    def send_text(self, status, text, headers=None):
        self.send_bytes(status, (text if text.endswith("\n") else text + "\n").encode("utf-8"), TEXT_CT, headers)

    def _handle(self):
        self._body_cache = None
        self._begin()
        try:
            self.route()
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            self._note += " client-went-away"
            self.close_connection = True
        except Exception as exc:  # noqa: BLE001
            self._note += " EXCEPTION %s: %s" % (type(exc).__name__, exc)
            log_line("TRACEBACK " + traceback.format_exc())
            try:
                if not self._status:
                    self.send_json(500, {"error": "stage-notes mock internal error", "detail": "%s: %s" % (type(exc).__name__, exc)})
            except Exception:  # noqa: BLE001
                pass
            self.close_connection = True
        finally:
            if self.command in ("POST", "PUT", "PATCH") and self._body_cache is None:
                try:
                    self._body()                    # drain an unread body so keep-alive stays in sync
                except Exception:  # noqa: BLE001
                    self.close_connection = True
            self._finish_log()

    do_GET = do_POST = do_HEAD = do_PUT = do_DELETE = do_PATCH = _handle

    def do_OPTIONS(self):
        self._body_cache = None
        self._begin()
        self._status = 204
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, HEAD, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Access-Control-Max-Age", "600")
        self.send_header("Content-Length", "0")
        self.end_headers()
        self._finish_log()

    # ---- routing -------------------------------------------------------------------
    def route(self):
        path = self.url_path
        if path.startswith("/valhalla/") or path == "/valhalla":
            return self.h_valhalla(path[len("/valhalla"):].strip("/"))
        if self.command not in ("GET", "POST", "HEAD"):
            return self.send_text(405, "method not allowed", {"Allow": "GET, POST, HEAD, OPTIONS"})
        if path == "/health":
            return self.send_json(200, {"ok": True})
        if path in ("/overpass/api/interpreter", "/overpass/interpreter"):
            return self.h_overpass()
        if path == "/overpass/api/status":
            return self.send_text(200, "Connected as: 0\nCurrent time: %s\nAnnounced endpoint: stage-notes-mock\nRate limit: 0\n"
                                  % time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()))
        if path in ("/photon/api", "/photon/api/"):
            return self.h_photon()
        if path in ("/photon/reverse", "/photon/reverse/"):
            return self.h_photon_reverse()
        if path == "/meteo/v1/forecast":
            status, payload = meteo_forecast(self.query)
            self._note = "scenario=%s" % (self.query.get("mock_scenario", [WEATHER_STATE["scenario"]])[-1])
            return self.send_json(status, payload)
        if path.startswith("/tiles/"):
            return self.h_tiles(path)
        if path == "/mock/info":
            return self.send_json(200, APP.info())
        if path == "/mock/weather":
            name = (self.query.get("scenario") or [None])[-1]
            if name is not None:
                if name not in WEATHER_SCENARIOS:
                    return self.send_json(400, {"error": "unknown scenario", "scenarios": list(WEATHER_SCENARIOS)})
                WEATHER_STATE["scenario"] = name
            return self.send_json(200, {"scenario": WEATHER_STATE["scenario"], "scenarios": list(WEATHER_SCENARIOS)})
        for prefix, root in STATIC_MOUNTS.items():
            if path == prefix[:-1]:
                return self.send_bytes(301, b"", None, {"Location": prefix + (("?" + self.raw_query) if self.raw_query else "")})
            if path.startswith(prefix):
                return self.h_static(root, path[len(prefix):], prefix)
        if path == "/":
            return self.h_index()
        self.send_text(404, "stage-notes mock: nothing at %s (see / for the endpoint list)" % path)

    def h_index(self):
        rows = [
            ("/health", "liveness"), ("/mock/info", "versions, data statistics, extra nodes, mounts"),
            ("/valhalla/status", "Valhalla status"), ("/valhalla/route", "GET ?json= or POST JSON"),
            ("/valhalla/trace_attributes", "GET ?json= or POST JSON"),
            ("/overpass/api/interpreter", "Overpass QL subset, GET ?data= or POST"),
            ("/photon/api/?q=ordino", "geocoder"), ("/photon/reverse?lat=42.5563&lon=1.5332", "reverse geocoder"),
            ("/meteo/v1/forecast?latitude=42.5&longitude=1.5&current=temperature_2m,weather_code", "weather"),
            ("/tiles/planet", "TileJSON"), ("/tiles/fonts/Noto%20Sans%20Regular/0-255.pbf", "glyphs"),
            ("/app/index.html", "the app (../dist)"), ("/devtools-smoke/index.html", "MapLibre smoke page"),
        ]
        html = "<!doctype html><meta charset=utf-8><title>Stage Notes test bed</title><h1>Stage Notes test bed</h1><ul>" + \
               "".join('<li><a href="%s">%s</a>: %s</li>' % (u, u, d) for u, d in rows) + "</ul>"
        self.send_bytes(200, html.encode("utf-8"), MIME[".html"], {"Cache-Control": "no-store"})

    # ---- Valhalla ------------------------------------------------------------------
    def h_valhalla(self, action):
        ct = "application/json;charset=utf-8"
        if self.command not in ("GET", "POST", "HEAD"):
            return self.send_json(405, valhalla_error(101, "Try a POST or GET request instead", 405, "Method Not Allowed"), ct)
        if action not in VALHALLA_ACTIONS:
            self._note = "unknown-action"
            msg = "Try any of: " + " ".join("'/%s'" % a for a in VALHALLA_ACTIONS) + " "
            return self.send_json(404, valhalla_error(106, msg, 404, "Not Found"), ct)
        json_param = (self.query.get("json") or [""])[-1]
        body = self._body() if self.command == "POST" else b""
        if json_param:
            request = json_param
        elif body.strip():
            request = body.decode("utf-8", "replace")
        else:
            request = "" if action == "status" else "{}"
        extras = {k: v for k, v in self.query.items() if k != "json" and k and v and v[0] != ""}
        if extras:                                   # like valhalla_service: other query params join the document
            try:
                doc = json.loads(request or "{}")
                if isinstance(doc, dict):
                    for k, v in extras.items():
                        doc.setdefault(k, v[0] if len(v) == 1 else v)
                    request = json.dumps(doc)
            except ValueError:
                pass                                 # let Valhalla report the parse error
        self._note = "req=%db" % len(request)
        try:
            result = APP.valhalla.call(action, request)
        except APP.valhalla.error_type as exc:
            self._note += " valhalla-error %s (%s)" % (exc.code, exc.message)
            return self.send_json(exc.http_code, valhalla_error(exc.code, exc.message, exc.http_code, exc.http_message), ct)
        except Exception as exc:  # noqa: BLE001
            self._note += " valhalla-exception %s" % exc
            return self.send_json(500, valhalla_error(199, "Unknown: %s" % exc, 500, "Internal Server Error"), ct)
        data = result.encode("utf-8") if isinstance(result, str) else bytes(result)
        self.send_bytes(200, data, ct)

    # ---- Overpass ------------------------------------------------------------------
    def h_overpass(self):
        query = None
        if self.command == "POST":
            raw = self._body().decode("utf-8", "replace")
            ctype = (self.headers.get("Content-Type") or "").lower()
            stripped = raw.lstrip()
            if stripped.startswith("data=") or ("application/x-www-form-urlencoded" in ctype and re.search(r"(^|&)data=", stripped)):
                form = parse_qs(stripped, keep_blank_values=True)
                query = (form.get("data") or [""])[-1]
            else:
                query = raw
        if not query:
            query = (self.query.get("data") or [""])[-1]
        if not query.strip():
            self._note = "no-query"
            return self.send_text(400, "Error: no query. Send GET ?data=<query>, POST data=<url-encoded query> or the raw query as POST body.")
        digest = re.sub(r"\s+", " ", query.strip())
        digest = digest if len(digest) <= 160 else digest[:160] + "...(%d chars)" % len(digest)
        t0 = time.time()
        try:
            result = APP.overpass.run(query)
        except OverpassError as exc:
            self._note = "overpass-error: %s | q=%s" % (exc, digest)
            return self.send_text(exc.status, "Error: %s\n%s" % (exc, SUPPORTED_NOTE))
        self._note = "elements=%d eval=%.1fms q=%s" % (len(result["elements"]), (time.time() - t0) * 1000.0, digest)
        self.send_json(200, result, "application/json")

    # ---- Photon --------------------------------------------------------------------
    def _float(self, name):
        vals = self.query.get(name)
        if not vals or vals[-1] == "":
            return None
        return float(vals[-1])

    def h_photon(self):
        q = (self.query.get("q") or [""])[-1]
        if not q.strip():
            return self.send_json(400, {"message": "missing search term 'q': /?q=berlin"})
        try:
            limit = int((self.query.get("limit") or ["15"])[-1])
            lat, lon = self._float("lat"), self._float("lon")
        except ValueError:
            return self.send_json(400, {"message": "invalid number in 'limit', 'lat' or 'lon'"})
        feats = APP.geocoder.search(q, max(1, min(50, limit)), lat, lon)
        self._note = "q=%r hits=%d" % (q, len(feats))
        self.send_json(200, {"type": "FeatureCollection", "features": feats}, "application/json;charset=utf-8")

    def h_photon_reverse(self):
        try:
            lat, lon = self._float("lat"), self._float("lon")
            limit = int((self.query.get("limit") or ["1"])[-1])
        except ValueError:
            lat = lon = None
            limit = 1
        if lat is None or lon is None:
            return self.send_json(400, {"message": "missing search term 'lat' and/or 'lon': /?lat=51.5&lon=8.0"})
        feats = APP.geocoder.reverse(lat, lon, max(1, min(10, limit)))
        self._note = "hits=%d" % len(feats)
        self.send_json(200, {"type": "FeatureCollection", "features": feats}, "application/json;charset=utf-8")

    # ---- tiles ---------------------------------------------------------------------
    def _public_tiles_base(self):
        """Base URL the TileJSON should advertise (without the trailing /planet/...)."""
        fwd = self.headers.get("X-Forwarded-Host")
        if fwd and _HOST_RE.match(fwd.strip()):
            proto = (self.headers.get("X-Forwarded-Proto") or "https").strip()
            prefix = (self.headers.get("X-Forwarded-Prefix") or "").strip().rstrip("/")
            if proto in ("http", "https") and re.match(r"^[A-Za-z0-9/_\-.]*$", prefix):
                return "%s://%s%s" % (proto, fwd.strip(), prefix)
        if (self.query.get("public") or [""])[-1] in ("1", "true", "yes"):
            return "https://tiles.openfreemap.org"
        host = self.headers.get("Host") or "127.0.0.1:%d" % self.server.server_address[1]
        if not _HOST_RE.match(host):
            host = "127.0.0.1:%d" % self.server.server_address[1]
        return "http://%s/tiles" % host

    def h_tiles(self, path):
        if path in ("/tiles/planet", "/tiles/planet/", "/tiles/planet.json"):
            return self.send_json(200, APP.tiles.tilejson(self._public_tiles_base()), "application/json", {"Cache-Control": "no-store"})
        m = _TILE_RE.match(path)
        if m:
            z, x, y = (int(v) for v in m.groups())
            data = APP.tiles.tile(z, x, y)
            if data is None:
                self._note = "no-tile"
                return self.send_bytes(204, b"", None, {"Cache-Control": "no-store"})
            headers = {"Cache-Control": "no-store"}
            if APP.tiles.gzip:
                headers["Content-Encoding"] = "gzip"
            return self.send_bytes(200, data, "application/x-protobuf", headers)
        m = _FONT_RE.match(path)
        if m:
            stacks = [s.strip() for s in m.group(1).split(",") if s.strip()]
            for stack in stacks:
                if stack in APP.fonts:
                    f = FONTS_DIR / stack / (m.group(2) + ".pbf")
                    if f.is_file():
                        self._note = "font=%r" % stack
                        return self.send_bytes(200, f.read_bytes(), "application/x-protobuf", {"Cache-Control": "no-store"})
            self._note = "font-missing"
            return self.send_text(404, "stage-notes mock: no glyphs for fontstack %r range %s (available: %s)"
                                  % (m.group(1), m.group(2), ", ".join(APP.fonts)))
        self.send_text(404, "stage-notes mock: unknown tiles path %s" % path)

    # ---- static --------------------------------------------------------------------
    def h_static(self, root: Path, rel: str, prefix: str):
        headers = {"Cache-Control": STATIC_CACHE_CONTROL, "Accept-Ranges": "bytes"}
        rel = posixpath.normpath("/" + rel).lstrip("/")
        target = (root / rel) if rel else root
        try:
            resolved = target.resolve()
            root_resolved = root.resolve()
            inside = resolved == root_resolved or root_resolved in resolved.parents
        except OSError:
            inside = False
        if not inside:
            return self.send_bytes(404, b"", None, {"Cache-Control": STATIC_CACHE_CONTROL, "X-Stage-Notes": "not found"})
        if resolved.is_dir():
            if not self.url_path.endswith("/"):
                return self.send_bytes(301, b"", None, {"Location": self.url_path + "/", "Cache-Control": "no-store"})
            resolved = resolved / "index.html"
        if not resolved.is_file():
            hint = ""
            if not root.is_dir() or not any(root.iterdir()):
                hint = " (%s is empty or missing)" % root
            # No body on purpose: Chrome never finishes a fetch() whose "no-store" body the page does not
            # read, and then Playwright's "networkidle" never comes. The reason travels in a header instead.
            self._note = "missing"
            return self.send_bytes(404, b"", None, {"Cache-Control": STATIC_CACHE_CONTROL,
                                                    "X-Stage-Notes": "no such file %s%s%s" % (prefix, rel, hint)})
        data = resolved.read_bytes()
        ctype = MIME.get(resolved.suffix.lower(), "application/octet-stream")
        rng = self.headers.get("Range")
        if rng:
            m = re.match(r"^bytes=(\d*)-(\d*)$", rng.strip())
            if m and (m.group(1) or m.group(2)):
                size = len(data)
                if m.group(1):
                    start = int(m.group(1))
                    end = min(size - 1, int(m.group(2))) if m.group(2) else size - 1
                else:
                    start, end = max(0, size - int(m.group(2))), size - 1
                if start >= size or start > end:
                    headers["Content-Range"] = "bytes */%d" % size
                    return self.send_bytes(416, b"", None, headers)
                headers["Content-Range"] = "bytes %d-%d/%d" % (start, end, size)
                return self.send_bytes(206, data[start:end + 1], ctype, headers)
        self.send_bytes(200, data, ctype, headers)


class Server(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True
    request_queue_size = 128

    def handle_error(self, request, client_address):
        exc = sys.exc_info()[1]
        if isinstance(exc, (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, TimeoutError)):
            return
        log_line("SERVER-ERROR from %s: %r" % (client_address, exc))


def _sigterm(signum, frame):
    raise KeyboardInterrupt


def main():
    global APP
    signal.signal(signal.SIGTERM, _sigterm)
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=8787)
    args = ap.parse_args()
    for needed in (PBF_PATH, VALHALLA_CONFIG, MBTILES_PATH):
        if not needed.exists():
            sys.exit("missing %s (see devtools/README.md, section 'Rebuilding the data')" % needed)
    try:
        httpd = Server((args.host, args.port), Handler)      # bind first: fail fast if the port is taken
    except OSError as exc:
        sys.exit("cannot listen on %s:%d: %s" % (args.host, args.port, exc))
    try:                                              # keep the request log from growing without bound
        if LOG_PATH.stat().st_size > 20 * 1024 * 1024:
            LOG_PATH.replace(LOG_PATH.with_suffix(".log.1"))
    except OSError:
        pass
    APP = App()
    PID_PATH.write_text("%d\n" % os.getpid())
    log_line("START http://%s:%d pid=%d boot=%.2fs nodes=%d ways=%d extra_nodes=%d tiles=%d fonts=%s pyvalhalla=%s"
             % (args.host, args.port, os.getpid(), APP.boot_seconds, len(APP.osm.base_ids), len(APP.osm.ways),
                len(APP.osm.extra_nodes), APP.tiles.count, APP.fonts, APP.valhalla.version))
    print("Stage Notes test bed listening on http://%s:%d (pid %d)" % (args.host, args.port, os.getpid()), flush=True)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        log_line("STOP pid=%d" % os.getpid())
        httpd.server_close()
        try:
            if PID_PATH.read_text().strip() == str(os.getpid()):
                PID_PATH.unlink()
        except OSError:
            pass


if __name__ == "__main__":
    main()
