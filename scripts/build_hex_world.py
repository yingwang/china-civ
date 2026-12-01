#!/usr/bin/env python3
"""
Step 1B: Build the complete ChinaCiv ~14,500-hex world dataset (data/china_civ_data.js
and data/china_civ_summary.json) from cached authoritative raw datasets + curated statistics,
then execute a strict automated audit of all 34 provincial divisions, 360+ prefectures,
Taiwan, Hainan, Diaoyu Islands, Aksai Chin, Zangnan, and South China Sea Islands
(Dongsha, Xisha, Zhongsha, Nansha).
"""

from __future__ import annotations

import json
import math
from pathlib import Path
import numpy as np
from matplotlib.path import Path as MplPath
from PIL import Image
from scipy.spatial import cKDTree

from curated_datasets import (
    CITY_OVERRIDES,
    GUARANTEED_TERRITORY_ANCHORS,
    HISTORIC_ROUTES,
    HSR_CORRIDORS,
    LANDMARK_SEARCH_ALIASES,
    PROVINCE_STATS,
    REGIONAL_RESOURCES,
    STRATEGIC_PASSES,
    TAIWAN_SUBDIVISIONS,
    WONDERS,
)

ROOT = Path(__file__).resolve().parent.parent
RAW_DIR = ROOT / "data" / "raw"
OUT_DIR = ROOT / "data"

# ============================================================================
# 1. China Albers Equal-Area Conic Projection (in kilometers)
#    Standard parallels: 25N, 47N | Central meridian: 105E | Origin: 35N
# ============================================================================
R_EARTH_KM = 6371.0072
PHI1 = math.radians(25.0)
PHI2 = math.radians(47.0)
PHI0 = math.radians(35.0)
LAM0 = math.radians(105.0)

_N = 0.5 * (math.sin(PHI1) + math.sin(PHI2))
_C = math.cos(PHI1) ** 2 + 2.0 * _N * math.sin(PHI1)
_RHO0 = (R_EARTH_KM / _N) * math.sqrt(_C - 2.0 * _N * math.sin(PHI0))


def lonlat_to_xy(lon_deg: float, lat_deg: float) -> tuple[float, float]:
    lam = math.radians(lon_deg)
    phi = math.radians(lat_deg)
    rho = (R_EARTH_KM / _N) * math.sqrt(max(0.0, _C - 2.0 * _N * math.sin(phi)))
    theta = _N * (lam - LAM0)
    x = rho * math.sin(theta)
    y = _RHO0 - rho * math.cos(theta)  # positive North
    return x, y


def lonlat_to_xy_vec(lons: np.ndarray, lats: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    lam = np.radians(lons)
    phi = np.radians(lats)
    rho = (R_EARTH_KM / _N) * np.sqrt(np.maximum(0.0, _C - 2.0 * _N * np.sin(phi)))
    theta = _N * (lam - LAM0)
    x = rho * np.sin(theta)
    y = _RHO0 - rho * np.cos(theta)
    return x, y


def xy_to_lonlat(x: float, y: float) -> tuple[float, float]:
    dy = _RHO0 - y
    rho = math.hypot(x, dy)
    if rho < 1e-9:
        return math.degrees(LAM0), 90.0 if _N > 0 else -90.0
    theta = math.atan2(x, dy) if _N > 0 else math.atan2(-x, -dy)
    sin_phi = min(1.0, max(-1.0, (_C - (rho * _N / R_EARTH_KM) ** 2) / (2.0 * _N)))
    phi = math.asin(sin_phi)
    lam = LAM0 + theta / _N
    return math.degrees(lam), math.degrees(phi)


# Pointy-top axial hex coordinates (q, r) with center-to-center spacing ~27.8 km
# Hex outer radius HEX_SIZE_KM = spacing / sqrt(3)
HEX_SPACING_KM = 27.6
HEX_SIZE_KM = HEX_SPACING_KM / math.sqrt(3.0)  # ~15.93 km, area ~660 km^2


def qr_to_xy(q: int, r: int) -> tuple[float, float]:
    x = HEX_SIZE_KM * math.sqrt(3.0) * (q + 0.5 * r)
    y = HEX_SIZE_KM * 1.5 * r
    return x, y


def xy_to_qr(x: float, y: float) -> tuple[int, int]:
    qf = (math.sqrt(3.0) / 3.0 * x - 1.0 / 3.0 * y) / HEX_SIZE_KM
    rf = (2.0 / 3.0 * y) / HEX_SIZE_KM
    return axial_round(qf, rf)


def axial_round(qf: float, rf: float) -> tuple[int, int]:
    sf = -qf - rf
    rq, rr, rs = round(qf), round(rf), round(sf)
    dq, dr, ds = abs(rq - qf), abs(rr - rf), abs(rs - sf)
    if dq > dr and dq > ds:
        rq = -rr - rs
    elif dr > ds:
        rr = -rq - rs
    return int(rq), int(rr)


HEX_DIRS = [(1, 0), (1, -1), (0, -1), (-1, 0), (-1, 1), (0, 1)]


# ============================================================================
# 2. Load Terrarium Elevation Mosaic (z=5, ~3.5 km/pixel)
# ============================================================================
class ElevationSampler:
    def __init__(self, tile_dir: Path, z: int = 5):
        self.z = z
        self.x0, self.x1 = 22, 28
        self.y0, self.y1 = 10, 15
        w = (self.x1 - self.x0 + 1) * 256
        h = (self.y1 - self.y0 + 1) * 256
        self.elev = np.zeros((h, w), dtype=np.float32)
        for tx in range(self.x0, self.x1 + 1):
            for ty in range(self.y0, self.y1 + 1):
                p = tile_dir / f"{z}_{tx}_{ty}.png"
                if not p.exists():
                    continue
                arr = np.asarray(Image.open(p).convert("RGB"), dtype=np.float32)
                e = (arr[:, :, 0] * 256.0 + arr[:, :, 1] + arr[:, :, 2] / 256.0) - 32768.0
                ox = (tx - self.x0) * 256
                oy = (ty - self.y0) * 256
                self.elev[oy:oy + 256, ox:ox + 256] = e
        self.h, self.w = h, w

    def _lonlat_to_px(self, lons: np.ndarray, lats: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        n = 2 ** self.z
        lat_rad = np.radians(np.clip(lats, -85.0, 85.0))
        px = ((lons + 180.0) / 360.0 * n - self.x0) * 256.0
        py = ((1.0 - np.arcsinh(np.tan(lat_rad)) / np.pi) / 2.0 * n - self.y0) * 256.0
        px = np.clip(px.astype(np.int32), 0, self.w - 1)
        py = np.clip(py.astype(np.int32), 0, self.h - 1)
        return px, py

    def sample_hexes(self, lons: np.ndarray, lats: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
        """Sample a 9-point stencil (~18km span) per hex for mean elevation, peak, and local relief."""
        offsets = [
            (0.0, 0.0),
            (0.09, 0.0), (-0.09, 0.0), (0.0, 0.08), (0.0, -0.08),
            (0.06, 0.06), (-0.06, 0.06), (0.06, -0.06), (-0.06, -0.06),
        ]
        samples = []
        for dlon, dlat in offsets:
            px, py = self._lonlat_to_px(lons + dlon, lats + dlat)
            samples.append(self.elev[py, px])
        stack = np.stack(samples, axis=0)
        mean_e = np.mean(stack, axis=0)
        max_e = np.max(stack, axis=0)
        relief = np.max(stack, axis=0) - np.min(stack, axis=0)
        return mean_e, max_e, relief


# ============================================================================
# 3. Geometry Helpers (GeoJSON Polygons -> Albers Paths)
# ============================================================================
def extract_rings_xy(geometry: dict) -> list[np.ndarray]:
    gtype = geometry.get("type")
    coords = geometry.get("coordinates", [])
    rings = []
    if gtype == "Polygon":
        polys = [coords]
    elif gtype == "MultiPolygon":
        polys = coords
    else:
        return rings
    for poly in polys:
        if not poly:
            continue
        outer = np.asarray(poly[0], dtype=np.float64)
        if len(outer) >= 3:
            xs, ys = lonlat_to_xy_vec(outer[:, 0], outer[:, 1])
            rings.append(np.column_stack([xs, ys]))
    return rings


def simplify_ring(pts: np.ndarray, min_dist_km: float = 8.0) -> list[list[float]]:
    if len(pts) <= 4:
        return [[round(float(x), 1), round(float(y), 1)] for x, y in pts]
    kept = [pts[0]]
    for p in pts[1:-1]:
        if math.hypot(float(p[0] - kept[-1][0]), float(p[1] - kept[-1][1])) >= min_dist_km:
            kept.append(p)
    kept.append(pts[0])
    if len(kept) < 4:
        return [[round(float(x), 1), round(float(y), 1)] for x, y in pts[:: max(1, len(pts) // 4)]]
    return [[round(float(x), 1), round(float(y), 1)] for x, y in kept]


# ============================================================================
# 4. Main World Builder
# ============================================================================
def build_world() -> dict:
    print("[1/7] Loading administrative polygons (34 provincial divisions + 370 prefectures)...")
    country_gj = json.loads((RAW_DIR / "100000_full.json").read_text(encoding="utf-8"))

    # Generate candidate hex grid covering China + South China Sea (lon 72..136, lat 3.2..54.2)
    corner_lons = np.linspace(72.0, 136.0, 40)
    corner_lats = np.linspace(3.2, 54.2, 40)
    grid_lon, grid_lat = np.meshgrid(corner_lons, corner_lats)
    gx, gy = lonlat_to_xy_vec(grid_lon.ravel(), grid_lat.ravel())
    x_min, x_max = float(gx.min()) - 60.0, float(gx.max()) + 60.0
    y_min, y_max = float(gy.min()) - 60.0, float(gy.max()) + 60.0

    r_min = int(math.floor(y_min / (1.5 * HEX_SIZE_KM))) - 1
    r_max = int(math.ceil(y_max / (1.5 * HEX_SIZE_KM))) + 1

    cand_q, cand_r, cand_x, cand_y = [], [], [], []
    for r in range(r_min, r_max + 1):
        y = HEX_SIZE_KM * 1.5 * r
        q0 = int(math.floor(x_min / (HEX_SIZE_KM * math.sqrt(3.0)) - 0.5 * r)) - 1
        q1 = int(math.ceil(x_max / (HEX_SIZE_KM * math.sqrt(3.0)) - 0.5 * r)) + 1
        for q in range(q0, q1 + 1):
            x = HEX_SIZE_KM * math.sqrt(3.0) * (q + 0.5 * r)
            cand_q.append(q)
            cand_r.append(r)
            cand_x.append(x)
            cand_y.append(y)

    cand_q_arr = np.asarray(cand_q, dtype=np.int32)
    cand_r_arr = np.asarray(cand_r, dtype=np.int32)
    cand_xy = np.column_stack([cand_x, cand_y])
    qr_to_cand_idx = {(int(q), int(r)): idx for idx, (q, r) in enumerate(zip(cand_q, cand_r))}
    print(f"    Candidate bounding-box hexes: {len(cand_xy):,}")

    # Assign provinces & prefectures
    cand_prov = np.full(len(cand_xy), "", dtype=object)
    cand_pref_code = np.full(len(cand_xy), "", dtype=object)
    cand_pref_name = np.full(len(cand_xy), "", dtype=object)

    direct_munis = {"110000", "120000", "310000", "500000", "810000", "820000"}
    province_borders_xy: list[dict] = []
    ten_dash_lines_xy: list[list[list[float]]] = []
    prefecture_records: dict[str, dict] = {}

    # Extract Ten-Dash Line & Provincial boundary polylines
    for feat in country_gj["features"]:
        code = str(feat["properties"].get("adcode", ""))
        if code == "100000_JD":
            g = feat["geometry"]
            polys = g["coordinates"] if g["type"] == "MultiPolygon" else [g["coordinates"]]
            for poly in polys:
                for ring in poly:
                    arr = np.asarray(ring, dtype=np.float64)
                    xs, ys = lonlat_to_xy_vec(arr[:, 0], arr[:, 1])
                    ten_dash_lines_xy.append(simplify_ring(np.column_stack([xs, ys]), 4.0))
            continue
        if not code.isdigit():
            continue
        rings = extract_rings_xy(feat["geometry"])
        province_borders_xy.append({
            "adcode": code,
            "name": PROVINCE_STATS[code]["short"],
            "rings": [simplify_ring(r, 9.0) for r in rings if len(r) >= 4],
        })

    # Rasterize prefecture polygons into candidate hexes
    for pcode, pmeta in PROVINCE_STATS.items():
        pf = json.loads((RAW_DIR / "provinces" / f"{pcode}.json").read_text(encoding="utf-8"))
        if pcode == "710000":
            # Taiwan: rasterize main + outlying island rings, then Voronoi-split into 15 subdivisions
            tw_sub_xy = np.array([lonlat_to_xy(s["lon"], s["lat"]) for s in TAIWAN_SUBDIVISIONS])
            tw_tree = cKDTree(tw_sub_xy)
            for s in TAIWAN_SUBDIVISIONS:
                prefecture_records[s["adcode"]] = {
                    "adcode": s["adcode"],
                    "name": s["name"],
                    "prov_code": "710000",
                    "prov_short": "台湾",
                    "lon": s["lon"],
                    "lat": s["lat"],
                    "hex_indices": [],
                }
            for sf in pf["features"]:
                for ring in extract_rings_xy(sf["geometry"]):
                    bx0, by0 = ring.min(axis=0) - 5.0
                    bx1, by1 = ring.max(axis=0) + 5.0
                    mask_box = (
                        (cand_xy[:, 0] >= bx0) & (cand_xy[:, 0] <= bx1)
                        & (cand_xy[:, 1] >= by0) & (cand_xy[:, 1] <= by1)
                    )
                    idxs = np.nonzero(mask_box)[0]
                    if len(idxs) > 0:
                        inside = MplPath(ring).contains_points(cand_xy[idxs])
                        hit = idxs[inside]
                    else:
                        hit = np.array([], dtype=np.int32)
                    # Snap small islands (<1 hex) to nearest hex cell
                    if len(hit) == 0 and len(ring) >= 3:
                        cx, cy = ring.mean(axis=0)
                        q, r = xy_to_qr(float(cx), float(cy))
                        if (q, r) in qr_to_cand_idx:
                            hit = np.array([qr_to_cand_idx[(q, r)]], dtype=np.int32)
                    if len(hit) > 0:
                        _, sub_ids = tw_tree.query(cand_xy[hit])
                        for h_idx, sid in zip(hit, sub_ids):
                            sub = TAIWAN_SUBDIVISIONS[int(sid)]
                            cand_prov[h_idx] = "710000"
                            cand_pref_code[h_idx] = sub["adcode"]
                            cand_pref_name[h_idx] = sub["name"]
            continue

        if pcode in direct_munis:
            # Direct-controlled municipalities & SARs count as single unified city-prefecture
            pref_code = pcode
            pref_name = pmeta["name"]
            prefecture_records[pref_code] = {
                "adcode": pref_code,
                "name": pref_name,
                "prov_code": pcode,
                "prov_short": pmeta["short"],
                "lon": pmeta["lon"],
                "lat": pmeta["lat"],
                "hex_indices": [],
            }
            any_hit = False
            for sf in pf["features"]:
                for ring in extract_rings_xy(sf["geometry"]):
                    bx0, by0 = ring.min(axis=0) - 5.0
                    bx1, by1 = ring.max(axis=0) + 5.0
                    idxs = np.nonzero(
                        (cand_xy[:, 0] >= bx0) & (cand_xy[:, 0] <= bx1)
                        & (cand_xy[:, 1] >= by0) & (cand_xy[:, 1] <= by1)
                    )[0]
                    if len(idxs) > 0:
                        hit = idxs[MplPath(ring).contains_points(cand_xy[idxs])]
                        if len(hit) > 0:
                            any_hit = True
                            cand_prov[hit] = pcode
                            cand_pref_code[hit] = pref_code
                            cand_pref_name[hit] = pref_name
            if not any_hit:
                # Guarantee small SARs like Macao (33 km^2) claim their exact hex!
                mx, my = lonlat_to_xy(pmeta["lon"], pmeta["lat"])
                mq, mr = xy_to_qr(mx, my)
                # If Macao shares a hex center with Zhuhai, nudge Macao onto the adjacent coastal hex if needed
                h_idx = qr_to_cand_idx[(mq, mr)]
                cand_prov[h_idx] = pcode
                cand_pref_code[h_idx] = pref_code
                cand_pref_name[h_idx] = pref_name
            continue

        # Standard 27 provinces & autonomous regions with prefecture-level sub-features
        for sf in pf["features"]:
            sprop = sf["properties"]
            scode = str(sprop["adcode"])
            sname = sprop["name"]
            center = sprop.get("centroid") or sprop.get("center") or [pmeta["lon"], pmeta["lat"]]
            prefecture_records[scode] = {
                "adcode": scode,
                "name": sname,
                "prov_code": pcode,
                "prov_short": pmeta["short"],
                "lon": round(float(center[0]), 3),
                "lat": round(float(center[1]), 3),
                "hex_indices": [],
            }
            any_hit = False
            for ring in extract_rings_xy(sf["geometry"]):
                bx0, by0 = ring.min(axis=0) - 5.0
                bx1, by1 = ring.max(axis=0) + 5.0
                idxs = np.nonzero(
                    (cand_xy[:, 0] >= bx0) & (cand_xy[:, 0] <= bx1)
                    & (cand_xy[:, 1] >= by0) & (cand_xy[:, 1] <= by1)
                )[0]
                if len(idxs) > 0:
                    hit = idxs[MplPath(ring).contains_points(cand_xy[idxs])]
                    if len(hit) > 0:
                        any_hit = True
                        # Do not overwrite Macao SAR if already stamped
                        writable = hit[cand_prov[hit] != "820000"]
                        cand_prov[writable] = pcode
                        cand_pref_code[writable] = scode
                        cand_pref_name[writable] = sname
            if not any_hit:
                cx, cy = lonlat_to_xy(float(center[0]), float(center[1]))
                q, r = xy_to_qr(cx, cy)
                if (q, r) in qr_to_cand_idx:
                    h_idx = qr_to_cand_idx[(q, r)]
                    if cand_prov[h_idx] == "":
                        cand_prov[h_idx] = pcode
                        cand_pref_code[h_idx] = scode
                        cand_pref_name[h_idx] = sname

    # Stamp all 20 Guaranteed Territorial & Archipelagic Anchors (Diaoyu, Dongsha, Xisha, Zhongsha, Nansha, Aksai Chin, Zangnan, Taiwan, Hainan)
    name_to_pref_code = {rec["name"]: code for code, rec in prefecture_records.items()}
    anchor_hex_tags: dict[int, dict] = {}
    for anc in GUARANTEED_TERRITORY_ANCHORS:
        ax, ay = lonlat_to_xy(anc["lon"], anc["lat"])
        aq, ar = xy_to_qr(ax, ay)
        h_idx = qr_to_cand_idx[(aq, ar)]
        if cand_prov[h_idx] == "":
            cand_prov[h_idx] = anc["prov"]
            pcode_sub = name_to_pref_code.get(anc["pref_name"], anc["prov"])
            cand_pref_code[h_idx] = pcode_sub
            cand_pref_name[h_idx] = anc["pref_name"]
        anchor_hex_tags[h_idx] = anc

    # Ensure Macao SAR has its own dedicated hex even after Guangdong pass
    macao_x, macao_y = lonlat_to_xy(113.543, 22.199)
    macao_q, macao_r = xy_to_qr(macao_x, macao_y)
    macao_cidx = qr_to_cand_idx[(macao_q, macao_r)]
    cand_prov[macao_cidx] = "820000"
    cand_pref_code[macao_cidx] = "820000"
    cand_pref_name[macao_cidx] = "澳门特别行政区"

    # Ensure Hong Kong SAR has its dedicated hex(es)
    hk_x, hk_y = lonlat_to_xy(114.169, 22.319)
    hk_q, hk_r = xy_to_qr(hk_x, hk_y)
    hk_cidx = qr_to_cand_idx[(hk_q, hk_r)]
    if cand_prov[hk_cidx] != "810000":
        cand_prov[hk_cidx] = "810000"
        cand_pref_code[hk_cidx] = "810000"
        cand_pref_name[hk_cidx] = "香港特别行政区"

    land_mask = cand_prov != ""
    land_cidxs = np.nonzero(land_mask)[0]
    print(f"    Land & island hexes inside China boundaries: {len(land_cidxs):,}")

    # Add 1-ring & 2-ring coastal shelf / archipelagic sea hexes around Chinese maritime coasts & islands
    # (filtering out landlocked foreign neighbors via elevation <= 2m!)
    elev_sampler = ElevationSampler(RAW_DIR / "terrarium_z5", z=5)

    coastal_cidxs = set()
    coastal_prov_owner: dict[int, tuple[str, str, str]] = {}
    maritime_provs = {"210000", "130000", "120000", "370000", "320000", "310000", "330000", "350000", "710000", "440000", "810000", "820000", "450000", "460000"}

    # Ring 1 around maritime provinces & islands
    ring1 = []
    for cidx in land_cidxs:
        pcode = cand_prov[cidx]
        if pcode not in maritime_provs:
            continue
        q, r = int(cand_q_arr[cidx]), int(cand_r_arr[cidx])
        for dq, dr in HEX_DIRS:
            nb = qr_to_cand_idx.get((q + dq, r + dr))
            if nb is not None and not land_mask[nb] and nb not in coastal_prov_owner:
                coastal_prov_owner[nb] = (pcode, cand_pref_code[cidx], cand_pref_name[cidx])
                ring1.append(nb)

    # Check elevation of ring1 candidates so we only keep real ocean/coastal water (elev <= 3m)
    if ring1:
        r1_arr = np.asarray(ring1, dtype=np.int32)
        r1_lonlat = [xy_to_lonlat(float(cand_xy[i, 0]), float(cand_xy[i, 1])) for i in r1_arr]
        r1_lons = np.array([p[0] for p in r1_lonlat])
        r1_lats = np.array([p[1] for p in r1_lonlat])
        r1_elev, _, _ = elev_sampler.sample_hexes(r1_lons, r1_lats)
        valid_r1 = [int(idx) for idx, ev in zip(r1_arr, r1_elev) if ev <= 3.0]
        coastal_cidxs.update(valid_r1)

        # Add a 2nd ring around island provinces (Taiwan, Hainan/Sansha) so Taiwan Strait & South China Sea reefs have rich maritime tiles
        ring2 = []
        for cidx in valid_r1:
            pcode, prcode, prname = coastal_prov_owner[cidx]
            if pcode not in {"710000", "460000", "350000", "440000", "810000", "820000"}:
                continue
            q, r = int(cand_q_arr[cidx]), int(cand_r_arr[cidx])
            for dq, dr in HEX_DIRS:
                nb = qr_to_cand_idx.get((q + dq, r + dr))
                if nb is not None and not land_mask[nb] and nb not in coastal_cidxs and nb not in coastal_prov_owner:
                    coastal_prov_owner[nb] = (pcode, prcode, prname)
                    ring2.append(nb)
        if ring2:
            r2_arr = np.asarray(ring2, dtype=np.int32)
            r2_lonlat = [xy_to_lonlat(float(cand_xy[i, 0]), float(cand_xy[i, 1])) for i in r2_arr]
            r2_lons = np.array([p[0] for p in r2_lonlat])
            r2_lats = np.array([p[1] for p in r2_lonlat])
            r2_elev, _, _ = elev_sampler.sample_hexes(r2_lons, r2_lats)
            for idx, ev in zip(r2_arr, r2_elev):
                if ev <= 0.5:
                    coastal_cidxs.add(int(idx))

    all_cidxs = np.asarray(sorted(set(int(i) for i in land_cidxs) | coastal_cidxs), dtype=np.int32)
    N = len(all_cidxs)
    print(f"    Total active hexes (land + coastal shelf + South China Sea reefs): {N:,} ({len(coastal_cidxs):,} coastal sea)")

    # Build final compact arrays for active hexes [0 .. N-1]
    cidx_to_hid = {int(cidx): hid for hid, cidx in enumerate(all_cidxs)}
    hq = cand_q_arr[all_cidxs]
    hr = cand_r_arr[all_cidxs]
    hx = cand_xy[all_cidxs, 0]
    hy = cand_xy[all_cidxs, 1]
    qr_to_hid = {(int(q), int(r)): hid for hid, (q, r) in enumerate(zip(hq, hr))}

    hlon = np.empty(N, dtype=np.float64)
    hlat = np.empty(N, dtype=np.float64)
    is_sea = np.zeros(N, dtype=bool)
    hprov = []
    hpref_code = []
    hpref_name = []

    for hid, cidx in enumerate(all_cidxs):
        lon, lat = xy_to_lonlat(float(hx[hid]), float(hy[hid]))
        hlon[hid] = lon
        hlat[hid] = lat
        if int(cidx) in coastal_cidxs and not land_mask[cidx]:
            is_sea[hid] = True
            pcode, prcode, prname = coastal_prov_owner[int(cidx)]
            hprov.append(pcode)
            hpref_code.append(prcode)
            hpref_name.append(prname)
        else:
            hprov.append(str(cand_prov[cidx]))
            hpref_code.append(str(cand_pref_code[cidx]))
            hpref_name.append(str(cand_pref_name[cidx]))
            prefecture_records.setdefault(
                str(cand_pref_code[cidx]),
                {
                    "adcode": str(cand_pref_code[cidx]),
                    "name": str(cand_pref_name[cidx]),
                    "prov_code": str(cand_prov[cidx]),
                    "prov_short": PROVINCE_STATS[str(cand_prov[cidx])]["short"],
                    "lon": round(lon, 3),
                    "lat": round(lat, 3),
                    "hex_indices": [],
                },
            )["hex_indices"].append(hid)

    # ========================================================================
    # 5. Sample Elevation & NASA POWER 30-Year Climate
    # ========================================================================
    print("[2/7] Sampling SRTM/ETOPO elevation & NASA POWER 30-year climatology...")
    helev_mean, helev_max, hrelief = elev_sampler.sample_hexes(hlon, hlat)

    clim_raw = json.loads((RAW_DIR / "nasa_power_china_climatology.json").read_text(encoding="utf-8"))["points"]
    clim_lonlat = np.array([[p["lon"], p["lat"]] for p in clim_raw], dtype=np.float64)
    clim_precip = np.array([p.get("precip_mm", 600.0) for p in clim_raw], dtype=np.float64)
    clim_tann = np.array([p.get("temp_ann_c", 12.0) for p in clim_raw], dtype=np.float64)
    clim_tjan = np.array([p.get("temp_jan_c", 0.0) for p in clim_raw], dtype=np.float64)
    clim_tjul = np.array([p.get("temp_jul_c", 24.0) for p in clim_raw], dtype=np.float64)

    clim_tree = cKDTree(clim_lonlat)
    dists, idxs4 = clim_tree.query(np.column_stack([hlon, hlat]), k=4)
    weights = 1.0 / np.maximum(dists, 0.05) ** 2
    weights /= weights.sum(axis=1, keepdims=True)
    hprecip = (clim_precip[idxs4] * weights).sum(axis=1)
    htann = (clim_tann[idxs4] * weights).sum(axis=1)
    htjan = (clim_tjan[idxs4] * weights).sum(axis=1)
    htjul = (clim_tjul[idxs4] * weights).sum(axis=1)

    # ========================================================================
    # 6. Process Rivers, Lakes, HSR 8x8, and Silk Road / Grand Canal
    # ========================================================================
    print("[3/7] Snapping 10m rivers, lakes, 8x8 HSR corridors, and Silk Road / Grand Canal...")
    hex_xy_tree = cKDTree(np.column_stack([hx, hy]))
    has_river = np.zeros(N, dtype=bool)
    river_name_on_hex = [""] * N
    has_lake = np.zeros(N, dtype=bool)
    has_hsr = np.zeros(N, dtype=bool)
    has_silk = np.zeros(N, dtype=bool)
    has_canal = np.zeros(N, dtype=bool)

    MAJOR_RIVER_ZH = {
        "Yangtze": "长江", "Chang Jiang": "长江", "Jinsha": "金沙江", "Tongtian": "通天河",
        "Min": "岷江", "Jialing": "嘉陵江", "Han": "汉江", "Xiang": "湘江", "Gan": "赣江", "Yuan": "沅江", "Wu": "乌江",
        "Yellow": "黄河", "Huang He": "黄河", "Wei": "渭河", "Fen": "汾河",
        "Pearl": "珠江", "Xi": "西江", "Xijiang": "西江", "Dong": "东江", "Bei": "北江", "Hongshui": "红水河", "Yu": "郁江",
        "Brahmaputra": "雅鲁藏布江", "Yarlung": "雅鲁藏布江", "Yarlung Zangbo": "雅鲁藏布江",
        "Amur": "黑龙江", "Heilong": "黑龙江", "Songhua": "松花江", "Nen": "嫩江", "Ussuri": "乌苏里江", "Argun": "额尔古纳河",
        "Liao": "辽河", "Huai": "淮河", "Hai": "海河", "Luan": "滦河",
        "Mekong": "澜沧江", "Lancang": "澜沧江", "Salween": "怒江", "Nu": "怒江",
        "Tarim": "塔里木河", "Yarkant": "叶尔羌河", "Hotan": "和田河", "Ili": "伊犁河", "Irtysh": "额尔齐斯河",
        "Qiantang": "钱塘江", "Minjiang": "闽江", "Yalu": "鸭绿江", "Tumen": "图们江", "Red": "红河(元江)",
    }

    rivers_gj = json.loads((RAW_DIR / "china_rivers_10m.json").read_text(encoding="utf-8"))
    river_polylines = []
    for feat in rivers_gj["features"]:
        props = feat.get("properties", {})
        if props.get("featurecla") == "Lake Centerline":
            continue
        en_name = str(props.get("name") or props.get("name_en") or "")
        zh_name = str(props.get("name_zh") or "")
        if not zh_name:
            for k, v in MAJOR_RIVER_ZH.items():
                if k.lower() in en_name.lower():
                    zh_name = v
                    break
        scalerank = float(props.get("scalerank") or 6)
        geom = feat["geometry"]
        lines = geom["coordinates"] if geom["type"] == "MultiLineString" else [geom["coordinates"]]
        for line in lines:
            if len(line) < 2:
                continue
            arr = np.asarray(line, dtype=np.float64)
            xs, ys = lonlat_to_xy_vec(arr[:, 0], arr[:, 1])
            pts = np.column_stack([xs, ys])
            # Keep river segments that pass within 15km of active China land hexes
            d, nearest = hex_xy_tree.query(pts)
            in_china = (d <= 16.0) & (~is_sea[nearest])
            if np.count_nonzero(in_china) < 2:
                continue
            for h_i, ok in zip(nearest, in_china):
                if ok:
                    has_river[int(h_i)] = True
                    if zh_name and not river_name_on_hex[int(h_i)]:
                        river_name_on_hex[int(h_i)] = zh_name
            # Split into contiguous China-interior segments so rivers don't spill far abroad
            seg = []
            for pt, ok in zip(pts, d <= 22.0):
                if ok:
                    seg.append(pt)
                else:
                    if len(seg) >= 2:
                        river_polylines.append({
                            "name": zh_name or en_name or "河流",
                            "major": bool(scalerank <= 4 or zh_name in {"长江", "黄河", "珠江", "西江", "雅鲁藏布江", "黑龙江", "松花江", "淮河", "汉江", "澜沧江", "塔里木河"}),
                            "pts": [[round(float(p[0]), 1), round(float(p[1]), 1)] for p in seg],
                        })
                    seg = []
            if len(seg) >= 2:
                river_polylines.append({
                    "name": zh_name or en_name or "河流",
                    "major": bool(scalerank <= 4 or zh_name in {"长江", "黄河", "珠江", "西江", "雅鲁藏布江", "黑龙江", "松花江", "淮河", "汉江", "澜沧江", "塔里木河"}),
                    "pts": [[round(float(p[0]), 1), round(float(p[1]), 1)] for p in seg],
                })

    # Lakes
    lakes_gj = json.loads((RAW_DIR / "china_lakes_10m.json").read_text(encoding="utf-8"))
    lake_polygons = []
    for feat in lakes_gj["features"]:
        props = feat.get("properties", {})
        lname = str(props.get("name_zh") or props.get("name") or "湖泊")
        for ring in extract_rings_xy(feat["geometry"]):
            d, nearest = hex_xy_tree.query(ring)
            if np.mean(d <= 25.0) < 0.5:
                continue
            bx0, by0 = ring.min(axis=0) - 5.0
            bx1, by1 = ring.max(axis=0) + 5.0
            cand = np.nonzero((hx >= bx0) & (hx <= bx1) & (hy >= by0) & (hy <= by1) & (~is_sea))[0]
            if len(cand) > 0:
                hit = cand[MplPath(ring).contains_points(np.column_stack([hx[cand], hy[cand]]))]
                has_lake[hit] = True
            lake_polygons.append({"name": lname, "pts": simplify_ring(ring, 5.0)})

    def densify_waypoints_xy(waypoints: list[tuple[float, float]], step_km: float = 12.0) -> tuple[list[list[float]], list[int]]:
        xy_pts = [lonlat_to_xy(lon, lat) for lon, lat in waypoints]
        dense = []
        for (x0, y0), (x1, y1) in zip(xy_pts[:-1], xy_pts[1:]):
            dist = math.hypot(x1 - x0, y1 - y0)
            steps = max(1, int(dist / step_km))
            for k in range(steps):
                t = k / steps
                dense.append((x0 + (x1 - x0) * t, y0 + (y1 - y0) * t))
        dense.append(xy_pts[-1])
        arr = np.asarray(dense, dtype=np.float64)
        d, near = hex_xy_tree.query(arr)
        touched = sorted({int(h) for h, dist in zip(near, d) if dist <= 22.0})
        poly = [[round(float(x), 1), round(float(y), 1)] for x, y in xy_pts]
        return poly, touched

    hsr_out = []
    for corr in HSR_CORRIDORS:
        poly, touched = densify_waypoints_xy(corr["waypoints"])
        for h in touched:
            if not is_sea[h]:
                has_hsr[h] = True
        hsr_out.append({"id": corr["id"], "name": corr["name"], "group": corr["group"], "pts": poly})

    routes_out = []
    for rt in HISTORIC_ROUTES:
        poly, touched = densify_waypoints_xy(rt["waypoints"])
        for h in touched:
            if rt["kind"] == "canal":
                has_canal[h] = True
                has_river[h] = True
                if not river_name_on_hex[h]:
                    river_name_on_hex[h] = "京杭大运河"
            else:
                has_silk[h] = True
        routes_out.append({"id": rt["id"], "name": rt["name"], "kind": rt["kind"], "pts": poly})

    # ========================================================================
    # 7. Biome & Terrain Classification (12 Distinct China Geographic Biomes)
    # ========================================================================
    print("[4/7] Classifying 12 authentic Chinese geographic biomes & terrain relief...")
    # Biome codes (0..11):
    # 0: shelf_sea      近海大陆架
    # 1: coral_island   南海与海疆岛礁
    # 2: paddy_water    江南水乡·水田沃野
    # 3: wheat_plain    华北黄淮·旱作平原
    # 4: black_soil     东北黑土·北大仓
    # 5: basin_fertile  天府紫土·盆地沃野
    # 6: forest_hills   东南岭南·烟雨丘陵
    # 7: tropical_rain  琼滇藏南·热带雨林
    # 8: loess_table    秦晋陇东·黄土塬梁
    # 9: steppe_grass   塞北天山·温带草原
    # 10: desert_gobi   塔里木·大漠戈壁 (with oasis check)
    # 11: oasis         丝路绿洲·雪水良田
    # 12: boreal_taiga  兴安长白·寒温林海
    # 13: plateau_tundra 青藏羌塘·高寒草甸冻土
    # 14: snow_peaks    昆仑喜马拉雅·极高山雪峰

    BIOME_META = [
        {"id": "shelf_sea", "name": "近海大陆架", "en": "Coastal Shelf", "color": "#1a425a"},
        {"id": "coral_island", "name": "海疆珊瑚岛礁", "en": "Coral Island & Atoll", "color": "#2f8f9d"},
        {"id": "paddy_water", "name": "江南水乡稻田", "en": "Water-Network Paddy", "color": "#4f8c5a"},
        {"id": "wheat_plain", "name": "黄淮旱作平原", "en": "North China Wheat Plain", "color": "#8aa357"},
        {"id": "black_soil", "name": "东北寒地黑土", "en": "Manchurian Black Soil", "color": "#5c7042"},
        {"id": "basin_fertile", "name": "天府紫土盆地", "en": "Sichuan Basin", "color": "#5b9362"},
        {"id": "forest_hills", "name": "烟雨翠竹丘陵", "en": "Subtropical Forest Hills", "color": "#3d744c"},
        {"id": "tropical_rain", "name": "季风热带雨林", "en": "Tropical Rainforest", "color": "#286641"},
        {"id": "loess_table", "name": "黄土高原塬梁", "en": "Loess Plateau", "color": "#b59153"},
        {"id": "steppe_grass", "name": "塞北温带草原", "en": "Northern Steppe", "color": "#95a35c"},
        {"id": "desert_gobi", "name": "大漠沙海戈壁", "en": "Taklamakan & Gobi Desert", "color": "#c9a86a"},
        {"id": "oasis", "name": "西域雪水绿洲", "en": "Silk Road Oasis", "color": "#5fa06c"},
        {"id": "boreal_taiga", "name": "兴安寒温针叶林", "en": "Khingan Boreal Taiga", "color": "#355c47"},
        {"id": "plateau_tundra", "name": "青藏高寒草甸", "en": "Tibetan Alpine Steppe", "color": "#7b7868"},
        {"id": "snow_peaks", "name": "雪域极高山冰川", "en": "High Snow Peaks", "color": "#d6dce2"},
    ]

    hbiome = np.zeros(N, dtype=np.int32)
    hfeature = np.zeros(N, dtype=np.int32)  # 0=flat, 1=hills, 2=mountain, 3=high_peak, 4=lake

    for i in range(N):
        cidx = int(all_cidxs[i])
        anc = anchor_hex_tags.get(cidx)
        lon, lat = float(hlon[i]), float(hlat[i])
        elev = float(helev_mean[i])
        max_ev = float(helev_max[i])
        rel = float(hrelief[i])
        prec = float(hprecip[i])
        tjan = float(htjan[i])
        pcode = hprov[i]

        if is_sea[i]:
            hbiome[i] = 0
            continue

        # Guaranteed island anchors or Sansha / Penghu / Diaoyu / Dongsha small islands
        if anc and anc["terrain"] == "island":
            helev_mean[i] = max(elev, float(anc["elev"]))
            hbiome[i] = 1
            continue
        if pcode == "460000" and lat < 18.05:
            helev_mean[i] = max(elev, 6.0)
            hbiome[i] = 1
            continue
        if hpref_code[i] in {"711400", "719001"}:
            helev_mean[i] = max(elev, 25.0)
            hbiome[i] = 1
            continue

        elev = max(1.0, elev) if elev > -200 else elev  # preserve Turpan (-154m)!
        helev_mean[i] = elev

        # Relief feature flag
        if has_lake[i] and rel < 350:
            hfeature[i] = 4
        elif elev >= 4750 or max_ev >= 5300 or rel >= 1650:
            hfeature[i] = 3
        elif rel >= 680 or (elev >= 1450 and rel >= 360):
            hfeature[i] = 2
        elif rel >= 230 or (elev >= 450 and rel >= 130):
            hfeature[i] = 1

        # Biome classification
        if elev >= 4750 or max_ev >= 5400:
            hbiome[i] = 14  # Snow peaks
        elif elev >= 3250 or (pcode in {"540000", "630000"} and elev >= 2900 and prec < 700):
            hbiome[i] = 13  # Tibetan alpine steppe/tundra
        elif lat >= 44.5 and (elev >= 320 or prec >= 460) and pcode in {"230000", "220000", "150000"} and (lon >= 119.5):
            if elev < 260 and rel < 160:
                hbiome[i] = 4  # Black soil plain
            else:
                hbiome[i] = 12  # Boreal taiga
        elif pcode in {"230000", "220000", "210000"} and elev < 280 and prec >= 420:
            hbiome[i] = 4  # Northeast black soil
        elif prec < 195:
            if has_river[i] or has_lake[i]:
                hbiome[i] = 11  # Silk road oasis!
            else:
                hbiome[i] = 10  # Taklamakan / Gobi desert
        elif 103.2 <= lon <= 108.2 and 28.4 <= lat <= 31.8 and elev < 780:
            hbiome[i] = 5  # Sichuan purple-soil basin
        elif 103.5 <= lon <= 114.2 and 34.3 <= lat <= 39.8 and 650 <= elev <= 2200 and 300 <= prec <= 660:
            hbiome[i] = 8  # Loess Plateau
        elif prec < 430:
            hbiome[i] = 9  # Northern / Tianshan Steppe
        elif (lat < 23.6 and tjan > 12.0 and prec >= 1250) or (pcode == "460000" and lat >= 18.05) or (pcode == "540000" and lat < 28.8 and prec >= 1100):
            hbiome[i] = 7  # Tropical rainforest / monsoon
        elif prec >= 820 and lat <= 33.8:
            # South of Qinling-Huaihe 800mm line!
            if elev < 220 and rel < 220:
                hbiome[i] = 2  # Jiangnan / Pearl / Lianghu paddy water network
            else:
                hbiome[i] = 6  # Subtropical tea/bamboo hills & mountains
        else:
            # North of Qinling-Huaihe (>430mm)
            if elev < 280 and rel < 220:
                hbiome[i] = 3  # North China / Huang-Huai wheat plain
            elif lat >= 41.0:
                hbiome[i] = 12
            else:
                hbiome[i] = 6

    # ========================================================================
    # 8. Reconcile Prefecture Economic, Demographic & University Stats
    # ========================================================================
    print("[5/7] Reconciling 370+ prefecture GDP, population, industry & university stats...")
    # Group prefectures by province
    by_prov: dict[str, list[dict]] = {}
    for code, rec in prefecture_records.items():
        by_prov.setdefault(rec["prov_code"], []).append(rec)

    for pcode, recs in by_prov.items():
        pstat = PROVINCE_STATS[pcode]
        if pcode == "710000":
            sub_map = {s["adcode"]: s for s in TAIWAN_SUBDIVISIONS}
            for rec in recs:
                s = sub_map[rec["adcode"]]
                rec["gdp"] = s["gdp"]
                rec["pop"] = s["pop"]
                rec["uni"] = s["uni"]
                rec["sci"] = s["sci"]
                rec["ind"] = s["ind"]
                rec["agri"] = pstat["agri"]
                rec["tag"] = "台湾省重要城市与岛屿"
            continue

        known_gdp = 0.0
        known_pop = 0.0
        unknown_recs = []
        for rec in recs:
            ov = CITY_OVERRIDES.get(rec["name"])
            if ov:
                rec["gdp"] = ov["gdp"]
                rec["pop"] = ov["pop"]
                rec["uni"] = ov["uni"]
                rec["sci"] = ov["sci"]
                rec["ind"] = ov["ind"]
                rec["agri"] = pstat["agri"]
                rec["tag"] = ov["tag"]
                known_gdp += ov["gdp"]
                known_pop += ov["pop"]
            else:
                unknown_recs.append(rec)

        rem_gdp = max(len(unknown_recs) * 180.0, float(pstat["gdp"]) - known_gdp)
        rem_pop = max(len(unknown_recs) * 35.0, float(pstat["pop"]) - known_pop)

        if unknown_recs:
            # Weight remaining prefectures by habitable hex count & flatness/climate
            weights_u = []
            for rec in unknown_recs:
                hids = rec["hex_indices"]
                if not hids:
                    weights_u.append(0.4)
                    continue
                hab = sum(
                    1.5 if hbiome[h] in (2, 3, 4, 5, 11) else (0.9 if hbiome[h] in (6, 7, 8, 9) else 0.25)
                    for h in hids
                )
                # Boost closer to provincial capital
                dist_cap = math.hypot(rec["lon"] - pstat["lon"], rec["lat"] - pstat["lat"])
                cap_factor = 1.0 + 0.6 / (1.0 + dist_cap / 2.5)
                weights_u.append(max(0.25, (hab ** 0.65) * cap_factor))
            w_arr = np.asarray(weights_u, dtype=np.float64)
            w_arr /= w_arr.sum()
            for rec, w in zip(unknown_recs, w_arr):
                rec["gdp"] = int(round(rem_gdp * float(w)))
                rec["pop"] = max(8, int(round(rem_pop * float(w))))
                rec["uni"] = ""
                rec["sci"] = max(35, min(74, int(38 + pstat["udfc"] * 1.4 + (rec["gdp"] / 350.0))))
                rec["ind"] = max(35, min(88, int(pstat["ind"] * 0.82)))
                rec["agri"] = pstat["agri"]
                rec["tag"] = f"{pstat['short']}地级行政区"

    # ========================================================================
    # 9. Stamp Resources, Wonders, Strategic Passes & Compute 5 Civ Yields
    # ========================================================================
    print("[6/7] Placing 78 Wonders, 14 Strategic Passes, 37 Resource belts & computing Civ VI yields...")
    hex_res_idx = np.full(N, -1, dtype=np.int32)
    hex_wonder_idx = np.full(N, -1, dtype=np.int32)
    hex_pass_idx = np.full(N, -1, dtype=np.int32)

    # Place Wonders onto exact hexes (if two wonders in same city share a hex, place second on nearest free land neighbor!)
    wonders_out = []
    used_wonder_hexes = set()
    for wi, w in enumerate(WONDERS):
        wx, wy = lonlat_to_xy(w["lon"], w["lat"])
        _, cand_list = hex_xy_tree.query([wx, wy], k=8)
        chosen = None
        for cid in cand_list:
            cid = int(cid)
            if cid not in used_wonder_hexes and (not is_sea[cid] or w["id"] in {"hzmb_bridge", "yangshan_port", "yongxing_lighthouse"}):
                chosen = cid
                break
        if chosen is None:
            chosen = int(cand_list[0])
        used_wonder_hexes.add(chosen)
        hex_wonder_idx[chosen] = wi
        wonders_out.append({
            **w,
            "hid": chosen,
            "x": round(float(hx[chosen]), 1),
            "y": round(float(hy[chosen]), 1),
            "prov": PROVINCE_STATS[hprov[chosen]]["short"],
            "pref": hpref_name[chosen],
        })

    # Place 14 Strategic Passes
    passes_out = []
    for pi, sp in enumerate(STRATEGIC_PASSES):
        px, py = lonlat_to_xy(sp["lon"], sp["lat"])
        _, cand_list = hex_xy_tree.query([px, py], k=6)
        chosen = next((int(c) for c in cand_list if not is_sea[int(c)]), int(cand_list[0]))
        hex_pass_idx[chosen] = pi
        passes_out.append({
            **sp,
            "hid": chosen,
            "x": round(float(hx[chosen]), 1),
            "y": round(float(hy[chosen]), 1),
            "pref": hpref_name[chosen],
        })

    # Place Regional Resource Deposits (center hex + deterministic sparse rich deposits within radius)
    resources_out = []
    for ri, res in enumerate(REGIONAL_RESOURCES):
        rx, ry = lonlat_to_xy(res["lon"], res["lat"])
        in_rad = hex_xy_tree.query_ball_point([rx, ry], r=res["radius_km"])
        valid = [int(h) for h in in_rad if not is_sea[int(h)] or res["id"] == "pearls_beibu"]
        if not valid:
            _, near1 = hex_xy_tree.query([rx, ry], k=1)
            valid = [int(near1)]
        # Always stamp closest hex, plus deterministic stride hexes for authentic Civ resource scatter
        valid.sort(key=lambda h: (hx[h] - rx) ** 2 + (hy[h] - ry) ** 2)
        chosen_deposits = [valid[0]]
        for h in valid[1:]:
            if ((int(hq[h]) * 7 + int(hr[h]) * 13 + ri) % 5 == 0) and hex_res_idx[h] < 0:
                chosen_deposits.append(h)
                if len(chosen_deposits) >= 7:
                    break
        for ch in chosen_deposits:
            hex_res_idx[ch] = ri
        resources_out.append({
            "id": res["id"],
            "type": res["type"],
            "cat": res["cat"],
            "icon": res["icon"],
            "name": res["name"],
            "yield": res["yield"],
            "hid": chosen_deposits[0],
            "count": len(chosen_deposits),
        })

    # Prefecture urban center hexes (for city banners on map!)
    cities_out = []
    city_center_hid_map: dict[str, int] = {}
    for code, rec in prefecture_records.items():
        cx, cy = lonlat_to_xy(rec["lon"], rec["lat"])
        if rec["hex_indices"]:
            best_h = min(rec["hex_indices"], key=lambda h: (hx[h] - cx) ** 2 + (hy[h] - cy) ** 2)
        else:
            _, best_h = hex_xy_tree.query([cx, cy], k=1)
            best_h = int(best_h)
        city_center_hid_map[code] = int(best_h)
        pstat = PROVINCE_STATS[rec["prov_code"]]
        is_cap = (
            rec["name"].startswith(pstat["capital"])
            or pstat["capital"] in rec["name"]
            or code in {"110000", "120000", "310000", "500000", "810000", "820000", "710100"}
        )
        is_national_cap = code == "110000"
        # Civ population banner tier (1..30 citizens like Civ VI city banner!)
        civ_pop = max(1, min(32, int(round(math.sqrt(max(1.0, rec["pop"])) * 0.58))))
        cities_out.append({
            "adcode": code,
            "name": rec["name"],
            "short": rec["name"].replace("特别行政区", "").replace("维吾尔自治区", "").replace("壮族自治区", "").replace("回族自治区", "").replace("藏族羌族自治州", "").replace("藏族自治州", "").replace("蒙古族藏族自治州", "").replace("哈萨克自治州", "").replace("蒙古自治州", "").replace("柯尔克孜自治州", "").replace("黎族苗族自治县", "").replace("黎族自治县", "").replace("自治州", "").replace("地区", "").replace("市", ""),
            "prov_code": rec["prov_code"],
            "prov": rec["prov_short"],
            "hid": int(best_h),
            "x": round(float(hx[best_h]), 1),
            "y": round(float(hy[best_h]), 1),
            "lon": round(float(hlon[best_h]), 3),
            "lat": round(float(hlat[best_h]), 3),
            "gdp": rec["gdp"],
            "pop": rec["pop"],
            "civ_pop": civ_pop,
            "sci": rec["sci"],
            "ind": rec["ind"],
            "agri": rec["agri"],
            "uni": rec.get("uni", ""),
            "tag": rec.get("tag", ""),
            "capital": 2 if is_national_cap else (1 if is_cap else 0),
            "hex_count": len(rec["hex_indices"]),
        })

    cities_out.sort(key=lambda c: c["gdp"], reverse=True)

    # Compute 5 Civ VI Yields per hex: [food, prod, gold, sci, cul]
    # Base biome yields:
    BASE_YIELDS = {
        0: (1, 0, 2, 0, 0),   # shelf_sea
        1: (2, 1, 3, 1, 1),   # coral_island
        2: (5, 2, 3, 1, 2),   # paddy_water
        3: (4, 2, 2, 1, 1),   # wheat_plain
        4: (5, 2, 2, 1, 1),   # black_soil
        5: (5, 2, 3, 1, 2),   # basin_fertile
        6: (3, 3, 2, 1, 2),   # forest_hills
        7: (4, 2, 2, 2, 2),   # tropical_rain
        8: (2, 3, 1, 1, 2),   # loess_table
        9: (2, 2, 1, 0, 1),   # steppe_grass
        10: (0, 1, 1, 0, 1),  # desert_gobi
        11: (4, 1, 3, 1, 2),  # oasis
        12: (2, 4, 1, 1, 1),  # boreal_taiga
        13: (1, 1, 1, 1, 2),  # plateau_tundra
        14: (0, 0, 0, 2, 2),  # snow_peaks
    }

    pref_lookup = {c["adcode"]: c for c in cities_out}
    hyields = np.zeros((N, 5), dtype=np.int16)

    for i in range(N):
        b = int(hbiome[i])
        f, p, g, s, c = BASE_YIELDS[b]
        feat = int(hfeature[i])
        if feat == 1:  # hills
            p += 1
        elif feat == 2:  # mountain
            p += 2
            f = max(0, f - 1)
            s += 1
        elif feat == 3:  # high peak
            c += 1
            s += 1
        elif feat == 4:  # lake
            f += 2
            g += 1

        if has_river[i]:
            f += 1
            g += 1
        if has_canal[i]:
            g += 2
            c += 1
        if has_hsr[i]:
            g += 1
            p += 1
        if has_silk[i]:
            g += 1
            c += 1

        # Urban / prefecture economic & university spillover near prefecture center
        pinfo = pref_lookup.get(hpref_code[i])
        if pinfo and not is_sea[i]:
            ch = pinfo["hid"]
            dist_km = math.hypot(float(hx[i] - hx[ch]), float(hy[i] - hy[ch]))
            if dist_km < 1.0:
                # City center hex!
                gdp_tier = min(6, int(math.log1p(pinfo["gdp"] / 400.0) * 1.85))
                g += 2 + gdp_tier
                p += min(5, int(pinfo["ind"] / 22))
                s += min(6, int((pinfo["sci"] - 30) / 11))
                c += 2 + (2 if pinfo["capital"] else 0)
            elif dist_km <= 58.0:
                falloff = 1.0 - dist_km / 65.0
                g += int(round(min(4.0, math.log1p(pinfo["gdp"] / 900.0) * 1.4) * falloff))
                p += int(round(min(3.0, pinfo["ind"] / 34.0) * falloff))
                if pinfo["sci"] >= 82:
                    s += int(round(2.2 * falloff))

        # Resource bonuses
        ri = int(hex_res_idx[i])
        if ri >= 0:
            rcat = REGIONAL_RESOURCES[ri]["cat"]
            if rcat == "strategic":
                p += 3
                s += 1
            elif rcat == "luxury":
                g += 3
                c += 2
            else:
                f += 3

        # Wonder & Pass bonuses
        if hex_wonder_idx[i] >= 0:
            wcat = WONDERS[int(hex_wonder_idx[i])]["cat"]
            if wcat == "ancient":
                c += 5
                g += 2
            elif wcat == "natural":
                c += 4
                s += 2
            else:
                s += 4
                p += 3
        if hex_pass_idx[i] >= 0:
            p += 2
            g += 2
            c += 2

        hyields[i] = [min(15, f), min(15, p), min(18, g), min(15, s), min(16, c)]

    # Aggregate yields per city & per province for Leaderboard
    prov_agg = {
        pcode: {
            "adcode": pcode,
            "name": pm["name"],
            "short": pm["short"],
            "abbr": pm["abbr"],
            "region": pm["region"],
            "capital": pm["capital"],
            "gdp": pm["gdp"],
            "pop": pm["pop"],
            "u985": pm["u985"],
            "udfc": pm["udfc"],
            "hexes": 0,
            "wonders": 0,
            "yields": [0, 0, 0, 0, 0],
            "hid": 0,
        }
        for pcode, pm in PROVINCE_STATS.items()
    }
    for pcode, pm in PROVINCE_STATS.items():
        cx, cy = lonlat_to_xy(pm["lon"], pm["lat"])
        _, near_h = hex_xy_tree.query([cx, cy], k=1)
        prov_agg[pcode]["hid"] = int(near_h)

    city_yield_totals: dict[str, list[int]] = {c["adcode"]: [0, 0, 0, 0, 0] for c in cities_out}
    for i in range(N):
        if is_sea[i]:
            continue
        pc = hprov[i]
        prc = hpref_code[i]
        pa = prov_agg[pc]
        pa["hexes"] += 1
        for k in range(5):
            v = int(hyields[i, k])
            pa["yields"][k] += v
            if prc in city_yield_totals:
                city_yield_totals[prc][k] += v
        if hex_wonder_idx[i] >= 0:
            pa["wonders"] += 1

    # Ensure Macao/HK or 1-hex prefectures reflect their macro yields cleanly
    for c in cities_out:
        c["yields"] = city_yield_totals[c["adcode"]]
        c["center_yields"] = [int(v) for v in hyields[c["hid"]]]

    provinces_list = sorted(prov_agg.values(), key=lambda p: p["gdp"], reverse=True)

    # Search aliases resolved to hid
    aliases_out = []
    for al in LANDMARK_SEARCH_ALIASES:
        ax, ay = lonlat_to_xy(al["lon"], al["lat"])
        _, near_h = hex_xy_tree.query([ax, ay], k=1)
        aliases_out.append({**al, "hid": int(near_h)})

    # ========================================================================
    # 10. Strict Automated Territorial & Integrity Verification
    # ========================================================================
    print("[7/7] Running automated 34-province & island completeness audit...")
    missing_provs = [pm["name"] for pcode, pm in PROVINCE_STATS.items() if prov_agg[pcode]["hexes"] == 0]
    assert not missing_provs, f"AUDIT FAILED — Missing provinces with 0 land hexes: {missing_provs}"

    # Audit every critical island & border region explicitly
    required_checks = [
        ("台湾本岛", lambda i: hprov[i] == "710000" and not is_sea[i] and 21.8 <= hlat[i] <= 25.4 and 120.0 <= hlon[i] <= 122.1),
        ("澎湖列岛", lambda i: hpref_code[i] == "711400" and not is_sea[i]),
        ("钓鱼岛及其附属岛屿", lambda i: hpref_code[i] == "719001" and not is_sea[i] and hlon[i] >= 123.0),
        ("海南本岛", lambda i: hprov[i] == "460000" and not is_sea[i] and hlat[i] >= 18.1),
        ("东沙群岛", lambda i: not is_sea[i] and 116.2 <= hlon[i] <= 117.3 and 20.2 <= hlat[i] <= 21.2),
        ("西沙群岛", lambda i: hpref_name[i] == "三沙市" and not is_sea[i] and 15.8 <= hlat[i] <= 17.5 and 111.0 <= hlon[i] <= 113.2),
        ("中沙群岛(含黄岩岛)", lambda i: hpref_name[i] == "三沙市" and not is_sea[i] and 14.6 <= hlat[i] <= 16.3 and 114.0 <= hlon[i] <= 118.2),
        ("南沙群岛(含永暑/美济/太平/曾母暗沙)", lambda i: hpref_name[i] == "三沙市" and not is_sea[i] and 3.5 <= hlat[i] <= 11.8),
        ("阿克赛钦", lambda i: not is_sea[i] and 78.0 <= hlon[i] <= 80.5 and 34.4 <= hlat[i] <= 36.0),
        ("藏南地区(门隅/珞隅)", lambda i: hprov[i] == "540000" and not is_sea[i] and 26.8 <= hlat[i] <= 28.9 and 91.4 <= hlon[i] <= 96.5),
        ("香港特别行政区", lambda i: hprov[i] == "810000" and not is_sea[i]),
        ("澳门特别行政区", lambda i: hprov[i] == "820000" and not is_sea[i]),
    ]
    audit_report = {}
    for label, pred in required_checks:
        cnt = sum(1 for i in range(N) if pred(i))
        audit_report[label] = cnt
        assert cnt >= 1, f"AUDIT FAILED — Missing required region/island: {label}"
        print(f"    [OK] {label:32s}: {cnt:4d} hex(es)")

    assert 12000 <= N <= 17000, f"Expected ~12k-16.5k hexes, got {N}"
    assert len(wonders_out) >= 65, f"Expected 65+ wonders, got {len(wonders_out)}"
    assert len(provinces_list) == 34, f"Expected 34 provinces, got {len(provinces_list)}"
    assert len(cities_out) >= 330, f"Expected 330+ prefecture divisions, got {len(cities_out)}"

    # Pack hex table compactly as columnar arrays for ultra-fast JS parsing (<50ms in browser!)
    prov_codes_ordered = [p["adcode"] for p in provinces_list]
    prov_idx_map = {code: idx for idx, code in enumerate(prov_codes_ordered)}
    city_codes_ordered = [c["adcode"] for c in cities_out]
    city_idx_map = {code: idx for idx, code in enumerate(city_codes_ordered)}

    # Precompute bitmask flags per hex:
    # bit0=is_sea, bit1=has_river, bit2=has_lake, bit3=has_hsr, bit4=has_silk, bit5=has_canal
    hflags = (
        (is_sea.astype(np.int32) << 0)
        | (has_river.astype(np.int32) << 1)
        | (has_lake.astype(np.int32) << 2)
        | (has_hsr.astype(np.int32) << 3)
        | (has_silk.astype(np.int32) << 4)
        | (has_canal.astype(np.int32) << 5)
    )

    payload = {
        "meta": {
            "title": "华夏沙盘 · ChinaCiv",
            "hex_count": N,
            "land_hex_count": int(np.count_nonzero(~is_sea)),
            "sea_hex_count": int(np.count_nonzero(is_sea)),
            "hex_size_km": round(HEX_SIZE_KM, 4),
            "hex_spacing_km": HEX_SPACING_KM,
            "province_count": len(provinces_list),
            "city_count": len(cities_out),
            "wonder_count": len(wonders_out),
            "pass_count": len(passes_out),
            "resource_belt_count": len(resources_out),
            "resource_hex_count": int(np.count_nonzero(hex_res_idx >= 0)),
            "bounds_xy": [
                round(float(hx.min()), 1),
                round(float(hy.min()), 1),
                round(float(hx.max()), 1),
                round(float(hy.max()), 1),
            ],
            "audit": audit_report,
        },
        "biomes": BIOME_META,
        "provinces": provinces_list,
        "cities": cities_out,
        "wonders": wonders_out,
        "passes": passes_out,
        "resources": resources_out,
        "aliases": aliases_out,
        "vectors": {
            "provinces": province_borders_xy,
            "ten_dash": ten_dash_lines_xy,
            "rivers": river_polylines,
            "lakes": lake_polygons,
            "hsr": hsr_out,
            "historic_routes": routes_out,
        },
        "hexes": {
            "q": [int(v) for v in hq],
            "r": [int(v) for v in hr],
            "lon": [round(float(v), 2) for v in hlon],
            "lat": [round(float(v), 2) for v in hlat],
            "elev": [int(round(float(v))) for v in helev_mean],
            "relief": [int(round(float(v))) for v in hrelief],
            "precip": [int(round(float(v))) for v in hprecip],
            "temp": [round(float(v), 1) for v in htann],
            "biome": [int(v) for v in hbiome],
            "feat": [int(v) for v in hfeature],
            "flags": [int(v) for v in hflags],
            "prov": [prov_idx_map[p] for p in hprov],
            "city": [city_idx_map.get(c, 0) for c in hpref_code],
            "res": [int(v) for v in hex_res_idx],
            "wonder": [int(v) for v in hex_wonder_idx],
            "pass": [int(v) for v in hex_pass_idx],
            "river_name": river_name_on_hex,
            "food": [int(v) for v in hyields[:, 0]],
            "prod": [int(v) for v in hyields[:, 1]],
            "gold": [int(v) for v in hyields[:, 2]],
            "sci": [int(v) for v in hyields[:, 3]],
            "cul": [int(v) for v in hyields[:, 4]],
        },
    }

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    json_str = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    js_out = OUT_DIR / "china_civ_data.js"
    js_out.write_text(f"window.CHINA_CIV_DATA = {json_str};\n", encoding="utf-8")

    summary_out = OUT_DIR / "china_civ_summary.json"
    summary_out.write_text(json.dumps(payload["meta"], ensure_ascii=False, indent=2), encoding="utf-8")

    size_mb = js_out.stat().st_size / (1024 * 1024)
    print(f"[SUCCESS] Wrote {js_out.name} ({size_mb:.2f} MB) and {summary_out.name}")
    return payload["meta"]


if __name__ == "__main__":
    build_world()
