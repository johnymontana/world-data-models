#!/usr/bin/env python3
"""Build app/static/packs/cities: a few cities with their coordinates, for pages that ask for a place.

    python3 pipeline/build_cities_pack.py [--source ne_10m_populated_places_simple.geojson]

Downloads Natural Earth's populated places (public domain, 4.9 MB), checks the
file against a pinned SHA-256 and keeps the cities below. Standard library only.
"""

import argparse
import hashlib
import json
import urllib.request
from pathlib import Path

from pack_dir import clear_pack

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "app/static/packs/cities"
REVISION = "v5.1.2"
URL = f"https://raw.githubusercontent.com/nvkelso/natural-earth-vector/{REVISION}/geojson/ne_10m_populated_places_simple.geojson"
SHA256 = "fd3fa867a320cbd5c5b6bb5bc550afeec2939fb2cef688e508007282a55ac42f"

# Natural Earth's own ids, because names repeat (there are two Charlestons). Chosen to
# cover cold, temperate, dry and tropical climates on every inhabited continent.
CITIES = [1159151603, 1159147433, 1159151405, 1159151591, 1159151577, 1159151585, 1159151225, 1159151621, 1159151627, 1159151623, 1159151609]


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--source", type=Path, help="a copy already downloaded")
    args = parser.parse_args()
    raw = args.source.read_bytes() if args.source else urllib.request.urlopen(URL, timeout=120).read()
    if hashlib.sha256(raw).hexdigest() != SHA256:
        raise SystemExit("the source does not match its pinned checksum; nothing was changed")
    places = {f["properties"]["ne_id"]: f["properties"] for f in json.loads(raw)["features"]}
    cities = [
        {
            "id": p["ne_id"],
            "name": p["name"],
            "region": p["adm1name"],
            "country": p["adm0name"],
            "latitude": p["latitude"],
            "longitude": p["longitude"],
        }
        for p in (places[i] for i in CITIES)
    ]
    cities.sort(key=lambda c: c["name"])
    body = (json.dumps(cities, ensure_ascii=False, indent="\t") + "\n").encode()
    manifest = {
        "name": "cities",
        "title": f"{len(cities)} cities with coordinates, from Natural Earth",
        "description": "Name, region, country and coordinates of a few cities, to choose a place from. Values as in the source; the choice of cities is this project's.",
        "placeholder": False,
        "licence": "Public domain",
        "licence_url": "https://www.naturalearthdata.com/about/terms-of-use/",
        "attribution": "Made with Natural Earth. Free vector and raster map data @ naturalearthdata.com.",
        "built_with": "pipeline/build_cities_pack.py",
        "sources": [
            {
                "name": "Natural Earth vector, 1:10m cultural: populated places (simple), version 5.1.2",
                "url": URL,
                "revision": REVISION,
                "sha256": SHA256,
                "licence": "Public domain (https://www.naturalearthdata.com/about/terms-of-use/)",
                "retrieved": "2027-01-01",
            }
        ],
        "files": [{"file": "cities.json", "bytes": len(body), "sha256": hashlib.sha256(body).hexdigest()}],
    }
    clear_pack(OUT, "cities")
    (OUT / "cities.json").write_bytes(body)
    (OUT / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent="\t") + "\n", encoding="utf-8")
    print(f"{OUT.relative_to(ROOT)}: {len(cities)} cities")


if __name__ == "__main__":
    main()
