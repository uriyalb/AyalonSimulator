"""Fetch footways inside a block's gardens from OpenStreetMap (Overpass API).

Usage: python3 data-pipeline/fetch_osm_paths.py blocks/<id>/block.json
Writes blocks/<id>/paths.json = {"nodes": [[x, y], ...], "ways": [[i, j, ...], ...], "source": ...}
in the block's local metres (same projection as build_block.py). Only footways that lie mostly inside a
green area of the block are kept (garden paths); sidewalks along streets are left to the street model.
When the file is missing the app generates garden paths from the garden's entrances instead.
Data (c) OpenStreetMap contributors, ODbL.
"""
import json
import math
import pathlib
import sys
import time
import urllib.parse
import urllib.request

URL = "https://overpass-api.de/api/interpreter"


def project(lon0, lat0):
    kx = math.cos(math.radians(lat0)) * 111320.0
    return lambda lon, lat: [round((lon - lon0) * kx, 2), round((lat - lat0) * 110574.0, 2)]


def inside(poly, x, y):
    c = False
    j = len(poly) - 1
    for i in range(len(poly)):
        a, b = poly[i], poly[j]
        if (a[1] > y) != (b[1] > y) and x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0]:
            c = not c
        j = i
    return c


def main():
    cfg_path = pathlib.Path(sys.argv[1])
    cfg = json.loads(cfg_path.read_text())
    w, s, e, n = cfg["bbox"]
    net = json.loads((cfg_path.parent / "network.json").read_text())
    lon0, lat0 = net["origin"]
    P = project(lon0, lat0)
    q = f'[out:json][timeout:60];way["highway"~"^(footway|path|pedestrian|steps)$"]({s},{w},{n},{e});out geom;'
    data = None
    for attempt in range(5):
        try:
            req = urllib.request.Request(URL, data=urllib.parse.urlencode({"data": q}).encode(), headers={"User-Agent": "block-traffic-sim/0.1"})
            with urllib.request.urlopen(req, timeout=120) as r:
                data = json.load(r)
            break
        except Exception as ex:  # Overpass is often busy: back off
            print(f"  retry {attempt + 1}: {ex}")
            time.sleep(5 * 2 ** attempt)
    if data is None:
        sys.exit("Overpass did not answer; the app will use generated garden paths.")
    greens = []
    for f in net["background"]["green"]:
        greens.append([[f[i], f[i + 1]] for i in range(0, len(f), 2)])
    nodes, index, ways = [], {}, []
    for el in data.get("elements", []):
        pts = [P(g["lon"], g["lat"]) for g in el.get("geometry", [])]
        if len(pts) < 2:
            continue
        mids = [((a[0] + b[0]) / 2, (a[1] + b[1]) / 2) for a, b in zip(pts, pts[1:])]
        share = sum(1 for m in mids if any(inside(g, m[0], m[1]) for g in greens)) / len(mids)
        if share < 0.6:
            continue
        way = []
        for nid, p in zip(el["nodes"], pts):
            if nid not in index:
                index[nid] = len(nodes)
                nodes.append(p)
            way.append(index[nid])
        ways.append(way)
    out = cfg_path.parent / "paths.json"
    out.write_text(json.dumps({"nodes": nodes, "ways": ways, "source": "(c) OpenStreetMap contributors, ODbL"}))
    print(f"{len(ways)} garden footways -> {out}")


if __name__ == "__main__":
    main()
