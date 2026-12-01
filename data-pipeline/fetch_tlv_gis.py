"""Fetch Tel Aviv municipal GIS layers for a block's bounding box.

Usage: python3 data-pipeline/fetch_tlv_gis.py blocks/hissin/block.json
Writes GeoJSON files to data-pipeline/raw/<block>/<layer>.geojson
"""
import json
import pathlib
import sys
import time
import urllib.parse
import urllib.request

BASE = "https://gisn.tel-aviv.gov.il/arcgis/rest/services/IView2/MapServer"

LAYERS = {
    "streets": 507,          # צירי רחוב (k_kivun = direction code)
    "directions": 636,       # כווני תנועה (arrows)
    "signals": 547,          # צמתים מרומזרים
    "junctions": 836,        # צמתים
    "bike": 577,             # שבילי אופניים
    "bus_lanes": 611,        # נתיבי תחבורה ציבורית
    "bus_stops": 956,        # תחנות אוטובוס
    "buildings": 513,        # מבנים
    "trees": 628,            # עצים
    "canopy": 574,           # חופות עצים 2024 (polygons)
    "businesses": 925,       # עסקים
    "loading_signs": 449,    # תמרורי פריקה וטעינה
    "loading_lines": 450,    # קוי פריקה וטעינה
    "green": 503,            # שטחים ירוקים
    "addresses": 527,        # כתובות
    "waze_jams": 892,        # עומסי תנועה ווייז
    "lrt_stations": 766,     # הקו הסגול - תחנות
    "lrt_track": 762,        # הקו הסגול - תוואי מסילה
}


def query(layer_id, bbox, offset=0):
    params = {
        "geometry": ",".join(str(v) for v in bbox),
        "geometryType": "esriGeometryEnvelope",
        "inSR": 4326,
        "outSR": 4326,
        "spatialRel": "esriSpatialRelIntersects",
        "outFields": "*",
        "returnGeometry": "true",
        "resultOffset": offset,
        "resultRecordCount": 1000,
        "f": "geojson",
    }
    url = f"{BASE}/{layer_id}/query?" + urllib.parse.urlencode(params)
    for attempt in range(4):
        try:
            with urllib.request.urlopen(url, timeout=60) as r:
                return json.load(r)
        except Exception as e:  # network hiccup: back off and retry
            if attempt == 3:
                raise
            time.sleep(2 ** attempt)
            print(f"  retry {layer_id}: {e}")


def fetch_layer(layer_id, bbox):
    feats, offset = [], 0
    while True:
        d = query(layer_id, bbox, offset)
        page = d.get("features", [])
        feats += page
        if len(page) < 1000:
            break
        offset += len(page)
    return {"type": "FeatureCollection", "features": feats}


def main():
    cfg_path = pathlib.Path(sys.argv[1])
    cfg = json.loads(cfg_path.read_text())
    bbox = cfg["bbox"]  # [minLon, minLat, maxLon, maxLat]
    out = pathlib.Path(__file__).parent / "raw" / cfg["id"]
    out.mkdir(parents=True, exist_ok=True)
    for name, lid in LAYERS.items():
        fc = fetch_layer(lid, bbox)
        (out / f"{name}.geojson").write_text(json.dumps(fc, ensure_ascii=False))
        print(f"{name:14s} layer {lid:4d}: {len(fc['features'])} features")


if __name__ == "__main__":
    main()
