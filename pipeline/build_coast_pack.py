#!/usr/bin/env python3
"""Build packs/coast-<place>: ground height, sea cells and sea-level projections for one coastal place.

    python pipeline/build_coast_pack.py charleston [--out packs/coast-charleston] [--cache DIR]

Needs (the versions used for the shipped pack are in its manifest):

    uv venv .venv && uv pip install --python .venv/bin/python numpy rasterio scipy netCDF4

The place, with its box, tide gauge and elevation tiles, is an entry of
pipeline/places.json. Every input is checked against the SHA-256 in
pipeline/coast_inputs.json, and the build stops if one has changed. `--pin` adds the
checksums of inputs that have none yet, for a new place. Inputs are kept in the cache
(by default a new temporary directory, removed afterwards). The files of an earlier build
are replaced; the README.md beside them is written by hand and stays.

What it does

  elevation  DeltaDTM cells whose centre is in the box, copied without resampling and
             stored as whole centimetres. Heights and datum (EGM2008) stay the source's:
             no offset is added to the ground.
  sea        From the water mask that comes with the elevation. A cell is sea if its class
             is ocean, or river joined to the ocean through water cells that share an edge.
             The join is followed over the whole tiles, not only the box. Copernicus calls
             tidal harbours and creeks "river", so ocean alone would leave them as
             barriers. Lakes, and rivers not joined to the ocean, are water but not sea.
  sea level  The published AR6 quantiles (medium confidence, total relative sea level) at
             the nearest location of the data set, copied as the whole millimetres they are.
  datum      Mean sea level over 1995-2014, the baseline of the projections, at the
             tide gauge, carried to EGM2008 through NAVD88. It belongs to the sea level:
             water height = mean sea level + rise.

The two archives are zip files of 7 and 9 GB. Only the members needed are read, by range
requests, slowly, because both hosts limit the request rate.
"""

from __future__ import annotations

import argparse
import csv
import gzip
import hashlib
import io
import json
import math
import platform
import sys
import tempfile
import time
import urllib.error
import urllib.request
import zipfile
from pathlib import Path

import netCDF4
import numpy as np
import rasterio
import scipy
from scipy import ndimage

sys.path.insert(0, str(Path(__file__).parent))
from pack_dir import check_replaceable, clear_pack, pack_files  # noqa: E402

HERE = Path(__file__).resolve().parent
PLACES = HERE / "places.json"
INPUTS = HERE / "coast_inputs.json"

DELTADTM = "https://data.4tu.nl/file/1da2e70f-6c4d-4b03-86bd-b53e789cc629"
# Byte sizes as published, to notice a new version of an archive.
TILES_ZIP = (f"{DELTADTM}/037664c6-1494-4889-9689-a56570728320", 6854143924)  # North_America.zip
MASKS_ZIP = (f"{DELTADTM}/bfe0fbc1-fdf3-40d0-a62c-adc58bfd9478", 428178062)  # mask_tiles.zip
AR6_ZIP = ("https://zenodo.org/records/5914710/files/ar6-regional-confidence.zip", 9243771601)
AR6_MEMBER = "ar6-regional-confidence/regional/confidence_output_files/medium_confidence/{0}/total_{0}_medium_confidence_values.nc"
COOPS = "https://api.tidesandcurrents.noaa.gov"
VDATUM = "https://vdatum.noaa.gov/vdatumweb/api/convert"

SCENARIOS = ["ssp119", "ssp126", "ssp245", "ssp370", "ssp585"]
QUANTILES = {"p05": 0.05, "p17": 0.17, "p50": 0.5, "p83": 0.83, "p95": 0.95}
BASELINE = (1995, 2014)
PER_DEGREE = 3600  # one arcsecond cells
NO_GROUND = -32768
LAND, OCEAN, LAKE, RIVER = 0, 1, 2, 3
RETRIEVED = "2027-01-01"
CC_BY = {"licence": "CC-BY-4.0", "licence_url": "https://creativecommons.org/licenses/by/4.0/"}


# --- inputs -----------------------------------------------------------------


def fetch(url: str, headers: dict | None = None) -> bytes:
    """GET, waiting when the host says it is asked too often."""
    for attempt in range(8):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=headers or {}), timeout=300) as response:
                if headers and response.status != 206:
                    raise SystemExit(f"{url}: the host no longer serves parts of the file")
                return response.read()
        except urllib.error.HTTPError as err:
            if err.code != 429:
                raise SystemExit(f"{url}: HTTP {err.code}") from err
            wait = 60 + 30 * attempt
            print(f"{url}: too many requests, waiting {wait} s", file=sys.stderr)
            time.sleep(wait)
    raise SystemExit(f"{url}: still refused, try again later")


class RemoteFile(io.RawIOBase):
    """A file on a web server, read by range requests, 16 MB at a time."""

    def __init__(self, url: str, size: int):
        self.url, self.size, self.at, self.start, self.held = url, size, 0, 0, b""

    def readable(self) -> bool:
        return True

    def seekable(self) -> bool:
        return True

    def tell(self) -> int:
        return self.at

    def seek(self, offset: int, whence: int = 0) -> int:
        self.at = offset + (0, self.at, self.size)[whence]
        return self.at

    def readinto(self, buffer) -> int:
        want = min(len(buffer), self.size - self.at)
        if want <= 0:
            return 0
        if not self.start <= self.at <= self.at + want <= self.start + len(self.held):
            end = min(self.size, self.at + max(want, 16 << 20))
            time.sleep(5)
            self.held, self.start = fetch(self.url, {"Range": f"bytes={self.at}-{end - 1}"}), self.at
        offset = self.at - self.start
        buffer[:want] = self.held[offset : offset + want]
        self.at += want
        return want


class Inputs:
    """Files by name, from the cache or the network, each checked against its pinned SHA-256."""

    def __init__(self, cache: Path, pin: bool):
        self.cache, self.pin = cache, pin
        self.pinned: dict[str, str] = json.loads(INPUTS.read_text("utf-8"))["sha256"] if INPUTS.exists() else {}
        self.used: dict[str, str] = {}
        self.archives: dict[str, zipfile.ZipFile] = {}

    def get(self, name: str, load) -> bytes:
        path = self.cache / name
        if path.exists():
            data = path.read_bytes()
        else:
            print(f"fetching {name}", file=sys.stderr)
            data = load()
        digest = hashlib.sha256(data).hexdigest()
        if name not in self.pinned and self.pin:
            self.pinned[name] = digest
        if self.pinned.get(name) != digest:
            raise SystemExit(f"{name}: SHA-256 is {digest}, pinned is {self.pinned.get(name)}")
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
        self.used[name] = digest
        return data

    def url(self, name: str, url: str) -> bytes:
        return self.get(name, lambda: fetch(url))

    def member(self, name: str, archive: tuple[str, int], member: str) -> bytes:
        def load() -> bytes:
            if archive[0] not in self.archives:
                self.archives[archive[0]] = zipfile.ZipFile(RemoteFile(*archive))
            return self.archives[archive[0]].read(member)  # also checks the archive's CRC

        return self.get(name, load)

    def save_pins(self) -> None:
        if self.pin:
            # The file also holds the hashes of pipeline/build_coast_bundle.py.
            pins = json.loads(INPUTS.read_text("utf-8")) if INPUTS.exists() else {}
            pins["sha256"] = dict(sorted(self.pinned.items()))
            INPUTS.write_text(json.dumps(pins, indent="\t") + "\n", "utf-8")


# --- grid -------------------------------------------------------------------


def grid_of(box: list[float]) -> dict:
    """The one-arcsecond cells whose centre is in the box, west and south edge included. Centres are whole arcseconds."""
    west, south, east, north = box
    first_col, end_col = (math.ceil(round(x * PER_DEGREE, 6)) for x in (west, east))
    first_row, end_row = (math.ceil(round(y * PER_DEGREE, 6)) for y in (south, north))
    return {
        "nlon": end_col - first_col,
        "nlat": end_row - first_row,
        "lon": np.arange(first_col, end_col) / PER_DEGREE,
        "lat": np.arange(end_row - 1, first_row - 1, -1) / PER_DEGREE,  # north first, as in the source
    }


def mosaic(names: list[str], read) -> tuple[np.ndarray, int, int]:
    """Tiles side by side on the arcsecond lattice: values, and the arcsecond column and row of the first cell."""
    tiles = []
    for name in names:
        with rasterio.MemoryFile(read(name)) as memory, memory.open() as source:
            if source.shape != (PER_DEGREE, PER_DEGREE) or source.scales != (1.0,) or source.offsets != (0.0,):
                raise SystemExit(f"{name}: not a tile of one-arcsecond cells in metres")
            t = source.transform
            centre = ((t.c + t.a / 2) * PER_DEGREE, (t.f + t.e / 2) * PER_DEGREE)
            col, row = round(centre[0]), round(centre[1])
            if max(abs(centre[0] - col), abs(centre[1] - row)) > 1e-3:
                raise SystemExit(f"{name}: cell centres are not on whole arcseconds")
            tiles.append((col, row, source.read(1), source.nodata))
    west, north = min(t[0] for t in tiles), max(t[1] for t in tiles)
    east, south = max(t[0] for t in tiles) + PER_DEGREE, min(t[1] for t in tiles) - PER_DEGREE
    if (east - west) * (north - south) != len(tiles) * PER_DEGREE**2:
        raise SystemExit("the tiles do not fill a rectangle")
    out = np.empty((north - south, east - west), dtype=tiles[0][2].dtype)
    for col, row, values, _ in tiles:
        out[north - row : north - row + PER_DEGREE, col - west : col - west + PER_DEGREE] = values
    return out, west, north


def window(whole: tuple[np.ndarray, int, int], grid: dict) -> np.ndarray:
    values, west, north = whole
    col, row = round(grid["lon"][0] * PER_DEGREE) - west, north - round(grid["lat"][0] * PER_DEGREE)
    if col < 0 or row < 0 or col + grid["nlon"] > values.shape[1] or row + grid["nlat"] > values.shape[0]:
        raise SystemExit("the box reaches outside the elevation tiles")
    return values[row : row + grid["nlat"], col : col + grid["nlon"]]


def sea_cells(water_class: np.ndarray) -> np.ndarray:
    """Ocean, and river cells joined to it by edges through ocean and river."""
    joined, _ = ndimage.label((water_class == OCEAN) | (water_class == RIVER))
    with_ocean = np.zeros(joined.max() + 1, dtype=bool)
    with_ocean[joined[water_class == OCEAN]] = True
    return with_ocean[joined]


def write_array(store: Path, name: str, data: np.ndarray, fill: float, attributes: dict) -> None:
    """A Zarr version 3 array: one little-endian chunk, gzip without a time of day, so that two builds agree."""
    kinds = {"i2": "int16", "u1": "uint8", "f8": "float64"}
    meta = {
        "zarr_format": 3,
        "node_type": "array",
        "shape": list(data.shape),
        "data_type": kinds[data.dtype.str[1:]],
        "chunk_grid": {"name": "regular", "configuration": {"chunk_shape": list(data.shape)}},
        "chunk_key_encoding": {"name": "default", "configuration": {"separator": "/"}},
        "fill_value": fill,
        "codecs": [
            {"name": "bytes", "configuration": {"endian": "little"}} if data.dtype.itemsize > 1 else {"name": "bytes"},
            {"name": "gzip", "configuration": {"level": 9}},
        ],
        "attributes": attributes,
        "dimension_names": ["lat", "lon"] if data.ndim == 2 else [name],
    }
    chunk = (store / name / "c").joinpath(*["0"] * data.ndim)
    chunk.parent.mkdir(parents=True)
    (store / name / "zarr.json").write_text(json.dumps(meta, indent="\t") + "\n", "utf-8")
    chunk.write_bytes(gzip.compress(data.astype(data.dtype.newbyteorder("<")).tobytes(), 9, mtime=0))


# --- sea level --------------------------------------------------------------


def distance_km(lon: np.ndarray, lat: np.ndarray, lon0: float, lat0: float) -> np.ndarray:
    """Great-circle distance on a sphere of 6371.0088 km, the mean radius of the Earth (haversine formula)."""
    a, b = np.radians(lat), math.radians(lat0)
    h = np.sin((a - b) / 2) ** 2 + np.cos(a) * math.cos(b) * np.sin(np.radians(lon - lon0) / 2) ** 2
    return 2 * 6371.0088 * np.arcsin(np.sqrt(h))


def projections(inputs: Inputs, gauge: dict) -> tuple[list[list], dict]:
    rows, chosen = [], None
    for scenario in SCENARIOS:
        name = f"ar6/total_{scenario}_medium_confidence_values.nc"
        data = inputs.member(name, AR6_ZIP, AR6_MEMBER.format(scenario))
        with netCDF4.Dataset("memory", memory=data) as nc:
            change = nc["sea_level_change"]
            if change.units != "mm" or change.scale_factor != 1 or change.dimensions != ("quantiles", "years", "locations"):
                raise SystemExit(f"{name}: not whole millimetres by quantile, year and location")
            lat, lon = nc["lat"][:].astype("f8"), nc["lon"][:].astype("f8")
            away = distance_km(lon, lat, gauge["lon"], gauge["lat"])
            at = int(np.argmin(away))
            here = {
                "id": int(nc["locations"][at]),
                "kind": "tide gauge (PSMSL number)" if int(nc["locations"][at]) == gauge["psmsl"] else "grid point",
                "lon": round(float(lon[at]), 4),
                "lat": round(float(lat[at]), 4),
                "distance_km": round(float(away[at]), 2),
            }
            if chosen not in (None, here):
                raise SystemExit("the scenarios have different locations")
            chosen = here
            levels = nc["quantiles"][:]
            picks = [int(np.argmin(np.abs(levels - q))) for q in QUANTILES.values()]
            if max(abs(float(levels[k]) - q) for k, q in zip(picks, QUANTILES.values())) > 1e-9:
                raise SystemExit(f"{name}: a quantile is not in the file")
            change.set_auto_maskandscale(False)
            for y, year in enumerate(nc["years"][:]):
                values = [int(change[k, y, at]) for k in picks]
                if NO_GROUND in values or values != sorted(values):
                    raise SystemExit(f"{name}: no usable values in {year}")
                rows.append([scenario, int(year), *values])
    return rows, chosen


def mean_sea_level(inputs: Inputs, gauge: dict) -> tuple[list[list], dict]:
    """Mean sea level of the baseline period at the gauge, in the datum of the elevation."""
    station, months = gauge["noaa"], {}
    for first in range(BASELINE[0], BASELINE[1] + 1, 10):  # the service answers at most ten years
        last = min(first + 9, BASELINE[1])
        query = f"station={station}&product=monthly_mean&datum=STND&units=metric&time_zone=lst&format=json"
        url = f"{COOPS}/api/prod/datagetter?begin_date={first}0101&end_date={last}1231&{query}"
        for row in json.loads(inputs.url(f"gauge/{station}-monthly-{first}-{last}.json", url))["data"]:
            if BASELINE[0] <= int(row["year"]) <= BASELINE[1]:
                months[int(row["year"]), int(row["month"])] = float(row["MSL"])
    if len(months) != 12 * (BASELINE[1] - BASELINE[0] + 1):
        raise SystemExit(f"the gauge has {len(months)} monthly means in {BASELINE}")
    sheet = json.loads(inputs.url(f"gauge/{station}-datums.json", f"{COOPS}/mdapi/prod/webapi/stations/{station}/datums.json?units=metric"))
    datums = {d["name"]: d["value"] for d in sheet["datums"]}
    convert = (
        f"{VDATUM}?region=contiguous&s_x={gauge['lon']}&s_y={gauge['lat']}&s_z=0"
        "&s_h_frame=NAD83_2011&s_v_frame=NAVD88&s_v_geoid=geoid18&t_h_frame=WGS84_G1674&t_v_frame=EGM2008&t_v_geoid=egm2008"
    )
    vdatum = json.loads(inputs.url(f"gauge/{station}-vdatum.json", convert))
    if (vdatum["s_v_frame"], vdatum["t_v_frame"], vdatum["t_v_unit"]) != ("NAVD88", "EGM2008", "m"):
        raise SystemExit("VDatum answered for other datums")

    on_station = round(sum(months.values()) / len(months), 4)
    navd88, offset = datums["NAVD88"], float(vdatum["t_z"])
    return [[*month, value] for month, value in sorted(months.items())], {
        "value_m": round(on_station - navd88 + offset, 3),
        "datum": "EGM2008",
        "period": list(BASELINE),
        "gauge": gauge,
        "formula": "station_datum_m - navd88_on_station_datum_m + navd88_zero_in_egm2008_m",
        "station_datum_m": on_station,
        "navd88_on_station_datum_m": navd88,
        "navd88_zero_in_egm2008_m": offset,
        "navd88_to_egm2008_uncertainty_m": float(vdatum["uncertainty"]),
        "uncertainty_note": "The uncertainty is the one VDatum returns for this conversion (its documentation uses standard deviations). It applies to every water height alike.",
        "url": convert,
        "published_datum": {
            "epoch": sheet["epoch"],
            "on_station_datum_m": datums["MSL"],
            "in_egm2008_m": round(datums["MSL"] - navd88 + offset, 3),
            "note": "The gauge's official mean sea level stands for these years, not for the baseline of the projections, so it is not used.",
        },
    }


# --- the pack ---------------------------------------------------------------


def write_csv(path: Path, header: list[str], rows: list[list]) -> None:
    with path.open("w", newline="", encoding="utf-8") as file:
        writer = csv.writer(file, lineterminator="\n")
        writer.writerow(header)
        writer.writerows(rows)


def build(place: dict, out: Path, inputs: Inputs) -> dict:
    name = f"coast-{place['id']}"
    grid, gauge = grid_of(place["box"]), place["gauge"]
    tile = "DeltaDTM_v1_1_{}.tif".format
    heights = window(mosaic(place["elevation_tiles"], lambda t: inputs.member(f"deltadtm/{tile(t)}", TILES_ZIP, tile(t))), grid)
    water = mosaic(place["elevation_tiles"], lambda t: inputs.member(f"deltadtm/masks/{tile(t)}", MASKS_ZIP, f"masks/{tile(t)}"))
    sea = window((sea_cells(water[0]), *water[1:]), grid)
    water_class = window(water, grid)

    ground = heights != -9999
    if not np.array_equal(ground, water_class == LAND):
        # Class 255 is ground above the product's 30 m limit. It needs a mark of its own before a place with hills is built.
        raise SystemExit("ground without a height, or water with one")
    centimetres = np.where(ground, np.rint(heights.astype("f8") * 100), NO_GROUND).astype("i2")
    levels, location = projections(inputs, gauge)
    monthly, msl = mean_sea_level(inputs, gauge)

    clear_pack(out, name)
    store = out / "grid.zarr"
    store.mkdir()
    (store / "zarr.json").write_text(json.dumps({"zarr_format": 3, "node_type": "group", "attributes": {}}, indent="\t") + "\n", "utf-8")
    write_array(store, "elevation", centimetres, NO_GROUND, {"units": "m", "scale_factor": 0.01, "add_offset": 0, "vertical_datum": "EGM2008 (EPSG:3855)", "no_ground": NO_GROUND})
    write_array(store, "sea", sea.astype("u1"), 0, {"meaning": "1 sea: the water can come from here; 0 not"})
    write_array(store, "water_class", water_class, 0, {"meaning": "0 land, 1 ocean, 2 lake, 3 river, as in the source"})
    write_array(store, "lat", grid["lat"], 0, {"units": "degrees_north"})
    write_array(store, "lon", grid["lon"], 0, {"units": "degrees_east"})
    write_csv(out / "sea-level.csv", ["scenario", "year", *(f"{q}_mm" for q in QUANTILES)], levels)
    write_csv(out / "tide-gauge-monthly.csv", ["year", "month", "msl_above_station_datum_m"], monthly)

    licences = {"sea-level.csv": CC_BY, "tide-gauge-monthly.csv": {"licence": "LicenseRef-US-public-domain", "licence_url": "https://tidesandcurrents.noaa.gov/disclaimers.html"}}
    files = []
    for path in pack_files(out):
        relative, data = path.relative_to(out).as_posix(), path.read_bytes()
        files.append({"file": relative, "bytes": len(data), "sha256": hashlib.sha256(data).hexdigest(), **licences.get(relative, CC_BY)})

    example = next(row for row in levels if row[:2] == ["ssp585", 2100])
    rise = example[2 + list(QUANTILES).index("p50")] / 1000
    manifest = {
        "format": 1,
        "kind": "array",
        "name": name,
        "title": f"Coastal study area: {place['name']}",
        "description": "Ground height, sea cells and AR6 sea-level projections for one place, with the height of mean sea level in the datum of the ground.",
        "built_by": "pipeline/build_coast_pack.py",
        "place": {key: place[key] for key in ("id", "name", "box")},
        "store": "grid.zarr",
        "grid": {
            "nlat": grid["nlat"],
            "nlon": grid["nlon"],
            "cell": "1 arcsecond, centres on whole arcseconds, first row north, first column west",
            "crs": "EPSG:4326",
            "centres": [float(grid["lon"][0]), float(grid["lat"][-1]), float(grid["lon"][-1]), float(grid["lat"][0])],
            "resampling": "none",
        },
        "cells": {
            "land": int(ground.sum()),
            "sea": int(sea.sum()),
            "ocean_class": int((water_class == OCEAN).sum()),
            "water_not_sea": int((~ground & ~sea).sum()),
        },
        "elevation": {
            "vertical_datum": "EGM2008 geoid (EPSG:3855)",
            "offset_added_m": 0,
            "stored": "int16 centimetres; within 0.005 m of the source",
            "kind": "digital terrain model: bare ground, with buildings and trees filtered out as far as the method goes",
            "time_coverage": "2012-2024, as the repository states it: radar heights corrected with lidar from space",
            "error": {
                "mean_absolute_m": 0.43,
                "root_mean_square_m": 0.72,
                "bias_m": -0.01,
                "against": "airborne lidar, all validation areas and land cover classes",
                "source": "CHANGELOG.md of the data set, entry 1.1 (2024-08-25); version 1.1.1, which this is, states no new figures",
            },
            "sea_level_steps": {
                "steps": [{"step_m": 1.48, "confidence": 0.68, "or_higher": True}, {"step_m": 1, "confidence": 0.5}],
                "for_root_mean_square_m": 0.74,
                "statement": "The rises the authors say the data can model, each with its confidence level. They state them for the version of the paper.",
                "source": "https://doi.org/10.1038/s41597-024-03091-9, Usage Notes and Fig. 12",
            },
            "known_bias": {
                "roads": "Embankments of major highways are removed, so raised roads tend to read too low.",
                "trees": "The largest errors are under tree cover.",
                "source": "https://doi.org/10.1038/s41597-024-03091-9, Usage Notes and Fig. 8a (the Netherlands); not measured for this place",
            },
            "range_m": [int(centimetres[ground].min()) / 100, int(centimetres[ground].max()) / 100],
        },
        "sea": {"rule": "Cells of class ocean, and of class river joined to ocean by edges through ocean and river cells, followed over the whole source tiles."},
        "sea_level": {
            "file": "sea-level.csv",
            "quantity": "total relative sea-level change, land motion included, mm",
            "confidence": "medium",
            "baseline": list(BASELINE),
            "quantiles": QUANTILES,
            "scenarios": SCENARIOS,
            "location": location,
            "method": "The published quantiles of the data set, unchanged. Nothing was computed from samples.",
        },
        "mean_sea_level": msl,
        "datum_rule": {
            "applies_to": "sea level",
            "statement": "The offset applies to the sea level, never to the ground. Water height in the elevation's datum = mean_sea_level.value_m + rise.",
            "epochs": "Mean sea level is the mean of the same years that the projections are relative to, so no further correction is due.",
            "example": {
                "scenario": "ssp585",
                "year": 2100,
                "quantile": "p50",
                "rise_m": rise,
                "mean_sea_level_m": msl["value_m"],
                "water_height_m": round(msl["value_m"] + rise, 3),
            },
        },
        "sources": [
            {
                "name": "DeltaDTM v1.1.1",
                "url": "https://data.4tu.nl/datasets/1da2e70f-6c4d-4b03-86bd-b53e789cc629",
                "version": "1.1.1 (repository version 4, 2024-12-12)",
                "doi": "10.4121/21997565.v4",
                **CC_BY,
                "licence_note": "Read on 2027-01-01 on the download page, in the repository's record and in the README of the data set: all three say CC BY 4.0.",
                "attribution": "Pronk, M. (2024): DeltaDTM v1.1: A global coastal digital terrain model. 4TU.ResearchData. Pronk, M., Hooijer, A., Eilander, D. et al. DeltaDTM: A global coastal digital terrain model. Scientific Data 11, 273 (2024), https://doi.org/10.1038/s41597-024-03091-9. Produced using Copernicus WorldDEM-30 © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018 provided under COPERNICUS by the European Union and ESA; all rights reserved.",
                "changes": "Cut to the box and rounded to centimetres; the sea cells are derived from its water mask.",
                "retrieved": RETRIEVED,
            },
            {
                "name": "IPCC AR6 Sea Level Projections",
                "url": "https://zenodo.org/records/5914710",
                "version": "20210809",
                "doi": "10.5281/zenodo.5914710",
                **CC_BY,
                "attribution": "Garner, G. G., T. Hermans, R. E. Kopp, A. B. A. Slangen, T. L. Edwards, A. Levermann, S. Nowicki, M. D. Palmer, C. Smith, B. Fox-Kemper, H. T. Hewitt, C. Xiao, G. Aðalgeirsdóttir, S. S. Drijfhout, N. R. Golledge, M. Hemer, G. Krinner, A. Mix, D. Notz, I. S. Nurhati, L. Ruiz, J-B. Sallée, Y. Yu, L. Hua, T. Palmer, B. Pearson, 2021. IPCC AR6 Sea Level Projections. Version 20210809. https://doi.org/10.5281/zenodo.5914709. Cite also Fox-Kemper et al. 2021, chapter 9 of the Working Group I report, and Garner et al., Framework for Assessing Changes To Sea-level (FACTS).",
                "acknowledgement": "We thank the projection authors for developing and making the sea-level rise projections available, multiple funding agencies for supporting the development of the projections, and the NASA Sea Level Change Team for developing and hosting the IPCC AR6 Sea Level Projection Tool.",
                "changes": "Five quantiles at one location.",
                "retrieved": RETRIEVED,
            },
            {
                "name": f"NOAA CO-OPS, monthly means and datums of station {gauge['noaa']}",
                "url": f"https://tidesandcurrents.noaa.gov/stationhome.html?id={gauge['noaa']}",
                "version": f"monthly means {BASELINE[0]}-{BASELINE[1]}; datum sheet accepted {msl['published_datum']['epoch']} epoch",
                "licence": "LicenseRef-US-public-domain",
                "licence_url": "https://tidesandcurrents.noaa.gov/disclaimers.html",
                "attribution": "NOAA National Ocean Service, Center for Operational Oceanographic Products and Services.",
                "retrieved": RETRIEVED,
            },
            {
                "name": "NOAA VDatum, conversion of NAVD88 to EGM2008 at the gauge",
                "url": "https://vdatum.noaa.gov/",
                "version": "web service; GEOID18 and EGM2008",
                "licence": "LicenseRef-US-public-domain",
                "licence_url": "https://www.ngs.noaa.gov/disclaimer.html",
                "licence_note": "The disclaimer VDatum links to, read on 2027-01-01, puts the information of the National Geodetic Survey's pages in the public domain and lists vdatum.noaa.gov among them. One number is taken from the service.",
                "attribution": "NOAA National Geodetic Survey, VDatum.",
                "retrieved": RETRIEVED,
            },
        ],
        "inputs": inputs.used,
        "built_with": {"python": platform.python_version(), "numpy": np.__version__, "scipy": scipy.__version__, "rasterio": rasterio.__version__, "netCDF4": netCDF4.__version__},
        "files": files,
    }
    (out / "manifest.json").write_text(json.dumps(manifest, indent="\t", ensure_ascii=False) + "\n", encoding="utf-8")
    return manifest


def main() -> None:
    parser = argparse.ArgumentParser(description="Build packs/coast-<place>.")
    parser.add_argument("place", help="id of an entry in pipeline/places.json")
    parser.add_argument("--out", type=Path)
    parser.add_argument("--cache", type=Path, help="keep the downloaded inputs here")
    parser.add_argument("--pin", action="store_true", help="add the checksums of inputs that have none yet")
    args = parser.parse_args()
    place = next((p for p in json.loads(PLACES.read_text("utf-8"))["places"] if p["id"] == args.place), None)
    if place is None:
        sys.exit(f"{args.place} is not in {PLACES}")
    out = args.out or HERE.parent / "packs" / f"coast-{place['id']}"
    check_replaceable(out, f"coast-{place['id']}")
    with tempfile.TemporaryDirectory() as temporary:
        inputs = Inputs(args.cache or Path(temporary), args.pin)
        manifest = build(place, out, inputs)
        inputs.save_pins()
    print(json.dumps({"bytes": sum(f["bytes"] for f in manifest["files"]), **manifest["cells"], "msl": manifest["mean_sea_level"]["value_m"]}))


if __name__ == "__main__":
    main()
