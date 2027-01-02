#!/usr/bin/env python3
"""Build the `patterns` array pack: temperature and precipitation change per degree of global warming, from ten CMIP6 models.

    RELATE_BIN=/path/to/relate SPATIAL_CONFIG_HOME=/path/to/config SPATIAL_REPO=/path/to/spatially-relate \\
        python pipeline/build_pattern_pack.py app/static/packs/patterns [--cache DIR]

Needs (versions used for the shipped pack are recorded in its manifest):

    uv venv .venv && uv pip install --python .venv/bin/python \\
        xarray zarr numpy fsspec aiohttp cftime cast-value-rs h5netcdf h5py

and, for the regional means, the Relate CLI 1.7.0 with spatially-relate's
`geo-analyze` extension, built from the checkout SPATIAL_REPO and installed in a
private config directory as the header of pipeline/build_atlas.sh describes:

    cargo build --release --locked -p geo-analyze

To reproduce the shipped pack, check out the commit its manifest gives under
`built_with`. The extension's version number is not enough: commits with the
same number have measured cell areas differently.

It reads 1850-2100 of monthly `tas` and `pr` from one member of each model,
about 7 GB in memory in all, one run at a time. --cache keeps the means.

What it makes, for the year and for each of the four seasons s:

    G       = global_mean(mean(tas, ssp585, 2081-2100) - mean(tas, historical, 1995-2014)), over the whole year
    tas     pattern_s  = (mean_s(tas, 2081-2100) - mean_s(tas, 1995-2014)) / G          [degC per degC]
    pr      change_s   = (mean_s(pr, 2081-2100) - mean_s(pr, 1995-2014)) / G            [mm/day per degC]
            baseline_s = mean_s(pr, 1995-2014)                                          [mm/day]
            percent_s  = 100 * change_s / baseline_s                                    [% per degC]

G is the whole year's for every season, because that is the number the map
multiplies by: a season's pattern averages to that season's warming per degree
of annual warming, not to 1. Monthly means are weighted by month length, and a
season takes the months of the calendar years of its period, so that the four
seasons make up the year exactly. (December is the one that ends each year, not
the one before its January and February.)

The fields are then put on one common 1.25 x 1 degree grid by first-order
conservative remapping: each target cell is the area-weighted mean of the source
cells it overlaps, so global means stay as they are. Precipitation is remapped
as an amount, and the percentage taken afterwards. Models on a coarser grid keep
their own blocks; nothing is smoothed or sharpened.

Where it hardly rains, a percentage of the rain means nothing. A cell has no
percentage, in any layer, if the baseline of any of the ten models is under
DRY mm/day there in that season; a region has none by the same rule.

From the ten layers, as stored, it derives three more:

    mean    their plain average (every model counts once)
    sd      their standard deviation (divided by 10, not 9: the spread of these ten)
    agree   temperature: how many of them lie within 25% of the mean;
            precipitation: how many agree on the sign of the change

and the mean of every layer in each of the 58 IPCC AR6 reference regions, with
spatially-relate's zonal statistics over the outlines in
app/static/bundles/atlas-native.rl. A cell counts if its centre is strictly
inside the outline, and weighs its area. A region's precipitation change is the
change of the region's total as a percentage of its total, dry cells included,
not an average of its cells' percentages.

Two checks are computed and stored with the pack:

    crossing years  The first 20-year window [n-9, n+10] whose global mean is a
                    given level above 1850-1900, against the table of the IPCC
                    AR6 WGI Atlas. The build stops if one differs by more than
                    CROSSING_TOLERANCE years.
    scaling error   In each model's own window at 2 degC, the change since
                    1850-1900 that it simulates in each region, against its
                    pattern times its global warming in that window.

Licences are checked, not assumed: the CMIP6 controlled vocabulary and the DOI
record of every dataset must both say CC BY 4.0 or CC0 1.0, or the build stops.
Two well-known models (IPSL-CM6A-LR, CNRM-ESM2-1) are left out because the files
themselves still carry a non-commercial text, although their centres have since
relaxed it.

Values are stored as integer steps (Zarr's `scale_offset` and `cast_value`
codecs), one gzip chunk per layer. gzip, because browsers decode it natively;
its header's time field is zeroed, so equal data gives equal files.
"""

from __future__ import annotations

import argparse
import csv
import gzip
import hashlib
import io
import json
import os
import subprocess
import tempfile
import time
import urllib.request
from datetime import date
from pathlib import Path

import h5py  # noqa: F401  h5netcdf reads through it but does not install it: fail here, not after gigabytes of input
import numpy as np
import xarray as xr
import zarr
from pack_dir import check_replaceable, clear_pack, pack_files

BUCKET = "https://storage.googleapis.com/cmip6/CMIP6"
BASELINE, FUTURE = (1995, 2014), (2081, 2100)
PREINDUSTRIAL = (1850, 1900)
# Months of each season. The year comes first: it is the map's first view.
SEASONS = {"annual": tuple(range(1, 13)), "djf": (12, 1, 2), "mam": (3, 4, 5), "jja": (6, 7, 8), "son": (9, 10, 11)}
SEASON_NAMES = {"annual": "annual mean", "djf": "December-February", "mam": "March-May", "jja": "June-August", "son": "September-November"}
UNITS = {"tas": "K", "pr": "kg m-2 s-1"}

# One model per atmosphere code, so that near-copies do not count twice.
# model, institution, member, grid label, then version and DOI number of the historical and the ssp585 run
MODELS = [
    ("CanESM5", "CCCma", "r1i1p1f1", "gn", ("v20190429", 3610), ("v20190429", 3696)),
    ("EC-Earth3-Veg-LR", "EC-Earth-Consortium", "r1i1p1f1", "gr", ("v20200217", 4707), ("v20201201", 4915)),
    ("GFDL-ESM4", "NOAA-GFDL", "r1i1p1f1", "gr1", ("v20190726", 8597), ("v20180701", 8706)),
    ("GISS-E2-1-G", "NASA-GISS", "r1i1p3f1", "gn", ("v20190702", 7127), ("v20200115", 7460)),
    ("INM-CM5-0", "INM", "r1i1p1f1", "gr1", ("v20190610", 5070), ("v20190724", 12338)),
    ("MIROC6", "MIROC", "r1i1p1f1", "gn", ("v20181212", 5603), ("v20190627", 5771)),
    ("MPI-ESM1-2-LR", "MPI-M", "r1i1p1f1", "gn", ("v20190710", 6595), ("v20190710", 6705)),
    ("MRI-ESM2-0", "MRI", "r1i1p1f1", "gn", ("v20190222", 6842), ("v20191108", 6929)),
    ("NorESM2-LM", "NCC", "r1i1p1f1", "gn", ("v20190815", 8036), ("v20191108", 8319)),
    ("UKESM1-0-LL", "MOHC", "r1i1p1f2", "gn", ("v20190406", 6113), ("v20190507", 6405)),
]
# Runs whose Zarr copy is incomplete, read from ESGF's own netCDF files instead: same version, same months elsewhere.
# The Zarr copy of this one starts in 1950. This is the data node of the centre that ran the model.
DECADES = [(y, min(y + 9, 2014)) for y in range(1850, 2015, 10)]
NETCDF = {
    ("NorESM2-LM", "historical", "pr"): (
        "https://noresg.nird.sigma2.no/thredds/fileServer/esg_dataroot/cmor/CMIP6/CMIP/NCC/NorESM2-LM/historical/r1i1p1f1/Amon/pr/gn/v20190815/",
        [f"pr_Amon_NorESM2-LM_historical_r1i1p1f1_gn_{a}01-{b}12.nc" for a, b in DECADES],
    )
}
LICENCES = {"CC-BY-4.0": "https://creativecommons.org/licenses/by/4.0/", "CC0-1.0": "https://creativecommons.org/publicdomain/zero/1.0/"}
# DataCite writes SPDX identifiers in lower case; the vocabulary writes names.
SPDX = {"cc-by-4.0": "CC-BY-4.0", "cc0-1.0": "CC0-1.0", "CC BY 4.0": "CC-BY-4.0", "CC0 1.0": "CC0-1.0"}
VOCABULARY = "https://raw.githubusercontent.com/WCRP-CMIP/CMIP6_CVs/main/CMIP6_source_id.json"
CMIP6_ACKNOWLEDGEMENT = (
    "We acknowledge the World Climate Research Programme, which, through its Working Group on Coupled "
    "Modelling, coordinated and promoted CMIP6. We thank the climate modeling groups for producing and "
    "making available their model output, the Earth System Grid Federation (ESGF) for archiving the data "
    "and providing access, and the multiple funding agencies who support CMIP6 and ESGF."
)

# The common grid: cell centres, outer edges exactly on the poles and on 0/360.
NLON, NLAT = 288, 180
LON = (np.arange(NLON) + 0.5) * 360 / NLON
LAT = (np.arange(NLAT) + 0.5) * 180 / NLAT - 90
STEP = 0.001
# Steps of the precipitation arrays: mm/day per degC, mm/day and % per degC.
# 65 mm/day, the most that steps of 0.001 hold, is exceeded in a monsoon season.
CHANGE_STEP, WET_STEP, PERCENT_STEP = 0.0002, 0.002, 0.01
WITHIN, SHARE = 0.25, 0.8

# Figure Atlas.20 masks observed summer and winter rainfall trends below 0.25 mm/day
# in Australia and New Zealand. We chose to use its limit worldwide for each model,
# both for annual means and for every season, before drawing the map.
DRY = 0.25
DRY_SOURCE = {
    "text": "IPCC AR6 WGI, Figure Atlas.20 (page 1988) masks areas below 0.25 mm/day for observed summer and winter rainfall trends in Australia and New Zealand (1960–2019). Applying this limit globally to modelled precipitation for the whole year and all four seasons is our choice",
    "url": "https://doi.org/10.1017/9781009157896.021",
}

# The Atlas table gives the central year n of the first window [n-9, n+10]. A window of 20 years has no
# middle year: its centre lies between n and n+1, so a year is as finely as the definition fixes n.
# Chosen from that, and from the table's README, which puts other postprocessing at "1-year shifts",
# before the years were compared.
WINDOW = (-9, 10)
CROSSING_TOLERANCE = 1
LEVELS = (1.5, 2, 3, 4)
CHECK_LEVEL = 2
CROSSING_TABLE = "warming-levels/CMIP6_Atlas_WarmingLevels.csv"

NAME = "patterns"
CHECK_FILE = "scaling-check.json"
ATLAS = Path(__file__).resolve().parent.parent / "app" / "static" / "bundles" / "atlas-native.rl"


def store_of(variable: str, season: str) -> str:
    return "tas-patterns.zarr" if (variable, season) == ("tas", "annual") else f"{variable}-{season}-patterns.zarr"


def regions_of(variable: str, season: str) -> str:
    return "regions.json" if (variable, season) == ("tas", "annual") else f"regions-{variable}-{season}.json"


def fetch(url: str) -> bytes:
    for attempt in range(5):
        try:
            with urllib.request.urlopen(url, timeout=60) as response:
                return response.read()
        except OSError as err:
            if attempt == 4:
                raise
            print(f"retrying {url}: {err}")
            time.sleep(2**attempt)
    raise AssertionError


def fetch_json(url: str) -> dict:
    return json.loads(fetch(url))


def sources() -> list[dict]:
    """Both variables of both runs of every model, each with the licence its centre grants today, or exit."""
    vocabulary = fetch_json(VOCABULARY)["source_id"]
    out = []
    for model, institution, member, grid, *runs in MODELS:
        info = vocabulary[model]["license_info"]
        for (activity, experiment, years), (version, number) in zip((("CMIP", "historical", (1850, 2014)), ("ScenarioMIP", "ssp585", (2015, 2100))), runs):
            doi = f"10.22033/ESGF/CMIP6.{number}"
            record = fetch_json(f"https://api.datacite.org/dois/{doi}")["data"]["attributes"]
            title = record["titles"][0]["title"]
            if not title.endswith(f"{activity} {experiment}"):
                raise SystemExit(f"{doi} is {title!r}, not {model} {experiment}")
            rights = {SPDX.get(r.get("rightsIdentifier"), r.get("rights")) for r in record["rightsList"]}
            licence = SPDX.get(info["id"])
            if licence is None or rights != {licence}:
                raise SystemExit(f"{model} {experiment}: licence {rights} in the DOI record, {info['id']} in the vocabulary")
            names = [c["name"] for c in record["creators"]]
            authors = "; ".join(names[:3]) + ("; et al." if len(names) > 3 else "")
            # One DOI covers every variable of a run, so the licence is that of the tas and the pr files alike.
            for variable in UNITS:
                out.append(
                    {
                        "model": model,
                        "member": member,
                        "experiment": experiment,
                        "variable": variable,
                        "years": list(years),
                        "name": f"CMIP6 {model} {experiment} {member} Amon {variable} {grid}, {years[0]}-{years[1]}",
                        "url": NETCDF[key][0]
                        if (key := (model, experiment, variable)) in NETCDF
                        else f"{BUCKET}/{activity}/{institution}/{model}/{experiment}/{member}/Amon/{variable}/{grid}/{version}/",
                        "version": version,
                        "doi": doi,
                        "licence": licence,
                        "licence_url": LICENCES[licence],
                        "licence_note": f"From the CMIP6 controlled vocabulary ({VOCABULARY}), which records for {model}: "
                        f"\"{info['history']}\". The DOI record also states {info['id']}.",
                        "attribution": f"{authors} ({record['publicationYear']}). {title}. Version {version[1:]}. "
                        f"Earth System Grid Federation. https://doi.org/{doi}",
                    }
                )
    return out


def edges(ds: xr.Dataset) -> tuple[np.ndarray, np.ndarray]:
    """Cell edges in latitude, from the model's own bounds, and in longitude, from its evenly spaced centres."""
    bounds = ds[ds["lat"].attrs.get("bounds", "lat_bnds")].values.astype("float64")
    if not np.allclose(bounds[1:, 0], bounds[:-1, 1], atol=1e-3) or bounds[0, 0] > bounds[-1, 1]:
        raise SystemExit("lat bounds have gaps, or rows run north to south")
    lat = np.append(bounds[:, 0], bounds[-1, 1])
    if abs(lat[0]) < 89 or abs(lat[-1]) < 89:
        raise SystemExit("lat does not reach the poles")
    lat[0], lat[-1] = -90, 90
    # Not the stored bounds: in NorESM2-LM's historical files the first and last cells are cut off at 0 and 360.
    centres = ds["lon"].values.astype("float64")
    step = 360 / centres.size
    if not np.allclose(np.diff(centres), step, atol=1e-3):
        raise SystemExit("lon is not evenly spaced around the globe")
    return lat, centres[0] + step * (np.arange(centres.size + 1) - 0.5)


def open_netcdf(url: str, names: list[str]) -> xr.Dataset:
    """The files of one run joined along time, with every file's identifier."""
    parts = [xr.open_dataset(io.BytesIO(fetch(url + name)), engine="h5netcdf", decode_times=xr.coders.CFDatetimeCoder(use_cftime=True)) for name in names]
    joined = xr.concat(parts, "time", data_vars="minimal", coords="minimal", compat="override", join="exact")
    return joined.assign_attrs(tracking_id="\n".join(p.attrs["tracking_id"] for p in parts))


def read_run(source: dict) -> dict:
    """Every month of the source's years, in calendar order, with cell edges and the file's own attributes."""
    if (key := (source["model"], source["experiment"], source["variable"])) in NETCDF:
        ds = open_netcdf(*NETCDF[key])
    else:
        # trust_env lets the HTTP client honour HTTPS_PROXY where one is configured.
        ds = xr.open_zarr(source["url"], consolidated=True, chunks=None, storage_options={"client_kwargs": {"trust_env": True}})
    variable = source["variable"]
    first, last = source["years"]
    # Picked and ordered by date, not by a slice: the MPI-ESM1-2-LR ssp585 store has its files joined out of order.
    dates = ds["time"].dt.year.values * 12 + ds["time"].dt.month.values - 1
    order = np.argsort(dates, kind="stable")
    order = order[(dates[order] >= first * 12) & (dates[order] < (last + 1) * 12)]
    if not np.array_equal(dates[order], np.arange(first * 12, (last + 1) * 12)) or ds[variable].attrs.get("units") != UNITS[variable]:
        raise SystemExit(f"{source['name']}: not exactly one value per month, in {UNITS[variable]}")
    started = time.perf_counter()
    low, high = order.min(), order.max() + 1
    data = ds[variable].isel(time=slice(low, high)).transpose("time", "lat", "lon").load().values[order - low]
    print(f"{source['name']}: {data.nbytes / 1e6:.0f} MB in {time.perf_counter() - started:.1f} s", flush=True)
    if not np.isfinite(data).all():
        raise SystemExit(f"{source['name']}: missing values")
    lat, lon = edges(ds)
    return {
        "data": data,
        "days": ds["time"].dt.days_in_month.values[order].astype("float64"),
        "lat": lat,
        "lon": lon,
        "sha256": hashlib.sha256(data.astype("<f4").tobytes()).hexdigest(),
        "attrs": {k: ds.attrs.get(k) for k in ("license", "tracking_id", "further_info_url", "grid", "source_id", "variant_label")},
    }


def native_mean(field: np.ndarray, lat: np.ndarray, lon: np.ndarray) -> np.ndarray:
    """Global mean on a model's own grid."""
    # On the sphere the area between two parallels goes with the difference of their sines.
    sines, widths = np.sin(np.deg2rad(lat)), np.diff(lon)
    return np.diff(sines) @ field @ widths / (2 * widths.sum())


def crossing(series: np.ndarray, level: float) -> int | None:
    """Central year n of the first window [n-9, n+10] at least `level` above 1850-1900, from annual global means since 1850."""
    warming = series - series[: PREINDUSTRIAL[1] - PREINDUSTRIAL[0] + 1].mean()
    length = WINDOW[1] - WINDOW[0] + 1
    windows = np.convolve(warming, np.full(length, 1 / length), "valid")
    passed = np.flatnonzero(windows >= level)
    return int(PREINDUSTRIAL[0] + passed[0] - WINDOW[0]) if passed.size else None


def reduce_model(runs: dict[str, tuple[dict, dict]], cache: Path | None) -> dict:
    """Of one model's runs: seasonal means of every period, crossing years, and each file's checksum and attributes."""
    (historical, future) = runs["tas"]
    keep = cache / f"{historical['model']}-{historical['version']}-{future['version']}-means.npz" if cache else None
    if keep and keep.exists():
        saved = np.load(keep)
        return {k: json.loads(str(saved[k])) if saved[k].dtype.kind == "U" else saved[k] for k in saved.files}
    out: dict = {"files": {}}
    for variable, pair in runs.items():
        read = [read_run(source) for source in pair]
        for source, run in zip(pair, read):
            out["files"][source["name"]] = {"sha256": run["sha256"], **run["attrs"]}
            for axis in ("lat", "lon"):
                if not np.allclose(out.setdefault(axis, run[axis]), run[axis], atol=1e-6):
                    raise SystemExit(f"{source['name']} is on a different {axis} grid")
        data, days = np.concatenate([r["data"] for r in read]), np.concatenate([r["days"] for r in read])
        del read
        first_year = pair[0]["years"][0]
        years, months = first_year + np.arange(len(days)) // 12, np.arange(len(days)) % 12 + 1
        if variable == "tas":
            # By year, so that a run is never held twice in double precision.
            by_year = (days.reshape(-1, 12), data.reshape(-1, 12, *data.shape[1:]))
            series = np.array([native_mean(np.einsum("m,myx->yx", d, v.astype("float64")) / d.sum(), out["lat"], out["lon"]) for d, v in zip(*by_year)])
            out["series"] = series
            out["crossings"] = {str(level): crossing(series, level) for level in LEVELS}
            centre = out["crossings"][str(CHECK_LEVEL)]
            if centre is None:
                raise SystemExit(f"{historical['model']} does not reach {CHECK_LEVEL} degC")
            out["window"] = [centre + WINDOW[0], centre + WINDOW[1]]
        for period, (first, last) in {"preindustrial": PREINDUSTRIAL, "baseline": BASELINE, "window": out["window"], "future": FUTURE}.items():
            for season, wanted in SEASONS.items():
                picked = np.flatnonzero((years >= first) & (years <= last) & np.isin(months, wanted))
                mean = np.zeros(data.shape[1:])
                for k in picked:
                    mean += days[k] * data[k].astype("float64")
                # A kilogram of water on a square metre is a millimetre.
                out[f"{variable}-{period}-{season}"] = mean / days[picked].sum() * (86400 if variable == "pr" else 1)
        del data
    if keep:
        cache.mkdir(parents=True, exist_ok=True)
        np.savez(keep, **{k: v if isinstance(v, np.ndarray) else json.dumps(v) for k, v in out.items()})
    return out


def overlap(target: np.ndarray, source: np.ndarray, period: float | None = None) -> np.ndarray:
    """Share of each target interval covered by each source interval; `period` wraps the axis."""
    shifts = (0,) if period is None else (-period, 0, period)
    lengths = sum(
        np.clip(np.minimum(target[1:, None], source[None, 1:] + s) - np.maximum(target[:-1, None], source[None, :-1] + s), 0, None) for s in shifts
    )
    shares = lengths / np.diff(target)[:, None]
    if not np.allclose(shares.sum(axis=1), 1, atol=1e-9):
        # Bounds stored in single precision leave a sliver; anything more is a wrong grid.
        if not np.allclose(shares.sum(axis=1), 1, atol=1e-5):
            raise SystemExit("the source grid does not cover the target grid")
        shares /= shares.sum(axis=1)[:, None]
    return shares


def remapper(lat: np.ndarray, lon: np.ndarray):
    """First-order conservative remapping from a model's cells to the common grid."""
    rows = overlap(np.sin(np.deg2rad(np.linspace(-90, 90, NLAT + 1))), np.sin(np.deg2rad(lat)))
    columns = overlap(np.linspace(0, 360, NLON + 1), lon, 360)
    return lambda field: rows @ field @ columns.T


BAND_AREA = np.diff(np.sin(np.deg2rad(np.linspace(-90, 90, NLAT + 1)))) / 2


def global_mean(layer: np.ndarray) -> float:
    return float(BAND_AREA @ layer.mean(axis=1))


def relate(*args: str) -> str:
    env = {**os.environ, "RELATE_TELEMETRY": "0", "DO_NOT_TRACK": "1", "RELATE_MAX_OUTPUT_BYTES": "0", "RELATE_MAX_ROWS": "0"}
    if home := os.environ.get("SPATIAL_CONFIG_HOME"):
        env["XDG_CONFIG_HOME"] = home
    done = subprocess.run([os.environ.get("RELATE_BIN", "relate"), *args], env=env, capture_output=True, text=True)
    if done.returncode:
        raise SystemExit(f"relate {args[0]} {args[1]}: {done.stderr or done.stdout}")
    return done.stdout


def spatial_commit() -> str:
    """The commit of SPATIAL_REPO, once it is sure that the installed geo-analyze is the one built there."""
    if not (repo := os.environ.get("SPATIAL_REPO")):
        raise SystemExit("set SPATIAL_REPO to the spatially-relate checkout that geo-analyze was built from")
    home = Path(os.environ.get("SPATIAL_CONFIG_HOME") or os.environ.get("XDG_CONFIG_HOME") or Path.home() / ".config")
    built = Path(repo, "target", "release", "geo-analyze").read_bytes()
    if not any(p.is_file() and p.read_bytes() == built for p in (home / "relate" / "extensions").rglob("geo-analyze")):
        raise SystemExit(f"the geo-analyze installed under {home} is not the one built in {repo}")
    git = lambda *args: subprocess.run(["git", "-C", repo, *args], check=True, capture_output=True, text=True).stdout.strip()
    if git("status", "--porcelain", "--untracked-files=no"):
        raise SystemExit(f"{repo} has uncommitted changes")
    return git("rev-parse", "HEAD")


def atlas_zones() -> list[dict]:
    found = relate("query", "--database", str(ATLAS), "--read-only", "--mode", "jsonl", "MATCH (r:Region) RETURN r.key AS key, r.geom AS geom ORDER BY key")
    zones = [{"id": r["key"], "geometries": [r["geom"]]} for r in map(json.loads, found.splitlines()) if "key" in r]
    expected = json.loads(ATLAS.with_suffix(".json").read_text())["labels"]["Region"]
    if len(zones) != expected:
        raise SystemExit(f"{len(zones)} regions read, the atlas has {expected}")
    return zones


class Zonal:
    """Area-weighted mean of a layer in each region of the atlas, by spatially-relate's zonal statistics."""

    def __init__(self) -> None:
        self.zones = atlas_zones()
        self.keys = [z["id"] for z in self.zones]
        self.version = ""
        self.cells: list[dict] = []

    def __call__(self, name: str, layer: np.ndarray, units: str) -> np.ndarray:
        request = {
            "band": {
                "source": name, "layer": "pattern", "kind": "continuous", "frame": "WGS84", "datum": "unknown", "units": units,
                "affine": [360 / NLON, 0, float(LON[0]), 0, 180 / NLAT, float(LAT[0])], "pixel": "center", "width": NLON, "height": NLAT,
            },
            "data": layer.ravel().tolist(),
            "input": {"frame": "WGS84", "weights": "area", "zones": self.zones},
        }  # fmt: skip
        with tempfile.TemporaryDirectory() as work:
            path = Path(work, "request.json")
            path.write_text(json.dumps(request))
            summary = json.loads(relate("run", "geo-analyze", "--operation", "zones", "--request", f"@{path}", "--json", "-d", str(Path(work, "store"))))
        self.version = summary["toolVersion"]
        zones = summary["details"]["result"]["zones"]
        for key, zone in zip(self.keys, zones, strict=True):
            if zone["id"] != key or zone["coverage"] != 1 or not zone["valid"]:
                raise SystemExit(f"unexpected zone result {zone}")
        self.cells = [{"cells": z["valid"], "cell_area_km2": round(z["validAreaM2"] / 1e6)} for z in zones]
        return np.array([z["values"]["mean"] for z in zones])


def write_array(root: zarr.Group, name: str, data: np.ndarray, attributes: dict, step: float = STEP, stored: str = "int16") -> None:
    """Store [layers,] lat, lon values: one chunk per layer, real numbers as integer steps, missing ones as the lowest integer."""
    real = data.dtype.kind == "f"
    missing = int(np.iinfo(stored).min)
    gaps = {"scalar_map": {"encode": [["NaN", missing]], "decode": [[missing, "NaN"]]}} if np.isnan(data).any() else {}
    filters = [zarr.codecs.ScaleOffset(offset=0, scale=1 / step), zarr.codecs.CastValue(data_type=stored, rounding="nearest-even", **gaps)] if real else None
    if real:
        # The codec refuses what does not fit; this says which layer it was, and keeps the missing value free.
        limits = np.iinfo(stored)
        if np.nanmin(data) / step < limits.min + bool(gaps) or np.nanmax(data) / step > limits.max:
            raise SystemExit(f"{name}: {np.nanmin(data)} to {np.nanmax(data)} does not fit {stored} steps of {step}")
    dimensions = ("model", "lat", "lon")[-data.ndim :]
    chunks = (1,) * (data.ndim - 2) + (NLAT, NLON)
    root.create_array(name, data=data, chunks=chunks, filters=filters, compressors=zarr.codecs.GzipCodec(level=9), dimension_names=dimensions, attributes=attributes)


def strip_gzip_times(store: Path) -> None:
    """Write every gzip chunk again with a zero time field: the codec puts the time of day in it."""
    for path in store.rglob("*"):
        if path.is_file() and path.name != "zarr.json":
            path.write_bytes(gzip.compress(gzip.decompress(path.read_bytes()), 9, mtime=0))


def statistics(layer: np.ndarray) -> dict:
    return {"area_weighted_mean": round(global_mean(layer), 6), "min": round(float(layer.min()), 4), "max": round(float(layer.max()), 4)}


def stepped(layer: np.ndarray, step: float) -> np.ndarray:
    """Whole steps. The stored steps are the data, so that everything derived can be recomputed from the pack."""
    return np.rint(layer / step).astype("int64")


def crossing_table(reduced: dict[str, dict]) -> tuple[dict, dict]:
    """The crossing years against the Atlas's own, and the source entry of its table. Exits if one is too far off."""
    atlas = json.loads(ATLAS.with_suffix(".json").read_text())["build"]["sources"][0]
    url = f"https://raw.githubusercontent.com/IPCC-WG1/Atlas/{atlas['revision']}/{CROSSING_TABLE}"
    raw = fetch(url)
    table = {row["model_run"]: row for row in csv.DictReader(io.StringIO(raw.decode()))}
    rows = []
    for model, _, member, *_ in MODELS:
        ours = reduced[model]["crossings"]
        row = {"model": model, "member": member, "ours": ours}
        listed = table.get(f"{model}_{member}")
        theirs = {str(level): listed[f"{level}_ssp585"] for level in LEVELS} if listed else None
        if theirs is None:
            row["not_compared"] = "no row for this member in the table"
        elif "9999" in theirs.values():
            row["not_compared"] = "the table reads 9999: no data for SSP5-8.5"
        else:
            row["atlas"] = {level: None if year == "NA" else int(year) for level, year in theirs.items()}
            for level, year in row["atlas"].items():
                # NA is "not before 2100"; a window that ends by 2100 is all that can be found here.
                if (year is None) != (ours[level] is None) or (year is not None and abs(year - ours[level]) > CROSSING_TOLERANCE):
                    raise SystemExit(f"{model} crosses {level} degC in {ours[level]}, in the Atlas table in {year}")
        rows.append(row)
    check = {
        "scenario": "ssp585",
        "above": list(PREINDUSTRIAL),
        "window": f"The first 20-year window [n{WINDOW[0]}, n+{WINDOW[1]}] whose mean is at least the level above; the year is n.",
        "tolerance_years": CROSSING_TOLERANCE,
        "tolerance_reason": "A window of 20 years has no middle year: its centre lies between n and n+1.",
        "models": rows,
    }
    source = {
        "name": f"IPCC-WG1/Atlas repository: {CROSSING_TABLE}",
        "url": url,
        "version": atlas["revision"],
        "sha256": hashlib.sha256(raw).hexdigest(),
        "licence": atlas["licence"],
        "licence_url": LICENCES[atlas["licence"]],
        "attribution": atlas["attribution"],
        "retrieved": date.today().isoformat(),
    }
    return check, source


def rms(values: np.ndarray) -> float:
    return float(np.sqrt(np.nanmean(np.square(values))))


def scaling_error(keys: list[str], estimated: np.ndarray, simulated: np.ndarray) -> dict:
    """Of [model, region] changes at 2 degC: how far pattern x warming is from what the models simulate."""
    error, mean_error = estimated - simulated, (estimated - simulated).mean(axis=0)
    worst = int(np.nanargmax(np.abs(mean_error)))
    return {
        "regions": int(np.isfinite(mean_error).sum()),
        "one_model": {"error": round(rms(error), 4), "change": round(rms(simulated), 4)},
        "mean_of_models": {"error": round(rms(mean_error), 4), "change": round(rms(simulated.mean(axis=0)), 4)},
        "largest": {"region": keys[worst], "error": round(float(mean_error[worst]), 4)},
    }


def listed(names: list[str], values: np.ndarray, digits: int = 6) -> dict:
    return {name: None if np.isnan(v) else round(float(v), digits) for name, v in zip(names, values)}


def write_field(out: Path, field: dict, zonal: Zonal, names: list[str], arrays: dict[str, tuple], means: np.ndarray, extra: dict[str, np.ndarray]) -> None:
    """One Zarr group and one table of regional means, both read back."""
    variable, season = field["variable"], field["season"]
    annual = (variable, season) == ("tas", "annual")
    what = {"tas": "Warming patterns", "pr": "Precipitation change"}[variable] + " per degree of global warming, ten CMIP6 models"
    root = zarr.create_group(out / field["store"], zarr_format=3, attributes={"title": what if annual else f"{what}, {SEASON_NAMES[season]}"})
    for name, (data, long_name, units, *encoding) in arrays.items():
        write_array(root, name, data, {"long_name": long_name, "units": units, **({"models": names} if data.ndim == 3 else {})}, *encoding)
    gz = zarr.codecs.GzipCodec(level=9)
    for name, values, unit in (("lat", LAT, "degrees_north"), ("lon", LON, "degrees_east")):
        root.create_array(name, data=values, chunks=values.shape, compressors=gz, dimension_names=(name,), attributes={"units": unit})
    strip_gzip_times(out / field["store"])
    # Read back what a client will see.
    written = zarr.open_group(out / field["store"], mode="r")
    for name, (data, _, _, *encoding) in arrays.items():
        step = encoding[0] if encoding else STEP
        if not np.allclose(written[name][:], data, rtol=1e-6, atol=step * 0.51, equal_nan=data.dtype.kind == "f"):
            raise SystemExit(f"{field['store']}/{name}: read-back differs from what was written")
    regions = [
        {"key": key, "means": listed(names, means[:, k]), **{label: listed(names, values[:, k]) for label, values in extra.items()}, **zonal.cells[k]}
        for k, key in enumerate(zonal.keys)
    ]
    (out / field["regions"]).write_text(json.dumps({"layers": names, "units": field["units"], "regions": regions}, indent="\t") + "\n", encoding="utf-8")


def readme(models: list[dict], fields: list[dict], crossings: dict) -> str:
    """The pack's README: what the two checks found, in words and tables."""
    year = lambda value: "not by 2100" if value is None else str(value)
    compared = [row for row in crossings["models"] if "atlas" in row]
    pairs = [(row["model"], level, row["ours"][level], theirs) for row in compared for level, theirs in row["atlas"].items()]
    differing = [f"{model} at {level} °C: {ours} here, {theirs} there" for model, level, ours, theirs in pairs if ours != theirs]
    lines = [
        "# The `patterns` pack",
        "",
        "Written by `pipeline/build_pattern_pack.py` with the pack; do not edit it by hand.",
        "`manifest.json` has the sources, licences and checksums, and",
        "`docs/features/warming-map.md` in the repository explains the calculation.",
        "",
        "## Crossing years under SSP5-8.5",
        "",
        f"The central year n of the first 20-year window [n{WINDOW[0]}, n+{WINDOW[1]}] at least this far above",
        "1850-1900, computed here / in the table of the IPCC AR6 WGI Atlas",
        f"(`{CROSSING_TABLE}` of IPCC-WG1/Atlas, CC BY 4.0).",
        "",
        "| Model | Member | " + " | ".join(f"{level} °C" for level in LEVELS) + " |",
        "| --- " * (2 + len(LEVELS)) + "|",
    ]
    for row in crossings["models"]:
        cells = [year(row["ours"][str(level)]) + (f" / {year(row['atlas'][str(level)])}" if "atlas" in row else " / –") for level in LEVELS]
        lines.append(f"| {row['model']} | {row['member']} | " + " | ".join(cells) + " |")
    lines += [
        "",
        f"The tolerance is {CROSSING_TOLERANCE} year, fixed before the comparison was run: a window of 20 years has no",
        f"middle year, its centre lies between n and n+1. Of {len(pairs)} entries compared, {len(pairs) - len(differing)} are equal" + (". The rest:" if differing else "."),
        "",
        *[f"- {text}" for text in differing],
        *([""] if differing else []),
        "Not compared:",
        "",
        *[f"- {row['model']}: {row['not_compared']}" for row in crossings["models"] if "not_compared" in row],
        "",
        "## Pattern scaling against the models at 2 °C",
        "",
        "Root mean squares over the reference regions, as the manifest's `scaling_check` defines them.",
        "",
        "| Field | Regions | Error, mean of models | Change, mean of models | Error, one model | Change, one model |",
        "| --- | --- | --- | --- | --- | --- |",
    ]
    for field in fields:
        error, unit = field["scaling_error"], " °C" if field["variable"] == "tas" else "%"
        digits = 2 if field["variable"] == "tas" else 1
        cells = [f"{error[of][what]:.{digits}f}{unit}" for of in ("mean_of_models", "one_model") for what in ("error", "change")]
        lines.append(f"| {field['variable']}, {SEASON_NAMES[field['season']]} | {error['regions']} | " + " | ".join(cells) + " |")
    lines += ["", "Each model's window at 2 °C, and its own global warming in it:", ""]
    lines += [f"- {m['id']}: {m['at_2_degrees']['window'][0]}-{m['at_2_degrees']['window'][1]}, {m['at_2_degrees']['global_warming_degC']:.2f} °C" for m in models]
    return "\n".join(lines) + "\n"


def build(out: Path, cache: Path | None) -> dict:
    check_replaceable(out, NAME)
    commit = spatial_commit()
    runs = sources()
    today = date.today().isoformat()
    names = [model for model, *_ in MODELS]
    reduced = {}
    for model in names:
        reduced[model] = reduce_model({v: tuple(s for s in runs if s["model"] == model and s["variable"] == v) for v in UNITS}, cache)
    for source in runs:
        read = reduced[source["model"]]["files"][source["name"]]
        if (read["source_id"], read["variant_label"]) != (source["model"], source["member"]):
            raise SystemExit(f"{source['url']} holds {read['source_id']} {read['variant_label']}")
        source |= {
            "sha256": read["sha256"],
            "tracking_id": [t for t in (read["tracking_id"] or "").split("\n") if t],
            "further_info_url": read["further_info_url"],
            "licence_in_file": read["license"],
            "retrieved": today,
        }
        if "NonCommercial" in (source["licence_in_file"] or ""):
            raise SystemExit(f"{source['name']}: the file says non-commercial")
    crossings, table_source = crossing_table(reduced)

    remap, warming, at_level, models = {}, {}, {}, []
    for model in names:
        r = reduced[model]
        remap[model] = remapper(r["lat"], r["lon"])
        change = lambda later, earlier, season: float(native_mean(r[f"tas-{later}-{season}"] - r[f"tas-{earlier}-{season}"], r["lat"], r["lon"]))
        warming[model] = change("future", "baseline", "annual")
        at_level[model] = change("window", "preindustrial", "annual")
        attrs = next(iter(r["files"].values()))
        models.append(
            {
                "id": model,
                "member": attrs["variant_label"],
                "native_grid": attrs["grid"],
                "warming_between_periods_degC": round(warming[model], 4),
                "seasonal_warming_between_periods_degC": {s: round(change("future", "baseline", s), 4) for s in SEASONS if s != "annual"},
                "at_2_degrees": {"window": [int(y) for y in r["window"]], "global_warming_degC": round(at_level[model], 4)},
            }
        )
    at = np.array([m["at_2_degrees"]["global_warming_degC"] for m in models])

    def layers(variable: str, later: str, earlier: str, season: str, per: dict | None = None) -> np.ndarray:
        """Change of every model on the common grid, divided by its own global warming if given."""
        fields = []
        for model in names:
            r = reduced[model]
            diff = r[f"{variable}-{later}-{season}"] - r[f"{variable}-{earlier}-{season}"]
            fields.append(remap[model](diff / per[model] if per else diff))
        return np.stack(fields)

    clear_pack(out, NAME)
    zonal = Zonal()
    by_region = lambda stack, units: np.stack([zonal(name, layer, units) for name, layer in zip(names, stack)])
    fields, check = [], []
    for variable in UNITS:
        for season in SEASONS:
            field = {"variable": variable, "season": season, "store": store_of(variable, season), "regions": regions_of(variable, season)}
            simulated = by_region(layers(variable, "window", "preindustrial", season), "1")
            if variable == "tas":
                units = field["units"] = "degC degC-1"
                steps = stepped(layers("tas", "future", "baseline", season, warming), STEP)
                stack = (steps * STEP).astype("float32")
                exact = stack.astype("float64")
                for model, entry, layer in zip(names, models, exact):
                    wanted = 1 if season == "annual" else entry["seasonal_warming_between_periods_degC"][season] / entry["warming_between_periods_degC"]
                    if abs(global_mean(layer) - wanted) > 1e-4:
                        raise SystemExit(f"{model} {season}: pattern averages to {global_mean(layer)}, not {wanted}")
                    if season == "annual":
                        entry["statistics"] = statistics(layer)
                # In whole steps, where a model exactly at the limit is not left to rounding.
                total = steps.sum(axis=0)
                agree = (np.abs(len(names) * steps - total) <= WITHIN * np.abs(total)).sum(axis=0).astype("uint8")
                means, extra = by_region(stack, units), {}
                dry = np.zeros((NLAT, NLON), bool)
                rule = {
                    "within": WITHIN,
                    "share": SHARE,
                    "rule": f"Models agree in a cell if at least {SHARE:.0%} of them have a pattern within {WITHIN:.0%} of the multi-model mean there. Hatched elsewhere.",
                }
                arrays = {"pattern": (stack, "Near-surface air temperature change per degree of global-mean warming", units)}
                labels = ("Mean of the models' patterns", "Standard deviation of the models' patterns", f"Number of models within {WITHIN:.0%} of the mean", STEP)
            else:
                units = field["units"] = "% degC-1"
                steps = stepped(layers("pr", "future", "baseline", season, warming), CHANGE_STEP)
                wet = stepped(np.stack([remap[m](reduced[m][f"pr-baseline-{season}"]) for m in names]), WET_STEP)
                dry = (wet < round(DRY / WET_STEP)).any(axis=0)
                exact = np.where(dry, np.nan, 100 * (steps * CHANGE_STEP) / np.where(dry, 1, wet * WET_STEP))
                agree = np.where(dry, 0, np.maximum((steps > 0).sum(axis=0), (steps < 0).sum(axis=0))).astype("uint8")
                change, base = by_region(steps * CHANGE_STEP, "mm/day/degC"), by_region(wet * WET_STEP, "mm/day")
                # The same rule for a region as for a cell.
                arid = (base < DRY).any(axis=0)
                means, extra = np.where(arid, np.nan, 100 * change / base), {"baseline_mm_per_day": base}
                simulated = np.where(arid, np.nan, 100 * simulated / base)
                rule = {
                    "sign": True,
                    "share": SHARE,
                    "rule": f"Models agree in a cell if at least {SHARE:.0%} of them have a change of the same sign there, the simple approach of IPCC AR6 (WGI, Cross-Chapter Box Atlas.1). Hatched elsewhere.",
                }
                arrays = {
                    "change": ((steps * CHANGE_STEP).astype("float32"), "Precipitation change per degree of global-mean warming", "mm day-1 degC-1", CHANGE_STEP),
                    "baseline": ((wet * WET_STEP).astype("float32"), f"Precipitation, {BASELINE[0]}-{BASELINE[1]}", "mm day-1", WET_STEP, "uint16"),
                }
                labels = ("Mean of the models' percentages", "Standard deviation of the models' percentages", "Number of models that agree on the sign of the change", PERCENT_STEP)
            mean, sd = exact.mean(axis=0), exact.std(axis=0)
            arrays["mean"] = (mean.astype("float32"), labels[0], units, labels[3])
            arrays["sd"] = (sd.astype("float32"), labels[1], units, labels[3])
            arrays["agree"] = (agree, labels[2], "1")
            # Shares of the globe, and of the part of it that has a percentage.
            share = lambda mask: float(BAND_AREA @ mask.mean(axis=1))
            field["agreement"] = rule | {"disagreeing_area_share": round(share((agree < SHARE * len(names)) & ~dry) / share(~dry), 4)}
            if variable == "pr":
                field["dry_area_share"] = round(share(dry), 4)
                field["statistics"] = {"mean_min": round(float(np.nanmin(mean)), 2), "mean_max": round(float(np.nanmax(mean)), 2), "sd_max": round(float(np.nanmax(sd)), 2)}
            else:
                field["statistics"] = {"mean": statistics(mean), "sd": statistics(sd)}
            write_field(out, field, zonal, names, arrays, means, extra)
            # From the rounded numbers in the files, so that the summary can be recomputed from them.
            means, simulated = np.round(means, 6), np.round(simulated, 4)
            field["scaling_error"] = {"units": "degC" if variable == "tas" else "%"} | scaling_error(zonal.keys, means * at[:, None], simulated)
            fields.append(field)
            check.append({"variable": variable, "season": season, "simulated": {n: [None if np.isnan(v) else float(v) for v in row] for n, row in zip(names, simulated)}})
            print(f"{variable} {season} done", flush=True)
    (out / CHECK_FILE).write_text(
        json.dumps(
            {
                "description": "Change since 1850-1900 in each model's own 20-year window at 2 degC, as it simulates it, averaged over each region; degC, or % of the 1995-2014 mean. "
                "Set against a region's pattern times the model's global warming in that window (the manifest's at_2_degrees).",
                "regions": zonal.keys,
                "fields": check,
            }
        )
        + "\n",
        encoding="utf-8",
    )

    (out / "README.md").write_text(readme(models, fields, crossings), encoding="utf-8")

    files = [
        {"file": p.relative_to(out).as_posix(), "bytes": p.stat().st_size, "sha256": hashlib.sha256(p.read_bytes()).hexdigest()}
        for p in pack_files(out)
    ]
    atlas = json.loads(ATLAS.with_suffix(".json").read_text())
    atlas_source = atlas["build"]["sources"][0]
    manifest = {
        "format": 3,
        "kind": "array",
        "name": NAME,
        "title": f"Temperature and precipitation change per degree of global warming, {len(names)} CMIP6 models",
        "description": (
            f"Change in near-surface air temperature and in precipitation per degree of global-mean warming, for the year and the four seasons, from {len(names)} "
            f"CMIP6 models, one member each: the mean of {FUTURE[0]}-{FUTURE[1]} under SSP5-8.5 minus the mean of {BASELINE[0]}-{BASELINE[1]} (historical), divided by "
            "the area-weighted global mean of the annual temperature difference, remapped conservatively to one 1.25 x 1 degree grid. Precipitation is in percent of "
            f"each model's own {BASELINE[0]}-{BASELINE[1]} mean for the season. With their mean, standard deviation and agreement, and means over the IPCC AR6 reference "
            "regions. Ten models are a sample of opportunity, not a probability distribution, and one member each still carries some of that run's internal variability."
        ),
        "placeholder": False,
        "synthetic": False,
        "built": today,
        "built_with": {
            "script": "pipeline/build_pattern_pack.py",
            "xarray": xr.__version__,
            "zarr": zarr.__version__,
            "numpy": np.__version__,
            "relate": atlas["engine"],
            "geo-analyze": zonal.version,
            "spatially-relate": commit,
        },
        "licence": "CC-BY-4.0",
        "licence_url": LICENCES["CC-BY-4.0"],
        "licence_note": "Adapted from the sources below; GISS-E2-1-G is CC0 1.0, the other nine models CC BY 4.0.",
        "attribution": CMIP6_ACKNOWLEDGEMENT + " Each source below carries its own citation.",
        "terms": "https://pcmdi.llnl.gov/CMIP6/TermsOfUse",
        "period": {"baseline": list(BASELINE), "future": list(FUTURE), "scenario": "ssp585"},
        "models": models,
        "dry": {
            "threshold_mm_per_day": DRY,
            "rule": f"No percentage, in any layer, where the {BASELINE[0]}-{BASELINE[1]} precipitation of any of the {len(names)} models is under {DRY} mm/day in that season. The same for a region's mean.",
            "source": DRY_SOURCE,
        },
        "fields": fields,
        "scaling_check": {
            "file": CHECK_FILE,
            "level_degC": CHECK_LEVEL,
            "method": "For each model, the change from 1850-1900 to its own first 20-year window at 2 degC, averaged over each reference region, against the region's pattern "
            "times the model's global warming in that window. Root mean squares over the regions, each counting once: for one_model over every model and region, for "
            "mean_of_models after averaging the models. 'change' is the root mean square of the simulated change itself. The error includes the natural variability of one "
            "run per model, and the pattern comes from the same runs, later in the century.",
            "crossing_years": crossings,
        },
        "input_checksums": "SHA-256 of a CMIP6 source is over the values read: every month of its years in calendar order, then south to north and eastward as in the file, as little-endian float32.",
        "sources": runs
        + [
            {
                "name": "IPCC AR6 WGI reference regions v4, outlines from app/static/bundles/atlas-native.rl",
                "url": atlas_source["url"],
                "version": atlas_source["revision"],
                "bundle_sha256": atlas["sha256"],
                "licence": atlas_source["licence"],
                "licence_url": LICENCES[atlas_source["licence"]],
                "attribution": atlas_source["attribution"],
                "retrieved": atlas_source["retrieved"],
            },
            table_source,
        ],
        "zarr_format": 3,
        "encoding": f"Real numbers are integer steps (codecs scale_offset and cast_value), each within half a step of its value: {STEP}, but {CHANGE_STEP} mm/day per degC for a "
        f"change in precipitation, {WET_STEP} mm/day for its baseline and {PERCENT_STEP} for percentages, where the lowest integer stands for NaN, no percentage. gzip level 9, one chunk per layer.",
        "grid": {
            "type": "regular_lonlat",
            "registration": "cell_centre",
            "nlon": NLON,
            "nlat": NLAT,
            "lon_first_centre": float(LON[0]),
            "lon_step": 360 / NLON,
            "lat_first_centre": float(LAT[0]),
            "lat_step": 180 / NLAT,
            "remapping": "first-order conservative, on the sphere",
        },
        "regions": {
            "method": "spatially-relate geo-analyze zones, weights: area. Cells whose centre is strictly inside the outline, weighted by cell area on the WGS 84 ellipsoid, between the cell's two parallels and two meridians. "
            "For precipitation, the mean change over the region as a percentage of the region's mean precipitation, dry cells included.",
        },
        "files": files,
        "bytes": sum(f["bytes"] for f in files),
        # Same rule as the graph packs: a hash over the files' hashes.
        "sha256": hashlib.sha256("\n".join(f"{f['file']}:{f['sha256']}" for f in files).encode()).hexdigest(),
    }
    (out / "manifest.json").write_text(json.dumps(manifest, indent="\t", ensure_ascii=False) + "\n", encoding="utf-8")
    return manifest


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("out", type=Path, help="pack directory, for example app/static/packs/patterns; new, empty, or an earlier build of this pack, which is replaced")
    parser.add_argument("--cache", type=Path, help="keep the period means here and reuse them instead of downloading again")
    args = parser.parse_args()
    manifest = build(args.out, args.cache)
    print(f"wrote {manifest['bytes']} bytes in {len(manifest['files'])} files; sha256 {manifest['sha256']}")
    for model in manifest["models"]:
        print(model["id"], model["warming_between_periods_degC"], model["at_2_degrees"], model["statistics"])
    for field in manifest["fields"]:
        print(field["variable"], field["season"], field["statistics"], field["agreement"]["disagreeing_area_share"], field.get("dry_area_share", ""), field["scaling_error"])


if __name__ == "__main__":
    main()
