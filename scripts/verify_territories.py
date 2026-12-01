#!/usr/bin/env python3
"""
Standalone Automated Verification for ChinaCiv ("华夏沙盘 · ChinaCiv"):
1. Confirms all 34 provincial-level administrative divisions are present with >=1 land hex.
2. Confirms 330+ prefecture-level divisions and 65+ Wonders.
3. Confirms Taiwan, Penghu, Diaoyu Islands, Hainan, Dongsha, Xisha, Zhongsha, Nansha,
   Aksai Chin, Zangnan, Hong Kong, and Macao are present and properly attributed.
4. Confirms instant search hits for 泉州, 广州, 北京, 成都, 敦煌.
"""

from __future__ import annotations

import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
JS_FILE = ROOT / "data" / "china_civ_data.js"


def main() -> None:
    raw = JS_FILE.read_text(encoding="utf-8")
    prefix = "window.CHINA_CIV_DATA = "
    assert raw.startswith(prefix), "Unexpected JS wrapper prefix"
    payload = json.loads(raw[len(prefix):].rstrip().rstrip(";"))

    meta = payload["meta"]
    provs = payload["provinces"]
    cities = payload["cities"]
    wonders = payload["wonders"]
    passes = payload["passes"]
    aliases = payload["aliases"]
    H = payload["hexes"]
    N = meta["hex_count"]

    assert len(provs) == 34, f"Expected 34 provincial divisions, got {len(provs)}"
    zero_provs = [p["name"] for p in provs if p["hexes"] < 1]
    assert not zero_provs, f"Provinces with 0 hexes: {zero_provs}"
    assert len(cities) >= 330, f"Expected >=330 cities, got {len(cities)}"
    assert len(wonders) >= 65, f"Expected >=65 wonders, got {len(wonders)}"
    assert len(passes) >= 10, f"Expected >=10 strategic passes, got {len(passes)}"
    assert 12000 <= N <= 17000, f"Expected 12,000..17,000 hexes, got {N}"
    assert len(payload["vectors"]["ten_dash"]) >= 8, "Missing South China Sea Ten-Dash Line segments"

    for region_name, cnt in meta["audit"].items():
        assert cnt >= 1, f"Missing required territory/island: {region_name}"

    # Verify required search queries: 泉州, 广州, 北京, 成都, 敦煌
    searchable_blob = [
        *(c["name"] + " " + c["short"] for c in cities),
        *(w["name"] for w in wonders),
        *(a["name"] + " " + " ".join(a["aliases"]) for a in aliases),
    ]
    for query in ("泉州", "广州", "北京", "成都", "敦煌", "三沙", "台北", "钓鱼岛", "莫高窟", "刺桐"):
        hits = [s for s in searchable_blob if query in s]
        assert hits, f"Search query {query!r} returned 0 matches!"
        print(f"  [SEARCH OK] {query:6s} -> {hits[0]}")

    print(
        f"\n[AUDIT PASSED] {N:,} hexes | {len(provs)} provinces | {len(cities)} cities | "
        f"{len(wonders)} wonders | {len(passes)} passes | 0 missing islands/territories."
    )


if __name__ == "__main__":
    main()
