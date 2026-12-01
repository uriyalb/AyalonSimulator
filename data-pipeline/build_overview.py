"""Build the city overview map behind the block and question pickers.

Usage: python3 data-pipeline/build_overview.py
Fetches street axes, green areas, beaches and buildings from the Tel Aviv municipal GIS for a box around
all the blocks, projects them to local metres (same projection as build_block.py, origin at the box
centre), simplifies them (Douglas-Peucker 1 m) and writes blocks/overview.json.
"""
import json
import math
import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).parent))
from fetch_tlv_gis import fetch_layer  # noqa: E402

ROOT = pathlib.Path(__file__).resolve().parent.parent
LAYERS = {"streets": 507, "green": 503, "beaches": 579, "buildings": 513}


def blocks_bbox():
    """The blocks plus the sea to the west and more of the city to the east (landscape screens)."""
    xs, ys = [], []
    for b in sorted((ROOT / "blocks").glob("*/block.json")):
        w, s, e, n = json.loads(b.read_text())["bbox"]
        xs += [w, e]; ys += [s, n]
    return [min(xs) - 0.006, min(ys) - 0.004, max(xs) + 0.022, max(ys) + 0.004]


def dp(pts, eps):
    """Douglas-Peucker simplification."""
    if len(pts) < 3:
        return pts
    a, b = pts[0], pts[-1]
    dx, dy = b[0] - a[0], b[1] - a[1]
    L = math.hypot(dx, dy) or 1e-9
    best, idx = 0.0, 0
    for i in range(1, len(pts) - 1):
        d = abs(dy * (pts[i][0] - a[0]) - dx * (pts[i][1] - a[1])) / L
        if d > best:
            best, idx = d, i
    if best <= eps:
        return [a, b]
    return dp(pts[: idx + 1], eps)[:-1] + dp(pts[idx:], eps)


def ring_dp(pts, eps):
    """Simplify a closed ring: split it at the point farthest from the start, simplify both halves."""
    if len(pts) < 4:
        return pts
    a = pts[0]
    k = max(range(len(pts)), key=lambda i: math.hypot(pts[i][0] - a[0], pts[i][1] - a[1]))
    return dp(pts[: k + 1], eps)[:-1] + dp(pts[k:], eps)


def rings(geom):
    t, c = geom["type"], geom["coordinates"]
    if t == "Polygon":
        return [c[0]]
    if t == "MultiPolygon":
        return [p[0] for p in c]
    if t == "LineString":
        return [c]
    if t == "MultiLineString":
        return c
    return []


def fetch_tiled(lid, box, nx=7, ny=6):
    """Large layers time out over the whole box: fetch in tiles, keep each feature once."""
    seen, feats = set(), []
    for i in range(nx):
        for j in range(ny):
            w = box[0] + (box[2] - box[0]) * i / nx
            e = box[0] + (box[2] - box[0]) * (i + 1) / nx
            s = box[1] + (box[3] - box[1]) * j / ny
            n = box[1] + (box[3] - box[1]) * (j + 1) / ny
            for f in fetch_layer(lid, [w, s, e, n])["features"]:
                k = f.get("id") or json.dumps(f["geometry"])[:80]
                if k not in seen:
                    seen.add(k)
                    feats.append(f)
    return {"features": feats}


def main():
    box = blocks_bbox()
    lon0, lat0 = (box[0] + box[2]) / 2, (box[1] + box[3]) / 2
    kx, ky = math.cos(math.radians(lat0)) * 111320.0, 110574.0
    P = lambda lon, lat: ((lon - lon0) * kx, (lat - lat0) * ky)
    out = {"origin": [lon0, lat0], "bbox": box, "source": "Tel Aviv-Yafo municipal GIS"}
    for name, lid in LAYERS.items():
        fc = fetch_tiled(lid, box) if name == "buildings" else fetch_layer(lid, box)
        items = []
        for f in fc["features"]:
            if not f.get("geometry"):
                continue
            for r in rings(f["geometry"]):
                raw = [P(x, y) for x, y in r]
                closed = len(raw) > 3 and raw[0] == raw[-1]
                pts = (ring_dp if closed else dp)(raw, 1.0 if name != "buildings" else 0.8)
                if len(pts) < 2:
                    continue
                flat = [round(v, 1) for p in pts for v in p]
                if name == "streets":
                    items.append({"t": 1 if (f["properties"].get("t_sug") or "").startswith("שד") else 0, "p": flat})
                else:
                    if name == "buildings":
                        area = abs(sum(pts[i][0] * pts[i - 1][1] - pts[i - 1][0] * pts[i][1] for i in range(len(pts)))) / 2
                        if len(pts) < 4 or area < 30:
                            continue
                    items.append(flat)
        out[name] = items
        print(f"{name:10s} {len(items)}")
    # the sea: everything west of the westmost beach edge, banded north to south
    west = {}
    for ring in out["beaches"]:
        for i in range(0, len(ring), 2):
            band = round(ring[i + 1] / 40)
            west[band] = min(west.get(band, 1e9), ring[i])
    xmin = (box[0] - lon0) * kx - 50
    ys = sorted(west)
    if ys:
        coast = [[west[b] - 15, b * 40] for b in ys]
        top, bot = (box[3] - lat0) * ky + 50, (box[1] - lat0) * ky - 50
        sea = [[coast[0][0], bot], *coast, [coast[-1][0], top], [xmin, top], [xmin, bot]]
        out["sea"] = [round(v, 1) for p in sea for v in p]
    dest = ROOT / "blocks" / "overview.json"
    dest.write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")))
    print(f"-> {dest} ({dest.stat().st_size // 1024} KB)")


if __name__ == "__main__":
    main()
