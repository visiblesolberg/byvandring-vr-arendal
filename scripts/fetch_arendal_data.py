#!/usr/bin/env python3
from __future__ import annotations
"""
Preprocesses real Arendal 3 km radius geospatial data into versioned local sector packages.
Sources:
  - Kartverket DTM (hoydedata.no/arcgis/rest/services/DTM/ImageServer/exportImage)
  - Kartverket DOM (hoydedata.no/arcgis/rest/services/DOM/ImageServer/exportImage)
  - OpenStreetMap via Overpass API (maps.mail.ru / overpass-api.de)
  - Kartverket WMTS topograatone (cache.kartverket.no) for offline fallback minimap
"""
import io
import json
import math
import os
import struct
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path

import numpy as np
from PIL import Image

# Center: Pollen, Arendal
LAT0 = 58.4605
LON0 = 8.7697
METERS_PER_DEG_LAT = 111320.0
METERS_PER_DEG_LON = 111320.0 * math.cos(math.radians(LAT0))

# World & Sector Grid: 9x9 sectors of 700m x 700m = 6300m x 6300m (covers full 3000m radius)
SECTOR_COUNT = 9
SECTOR_SIZE = 700.0
WORLD_HALF = (SECTOR_COUNT * SECTOR_SIZE) / 2.0  # 3150.0 m
PLAYABLE_RADIUS = 3000.0
CELLS_PER_SECTOR = 56  # 12.5m terrain resolution, exact shared borders
GRID_N = SECTOR_COUNT * CELLS_PER_SECTOR + 1  # 505x505 global height grid

OUT_DIR = Path(__file__).resolve().parent.parent / "public" / "data" / "arendal-v1"
CACHE_DIR = Path(__file__).resolve().parent / ".cache"
OUT_DIR.mkdir(parents=True, exist_ok=True)
(OUT_DIR / "sectors").mkdir(parents=True, exist_ok=True)
CACHE_DIR.mkdir(parents=True, exist_ok=True)

UA = "ByvandringVRArendal/1.0 (https://byvandring-arendal.example; educational-vr)"


def ll_to_xz(lat: float, lon: float):
    x = (lon - LON0) * METERS_PER_DEG_LON
    z = -(lat - LAT0) * METERS_PER_DEG_LAT
    return x, z


def xz_to_ll(x: float, z: float):
    lat = LAT0 - z / METERS_PER_DEG_LAT
    lon = LON0 + x / METERS_PER_DEG_LON
    return lat, lon


def fetch_bytes(url: str, data: bytes | None = None, timeout: int = 60, headers: dict | None = None) -> bytes:
    hdrs = {"User-Agent": UA}
    if headers:
        hdrs.update(headers)
    req = urllib.request.Request(url, data=data, headers=hdrs)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read()


def fetch_arcgis_elevation(service: str, min_x: float, max_x: float, min_z: float, max_z: float, width: int, height: int, cache_name: str) -> np.ndarray:
    """
    Fetch float32 elevation TIFF from Kartverket hoydedata.no ImageServer.
    Note: min_z is North (max_lat), max_z is South (min_lat).
    Returns array of shape (height, width) where row 0 = North (min_z), row height-1 = South (max_z),
    col 0 = West (min_x), col width-1 = East (max_x).
    """
    cache_path = CACHE_DIR / f"{cache_name}.npy"
    if cache_path.exists():
        print(f"  [cache] Loaded {cache_name}")
        return np.load(cache_path)

    north_lat, west_lon = xz_to_ll(min_x, min_z)
    south_lat, east_lon = xz_to_ll(max_x, max_z)

    # Request bbox slightly padded by half a pixel so cell centers match our exact grid nodes
    dx_lon = (east_lon - west_lon) / max(width - 1, 1)
    dy_lat = (north_lat - south_lat) / max(height - 1, 1)
    bbox = f"{west_lon - dx_lon*0.5:.7f},{south_lat - dy_lat*0.5:.7f},{east_lon + dx_lon*0.5:.7f},{north_lat + dy_lat*0.5:.7f}"

    url = (
        f"https://hoydedata.no/arcgis/rest/services/{service}/ImageServer/exportImage"
        f"?bbox={bbox}&bboxSR=4326&size={width},{height}&imageSR=4326&adjustAspectRatio=false"
        f"&format=tiff&pixelType=F32&noData=-9999&interpolation=RSP_BilinearInterpolation&f=image"
    )
    print(f"  [fetch] Kartverket {service} {width}x{height}...")
    raw = fetch_bytes(url, timeout=90)
    img = Image.open(io.BytesIO(raw))
    arr = np.array(img, dtype=np.float32)
    # Replace NoData / sea NaN / extreme negative with 0.0 (sea level)
    arr = np.where(np.isfinite(arr) & (arr > -50.0) & (arr < 500.0), arr, 0.0)
    # Clamp slight negative coastal noise to sea floor slightly below 0
    arr = np.where(arr < 0.02, -0.35, arr)
    np.save(cache_path, arr)
    print(f"  [ok] {service}: shape={arr.shape}, min={arr.min():.2f}m, max={arr.max():.2f}m")
    return arr


def fetch_overpass(query: str, cache_name: str) -> dict:
    cache_path = CACHE_DIR / f"{cache_name}.json"
    if cache_path.exists():
        print(f"  [cache] Loaded {cache_name}")
        return json.loads(cache_path.read_text(encoding="utf-8"))

    mirrors = [
        "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
        "https://overpass-api.de/api/interpreter",
    ]
    body = ("data=" + urllib.parse.quote(query)).encode("utf-8")
    last_err = None
    for attempt in range(4):
        for mirror in mirrors:
            try:
                print(f"  [fetch] Overpass {cache_name} ({mirror.split('/')[2]}, try {attempt+1})...")
                raw = fetch_bytes(mirror, data=body, timeout=25)
                data = json.loads(raw.decode("utf-8"))
                cache_path.write_text(json.dumps(data), encoding="utf-8")
                print(f"  [ok] {cache_name}: {len(data.get('elements', []))} elements")
                return data
            except Exception as e:
                print(f"  [warn] {mirror} failed: {e}")
                last_err = e
                time.sleep(2.5 + attempt * 1.5)
    raise RuntimeError(f"All Overpass mirrors failed for {cache_name}: {last_err}")


def fetch_overpass_tiled(query_template: str, prefix: str, grid: int = 3) -> list:
    """Fetch Overpass over [-WORLD_HALF, WORLD_HALF] split into grid x grid tiles with `out geom`."""
    seen = {}
    step = (2.0 * WORLD_HALF) / grid
    for gx in range(grid):
        for gz in range(grid):
            x0 = -WORLD_HALF + gx * step
            x1 = x0 + step
            z0 = -WORLD_HALF + gz * step  # North
            z1 = z0 + step                # South
            # Skip tiles completely outside playable radius + margin
            cx, cz = (x0 + x1) * 0.5, (z0 + z1) * 0.5
            if math.hypot(cx, cz) > PLAYABLE_RADIUS + step * 0.85:
                continue
            south_lat, west_lon = xz_to_ll(x0, z1)
            north_lat, east_lon = xz_to_ll(x1, z0)
            bbox_str = f"{south_lat:.6f},{west_lon:.6f},{north_lat:.6f},{east_lon:.6f}"
            q = query_template.format(bbox=bbox_str)
            data = fetch_overpass(q, f"{prefix}_{gx}_{gz}")
            for el in data.get("elements", []):
                key = (el["type"], el["id"])
                if key not in seen:
                    seen[key] = el
            time.sleep(0.35)
    return list(seen.values())


def fetch_wmts_fallback_map():
    """Stitch Kartverket topograatone WMTS tiles into a single 1024x1024 offline fallback minimap."""
    out_png = OUT_DIR / "minimap-fallback.png"
    if out_png.exists():
        print("  [cache] Minimap fallback already exists")
        return

    print("  [fetch] Stitching Kartverket WMTS topograatone offline minimap...")
    zoom = 14

    def deg2num_float(lat_deg, lon_deg, z):
        lat_rad = math.radians(lat_deg)
        n = 2.0 ** z
        xtile = (lon_deg + 180.0) / 360.0 * n
        ytile = (1.0 - math.asinh(math.tan(lat_rad)) / math.pi) / 2.0 * n
        return xtile, ytile

    north_lat, west_lon = xz_to_ll(-WORLD_HALF, -WORLD_HALF)
    south_lat, east_lon = xz_to_ll(WORLD_HALF, WORLD_HALF)

    x0f, y0f = deg2num_float(north_lat, west_lon, zoom)
    x1f, y1f = deg2num_float(south_lat, east_lon, zoom)
    tx_min, tx_max = int(math.floor(x0f)), int(math.floor(x1f))
    ty_min, ty_max = int(math.floor(y0f)), int(math.floor(y1f))

    cols = tx_max - tx_min + 1
    rows = ty_max - ty_min + 1
    mosaic = Image.new("RGB", (cols * 256, rows * 256), (214, 232, 238))

    for ty in range(ty_min, ty_max + 1):
        for tx in range(tx_min, tx_max + 1):
            url = f"https://cache.kartverket.no/v1/wmts/1.0.0/topograatone/default/webmercator/{zoom}/{ty}/{tx}.png"
            try:
                raw = fetch_bytes(url, timeout=20)
                tile = Image.open(io.BytesIO(raw)).convert("RGB")
                mosaic.paste(tile, ((tx - tx_min) * 256, (ty - ty_min) * 256))
            except Exception as e:
                print(f"    [warn] tile {zoom}/{ty}/{tx} failed: {e}")

    # Crop exact world square [-WORLD_HALF, +WORLD_HALF]
    px0 = int((x0f - tx_min) * 256)
    py0 = int((y0f - ty_min) * 256)
    px1 = int((x1f - tx_min) * 256)
    py1 = int((y1f - ty_min) * 256)
    cropped = mosaic.crop((px0, py0, px1, py1)).resize((1024, 1024), Image.Resampling.LANCZOS)
    cropped.save(out_png, format="PNG", optimize=True)
    print(f"  [ok] Saved {out_png} ({out_png.stat().st_size // 1024} KB)")


def sample_grid(arr: np.ndarray, x: float, z: float, min_x: float, max_x: float, min_z: float, max_z: float) -> float:
    h, w = arr.shape
    u = (x - min_x) / (max_x - min_x) * (w - 1)
    v = (z - min_z) / (max_z - min_z) * (h - 1)
    u = max(0.0, min(w - 1.0001, u))
    v = max(0.0, min(h - 1.0001, v))
    x0, y0 = int(u), int(v)
    fx, fy = u - x0, v - y0
    v00 = float(arr[y0, x0])
    v10 = float(arr[y0, x0 + 1])
    v01 = float(arr[y0 + 1, x0])
    v11 = float(arr[y0 + 1, x0 + 1])
    return (v00 * (1 - fx) + v10 * fx) * (1 - fy) + (v01 * (1 - fx) + v11 * fx) * fy


def polygon_area_signed(pts):
    a = 0.0
    n = len(pts)
    for i in range(n):
        x1, z1 = pts[i]
        x2, z2 = pts[(i + 1) % n]
        a += x1 * z2 - x2 * z1
    return 0.5 * a


def simplify_polygon(pts, min_dist=0.6):
    if len(pts) <= 4:
        return pts
    out = [pts[0]]
    for p in pts[1:]:
        dx = p[0] - out[-1][0]
        dz = p[1] - out[-1][1]
        if dx * dx + dz * dz >= min_dist * min_dist:
            out.append(p)
    if len(out) > 2:
        dx = out[0][0] - out[-1][0]
        dz = out[0][1] - out[-1][1]
        if dx * dx + dz * dz < min_dist * min_dist:
            out.pop()
    return out


def point_in_poly(px, pz, poly):
    inside = False
    n = len(poly)
    j = n - 1
    for i in range(n):
        xi, zi = poly[i]
        xj, zj = poly[j]
        if ((zi > pz) != (zj > pz)) and (px < (xj - xi) * (pz - zi) / ((zj - zi) + 1e-9) + xi):
            inside = not inside
        j = i
    return inside


def measure_building_from_dom(poly, dtm_global, dom_global, dtm_core, dom_core, core_half):
    """Use Kartverket DOM - DTM inside building footprint to measure real building height & roof rise."""
    xs = [p[0] for p in poly]
    zs = [p[1] for p in poly]
    cx = sum(xs) / len(xs)
    cz = sum(zs) / len(zs)

    use_core = (abs(cx) < core_half - 20) and (abs(cz) < core_half - 20)
    dtm_arr = dtm_core if use_core else dtm_global
    dom_arr = dom_core if use_core else dom_global
    b_half = core_half if use_core else WORLD_HALF

    # Sample centroid + edge midpoints + interior points
    samples_ground = []
    samples_diff = []
    min_x, max_x = min(xs), max(xs)
    min_z, max_z = min(zs), max(zs)

    # Always sample centroid
    g0 = sample_grid(dtm_arr, cx, cz, -b_half, b_half, -b_half, b_half)
    s0 = sample_grid(dom_arr, cx, cz, -b_half, b_half, -b_half, b_half)
    samples_ground.append(g0)
    if s0 - g0 > 1.5:
        samples_diff.append(s0 - g0)

    # Sample grid inside bbox
    steps = 4 if use_core else 3
    for ix in range(steps):
        for iz in range(steps):
            px = min_x + (max_x - min_x) * (ix + 0.5) / steps
            pz = min_z + (max_z - min_z) * (iz + 0.5) / steps
            if point_in_poly(px, pz, poly):
                g = sample_grid(dtm_arr, px, pz, -b_half, b_half, -b_half, b_half)
                s = sample_grid(dom_arr, px, pz, -b_half, b_half, -b_half, b_half)
                samples_ground.append(g)
                if s - g > 1.5:
                    samples_diff.append(s - g)

    ground = max(0.25, float(np.median(samples_ground))) if samples_ground else max(0.25, g0)
    if samples_diff:
        p50 = float(np.percentile(samples_diff, 50))
        p85 = float(np.percentile(samples_diff, 85))
        p95 = float(np.percentile(samples_diff, 95))
        # Eave height around 70% of peak, roof ridge rise = p95 - eave
        total_h = max(3.4, min(38.0, p95))
        ridge_rise = max(0.0, min(6.5, p95 - p50 * 0.85))
        eave_h = max(3.0, total_h - ridge_rise)
        measured = True
    else:
        eave_h = None
        ridge_rise = None
        measured = False

    return ground, eave_h, ridge_rise, measured


def main():
    print("=== Byvandring VR · Arendal — 3 km Real-World Data Preprocessor ===")

    # 1. Fetch Global DTM & DOM (505x505 covering 6300m x 6300m, 12.5m grid)
    dtm_global = fetch_arcgis_elevation("DTM", -WORLD_HALF, WORLD_HALF, -WORLD_HALF, WORLD_HALF, GRID_N, GRID_N, "dtm_global_505")
    dom_global = fetch_arcgis_elevation("DOM", -WORLD_HALF, WORLD_HALF, -WORLD_HALF, WORLD_HALF, GRID_N, GRID_N, "dom_global_505")

    # 2. Fetch High-Res Core DTM & DOM (701x701 covering [-700, +700], 2m resolution!) for accurate building heights & Pollen/Tyholmen/Torvet detail
    CORE_HALF = 700.0
    dtm_core = fetch_arcgis_elevation("DTM", -CORE_HALF, CORE_HALF, -CORE_HALF, CORE_HALF, 701, 701, "dtm_core_701")
    dom_core = fetch_arcgis_elevation("DOM", -CORE_HALF, CORE_HALF, -CORE_HALF, CORE_HALF, 701, 701, "dom_core_701")

    # Blend core high-res DTM cleanly into the global 505x505 grid (using exact sample at grid points)
    # so the terrain mesh in Pollen/Tyholmen is ultra-accurate
    for iz in range(GRID_N):
        z = -WORLD_HALF + (iz / (GRID_N - 1)) * (2 * WORLD_HALF)
        if abs(z) > CORE_HALF - 15:
            continue
        for ix in range(GRID_N):
            x = -WORLD_HALF + (ix / (GRID_N - 1)) * (2 * WORLD_HALF)
            if abs(x) > CORE_HALF - 15:
                continue
            dtm_global[iz, ix] = sample_grid(dtm_core, x, z, -CORE_HALF, CORE_HALF, -CORE_HALF, CORE_HALF)

    # 3. Fetch Kartverket WMTS offline minimap fallback
    fetch_wmts_fallback_map()

    # 4. Fetch OpenStreetMap data via Overpass for full 3 km radius in 3x3 tiled chunks (`out geom;`)
    q_buildings_tpl = '[out:json][timeout:45];way["building"]({bbox});out tags geom;'
    building_elements = fetch_overpass_tiled(q_buildings_tpl, "osm_bldg_t3", grid=3)

    q_infra_tpl = """[out:json][timeout:45];(
      way["highway"~"^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street|pedestrian|service|footway|path|cycleway|steps)$"]({bbox});
      way["man_made"~"^(pier|quay|breakwater)$"]({bbox});
      way["natural"~"^(water|wood|beach)$"]({bbox});
      way["landuse"~"^(forest|grass|recreation_ground)$"]({bbox});
      way["leisure"~"^(park|marina|garden)$"]({bbox});
    );out tags geom;"""
    infra_elements = fetch_overpass_tiled(q_infra_tpl, "osm_infra_t3", grid=3)

    q_pois_tpl = """[out:json][timeout:45];(
      node["name"]["tourism"]({bbox});
      node["name"]["historic"]({bbox});
      node["name"]["amenity"~"^(cafe|restaurant|pub|bar|ferry_terminal|place_of_worship|theatre|cinema|library|townhall|arts_centre|marketplace)$"]({bbox});
      node["name"]["shop"]({bbox});
      node["natural"="tree"]({bbox});
      way["name"]["tourism"]({bbox});
      way["name"]["historic"]({bbox});
      way["name"]["amenity"~"^(place_of_worship|townhall|ferry_terminal|marketplace)$"]({bbox});
    );out center tags;"""
    poi_elements = fetch_overpass_tiled(q_pois_tpl, "osm_pois_t3", grid=3)

    # Prepare sector buckets
    sectors = {}
    for sx in range(SECTOR_COUNT):
        for sz in range(SECTOR_COUNT):
            sectors[(sx, sz)] = {
                "sx": sx,
                "sz": sz,
                "buildings": [],
                "roads": [],
                "piers": [],
                "parks": [],
                "water": [],
                "trees": [],
                "pois": [],
            }

    def get_sector_idx(x, z):
        sx = int(math.floor((x + WORLD_HALF) / SECTOR_SIZE))
        sz = int(math.floor((z + WORLD_HALF) / SECTOR_SIZE))
        if 0 <= sx < SECTOR_COUNT and 0 <= sz < SECTOR_COUNT:
            return sx, sz
        return None

    # Process Buildings
    print(f"  [process] Processing {len(building_elements)} buildings with Kartverket DOM roof heights...")
    b_count = 0
    measured_count = 0
    for el in building_elements:
        if el["type"] != "way":
            continue
        geom = el.get("geometry", [])
        if len(geom) < 4:
            continue
        pts = []
        for g in geom[:-1]:  # drop closing duplicate
            x, z = ll_to_xz(g["lat"], g["lon"])
            pts.append([round(x, 2), round(z, 2)])
        if len(pts) < 3:
            continue
        pts = simplify_polygon(pts, min_dist=0.5)
        if len(pts) < 3:
            continue
        # Ensure consistent winding (CCW in XZ -> positive signed area)
        area = polygon_area_signed(pts)
        if abs(area) < 6.0:
            continue
        if area < 0:
            pts.reverse()

        cx = sum(p[0] for p in pts) / len(pts)
        cz = sum(p[1] for p in pts) / len(pts)
        dist = math.hypot(cx, cz)
        if dist > PLAYABLE_RADIUS + 140.0:
            continue

        sec = get_sector_idx(cx, cz)
        if not sec:
            continue

        tags = el.get("tags", {})
        ground, dom_eave, dom_ridge, measured = measure_building_from_dom(
            pts, dtm_global, dom_global, dtm_core, dom_core, CORE_HALF
        )
        if measured:
            measured_count += 1

        # Determine height from OSM tags or Kartverket DOM
        osm_h = None
        if "height" in tags:
            try:
                osm_h = float(tags["height"].replace("m", "").strip())
            except ValueError:
                pass
        if osm_h is None and "building:levels" in tags:
            try:
                osm_h = float(tags["building:levels"]) * 3.2
            except ValueError:
                pass

        btype = tags.get("building", "yes")
        if osm_h is not None:
            eave_h = max(3.0, min(42.0, osm_h))
            ridge_h = dom_ridge if (dom_ridge is not None and dom_ridge > 0.4) else (2.4 if btype in ("house", "detached", "residential", "yes") else 1.2)
        elif dom_eave is not None:
            eave_h = dom_eave
            ridge_h = dom_ridge
        else:
            eave_h = 6.8 if dist < 600 else 5.2
            ridge_h = 2.2

        # Detect roof shape
        roof_shape = tags.get("roof:shape", "")
        if not roof_shape:
            if btype in ("church", "cathedral"):
                roof_shape = "gabled"
            elif ridge_h >= 1.3 and abs(area) < 650:
                roof_shape = "gabled"
            elif abs(area) > 900:
                roof_shape = "flat"
            else:
                roof_shape = "hipped"

        b_rec = {
            "id": el["id"],
            "p": pts,
            "g": round(ground, 2),
            "h": round(eave_h, 2),
            "r": round(ridge_h, 2),
            "rs": roof_shape,
            "t": btype,
        }
        if tags.get("name"):
            b_rec["n"] = tags["name"]
        if tags.get("building:colour"):
            b_rec["c"] = tags["building:colour"]
        if tags.get("roof:colour"):
            b_rec["rc"] = tags["roof:colour"]
        if tags.get("amenity") or tags.get("shop") or tags.get("tourism"):
            b_rec["use"] = tags.get("amenity") or tags.get("shop") or tags.get("tourism")

        sectors[sec]["buildings"].append(b_rec)
        b_count += 1

    print(f"  [ok] Processed {b_count} buildings ({measured_count} measured with Kartverket DOM)")

    # Process Roads, Bridges, Piers, Parks, Water
    print(f"  [process] Processing {len(infra_elements)} roads, bridges, piers, parks, and water...")
    r_count = 0
    bridge_count = 0
    pier_count = 0
    for el in infra_elements:
        if el["type"] != "way":
            continue
        tags = el.get("tags", {})
        geom = el.get("geometry", [])
        if len(geom) < 2:
            continue
        pts = []
        for g in geom:
            x, z = ll_to_xz(g["lat"], g["lon"])
            pts.append([round(x, 2), round(z, 2)])
        if len(pts) < 2:
            continue

        cx = sum(p[0] for p in pts) / len(pts)
        cz = sum(p[1] for p in pts) / len(pts)
        if math.hypot(cx, cz) > PLAYABLE_RADIUS + 200.0:
            continue

        hw = tags.get("highway")
        mm = tags.get("man_made")
        nat = tags.get("natural")
        lu = tags.get("landuse")
        leis = tags.get("leisure")

        if hw:
            is_bridge = tags.get("bridge") in ("yes", "viaduct", "boardwalk", "movable", "cantilever")
            is_tunnel = tags.get("tunnel") in ("yes", "building_passage")
            if is_tunnel:
                continue  # skip underground tunnels on surface mesh
            layer = 0
            try:
                layer = int(tags.get("layer", "0"))
            except ValueError:
                layer = 0
            if is_bridge:
                bridge_count += 1

            # Determine surface & width
            surface = tags.get("surface", "")
            if not surface:
                if hw in ("pedestrian", "living_street") and math.hypot(cx, cz) < 550:
                    surface = "cobblestone"
                elif hw in ("footway", "path", "steps"):
                    surface = "paving"
                else:
                    surface = "asphalt"

            width_map = {
                "motorway": 11.0,
                "trunk": 10.0,
                "primary": 9.0,
                "secondary": 7.8,
                "tertiary": 6.8,
                "unclassified": 5.5,
                "residential": 5.2,
                "living_street": 5.0,
                "pedestrian": 5.5,
                "service": 3.8,
                "cycleway": 2.8,
                "footway": 2.4,
                "path": 1.8,
                "steps": 2.2,
            }
            w = width_map.get(hw, 4.5)
            # Assign road to every sector its segments touch? Better: assign to midpoint sector (roads may slightly overlap boundary cleanly)
            # For long roads, split into chunks per sector or assign to all touched sectors?
            # Assigning to touched sectors with deduplication by id in client, OR clipping/splitting polyline by sector!
            # Simple & exact: place in midpoint sector if short (<250m), else split polyline into <=180m chunks so every sector has its local roads!
            chunks = []
            cur = [pts[0]]
            acc = 0.0
            for i in range(1, len(pts)):
                seg = math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1])
                cur.append(pts[i])
                acc += seg
                if acc >= 180.0 and i < len(pts) - 1:
                    chunks.append(cur)
                    cur = [pts[i]]
                    acc = 0.0
            if len(cur) >= 2:
                chunks.append(cur)

            for chunk in chunks:
                mcx = sum(p[0] for p in chunk) / len(chunk)
                mcz = sum(p[1] for p in chunk) / len(chunk)
                sec = get_sector_idx(mcx, mcz)
                if not sec:
                    continue
                rec = {
                    "k": hw,
                    "w": w,
                    "s": surface,
                    "p": chunk,
                }
                if is_bridge:
                    rec["br"] = 1
                    rec["ly"] = max(1, layer)
                if tags.get("name"):
                    rec["n"] = tags["name"]
                if tags.get("area") == "yes" and len(chunk) >= 4:
                    rec["a"] = 1
                sectors[sec]["roads"].append(rec)
                r_count += 1

        elif mm in ("pier", "quay", "breakwater"):
            sec = get_sector_idx(cx, cz)
            if not sec:
                continue
            is_area = len(pts) >= 4 and pts[0] == pts[-1]
            sectors[sec]["piers"].append({
                "k": mm,
                "p": pts[:-1] if is_area else pts,
                "a": 1 if is_area else 0,
                "n": tags.get("name", ""),
            })
            pier_count += 1

        elif nat == "water":
            if len(pts) >= 4:
                sec = get_sector_idx(cx, cz)
                if sec:
                    sectors[sec]["water"].append({"p": simplify_polygon(pts[:-1], 2.0), "n": tags.get("name", "")})

        elif nat in ("wood",) or lu in ("forest", "grass", "recreation_ground") or leis in ("park", "garden"):
            if len(pts) >= 4:
                sec = get_sector_idx(cx, cz)
                if sec:
                    sectors[sec]["parks"].append({
                        "k": nat or lu or leis,
                        "p": simplify_polygon(pts[:-1], 3.0),
                        "n": tags.get("name", ""),
                    })

    print(f"  [ok] Processed {r_count} road segments ({bridge_count} bridges), {pier_count} piers/quays")

    # Process POIs & Trees
    poi_count = 0
    tree_count = 0
    for el in poi_elements:
        tags = el.get("tags", {})
        lat = el.get("lat") or (el.get("center") or {}).get("lat")
        lon = el.get("lon") or (el.get("center") or {}).get("lon")
        if lat is None or lon is None:
            continue
        x, z = ll_to_xz(lat, lon)
        if math.hypot(x, z) > PLAYABLE_RADIUS:
            continue
        sec = get_sector_idx(x, z)
        if not sec:
            continue

        if tags.get("natural") == "tree":
            sectors[sec]["trees"].append([round(x, 1), round(z, 1)])
            tree_count += 1
        elif tags.get("name"):
            sectors[sec]["pois"].append({
                "n": tags["name"],
                "x": round(x, 1),
                "z": round(z, 1),
                "k": tags.get("tourism") or tags.get("historic") or tags.get("amenity") or tags.get("shop") or "place",
                "wiki": tags.get("wikipedia", ""),
            })
            poi_count += 1

    print(f"  [ok] Processed {poi_count} POIs, {tree_count} mapped trees")

    # 5. Save global heightmap binary (Int16 scaled by 50 -> 2cm vertical precision, ~510 KB total!)
    # Having the compact global DTM array loaded once at boot means:
    # - ZERO sector boundary cracks (exact shared grid)
    # - Instant collision/height queries anywhere in the 3 km radius
    # - Fast sector mesh generation without re-downloading height grids!
    dtm_q = np.clip(np.round(dtm_global * 50.0), -32000, 32000).astype(np.int16)
    heightmap_path = OUT_DIR / "terrain-dtm-505.bin"
    dtm_q.tofile(heightmap_path)
    print(f"  [ok] Saved global Kartverket DTM heightmap: {heightmap_path.name} ({heightmap_path.stat().st_size // 1024} KB)")

    # 6. Save per-sector JSON files & manifest
    sector_manifest = {}
    total_sector_bytes = 0
    for (sx, sz), sdata in sectors.items():
        # Compute sector center distance from Pollen
        scx = -WORLD_HALF + (sx + 0.5) * SECTOR_SIZE
        scz = -WORLD_HALF + (sz + 0.5) * SECTOR_SIZE
        sdist = math.hypot(scx, scz)
        key = f"{sx}_{sz}"
        spath = OUT_DIR / "sectors" / f"s_{key}.json"
        raw = json.dumps(sdata, separators=(",", ":"), ensure_ascii=False)
        spath.write_text(raw, encoding="utf-8")
        sz_bytes = spath.stat().st_size
        total_sector_bytes += sz_bytes
        sector_manifest[key] = {
            "b": len(sdata["buildings"]),
            "r": len(sdata["roads"]),
            "p": len(sdata["pois"]),
            "d": round(sdist, 1),
            "bytes": sz_bytes,
        }

    # Exact verified OSM coordinates for Arendal's 6 iconic landmarks (all inside core sector 4,4!)
    landmarks = [
        {
            "id": "pollen",
            "name": "Pollen",
            "subtitle": "Arendals indre havn og hjerte",
            "lat": 58.46005,
            "lon": 8.76840,
            "wikiTitle": "Pollen_(Arendal)",
            "badge": "Havneutforsker",
            "description": "Pollen er Arendals lune indre havn, omkranset av trehus, uteserveringer, fiskebåter og småbåtbrygger. Herfra går fergene ut til Hisøy og Tromøy hele sommeren.",
            "facts": "Sentrum for Arendals maritime historie siden 1600-tallet.",
        },
        {
            "id": "tyholmen",
            "name": "Tyholmen",
            "subtitle": "Historisk sørlandsbebyggelse",
            "lat": 58.45845,
            "lon": 8.76705,
            "wikiTitle": "Tyholmen",
            "badge": "Trehusvandrer",
            "description": "Tyholmen er Arendals eldste bydel med smale brosteinsgater, hvitmalte og fargerike trehus fra 1600- og 1700-tallet, og sjarmerende smau ned mot sjøen.",
            "facts": "Bevart gjennom bybrannene som rammet resten av sentrum i 1863 og 1868.",
        },
        {
            "id": "trefoldighetskirken",
            "name": "Trefoldighetskirken",
            "subtitle": "Sørlandets katedral",
            "lat": 58.45904,
            "lon": 8.76581,
            "wikiTitle": "Trefoldighetskirken_(Arendal)",
            "badge": "Spirentusiast",
            "description": "Den nygotiske teglsteinskirken på Tyholmen ble innviet i 1888 og ruver over byen med sitt 87 meter høye spir — et tydelig landemerke fra både land og sjø.",
            "facts": "Tegnet av arkitekt Christian Fürst; et av Norges høyeste kirketårn.",
        },
        {
            "id": "gamle-radhus",
            "name": "Arendal gamle rådhus",
            "subtitle": "Norges nest største trebygning",
            "lat": 58.45752,
            "lon": 8.76532,
            "wikiTitle": "Arendal_gamle_rådhus",
            "badge": "Historiekjenner",
            "description": "Det staselige empirebygget fra 1815 ligger rett ved vannkanten på Tyholmen. Det ble opprinnelig bygget som kjøpmannspalass for familien Kallevig.",
            "facts": "Huser i dag en unik portrettsamling og kulturarrangementer.",
        },
        {
            "id": "torvet",
            "name": "Torvet & Kanalplassen",
            "subtitle": "Byens åpne møteplass",
            "lat": 58.46145,
            "lon": 8.76682,
            "wikiTitle": "Arendal",
            "badge": "Torgvandrer",
            "description": "Fra Kanalplassen og opp til Torvet møtes handlegater, kafeer og det karakteristiske sørlandske bylivet. På sommerdager yrer plassene av liv og musikk.",
            "facts": "Sammenbinder Pollen med gågatene og Glasheisen opp til Fløyheia.",
        },
        {
            "id": "langbryggen",
            "name": "Langbryggen",
            "subtitle": "Solrik bryggepromenade mot Byfjorden",
            "lat": 58.45893,
            "lon": 8.77210,
            "wikiTitle": "Langbryggen_(Arendal)",
            "badge": "Bryggepromenadør",
            "description": "Langbryggen strekker seg østover fra Pollen langs Byfjorden med utsikt over til Tromøy, historiske sjøboder, seilbåter og solsiden av havna.",
            "facts": "Populær spasertur fra sentrum mot Barbu og gjestehavna.",
        },
    ]

    for lm in landmarks:
        lx, lz = ll_to_xz(lm["lat"], lm["lon"])
        lg = max(0.4, sample_grid(dtm_global, lx, lz, -WORLD_HALF, WORLD_HALF, -WORLD_HALF, WORLD_HALF))
        lm["x"] = round(lx, 2)
        lm["z"] = round(lz, 2)
        lm["y"] = round(lg, 2)
        print(f"  [landmark] {lm['name']:24s} -> xz=({lx:6.1f}, {lz:6.1f}), DTM={lg:.2f}m")

    # Exact dry spawn on the pier/brygga ved Pollen (looking right into Pollen harbor & Tyholmen!)
    spawn_candidates = [
        (58.46005, 8.76840),  # Brygga ved Pollen (north-west quay edge)
        (58.45980, 8.76795),  # West brygge along Pollen toward Tyholmen
        (58.45965, 8.76895),  # East brygge along Pollen
    ]
    best_spawn = None
    for slat, slon in spawn_candidates:
        sx0, sz0 = ll_to_xz(slat, slon)
        sh = sample_grid(dtm_core, sx0, sz0, -CORE_HALF, CORE_HALF, -CORE_HALF, CORE_HALF)
        print(f"  [spawn check] ({slat}, {slon}) -> xz=({sx0:.1f}, {sz0:.1f}), DTM={sh:.2f}m")
        if best_spawn is None and 0.35 <= sh <= 4.5:
            best_spawn = {"x": round(sx0, 2), "z": round(sz0, 2), "y": round(sh, 2), "lat": slat, "lon": slon}
    if best_spawn is None:
        sx0, sz0 = ll_to_xz(58.46005, 8.76840)
        best_spawn = {"x": round(sx0, 2), "z": round(sz0, 2), "y": 1.4, "lat": 58.46005, "lon": 8.76840}

    manifest = {
        "version": "arendal-v1",
        "generatedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "center": {"lat": LAT0, "lon": LON0, "name": "Pollen, Arendal"},
        "playableRadius": PLAYABLE_RADIUS,
        "worldHalf": WORLD_HALF,
        "sectorCount": SECTOR_COUNT,
        "sectorSize": SECTOR_SIZE,
        "cellsPerSector": CELLS_PER_SECTOR,
        "gridN": GRID_N,
        "heightScale": 50.0,
        "spawn": best_spawn,
        "coreSector": [4, 4],
        "landmarks": landmarks,
        "stats": {
            "buildings": b_count,
            "buildingsDomMeasured": measured_count,
            "roadSegments": r_count,
            "bridges": bridge_count,
            "piers": pier_count,
            "pois": poi_count,
            "trees": tree_count,
            "totalSectorKB": round(total_sector_bytes / 1024, 1),
        },
        "sectors": sector_manifest,
        "credits": [
            "Kartverket (DTM, DOM, Topografisk gråtone WMTS, Vannstand / Tide API)",
            "OpenStreetMap-bidragsytere (ODbL) via Overpass API",
            "Entur (sanntidsposisjoner for buss og ferge)",
            "MET Norway (Locationforecast værdata)",
            "Wikipedia & Wikimedia Commons (stedsbeskrivelser og geotaggede bilder)",
            "Artsdatabanken Artskart & GBIF (naturobservasjoner)",
            "Geonorge Adresse-API (steds- og adressereferanse)",
        ],
    }

    (OUT_DIR / "manifest.json").write_text(json.dumps(manifest, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"=== DONE! Total sector payload: {total_sector_bytes / 1024:.1f} KB across {SECTOR_COUNT*SECTOR_COUNT} sectors ===")


if __name__ == "__main__":
    main()
