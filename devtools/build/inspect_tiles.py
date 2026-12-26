#!/usr/bin/env python3
"""Summarise the vector tiles in an .mbtiles file: source-layers, attribute keys, value samples.

Usage: python3 inspect_tiles.py [path/to/file.mbtiles] [--json out.json]
Pure stdlib (a tiny Mapbox Vector Tile protobuf reader), no dependencies.
"""
import collections
import gzip
import json
import sqlite3
import struct
import sys
from pathlib import Path

DEFAULT = Path(__file__).resolve().parent.parent / "data" / "tiles" / "andorra.mbtiles"
GEOM = {0: "Unknown", 1: "Point", 2: "LineString", 3: "Polygon"}


def _varint(buf, pos):
    result = shift = 0
    while True:
        b = buf[pos]
        pos += 1
        result |= (b & 0x7F) << shift
        if not b & 0x80:
            return result, pos
        shift += 7


def _fields(buf):
    pos, end = 0, len(buf)
    while pos < end:
        key, pos = _varint(buf, pos)
        num, wire = key >> 3, key & 7
        if wire == 0:
            val, pos = _varint(buf, pos)
        elif wire == 1:
            val = buf[pos:pos + 8]
            pos += 8
        elif wire == 2:
            ln, pos = _varint(buf, pos)
            val = buf[pos:pos + ln]
            pos += ln
        elif wire == 5:
            val = buf[pos:pos + 4]
            pos += 4
        else:
            raise ValueError("unsupported wire type %d" % wire)
        yield num, wire, val


def _value(buf):
    for num, wire, val in _fields(buf):
        if num == 1:
            return val.decode("utf-8", "replace")
        if num == 2:
            return struct.unpack("<f", val)[0]
        if num == 3:
            return struct.unpack("<d", val)[0]
        if num in (4, 5):
            return val
        if num == 6:
            return (val >> 1) ^ -(val & 1)
        if num == 7:
            return bool(val)
    return None


def _packed(buf):
    pos, out = 0, []
    while pos < len(buf):
        v, pos = _varint(buf, pos)
        out.append(v)
    return out


def decode_tile(data):
    """Return {layer_name: [ {"type": geomtype, "props": {...}} , ...]}"""
    if data[:2] == b"\x1f\x8b":
        data = gzip.decompress(data)
    layers = {}
    for num, _, val in _fields(data):
        if num != 3:
            continue
        name, keys, values, feats = None, [], [], []
        for n2, _, v2 in _fields(val):
            if n2 == 1:
                name = v2.decode()
            elif n2 == 2:
                feats.append(v2)
            elif n2 == 3:
                keys.append(v2.decode())
            elif n2 == 4:
                values.append(_value(v2))
        out = []
        for f in feats:
            tags, gtype = [], 0
            for n3, w3, v3 in _fields(f):
                if n3 == 2:
                    tags = _packed(v3) if w3 == 2 else tags + [v3]
                elif n3 == 3:
                    gtype = v3
            props = {keys[tags[i]]: values[tags[i + 1]] for i in range(0, len(tags) - 1, 2)}
            out.append({"type": GEOM.get(gtype, "?"), "props": props})
        layers.setdefault(name, []).extend(out)
    return layers


def summarise(path):
    db = sqlite3.connect(str(path))
    layers = {}
    for z, data in db.execute("select zoom_level, tile_data from tiles"):
        for lname, feats in decode_tile(data).items():
            L = layers.setdefault(lname, {"features": 0, "minzoom": z, "maxzoom": z,
                                          "geometry": collections.Counter(),
                                          "attributes": collections.defaultdict(collections.Counter)})
            L["minzoom"], L["maxzoom"] = min(L["minzoom"], z), max(L["maxzoom"], z)
            for f in feats:
                L["features"] += 1
                L["geometry"][f["type"]] += 1
                for k, v in f["props"].items():
                    L["attributes"][k][v] += 1
    return layers


def main():
    args = [a for a in sys.argv[1:]]
    out_json = None
    if "--json" in args:
        i = args.index("--json")
        out_json = args[i + 1]
        del args[i:i + 2]
    path = Path(args[0]) if args else DEFAULT
    layers = summarise(path)
    report = {}
    for name in sorted(layers):
        L = layers[name]
        print("%s  z%d-%d  %d features  %s" % (name, L["minzoom"], L["maxzoom"], L["features"], dict(L["geometry"])))
        report[name] = {"minzoom": L["minzoom"], "maxzoom": L["maxzoom"], "features": L["features"],
                        "geometry": dict(L["geometry"]), "attributes": {}}
        for key in sorted(L["attributes"]):
            vals = L["attributes"][key]
            distinct = len(vals)
            top = [repr(v) if not isinstance(v, str) else v for v, _ in vals.most_common(14)]
            more = "" if distinct <= 14 else " ... (+%d more)" % (distinct - 14)
            print("    %-14s %4d distinct: %s%s" % (key, distinct, ", ".join(top), more))
            report[name]["attributes"][key] = {"distinct": distinct,
                                               "values": [v for v, _ in vals.most_common(40)]}
    if out_json:
        Path(out_json).write_text(json.dumps(report, indent=1, ensure_ascii=False, default=str))


if __name__ == "__main__":
    main()
