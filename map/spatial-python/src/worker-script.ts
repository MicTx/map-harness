/** Self-contained Python 3 JSON-over-stdio GIS worker script executed inside stripped child processes. */

/** Embedded Python script executing `probe`, `area_sq_m`, `buffer_union`, `moran_i`, and `simplify`. */
export const SPATIAL_PYTHON_WORKER_SCRIPT = String.raw`import importlib
import json
import math
import os
import sys

PACKAGES = ("shapely", "geopandas", "scipy", "pyproj", "numpy")

def probe_op(_payload):
    avail = {}
    for pkg in PACKAGES:
        try:
            importlib.import_module(pkg)
            avail[pkg] = True
        except Exception:
            avail[pkg] = False
    return {
        "pythonVersion": f"{sys.version_info.major}.{sys.version_info.minor}.{sys.version_info.micro}",
        "packages": avail,
        "envKeys": sorted(os.environ.keys()),
    }

def ring_area_wgs84_fallback(ring):
    if len(ring) < 3:
        return 0.0
    r = 6378137.0
    total = 0.0
    n = len(ring)
    for i in range(n):
        p1 = ring[i]
        p2 = ring[(i + 1) % n]
        lon1 = math.radians(float(p1[0]))
        lat1 = math.radians(float(p1[1]))
        lon2 = math.radians(float(p2[0]))
        lat2 = math.radians(float(p2[1]))
        total += (lon2 - lon1) * (2.0 + math.sin(lat1) + math.sin(lat2))
    return abs(total * r * r / 2.0)

def area_sq_m_op(payload):
    ring = payload.get("ring")
    if not isinstance(ring, list) or len(ring) < 3:
        raise ValueError("ring must have at least 3 [lon, lat] vertices")
    try:
        from pyproj import Geod
        geod = Geod(ellps="WGS84")
        lons = [float(pt[0]) for pt in ring]
        lats = [float(pt[1]) for pt in ring]
        area, _ = geod.polygon_area_perimeter(lons, lats)
        return {"areaSqM": abs(area), "engine": "pyproj"}
    except Exception:
        return {"areaSqM": ring_area_wgs84_fallback(ring), "engine": "wgs84-spherical"}

def buffer_union_op(payload):
    features = payload.get("features")
    distance_meters = float(payload.get("distanceMeters", 0.0))
    if not isinstance(features, list) or len(features) == 0:
        raise ValueError("features must be a non-empty list")
    if distance_meters <= 0:
        raise ValueError("distanceMeters must be positive")
    from shapely.geometry import mapping, shape
    from shapely.ops import transform, unary_union
    try:
        from pyproj import CRS, Transformer
        use_pyproj = True
    except Exception:
        use_pyproj = False

    geoms = []
    for feat in features:
        geom_dict = feat.get("geometry") if isinstance(feat, dict) and "geometry" in feat else feat
        geoms.append(shape(geom_dict))
    unioned = unary_union(geoms)
    c = unioned.centroid
    lon0, lat0 = float(c.x), float(c.y)

    if use_pyproj:
        aeqd = CRS.from_proj4(f"+proj=aeqd +lat_0={lat0} +lon_0={lon0} +x_0=0 +y_0=0 +datum=WGS84 +units=m +no_defs")
        fwd = Transformer.from_crs("EPSG:4326", aeqd, always_xy=True).transform
        inv = Transformer.from_crs(aeqd, "EPSG:4326", always_xy=True).transform
        projected = transform(fwd, unioned)
        buffered = transform(inv, projected.buffer(distance_meters))
        engine = "shapely+pyproj"
    else:
        from shapely import affinity
        cos_lat = max(1e-6, math.cos(math.radians(lat0)))
        deg_lat = distance_meters / 111320.0
        scaled = affinity.scale(unioned, xfact=cos_lat, yfact=1.0, origin=(lon0, lat0))
        buffered_scaled = scaled.buffer(deg_lat)
        buffered = affinity.scale(buffered_scaled, xfact=1.0 / cos_lat, yfact=1.0, origin=(lon0, lat0))
        engine = "shapely-approx"

    return {
        "geometry": mapping(buffered),
        "inputCount": len(geoms),
        "areaDegreesSq": float(buffered.area),
        "engine": engine,
    }

def simplify_op(payload):
    geom_dict = payload.get("geometry")
    tolerance = float(payload.get("toleranceDegrees", 0.0001))
    from shapely.geometry import mapping, shape
    geom = shape(geom_dict)
    simplified = geom.simplify(tolerance, preserve_topology=True)
    return {
        "geometry": mapping(simplified),
        "isValid": bool(simplified.is_valid),
    }

def moran_i_op(payload):
    values = payload.get("values")
    weights = payload.get("weights")
    if not isinstance(values, list) or not isinstance(weights, list):
        raise ValueError("values and weights must be arrays")
    n = len(values)
    if n < 3 or len(weights) != n:
        raise ValueError("values and weights must share length >= 3")
    vals = [float(v) for v in values]
    if not all(math.isfinite(v) for v in vals):
        raise ValueError("values must be finite numbers")
    mean = sum(vals) / n
    z = [v - mean for v in vals]
    denom = sum(zi * zi for zi in z)
    if denom == 0.0:
        raise ValueError("constant field cannot compute Moran's I")
    num = 0.0
    s0 = 0.0
    for i in range(n):
        row = weights[i]
        if len(row) != n:
            raise ValueError("weights matrix must be square")
        for j in range(n):
            wij = float(row[j])
            if not math.isfinite(wij):
                raise ValueError("weights must be finite numbers")
            if wij != 0.0:
                s0 += wij
                num += wij * z[i] * z[j]
    if s0 == 0.0:
        raise ValueError("zero total spatial weight s0")
    moran_i = (n / s0) * (num / denom)
    return {"moranI": moran_i, "s0": s0, "n": n}

OPS = {
    "probe": probe_op,
    "area_sq_m": area_sq_m_op,
    "buffer_union": buffer_union_op,
    "moran_i": moran_i_op,
    "simplify": simplify_op,
}

def main():
    raw = sys.stdin.read()
    try:
        req = json.loads(raw)
        op = req.get("op")
        payload = req.get("payload") or {}
        if op not in OPS:
            print(json.dumps({"ok": False, "code": "PYTHON_EXECUTION_FAILED", "error": f"Unknown op: {op}"}, allow_nan=False))
            return
        result = OPS[op](payload)
        print(json.dumps({"ok": True, "result": result}, allow_nan=False))
    except Exception as exc:
        print(json.dumps({"ok": False, "code": "PYTHON_EXECUTION_FAILED", "error": str(exc)}, allow_nan=False))

if __name__ == "__main__":
    main()
`
