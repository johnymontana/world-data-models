"""Make the reference results that crates/wdm-inundation is tested against.

    .venv-inundation/bin/python validation/inundation/make_golden.py
    .venv-inundation/bin/python validation/inundation/make_golden.py --fetch

Two independent references, neither of which uses a priority queue:

* levels: morphological reconstruction by erosion, scikit-image's
  `reconstruction` (a downhill filter over sorted values). The marker is the
  elevation in the sea cells and the highest value elsewhere; the mask is the
  elevation. Reconstruction lowers the marker from neighbour to neighbour and
  never below the mask, which ends at min over paths of max elevation.
* flooded sets: at each level, the cells no higher than it are labelled with
  `scipy.ndimage.label`, and the components that hold a sea cell are flooded.

The script stops if the two disagree anywhere. Areas come from PROJ and from
GeographicLib. `--fetch` reads the real window from its source again; without
it, the window is taken from the committed file. README.md has the file format.
"""

import hashlib
import json
import struct
import sys
from importlib.metadata import version
from pathlib import Path

import numpy as np
from geographiclib.geodesic import Geodesic
from pyproj import Transformer
from scipy import ndimage
from skimage.morphology import reconstruction

HERE = Path(__file__).resolve().parent
OUT = HERE / "golden"
FOOTPRINTS = {4: ndimage.generate_binary_structure(2, 1), 8: np.ones((3, 3), bool)}
RANDOM_GRIDS = 240
LEVELS = 10

REAL = {
    "title": "1 Arc-second Digital Elevation Models (DEMs) - USGS National Map 3DEP Downloadable Data Collection",
    "publisher": "U.S. Geological Survey",
    "url": "https://prd-tnm.s3.amazonaws.com/StagedProducts/Elevation/1/TIFF/historical/n38w123/USGS_1_n38w123_20250826.tif",
    "version": "n38w123, 2025-08-26",
    "vertical_datum": "NAVD 88, metres",
    "licence": "LicenseRef-US-public-domain",
    "licence_url": "https://www.sciencebase.gov/catalog/item/4f70aa71e4b058caae3f8de1",
    "licence_note": "The catalogue entry at licence_url says: All 3DEP products are public domain.",
    "attribution": "U.S. Geological Survey, 3D Elevation Program",
    "changes": "A window of 128 x 128 cells, unchanged values. The sea mask is this project's: the largest group of "
    "cells, joined by edges, whose elevation is exactly 0, the value the source gives to open water of the bay.",
    "first_row": 1495,
    "first_column": 2622,
}


def reference_levels(z, no_data, sea, neighbours):
    """Connection level: NaN on land without data, +inf where the sea never gets."""
    mask = z.copy()
    mask[no_data & ~sea] = np.inf
    mask[no_data & sea] = -np.inf
    marker = np.where(sea, mask, np.float32(np.inf))
    levels = reconstruction(marker, mask, method="erosion", footprint=FOOTPRINTS[neighbours])
    assert levels.dtype == np.float32
    levels = levels + np.float32(0)  # -0 to +0
    levels[no_data & ~sea] = np.nan
    return levels


def reference_set(z, no_data, sea, neighbours, level):
    """The cells joined to the sea through cells no higher than `level`."""
    with np.errstate(invalid="ignore"):
        low = np.where(no_data, sea, z.astype(np.float64) <= level)
    labels, _ = ndimage.label(low, structure=FOOTPRINTS[neighbours])
    return low & np.isin(labels, np.unique(labels[low & sea]))


def pick_levels(z, no_data, rng):
    """Half at heights that occur, so that equality is tested, half between and beyond."""
    heights = np.unique(z[~no_data]).astype(np.float64)
    if heights.size == 0:
        heights = np.zeros(1)
    on = rng.choice(heights, LEVELS // 2)
    off = rng.uniform(heights[0] - 1, heights[-1] + 1, LEVELS - LEVELS // 2)
    return np.sort(np.concatenate([on, off]))


def record(name, z, no_data, sea, bounds, rng):
    z = np.array(z, np.float32)
    no_data, sea = np.array(no_data, bool), np.array(sea, bool)
    z[no_data] = np.nan  # whatever is there must be ignored
    assert np.isfinite(z[~no_data]).all() and sea.any()
    at = pick_levels(z, no_data, rng)
    levels, sets = [], []
    for neighbours in (4, 8):
        level = reference_levels(z, no_data, sea, neighbours)
        bits = np.zeros(z.shape, np.uint16)
        for i, s in enumerate(at):
            flooded = reference_set(z, no_data, sea, neighbours, s)
            with np.errstate(invalid="ignore"):
                assert np.array_equal(level.astype(np.float64) <= s, flooded), (name, neighbours, s)
            bits |= flooded.astype(np.uint16) << i
        levels.append(level)
        sets.append(bits)
    title = name.encode()
    return b"".join(
        [
            struct.pack("<4sI", b"WDMI", len(title)),
            title,
            struct.pack("<IIII3d", *z.shape, int((no_data & ~sea).sum()), LEVELS, *bounds),
            z.astype("<f4").tobytes(),
            no_data.astype("u1").tobytes(),
            sea.astype("u1").tobytes(),
            *(level.astype("<f4").tobytes() for level in levels),
            at.astype("<f8").tobytes(),
            *(bits.astype("<u2").tobytes() for bits in sets),
        ]
    )


def made_up_grids():
    """Grids drawn by hand for this test. None is a real place."""

    def grid(z, sea, no_data=None):
        z = np.array(z, np.float32)
        none = np.zeros(z.shape, bool)
        return z, none if no_data is None else no_data, sea

    def west(shape):
        sea = np.zeros(shape, bool)
        sea[:, 0] = True
        return sea

    shape = (9, 12)
    rows, cols = np.mgrid[: shape[0], : shape[1]].astype(np.float32)

    yield "slope", *grid(0.5 * cols + 0.03 * rows, west(shape))

    basin = np.full(shape, 1.0, np.float32)
    basin[:, 0] = 0
    basin[:, 5] = 4 + 0.1 * rows[:, 5]
    basin[3:6, 7:10] = -2
    yield "basin-behind-a-ridge", *grid(basin, west(shape))

    gap = basin.copy()
    gap[6, 5] = 1.5
    yield "one-cell-gap", *grid(gap, west(shape))

    # A dike one cell wide that runs diagonally: its cells touch by corners only.
    dike = np.full((9, 9), 0.5, np.float32)
    dike[np.arange(9), 8 - np.arange(9)] = 5
    corner = np.zeros((9, 9), bool)
    corner[0, 0] = True
    yield "diagonal-gap", *grid(dike, corner)

    size = 15
    y, x = np.mgrid[:size, :size]
    ring = np.minimum.reduce([y, x, size - 1 - y, size - 1 - x])
    nested = np.array([0, 3, 1, 5, -1, 2, -4, -6], np.float32)[ring]
    nested[7, 3] = 4.5  # a saddle in the inner wall
    yield "nested-basins", *grid(nested, ring == 0)

    low = np.full(shape, -3.0, np.float32) + 0.1 * cols
    low[:, 0] = 0
    low[:, 1] = 2
    yield "land-below-sea-level", *grid(low, west(shape))

    distance = np.hypot(y - 7, x - 7)
    island = np.round(6 - distance, 2).astype(np.float32)
    yield "island", *grid(island, distance > 5.5)

    missing = gap.copy()
    hole = np.zeros(shape, bool)
    hole[5:8, 4] = hole[1, 8] = True  # in front of the gap, and inside the basin
    yield "missing-data", *grid(missing, west(shape), hole)

    walled = np.full(shape, 1.0, np.float32)
    wall = np.zeros(shape, bool)
    wall[2:7, 4] = wall[2:7, 8] = wall[2, 4:9] = wall[6, 4:9] = True
    yield "closed-in-by-missing-data", *grid(walled, west(shape), wall)

    unknown = gap.copy()
    holes = np.zeros(shape, bool)
    holes[::2, 0] = True
    yield "sea-without-elevation", *grid(unknown, west(shape), holes)

    yield "all-sea", *grid(-10 - cols, np.ones(shape, bool))


def random_grids(rng):
    for i in range(RANDOM_GRIDS):
        shape = tuple(rng.integers(1, 25, 2))
        if i % 2:  # few heights, many ties
            z = rng.integers(-3, 7, shape) * 0.5
        else:
            z = ndimage.gaussian_filter(rng.normal(0, 4, shape), rng.uniform(0.3, 2))
        sea = rng.random(shape) < rng.choice([0.01, 0.05, 0.3])
        sea[tuple(rng.integers(0, shape))] = True
        no_data = rng.random(shape) < rng.choice([0, 0.05, 0.25])
        yield f"random-{i:03}", z, no_data, sea


def real_window(fetch):
    size = 128
    if fetch:
        import rasterio
        from rasterio.windows import Window

        with rasterio.open("/vsicurl/" + REAL["url"]) as tile:
            z = tile.read(1, window=Window(REAL["first_column"], REAL["first_row"], size, size))
            assert z.dtype == np.float32 and not (z == tile.nodata).any()
            _, north = tile.transform * (REAL["first_column"], REAL["first_row"])
            _, south = tile.transform * (0, REAL["first_row"] + size)
            bounds = (north, south, tile.transform.a * size)
    else:
        data = (OUT / "real.bin").read_bytes()
        at = 8 + struct.unpack_from("<I", data, 4)[0]
        bounds = struct.unpack_from("<3d", data, at + 16)
        z = np.frombuffer(data, "<f4", size * size, at + 40).reshape(size, size)
    labels, _ = ndimage.label(z == 0)
    sea = labels == 1 + np.bincount(labels.ravel())[1:].argmax()
    return "foster-city", z, np.zeros(z.shape, bool), sea, bounds


def areas():
    """Latitude-longitude rectangles: PROJ's equal-area projection, and geodesic polygons."""
    to_plane = Transformer.from_crs("EPSG:4326", "+proj=cea +ellps=WGS84 +units=m", always_xy=True)
    lines = []
    for south, north, width in [
        (32.5, 33.0, 0.75),
        (0.0, 1.0, 1.0),
        (-45.0, -44.0, 2.0),
        (59.9, 60.0, 0.1),
        (-10.0, 20.0, 30.0),
        (89.0, 90.0, 10.0),
    ]:
        (x0, x1), (y0, y1) = to_plane.transform([0, width], [south, north])
        # Edges of a polygon are geodesics, which are not parallels: use many short ones.
        polygon = Geodesic.WGS84.Polygon()
        steps = 20000
        for i in range(steps + 1):
            polygon.AddPoint(south, width * i / steps)
        for i in range(steps, -1, -1):
            polygon.AddPoint(north, width * i / steps)
        geodesic = abs(polygon.Compute()[2])
        plane = (x1 - x0) * (y1 - y0)
        assert abs(plane / geodesic - 1) < 1e-7, (south, north, width, plane, geodesic)
        lines.append("\t".join(repr(float(v)) for v in (south, north, width, plane, geodesic)))
    return "# south, north, width (degrees), area by PROJ, area by GeographicLib (m2)\n" + "\n".join(lines) + "\n"


def main():
    OUT.mkdir(exist_ok=True)
    rng = np.random.default_rng(35)
    nominal = (33.0, 32.9, 0.1)  # the made-up grids need bounds for their area, and have no place
    files = {
        "made-up.bin": b"".join(record(*g, nominal, rng) for g in made_up_grids()),
        "random.bin": b"".join(record(*g, nominal, rng) for g in random_grids(rng)),
        "real.bin": record(*real_window("--fetch" in sys.argv), rng),
        "areas.txt": areas().encode(),
    }
    for name, data in files.items():
        (OUT / name).write_bytes(data)
    tools = ["numpy", "scipy", "scikit-image", "pyproj", "geographiclib", "rasterio"]
    index = {
        "made_by": "validation/inundation/make_golden.py",
        "versions": {tool: version(tool) for tool in tools},
        "files": [
            {
                "file": name,
                "bytes": len(data),
                "sha256": hashlib.sha256(data).hexdigest(),
                "licence": REAL["licence"] if name == "real.bin" else "CC-BY-4.0",
            }
            for name, data in files.items()
        ],
        "real_window": REAL,
    }
    (OUT / "index.json").write_text(json.dumps(index, indent=2) + "\n")
    for entry in index["files"]:
        print(entry["bytes"], entry["sha256"], entry["file"])


main()
