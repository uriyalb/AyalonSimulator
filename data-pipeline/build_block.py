"""Build a block's network.json from the raw Tel Aviv GIS layers.

Usage: python3 data-pipeline/build_block.py blocks/hissin/block.json

Produces blocks/<id>/network.json with:
  nodes  : junction / gate nodes in local metres (x east, y north)
  links  : street axis pieces between nodes, with GIS attributes and derived
           facts (estimated right-of-way width, trees per side, bike lane,
           bus lane, businesses / addresses nearby)
  signals, busStops, background (buildings, green), boundary polygon
The direction code k_kivun is copied verbatim; its meaning is an assumption
(0 two-way, 1 one-way along digitised direction, 2 one-way against it,
3 no general traffic) and must be field-verified, see FIELD_CHECK in the output.
"""
import json
import math
import pathlib
import sys

SNAP = 3.0  # metres: endpoints closer than this are the same node


def load(raw, name):
    p = raw / f"{name}.geojson"
    return json.loads(p.read_text())["features"] if p.exists() else []


class Proj:
    def __init__(self, lon0, lat0):
        self.lon0, self.lat0 = lon0, lat0
        self.kx = math.cos(math.radians(lat0)) * 111320.0
        self.ky = 110574.0

    def __call__(self, lon, lat):
        return [round((lon - self.lon0) * self.kx, 2), round((lat - self.lat0) * self.ky, 2)]


def clip_segment(p, q, box):
    """Liang-Barsky clip of segment p->q to box (x0,y0,x1,y1). Returns (p',q') or None."""
    x0, y0, x1, y1 = box
    dx, dy = q[0] - p[0], q[1] - p[1]
    t0, t1 = 0.0, 1.0
    for pk, qk in ((-dx, p[0] - x0), (dx, x1 - p[0]), (-dy, p[1] - y0), (dy, y1 - p[1])):
        if pk == 0:
            if qk < 0:
                return None
        else:
            t = qk / pk
            if pk < 0:
                t0 = max(t0, t)
            else:
                t1 = min(t1, t)
    if t0 > t1:
        return None
    return ([p[0] + t0 * dx, p[1] + t0 * dy], [p[0] + t1 * dx, p[1] + t1 * dy])


def clip_convex(p, q, poly):
    """Cyrus-Beck clip of segment p->q to a convex CCW polygon."""
    dx, dy = q[0] - p[0], q[1] - p[1]
    t0, t1 = 0.0, 1.0
    for a, b in zip(poly, poly[1:] + poly[:1]):
        nx, ny = -(b[1] - a[1]), b[0] - a[0]  # inward normal for CCW
        num = nx * (p[0] - a[0]) + ny * (p[1] - a[1])
        den = nx * dx + ny * dy
        if den == 0:
            if num < 0:
                return None
            continue
        t = -num / den
        if den > 0:
            t0 = max(t0, t)
        else:
            t1 = min(t1, t)
    if t0 > t1:
        return None
    return ([p[0] + t0 * dx, p[1] + t0 * dy], [p[0] + t1 * dx, p[1] + t1 * dy])


def buffer_convex(poly, d):
    """Offset a convex CCW polygon outward by d metres."""
    lines = []
    for a, b in zip(poly, poly[1:] + poly[:1]):
        L = math.dist(a, b)
        nx, ny = (b[1] - a[1]) / L, -(b[0] - a[0]) / L  # outward for CCW
        lines.append(((a[0] + nx * d, a[1] + ny * d), (b[0] + nx * d, b[1] + ny * d)))
    out = []
    for (p1, p2), (p3, p4) in zip(lines[-1:] + lines[:-1], lines):
        x1, y1 = p1; x2, y2 = p2; x3, y3 = p3; x4, y4 = p4
        den = (x1 - x2) * (y3 - y4) - (y1 - y2) * (x3 - x4)
        t = ((x1 - x3) * (y3 - y4) - (y1 - y3) * (x3 - x4)) / den
        out.append([x1 + t * (x2 - x1), y1 + t * (y2 - y1)])
    return out


def ccw(poly):
    area = sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(poly, poly[1:] + poly[:1]))
    return poly if area > 0 else poly[::-1]


def on_poly(p, poly):
    return min(seg_point_dist(p, a, b)[0] for a, b in zip(poly, poly[1:] + poly[:1])) < 0.5


def clip_line(pts, box):
    """Clip a polyline to the convex polygon `box`; returns list of polylines inside."""
    out, cur = [], []
    for a, b in zip(pts, pts[1:]):
        c = clip_convex(a, b, box)
        if c is None:
            if cur:
                out.append(cur)
                cur = []
            continue
        ca, cb = c
        if not cur:
            cur = [ca]
        elif math.dist(cur[-1], ca) > 0.01:
            out.append(cur)
            cur = [ca]
        cur.append(cb)
        if math.dist(cb, b) > 0.01:  # left the box
            out.append(cur)
            cur = []
    if cur:
        out.append(cur)
    return [l for l in out if plen(l) > 1.0]


def plen(pts):
    return sum(math.dist(a, b) for a, b in zip(pts, pts[1:]))


def seg_point_dist(p, a, b):
    ax, ay = a
    bx, by = b
    dx, dy = bx - ax, by - ay
    L2 = dx * dx + dy * dy
    t = 0 if L2 == 0 else max(0, min(1, ((p[0] - ax) * dx + (p[1] - ay) * dy) / L2))
    cx, cy = ax + t * dx, ay + t * dy
    return math.hypot(p[0] - cx, p[1] - cy), t, (cx, cy)


def line_point(pts, p):
    """Nearest distance from p to polyline; returns (dist, along, side) side>0 = left of direction."""
    best = (1e18, 0, 0)
    acc = 0
    for a, b in zip(pts, pts[1:]):
        d, t, c = seg_point_dist(p, a, b)
        L = math.dist(a, b)
        if d < best[0]:
            cross = (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])
            best = (d, acc + t * L, 1 if cross > 0 else -1)
        acc += L
    return best


def at(pts, s):
    for a, b in zip(pts, pts[1:]):
        L = math.dist(a, b)
        if s <= L or b is pts[-1]:
            t = 0 if L == 0 else min(1, s / L)
            return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], ((b[0] - a[0]) / L, (b[1] - a[1]) / L)
        s -= L
    return pts[-1], (1, 0)


def ray_hit(o, d, polys, maxd=40.0):
    """Distance along ray o+t*d to the nearest polygon edge."""
    best = maxd
    for poly in polys:
        for a, b in zip(poly, poly[1:] + poly[:1]):
            ex, ey = b[0] - a[0], b[1] - a[1]
            den = d[0] * ey - d[1] * ex
            if abs(den) < 1e-9:
                continue
            t = ((a[0] - o[0]) * ey - (a[1] - o[1]) * ex) / den
            u = ((a[0] - o[0]) * d[1] - (a[1] - o[1]) * d[0]) / den
            if 0.3 < t < best and 0 <= u <= 1:
                best = t
    return best


def main():
    cfg_path = pathlib.Path(sys.argv[1])
    cfg = json.loads(cfg_path.read_text())
    raw = pathlib.Path(__file__).parent / "raw" / cfg["id"]
    nb = cfg.get("networkBbox", cfg["bbox"])
    lon0, lat0 = (nb[0] + nb[2]) / 2, (nb[1] + nb[3]) / 2
    P = Proj(lon0, lat0)
    boundary = ccw([P(*c) for c in cfg["boundaryPolygon"]])
    box = buffer_convex(boundary, cfg.get("netBuffer", 60))
    x0, y0 = min(p[0] for p in box), min(p[1] for p in box)
    x1, y1 = max(p[0] for p in box), max(p[1] for p in box)
    vb = cfg["bbox"]
    vx0, vy0 = P(vb[0], vb[1])
    vx1, vy1 = P(vb[2], vb[3])

    # ---- background
    buildings = []
    for f in load(raw, "buildings"):
        g = f["geometry"]
        rings = g["coordinates"] if g["type"] == "Polygon" else [r for poly in g["coordinates"] for r in poly][:1]
        if not rings:
            continue
        ring = [P(*c[:2]) for c in rings[0]]
        if ring[0] == ring[-1]:
            ring = ring[:-1]
        if len(ring) >= 3:
            buildings.append(ring)
    canopy = []
    for f in load(raw, "canopy"):
        g = f["geometry"]
        if not g:
            continue
        polys = [g["coordinates"]] if g["type"] == "Polygon" else g["coordinates"]
        for poly in polys:
            ring = [P(*c[:2]) for c in poly[0]]
            # light simplification: keep every other vertex of long rings
            if len(ring) > 10:
                k = -(-len(ring) // 10)
                ring = ring[::k]
            canopy.append(ring)
    green = []
    for f in load(raw, "green"):
        g = f["geometry"]
        polys = [g["coordinates"]] if g["type"] == "Polygon" else g["coordinates"]
        for poly in polys:
            green.append([P(*c[:2]) for c in poly[0]])

    # ---- streets -> pieces
    pieces = []
    bg_streets = []
    for f in load(raw, "streets"):
        a = f["properties"]
        g = f["geometry"]
        lines = [g["coordinates"]] if g["type"] == "LineString" else g["coordinates"]
        for ln in lines:
            pts = [P(*c[:2]) for c in ln]
            bg_streets.append({"name": a.get("t_rechov"), "type": a.get("t_sug"), "pts": pts})
            for piece in clip_line(pts, box):
                pieces.append({"name": a.get("t_rechov"), "code": a.get("k_rechov"), "type": a.get("t_sug"),
                               "kivun": a.get("k_kivun"), "pts": [[round(x, 2), round(y, 2)] for x, y in piece]})

    # ---- nodes by snapping endpoints
    nodes = []

    def node_for(p, on_edge):
        for n in nodes:
            if math.dist(n["p"], p) < SNAP:
                n["gate"] = n["gate"] or on_edge
                return n
        n = {"id": f"n{len(nodes)}", "p": [round(p[0], 2), round(p[1], 2)], "gate": on_edge}
        nodes.append(n)
        return n

    def on_box(p):
        return on_poly(p, box)

    # split pieces where an interior vertex coincides with another piece's endpoint (T-junctions)
    ends = [pc["pts"][0] for pc in pieces] + [pc["pts"][-1] for pc in pieces]
    split = []
    for pc in pieces:
        cur = [pc["pts"][0]]
        for v in pc["pts"][1:-1]:
            cur.append(v)
            if any(math.dist(v, e) < SNAP for e in ends):
                split.append(dict(pc, pts=cur))
                cur = [v]
        cur.append(pc["pts"][-1])
        split.append(dict(pc, pts=cur))
    pieces = [p for p in split if plen(p["pts"]) > 1.0]

    links = []
    for pc in pieces:
        a = node_for(pc["pts"][0], on_box(pc["pts"][0]))
        b = node_for(pc["pts"][-1], on_box(pc["pts"][-1]))
        if a is b:
            continue
        pc["pts"][0], pc["pts"][-1] = a["p"], b["p"]
        links.append(dict(pc, a=a["id"], b=b["id"]))

    # merge through degree-2 nodes when street name and direction code match
    def degree(nid):
        return sum((l["a"] == nid) + (l["b"] == nid) for l in links)

    changed = True
    while changed:
        changed = False
        for n in nodes:
            if n["gate"] or degree(n["id"]) != 2:
                continue
            ls = [l for l in links if n["id"] in (l["a"], l["b"])]
            l1, l2 = ls
            if l1 is l2 or l1["name"] != l2["name"] or l1["kivun"] != l2["kivun"]:
                continue
            # orient l1 to end at n and l2 to start at n, keeping digitised direction consistent
            if l1["b"] != n["id"]:
                l1, l2 = l2, l1
            if l1["b"] != n["id"] or l2["a"] != n["id"]:
                continue  # opposite digitisation: keep separate so k_kivun meaning stays valid
            l1["pts"] = l1["pts"] + l2["pts"][1:]
            l1["b"] = l2["b"]
            links.remove(l2)
            changed = True
            break
    used = {l["a"] for l in links} | {l["b"] for l in links}
    nodes = [n for n in nodes if n["id"] in used]

    # ---- signals
    signals = []
    for f in load(raw, "signals"):
        p = P(*f["geometry"]["coordinates"][:2])
        best = min(nodes, key=lambda n: math.dist(n["p"], p))
        if math.dist(best["p"], p) < 20:
            signals.append({"node": best["id"], "name": f["properties"]["shem_tzomet_win"].strip(),
                            "controller": f["properties"].get("ms_bakarat_ramzorim")})

    # ---- per-link derived facts
    trees = [P(*f["geometry"]["coordinates"][:2]) for f in load(raw, "trees") if f["geometry"]]
    biz = [P(*f["geometry"]["coordinates"][:2]) for f in load(raw, "businesses") if f["geometry"] and f["geometry"]["type"] == "Point"]
    addrs = [P(*f["geometry"]["coordinates"][:2]) for f in load(raw, "addresses") if f["geometry"] and f["geometry"]["type"] == "Point"]
    bike = [(f["properties"], [P(*c[:2]) for c in (f["geometry"]["coordinates"] if f["geometry"]["type"] == "LineString" else f["geometry"]["coordinates"][0])])
            for f in load(raw, "bike") if f["geometry"]]
    buslanes = [(f["properties"], [P(*c[:2]) for c in (f["geometry"]["coordinates"] if f["geometry"]["type"] == "LineString" else f["geometry"]["coordinates"][0])])
                for f in load(raw, "bus_lanes") if f["geometry"]]
    near_bld = lambda pts: [b for b in buildings if any(abs(b[0][0] - q[0]) < 120 and abs(b[0][1] - q[1]) < 120 for q in pts[::max(1, len(pts) // 3)] + [pts[-1]])]

    for i, l in enumerate(links):
        L = plen(l["pts"])
        l["id"] = f"L{i}"
        l["length"] = round(L, 1)
        cands = near_bld(l["pts"])
        lefts, rights = [], []
        for k in range(1, 6):
            q, d = at(l["pts"], L * k / 6)
            nl = (-d[1], d[0])
            lefts.append(ray_hit(q, nl, cands))
            rights.append(ray_hit(q, (-nl[0], -nl[1]), cands))
        lefts.sort()
        rights.sort()
        l["frontage"] = {"left": round(lefts[2], 1), "right": round(rights[2], 1)}
        l["rowWidth"] = round(min(60, lefts[2] + rights[2]), 1)
        tl = tr = 0
        for t in trees:
            dist, s, side = line_point(l["pts"], t)
            if dist < 0.5 * l["rowWidth"] + 1 and 0 < s < L:
                if side > 0:
                    tl += 1
                else:
                    tr += 1
        l["trees"] = {"left": tl, "right": tr}
        bl = br = 0
        for p in biz:
            dist, s, side = line_point(l["pts"], p)
            if dist < 30 and 0 < s < L:
                bl, br = (bl + 1, br) if side > 0 else (bl, br + 1)
        l["businesses"] = {"left": bl, "right": br}
        l["addresses"] = sum(1 for p in addrs if line_point(l["pts"], p)[0] < 25)
        mid, _ = at(l["pts"], L / 2)
        for props, pts in bike:
            if len(pts) > 1 and line_point(pts, mid)[0] < 15:
                l["bike"] = {"width": props.get("width"), "direction": props.get("direction"),
                             "level": props.get("miflas"), "name": props.get("shem_mikta")}
        for props, pts in buslanes:
            if len(pts) > 1 and line_point(pts, mid)[0] < 15:
                l.setdefault("busLane", []).append({k: props.get(k) for k in ("street_name", "from_street", "to_street", "direction_name", "type_of_nataz", "number_public_transportation_l", "number_private_lanes", "st_oper_hrs_sun_thurs", "end_oper_hrs_sun_thurs")})

    stops = []
    for f in load(raw, "bus_stops"):
        p = P(*f["geometry"]["coordinates"][:2])
        best = min(links, key=lambda l: line_point(l["pts"], p)[0])
        d, s, side = line_point(best["pts"], p)
        if d < 25:
            stops.append({"name": f["properties"]["stop_name"], "stopId": f["properties"]["stop_id"],
                          "link": best["id"], "along": round(s, 1), "side": side, "p": p})

    out = {
        "id": cfg["id"], "name": cfg["name"], "origin": [lon0, lat0],
        "view": [vx0, vy0, vx1, vy1], "netPoly": [[round(a, 1), round(b, 1)] for a, b in box],
        "boundary": boundary,
        "nodes": nodes, "links": [{k: l[k] for k in l if k not in ("kivun",)} | {"kivun": l["kivun"]} for l in links],
        "signals": signals, "busStops": stops,
        "background": {
            "buildings": [[c for q in b for c in (round(q[0], 1), round(q[1], 1))] for b in buildings if vx0 - 50 < b[0][0] < vx1 + 50 and vy0 - 50 < b[0][1] < vy1 + 50],
            "green": [[c for q in g for c in (round(q[0], 1), round(q[1], 1))] for g in green],
            "canopy": [[c for q in g for c in (round(q[0], 1), round(q[1], 1))] for g in canopy if x0 - 10 < g[0][0] < x1 + 10 and y0 - 10 < g[0][1] < y1 + 10],
            "streets": [{"name": s["name"], "type": s["type"], "pts": [c for q in s["pts"] for c in (round(q[0], 1), round(q[1], 1))]} for s in bg_streets],
        },
        "source": "Tel Aviv-Yafo municipal GIS (gisn.tel-aviv.gov.il IView2), fetched by fetch_tlv_gis.py",
    }
    dst = cfg_path.parent / "network.json"
    dst.write_text(json.dumps(out, ensure_ascii=False))
    print(f"nodes {len(nodes)} (gates {sum(n['gate'] for n in nodes)}), links {len(links)}, signals {len(signals)}, stops {len(stops)}")
    for l in links:
        print(f"  {l['id']:4s} {l['a']:>4s}->{l['b']:<4s} {l['name']:<16s} kivun={l['kivun']} len={l['length']:6.1f} row={l['rowWidth']:5.1f} trees={l['trees']} biz={l['businesses']} bike={'Y' if 'bike' in l else '-'} bus={'Y' if 'busLane' in l else '-'}")


if __name__ == "__main__":
    main()
