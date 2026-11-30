"""Build blocks/<id>/simple.json from a short hand-written spec (blocks/<id>/spec.json) and network.json.

The spec names streets as chains of GIS nodes (corner to corner); this script finds the link ids for
every step, works out today's direction of inner streets from the city's k_kivun code, estimates widths,
and copies everything else (demand, questions, scenarios) through.

Usage: python3 data-pipeline/make_simple.py blocks/nevim
"""
import json
import pathlib
import statistics
import sys


def main():
    root = pathlib.Path(sys.argv[1])
    spec = json.loads((root / "spec.json").read_text())
    net = json.loads((root / "network.json").read_text())
    links = net["links"]

    def link_between(u, v):
        c = [l for l in links if {l["a"], l["b"]} == {u, v}]
        if not c:
            raise SystemExit(f"no link between {u} and {v}")
        return min(c, key=lambda l: l["length"])

    def segments(chain):
        out = []
        for u, v in zip(chain, chain[1:]):
            out.append([u, v, [link_between(u, v)["id"]]])
        return out

    def travel(u, v):
        """Today's direction along u->v: fwd / back / two / none."""
        l = link_between(u, v)
        k = l["kivun"]
        if k == 0:
            return "two"
        if k == 3:
            return "none"
        along = (l["a"] == u) == (k == 1)
        return "fwd" if along else "back"

    def row(chain):
        ws = [link_between(u, v)["rowWidth"] for u, v in zip(chain, chain[1:])]
        return round(statistics.median(ws), 1)

    out = {k: v for k, v in spec.items() if k not in ("streets", "inner", "arms")}
    out["streets"] = {}
    for sid, s in spec["streets"].items():
        chain = s.pop("chain")
        s["segments"] = segments(chain)
        dirs = [travel(u, v) for u, v in zip(chain, chain[1:])]
        print(f"street {sid:5s} {s['name']:<14s} GIS row≈{row(chain):5.1f} (spec {s.get('row')})  today dirs {dirs}")
        out["streets"][sid] = s
    out["inner"] = []
    for inn in spec.get("inner", []):
        chain = inn.pop("chain")
        dirs = {travel(u, v) for u, v in zip(chain, chain[1:])}
        if inn.get("dir", "auto") == "auto":
            if len(dirs) != 1:
                raise SystemExit(f"inner {inn['id']} has mixed directions {dirs}: split it")
            inn["dir"] = dirs.pop()
        inn["segments"] = segments(chain)
        inn.setdefault("row", row(chain))
        print(f"inner  {inn['id']:6s} {inn['name']:<14s} dir {inn['dir']:5s} row {inn['row']}")
        out["inner"].append(inn)
    out["arms"] = []
    for a in spec["arms"]:
        chain = a.pop("chain")
        a["from"], a["to"] = chain[0], chain[-1]
        a["links"] = [link_between(u, v)["id"] for u, v in zip(chain, chain[1:])]
        if a.get("dir", "auto") == "auto":
            d = {travel(u, v) for u, v in zip(chain, chain[1:])}.pop()
            a["dir"] = {"two": "two", "fwd": "out", "back": "in", "none": "two"}[d]
        a.setdefault("row", row(chain))
        out["arms"].append(a)
        print(f"arm    {a['id']:6s} {a['name']:<14s} {a['from']}->{a['to']} dir {a['dir']}")
    (root / "simple.json").write_text(json.dumps(out, ensure_ascii=False, indent=2))
    print("wrote", root / "simple.json")


if __name__ == "__main__":
    main()
