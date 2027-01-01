#!/usr/bin/env python3
"""Compare a coast pack with the sources it was made from, without the builder's code.

    python pipeline/check_coast_pack.py charleston --cache DIR

DIR is the --cache of pipeline/build_coast_pack.py; numpy, rasterio and netCDF4 as there.
The source tiles are read by longitude and latitude, one point at a time, with rasterio's own
indexing. Every cell of the grid is compared, 40 of them are printed, and so is every
sea-level number against the published file.
"""

import argparse
import csv
import gzip
import hashlib
import json
import sys
from pathlib import Path

import netCDF4
import numpy as np
import rasterio

ROOT = Path(__file__).resolve().parent.parent
parser = argparse.ArgumentParser()
parser.add_argument("place")
parser.add_argument("--cache", type=Path, required=True)
args = parser.parse_args()
pack = ROOT / "packs" / f"coast-{args.place}"
manifest = json.loads((pack / "manifest.json").read_text("utf-8"))
failed = False


def check(ok: bool, text: str) -> None:
    global failed
    failed |= not ok
    print("ok  " if ok else "FAIL", text)


for entry in manifest["files"]:
    if hashlib.sha256((pack / entry["file"]).read_bytes()).hexdigest() != entry["sha256"]:
        check(False, f"{entry['file']} matches the manifest")
for name, digest in manifest["inputs"].items():
    if hashlib.sha256((args.cache / name).read_bytes()).hexdigest() != digest:
        sys.exit(f"{name} in the cache is not the input the pack was built from")


def array(name: str, kind: str) -> np.ndarray:
    meta = json.loads((pack / "grid.zarr" / name / "zarr.json").read_text("utf-8"))
    chunk = "/".join(["c", *["0"] * len(meta["shape"])])
    return np.frombuffer(gzip.decompress((pack / "grid.zarr" / name / chunk).read_bytes()), kind).reshape(meta["shape"])


elevation, water_class, sea = array("elevation", "<i2"), array("water_class", "u1"), array("sea", "u1")
lon, lat = array("lon", "<f8"), array("lat", "<f8")
meta = json.loads((pack / "grid.zarr/elevation/zarr.json").read_text("utf-8"))
scale, none = meta["attributes"]["scale_factor"], meta["fill_value"]
check(meta["attributes"]["add_offset"] == 0 and manifest["elevation"]["offset_added_m"] == 0, "no offset is added to the ground")

# Which source tile holds each cell: a tile is named for its south-west corner, and its first cell centre is on its west and north edge.
worst = 0.0
compared = 0
shown = []
random = np.random.default_rng(34)
picks = {(int(r), int(c)) for r, c in zip(random.integers(0, lat.size, 400), random.integers(0, lon.size, 400))}
covered = np.zeros(elevation.shape, dtype=bool)
for path in sorted((args.cache / "deltadtm").glob("*.tif")):
    if f"deltadtm/{path.name}" not in manifest["inputs"]:
        continue
    with rasterio.open(path) as heights, rasterio.open(path.parent / "masks" / path.name) as mask:
        source, classes = heights.read(1), mask.read(1)
        rows = np.array([heights.index(heights.bounds.left + 1e-6, y)[0] for y in lat])
        cols = np.array([heights.index(x, heights.bounds.top - 1e-6)[1] for x in lon])
        r, c = np.flatnonzero((rows >= 0) & (rows < source.shape[0])), np.flatnonzero((cols >= 0) & (cols < source.shape[1]))
        here = np.ix_(r, c)
        from_source, from_pack = source[np.ix_(rows[r], cols[c])].astype("f8"), elevation[here]
        ground = from_source != heights.nodata
        check(bool(np.array_equal(ground, from_pack != none)), f"{path.name}: the same cells have a height")
        worst = max(worst, float(np.abs(from_pack[ground] * scale - from_source[ground]).max()))
        compared += int(ground.sum())
        check(bool(np.array_equal(classes[np.ix_(rows[r], cols[c])], water_class[here])), f"{path.name}: the water classes are the source's")
        covered[here] = True
        for row, col in sorted(picks):
            if len(shown) < 40 and row in r and col in c and elevation[row, col] != none:
                value = float(next(heights.sample([(lon[col], lat[row])]))[0])
                shown.append((lon[col], lat[row], value, elevation[row, col] * scale))
for x, y, value, packed in shown:
    print(f"     {x:.6f} {y:.6f}  source {value:9.4f}  pack {packed:7.2f}")
check(len(shown) >= 20 and all(abs(a - b) <= scale / 2 + 1e-6 for _, _, a, b in shown), f"{len(shown)} cells read point by point agree within half a step")
check(bool(covered.all()), "every cell of the grid was compared")
check(worst <= scale / 2 + 1e-6, f"{compared} ground cells: largest difference {worst:.5f} m, half a step is {scale / 2} m")
check(not (sea[water_class == 0]).any() and bool(sea[water_class == 1].all()), "no land is sea, and all ocean is")

where = manifest["sea_level"]["location"]
with (pack / "sea-level.csv").open() as file:
    table = list(csv.DictReader(file))
different = total = 0
for scenario in sorted({row["scenario"] for row in table}):
    with netCDF4.Dataset(args.cache / f"ar6/total_{scenario}_medium_confidence_values.nc") as nc:
        at = int(np.flatnonzero(nc["locations"][:] == where["id"])[0])
        years = {int(y): k for k, y in enumerate(nc["years"][:])}
        listed = [row for row in table if row["scenario"] == scenario]
        check(sorted(years) == [int(row["year"]) for row in listed], f"{scenario}: every published decade is there")
        for row in listed:
            for name, level in manifest["sea_level"]["quantiles"].items():
                k = int(np.flatnonzero(np.isclose(nc["quantiles"][:], level, atol=1e-9))[0])
                total += 1
                different += float(nc["sea_level_change"][k, years[int(row["year"])], at]) != float(row[f"{name}_mm"])
check(different == 0, f"{total} sea-level numbers equal the published quantiles, in whole millimetres")
sys.exit(failed)
