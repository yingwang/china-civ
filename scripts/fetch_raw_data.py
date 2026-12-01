#!/usr/bin/env python3
"""
Step 1A: Download and cache authoritative raw geographic, elevation, hydrography,
and ERA5 climate datasets for ChinaCiv into data/raw/.

All sources are public, open, key-free datasets:
1. Administrative boundaries (34 provincial divisions + 330+ prefecture divisions + Ten-Dash Line):
   DataV.GeoAtlas (GS national standard cartographic boundaries)
2. Elevation & Bathymetry (~3.5 km resolution across 71E-137E, 3N-55N):
   AWS Open Data Registry — Mapzen Terrarium SRTM/ETOPO tiles (zoom=5)
3. Rivers & Lakes (10m vector centerlines & polygons):
   Natural Earth 10m (nvkelso/natural-earth-vector)
4. Climate Normals (ERA5 2021-2023 annual precipitation mm & mean/Jan/Jul temperature C):
   Open-Meteo ERA5 Archive API across a 2.5-deg grid over China & South China Sea
"""

from __future__ import annotations

import concurrent.futures
import json
import math
import time
from pathlib import Path
import requests

ROOT = Path(__file__).resolve().parent.parent
RAW_DIR = ROOT / "data" / "raw"
PROV_DIR = RAW_DIR / "provinces"
TILE_DIR = RAW_DIR / "terrarium_z5"

UA = {"User-Agent": "ChinaCiv-DataPipeline/1.0 (https://github.com/local/china-civ)"}


def fetch_bytes(url: str, retries: int = 3, timeout: int = 20) -> bytes:
    last_err = None
    for attempt in range(retries):
        try:
            r = requests.get(url, headers=UA, timeout=timeout)
            if r.status_code == 200:
                return r.content
            if r.status_code == 404:
                raise FileNotFoundError(url)
            last_err = RuntimeError(f"HTTP {r.status_code} for {url}")
        except FileNotFoundError:
            raise
        except Exception as exc:
            last_err = exc
        time.sleep(0.5 * (attempt + 1))
    raise RuntimeError(f"Failed to fetch {url}: {last_err}")


def download_admin_boundaries() -> None:
    PROV_DIR.mkdir(parents=True, exist_ok=True)
    country_path = RAW_DIR / "100000_full.json"
    if not country_path.exists():
        country_path.write_bytes(
            fetch_bytes("https://geo.datav.aliyun.com/areas_v3/bound/100000_full.json")
        )
    country = json.loads(country_path.read_text(encoding="utf-8"))
    adcodes = [
        str(f["properties"]["adcode"])
        for f in country["features"]
        if str(f["properties"].get("adcode", "")).isdigit()
    ]
    print(f"[admin] Country loaded: {len(adcodes)} provincial divisions")

    def fetch_prov(code: str) -> str:
        out = PROV_DIR / f"{code}.json"
        if out.exists() and out.stat().st_size > 100:
            return f"{code}:cached"
        for suffix in ("_full.json", ".json"):
            url = f"https://geo.datav.aliyun.com/areas_v3/bound/{code}{suffix}"
            try:
                data = fetch_bytes(url)
                out.write_bytes(data)
                return f"{code}:ok({suffix})"
            except FileNotFoundError:
                continue
        return f"{code}:missing"

    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as ex:
        results = list(ex.map(fetch_prov, adcodes))
    print("[admin] Provincial files:", ", ".join(results[:8]), f"... total {len(results)}")


def lonlat_to_tile(lon: float, lat: float, z: int) -> tuple[int, int]:
    lat_rad = math.radians(max(-85.0, min(85.0, lat)))
    n = 2 ** z
    xtile = int((lon + 180.0) / 360.0 * n)
    ytile = int((1.0 - math.asinh(math.tan(lat_rad)) / math.pi) / 2.0 * n)
    return xtile, ytile


def download_terrarium_tiles() -> None:
    z = 5
    TILE_DIR.mkdir(parents=True, exist_ok=True)
    x_min, y_min = lonlat_to_tile(71.0, 55.0, z)
    x_max, y_max = lonlat_to_tile(137.0, 2.5, z)
    coords = [(x, y) for x in range(x_min, x_max + 1) for y in range(y_min, y_max + 1)]

    def fetch_one(xy: tuple[int, int]) -> str:
        x, y = xy
        out = TILE_DIR / f"{z}_{x}_{y}.png"
        if out.exists() and out.stat().st_size > 500:
            return "cached"
        url = f"https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"
        out.write_bytes(fetch_bytes(url))
        return "downloaded"

    with concurrent.futures.ThreadPoolExecutor(max_workers=10) as ex:
        statuses = list(ex.map(fetch_one, coords))
    print(
        f"[elevation] Terrarium z={z} tiles ({x_min}..{x_max}, {y_min}..{y_max}): "
        f"{len(coords)} tiles ({statuses.count('downloaded')} new, {statuses.count('cached')} cached)"
    )


def bbox_intersects_china(geom: dict) -> bool:
    coords = geom.get("coordinates", [])
    gtype = geom.get("type", "")

    def iter_pts(c):
        if not c:
            return
        if isinstance(c[0], (int, float)):
            yield c[0], c[1]
        else:
            for sub in c:
                yield from iter_pts(sub)

    for lon, lat in iter_pts(coords):
        if 70.0 <= lon <= 137.0 and 2.0 <= lat <= 55.5:
            return True
    return False


def download_hydrography() -> None:
    rivers_out = RAW_DIR / "china_rivers_10m.json"
    lakes_out = RAW_DIR / "china_lakes_10m.json"

    if not rivers_out.exists():
        raw = fetch_bytes(
            "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_10m_rivers_lake_centerlines.geojson",
            timeout=35,
        )
        gj = json.loads(raw.decode("utf-8"))
        feats = [f for f in gj["features"] if f.get("geometry") and bbox_intersects_china(f["geometry"])]
        rivers_out.write_text(json.dumps({"type": "FeatureCollection", "features": feats}, ensure_ascii=False), encoding="utf-8")
        print(f"[hydro] Cropped 10m rivers in China region: {len(feats)} features")
    else:
        print("[hydro] Rivers cached")

    if not lakes_out.exists():
        raw = fetch_bytes(
            "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_10m_lakes.geojson",
            timeout=35,
        )
        gj = json.loads(raw.decode("utf-8"))
        feats = [f for f in gj["features"] if f.get("geometry") and bbox_intersects_china(f["geometry"])]
        lakes_out.write_text(json.dumps({"type": "FeatureCollection", "features": feats}, ensure_ascii=False), encoding="utf-8")
        print(f"[hydro] Cropped 10m lakes in China region: {len(feats)} features")
    else:
        print("[hydro] Lakes cached")


def download_climate_grid() -> None:
    climate_out = RAW_DIR / "nasa_power_china_climatology.json"
    if climate_out.exists() and climate_out.stat().st_size > 100_000:
        print("[climate] NASA POWER 30-year climatology cached")
        return

    lon_spans = [(72, 82), (82, 92), (92, 102), (102, 112), (112, 122), (122, 132), (132, 136)]
    lat_spans = [(3, 13), (13, 23), (23, 33), (33, 43), (43, 53), (53, 55)]
    boxes = [(lo0, lo1, la0, la1) for lo0, lo1 in lon_spans for la0, la1 in lat_spans]

    merged: dict[tuple[float, float], dict] = {}

    def fetch_box(args: tuple[int, int, int, int, str]):
        lo0, lo1, la0, la1, param = args
        url = (
            "https://power.larc.nasa.gov/api/temporal/climatology/regional"
            f"?parameters={param}&community=AG"
            f"&longitude-min={lo0}&longitude-max={lo1}"
            f"&latitude-min={la0}&latitude-max={la1}&format=JSON"
        )
        raw = fetch_bytes(url, retries=3, timeout=30)
        return param, json.loads(raw.decode("utf-8")).get("features", [])

    tasks = [(lo0, lo1, la0, la1, p) for (lo0, lo1, la0, la1) in boxes for p in ("PRECTOTCORR", "T2M")]
    with concurrent.futures.ThreadPoolExecutor(max_workers=6) as ex:
        for idx, (param, feats) in enumerate(ex.map(fetch_box, tasks), 1):
            for feat in feats:
                lon, lat = feat["geometry"]["coordinates"][:2]
                key = (round(float(lon), 3), round(float(lat), 3))
                rec = merged.setdefault(key, {"lon": key[0], "lat": key[1]})
                vals = feat["properties"]["parameter"][param]
                if param == "PRECTOTCORR":
                    rec["precip_mm"] = round(float(vals["ANN"]) * 365.25, 1)
                    rec["precip_jul_mm"] = round(float(vals["JUL"]) * 31.0, 1)
                else:
                    rec["temp_ann_c"] = round(float(vals["ANN"]), 2)
                    rec["temp_jan_c"] = round(float(vals["JAN"]), 2)
                    rec["temp_jul_c"] = round(float(vals["JUL"]), 2)
            if idx % 20 == 0 or idx == len(tasks):
                print(f"[climate] NASA POWER tiles {idx}/{len(tasks)} ({len(merged)} grid points)")

    points = list(merged.values())
    climate_out.write_text(json.dumps({"points": points}, ensure_ascii=False), encoding="utf-8")
    print(f"[climate] Saved {len(points)} 0.5-deg NASA POWER 30-yr climate grid points to {climate_out.name}")


if __name__ == "__main__":
    RAW_DIR.mkdir(parents=True, exist_ok=True)
    download_admin_boundaries()
    download_terrarium_tiles()
    download_hydrography()
    download_climate_grid()
    print("[done] All raw geographic, elevation, hydrography, and ERA5 climate data ready.")
