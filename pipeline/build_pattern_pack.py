#!/usr/bin/env python3
"""Build the `patterns` array pack: warming per degree of global warming, from ten CMIP6 models.

    RELATE_BIN=/path/to/relate SPATIAL_CONFIG_HOME=/path/to/config SPATIAL_REPO=/path/to/spatially-relate \\
        python pipeline/build_pattern_pack.py app/static/packs/patterns [--cache DIR]

Needs (versions used for the shipped pack are recorded in its manifest):

    uv venv .venv && uv pip install --python .venv/bin/python \\
        xarray zarr numpy fsspec aiohttp cftime cast-value-rs

and, for the regional means, the Relate CLI 1.7.0 with spatially-relate's
`geo-analyze` extension, built from the checkout SPATIAL_REPO and installed in a
private config directory as the header of pipeline/build_atlas.sh describes:

    cargo build --release --locked -p geo-analyze

To reproduce the shipped pack, check out the commit its manifest gives under
`built_with`. The extension's version number is not enough: commits with the
same number have measured cell areas differently.

What it does, for one member of each model:

    diff    = mean(tas, ssp585, 2081-2100) - mean(tas, historical, 1995-2014)
    pattern = diff / area_weighted_global_mean(diff)          [degC per degC]

Monthly means are weighted by month length. The pattern is then put on one
common 1.25 x 1 degree grid by first-order conservative remapping: each target
cell is the area-weighted mean of the source cells it overlaps, so the global
mean stays 1. Models on a coarser grid keep their own blocks; nothing is
smoothed or sharpened.

From the ten layers, as stored, it derives three more:

    mean    their plain average (every model counts once)
    sd      their standard deviation (divided by 10, not 9: the spread of these ten)
    agree   how many of them lie within 25% of the mean

and the area-weighted mean of every layer in each of the 58 IPCC AR6 reference
regions, with spatially-relate's zonal statistics over the outlines in
app/static/bundles/atlas-native.rl. A cell counts if its centre is strictly
inside the outline, and weighs its area.

Licences are checked, not assumed: the CMIP6 controlled vocabulary and the DOI
record of every dataset must both say CC BY 4.0 or CC0 1.0, or the build stops.
Two well-known models (IPSL-CM6A-LR, CNRM-ESM2-1) are left out because the files
themselves still carry a non-commercial text, although their centres have since
relaxed it.

Values are stored as int16 steps of 0.001 (Zarr's `scale_offset` and
`cast_value` codecs), one gzip chunk per layer. gzip, because browsers decode
it natively; its header's time field is zeroed, so equal data gives equal files.
"""

from __future__ import annotations

import argparse
import gzip
import hashlib
import json
import os
import subprocess
import tempfile
import time
import urllib.request
from datetime import date
from pathlib import Path

import numpy as np
import xarray as xr
import zarr
from pack_dir import check_replaceable, clear_pack

BUCKET = "https://storage.googleapis.com/cmip6/CMIP6"
BASELINE, FUTURE = (1995, 2014), (2081, 2100)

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
WITHIN, SHARE = 0.25, 0.8

NAME = "patterns"
ZARR_DIR = "tas-patterns.zarr"
REGIONS = "regions.json"
ATLAS = Path(__file__).resolve().parent.parent / "app" / "static" / "bundles" / "atlas-native.rl"


def fetch_json(url: str) -> dict:
    for attempt in range(5):
        try:
            with urllib.request.urlopen(url, timeout=60) as response:
                return json.load(response)
        except OSError as err:
            if attempt == 4:
                raise
            print(f"retrying {url}: {err}")
            time.sleep(2**attempt)
    raise AssertionError


def sources() -> list[dict]:
    """Both runs of every model, each with the licence its centre grants today, or exit."""
    vocabulary = fetch_json(VOCABULARY)["source_id"]
    out = []
    for model, institution, member, grid, *runs in MODELS:
        info = vocabulary[model]["license_info"]
        for (activity, experiment, years), (version, number) in zip((("CMIP", "historical", BASELINE), ("ScenarioMIP", "ssp585", FUTURE)), runs):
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
            out.append(
                {
                    "model": model,
                    "experiment": experiment,
                    "years": years,
                    "name": f"CMIP6 {model} {experiment} {member} Amon tas {grid}, {years[0]}-{years[1]}",
                    "url": f"{BUCKET}/{activity}/{institution}/{model}/{experiment}/{member}/Amon/tas/{grid}/{version}/",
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


def period_mean(source: dict, cache: Path | None) -> dict:
    """Month-length-weighted mean of tas over the period, with cell edges and the file's own attributes."""
    keep = cache / f"{source['model']}-{source['experiment']}-{source['version']}.npz" if cache else None
    if keep and keep.exists():
        saved = np.load(keep)
        return {"mean": saved["mean"], "lat": saved["lat"], "lon": saved["lon"], "attrs": json.loads(str(saved["attrs"]))}
    # trust_env lets the HTTP client honour HTTPS_PROXY where one is configured.
    ds = xr.open_zarr(source["url"], consolidated=True, chunks=None, storage_options={"client_kwargs": {"trust_env": True}})
    first, last = source["years"]
    # Picked by year, not by a slice: the MPI-ESM1-2-LR ssp585 store has its files joined out of order.
    years, months = ds["time"].dt.year.values, ds["time"].dt.month.values
    picked = np.flatnonzero((years >= first) & (years <= last))
    wanted = {(y, m) for y in range(first, last + 1) for m in range(1, 13)}
    if len(picked) != len(wanted) or set(zip(years[picked].tolist(), months[picked].tolist())) != wanted or ds["tas"].attrs.get("units") != "K":
        raise SystemExit(f"{source['name']}: not exactly one value per month, in K")
    tas = ds["tas"].isel(time=picked)
    started = time.perf_counter()
    tas = tas.transpose("time", "lat", "lon").load()
    print(f"{source['name']}: {tas.nbytes / 1e6:.0f} MB in {time.perf_counter() - started:.1f} s", flush=True)
    mean = tas.astype("float64").weighted(tas["time"].dt.days_in_month).mean("time").values
    attrs = {k: ds.attrs.get(k) for k in ("license", "tracking_id", "further_info_url", "grid", "source_id", "variant_label")}
    lat, lon = edges(ds)
    out = {"mean": mean, "lat": lat, "lon": lon, "attrs": attrs}
    if keep:
        cache.mkdir(parents=True, exist_ok=True)
        np.savez(keep, mean=mean, lat=lat, lon=lon, attrs=json.dumps(attrs))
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


def pattern(baseline: dict, future: dict) -> tuple[np.ndarray, float]:
    """The pattern on the common grid, and the model's own global warming between the periods."""
    for axis in ("lat", "lon"):
        if not np.allclose(baseline[axis], future[axis], atol=1e-6):
            raise SystemExit(f"the two experiments are on different {axis} grids")
    diff = future["mean"] - baseline["mean"]
    # On the sphere the area between two parallels goes with the difference of their sines.
    sines = np.sin(np.deg2rad(baseline["lat"]))
    widths = np.diff(baseline["lon"])
    warming = float(np.diff(sines) @ diff @ widths / (2 * widths.sum()))
    rows = overlap(np.sin(np.deg2rad(np.linspace(-90, 90, NLAT + 1))), sines)
    columns = overlap(np.linspace(0, 360, NLON + 1), baseline["lon"], 360)
    return rows @ (diff / warming) @ columns.T, warming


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


def regional_means(layers: dict[str, np.ndarray]) -> tuple[list[dict], str]:
    """Area-weighted mean of each layer in each region of the atlas, by spatially-relate's zonal statistics."""
    found = relate("query", "--database", str(ATLAS), "--read-only", "--mode", "jsonl", "MATCH (r:Region) RETURN r.key AS key, r.geom AS geom ORDER BY key")
    zones = [{"id": r["key"], "geometries": [r["geom"]]} for r in map(json.loads, found.splitlines()) if "key" in r]
    expected = json.loads(ATLAS.with_suffix(".json").read_text())["labels"]["Region"]
    if len(zones) != expected:
        raise SystemExit(f"{len(zones)} regions read, the atlas has {expected}")
    regions = [{"key": z["id"], "means": {}} for z in zones]
    version = ""
    with tempfile.TemporaryDirectory() as work:
        for name, layer in layers.items():
            request = {
                "band": {
                    "source": name, "layer": "tas-pattern", "kind": "continuous", "frame": "WGS84", "datum": "unknown", "units": "degC/degC",
                    "affine": [360 / NLON, 0, float(LON[0]), 0, 180 / NLAT, float(LAT[0])], "pixel": "center", "width": NLON, "height": NLAT,
                },
                "data": layer.ravel().tolist(),
                "input": {"frame": "WGS84", "weights": "area", "zones": zones},
            }  # fmt: skip
            path = Path(work, "request.json")
            path.write_text(json.dumps(request))
            summary = json.loads(relate("run", "geo-analyze", "--operation", "zones", "--request", f"@{path}", "--json", "-d", str(Path(work, "store"))))
            version = summary["toolVersion"]
            for region, zone in zip(regions, summary["details"]["result"]["zones"], strict=True):
                if zone["id"] != region["key"] or zone["coverage"] != 1 or not zone["valid"]:
                    raise SystemExit(f"unexpected zone result {zone}")
                region["cells"] = zone["valid"]
                region["cell_area_km2"] = round(zone["validAreaM2"] / 1e6)
                region["means"][name] = round(zone["values"]["mean"], 6)
    return regions, version


def write_array(root: zarr.Group, name: str, data: np.ndarray, attributes: dict) -> dict:
    """Store [layers,] lat, lon values: one chunk per layer, real numbers as int16 steps."""
    real = data.dtype.kind == "f"
    filters = [zarr.codecs.ScaleOffset(offset=0, scale=1 / STEP), zarr.codecs.CastValue(data_type="int16", rounding="nearest-even")] if real else None
    dimensions = ("model", "lat", "lon")[-data.ndim :]
    chunks = (1,) * (data.ndim - 2) + (NLAT, NLON)
    root.create_array(name, data=data, chunks=chunks, filters=filters, compressors=zarr.codecs.GzipCodec(level=9), dimension_names=dimensions, attributes=attributes)
    return {"array": name, "dtype": str(data.dtype), "shape": list(data.shape), "chunks": list(chunks), "dimensions": list(dimensions), "units": attributes["units"]}


def strip_gzip_times(store: Path) -> None:
    """Write every gzip chunk again with a zero time field: the codec puts the time of day in it."""
    for path in store.rglob("*"):
        if path.is_file() and path.name != "zarr.json":
            path.write_bytes(gzip.compress(gzip.decompress(path.read_bytes()), 9, mtime=0))


def statistics(layer: np.ndarray) -> dict:
    return {"area_weighted_mean": round(global_mean(layer), 6), "min": round(float(layer.min()), 4), "max": round(float(layer.max()), 4)}


def build(out: Path, cache: Path | None) -> dict:
    check_replaceable(out, NAME)
    commit = spatial_commit()
    runs = sources()
    today = date.today().isoformat()
    names, layers, models = [], [], []
    for baseline_source, future_source in zip(runs[::2], runs[1::2]):
        baseline, future = period_mean(baseline_source, cache), period_mean(future_source, cache)
        layer, warming = pattern(baseline, future)
        # The stored steps are the data from here on, so that everything derived can be recomputed from the pack.
        layer = (np.rint(layer / STEP) * STEP).astype("float32")
        if abs(global_mean(layer) - 1) > 1e-4 or not np.isfinite(layer).all():
            raise SystemExit(f"{baseline_source['model']}: pattern averages to {global_mean(layer)}")
        names.append(baseline_source["model"])
        layers.append(layer)
        models.append(
            {
                "id": baseline_source["model"],
                "member": baseline["attrs"]["variant_label"],
                "native_grid": baseline["attrs"]["grid"],
                "warming_between_periods_degC": round(warming, 4),
                "statistics": statistics(layer),
            }
        )
        for source, read in ((baseline_source, baseline), (future_source, future)):
            if read["attrs"]["source_id"] != source["model"]:
                raise SystemExit(f"{source['url']} holds {read['attrs']['source_id']}")
            source |= {
                "years": list(source["years"]),
                "tracking_id": [t for t in (read["attrs"]["tracking_id"] or "").split("\n") if t],
                "further_info_url": read["attrs"]["further_info_url"],
                "licence_in_file": read["attrs"]["license"],
                "retrieved": today,
            }
            if "NonCommercial" in (source["licence_in_file"] or ""):
                raise SystemExit(f"{source['name']}: the file says non-commercial")

    stack = np.stack(layers)
    exact = stack.astype("float64")
    mean, sd = exact.mean(axis=0), exact.std(axis=0)
    # In whole steps, where a model exactly at the limit is not left to rounding.
    steps = np.rint(exact / STEP).astype("int64")
    total = steps.sum(axis=0)
    agree = (np.abs(len(names) * steps - total) <= WITHIN * np.abs(total)).sum(axis=0).astype("uint8")
    disagreeing = float(BAND_AREA @ (agree < SHARE * len(names)).mean(axis=1))

    regions, tool = regional_means(dict(zip(names, layers)))

    clear_pack(out, NAME)
    store = out / ZARR_DIR
    root = zarr.create_group(store, zarr_format=3, attributes={"title": "Warming patterns per degree of global warming, ten CMIP6 models"})
    units = "degC degC-1"
    arrays = [
        write_array(root, "pattern", stack, {"long_name": "Near-surface air temperature change per degree of global-mean warming", "units": units, "models": names}),
        write_array(root, "mean", mean.astype("float32"), {"long_name": "Mean of the models' patterns", "units": units}),
        write_array(root, "sd", sd.astype("float32"), {"long_name": "Standard deviation of the models' patterns", "units": units}),
        write_array(root, "agree", agree, {"long_name": f"Number of models within {WITHIN:.0%} of the mean", "units": "1"}),
    ]
    arrays[0]["layers"] = names
    arrays[1]["statistics"], arrays[2]["statistics"] = statistics(mean), statistics(sd)
    gz = zarr.codecs.GzipCodec(level=9)
    for name, values, unit in (("lat", LAT, "degrees_north"), ("lon", LON, "degrees_east")):
        root.create_array(name, data=values, chunks=values.shape, compressors=gz, dimension_names=(name,), attributes={"units": unit})
    strip_gzip_times(store)

    # Read back what a client will see.
    written = zarr.open_group(store, mode="r")
    if np.abs(written["pattern"][:] - stack).max() > 1e-6 or np.abs(written["mean"][:] - mean).max() > STEP * 0.51 or not np.array_equal(written["agree"][:], agree):
        raise SystemExit("read-back differs from what was written")
    (out / REGIONS).write_text(json.dumps({"layers": names, "units": units, "regions": regions}, indent="\t") + "\n", encoding="utf-8")

    files = [
        {"file": p.relative_to(out).as_posix(), "bytes": p.stat().st_size, "sha256": hashlib.sha256(p.read_bytes()).hexdigest()}
        for p in sorted(out.rglob("*"))
        if p.is_file()
    ]
    atlas = json.loads(ATLAS.with_suffix(".json").read_text())
    atlas_source = atlas["build"]["sources"][0]
    manifest = {
        "format": 2,
        "kind": "array",
        "name": NAME,
        "title": f"Warming patterns per degree of global warming, {len(names)} CMIP6 models",
        "description": (
            f"Near-surface air temperature change per degree of global-mean warming from {len(names)} CMIP6 models, one member each: the mean of "
            f"{FUTURE[0]}-{FUTURE[1]} under SSP5-8.5 minus the mean of {BASELINE[0]}-{BASELINE[1]} (historical), divided by the area-weighted global "
            "mean of that difference, remapped conservatively to one 1.25 x 1 degree grid. With their mean, standard deviation and agreement, and "
            "area-weighted means over the IPCC AR6 reference regions. Ten models are a sample of opportunity, not a probability distribution, and "
            "one member each still carries some of that run's internal variability."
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
            "geo-analyze": tool,
            "spatially-relate": commit,
        },
        "licence": "CC-BY-4.0",
        "licence_url": LICENCES["CC-BY-4.0"],
        "licence_note": "Adapted from the sources below; GISS-E2-1-G is CC0 1.0, the other nine models CC BY 4.0.",
        "attribution": CMIP6_ACKNOWLEDGEMENT + " Each source below carries its own citation.",
        "terms": "https://pcmdi.llnl.gov/CMIP6/TermsOfUse",
        "period": {"baseline": list(BASELINE), "future": list(FUTURE), "scenario": "ssp585"},
        "models": models,
        "agreement": {
            "within": WITHIN,
            "share": SHARE,
            "rule": f"Models agree in a cell if at least {SHARE:.0%} of them have a pattern within {WITHIN:.0%} of the multi-model mean there. Hatched elsewhere.",
            "disagreeing_area_share": round(disagreeing, 4),
        },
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
            }
        ],
        "store": ZARR_DIR,
        "zarr_format": 3,
        "arrays": arrays,
        "encoding": f"Real numbers are int16 steps of {STEP} (codecs scale_offset and cast_value), so each is within {STEP / 2} of its value; gzip level 9, one chunk per layer.",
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
            "file": REGIONS,
            "method": "spatially-relate geo-analyze zones, weights: area. Cells whose centre is strictly inside the outline, weighted by cell area on the WGS 84 ellipsoid, between the cell's two parallels and two meridians.",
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
        print(model["id"], model["warming_between_periods_degC"], model["statistics"])
    print("mean", manifest["arrays"][1]["statistics"], "sd", manifest["arrays"][2]["statistics"])
    print("models disagree on", manifest["agreement"]["disagreeing_area_share"], "of the globe")


if __name__ == "__main__":
    main()
