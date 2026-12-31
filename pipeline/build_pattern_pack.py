#!/usr/bin/env python3
"""Build the `patterns` array pack: one warming pattern per degree of global warming.

    python pipeline/build_pattern_pack.py app/static/packs/patterns

Needs (versions used for the shipped pack are recorded in its manifest):

    uv venv .venv && uv pip install --python .venv/bin/python \
        xarray zarr numpy fsspec aiohttp cftime

The pattern is the classic pattern-scaling field for one CMIP6 model and member:

    diff    = mean(tas, ssp585, 2081-2100) - mean(tas, historical, 1995-2014)
    pattern = diff / area_weighted_global_mean(diff)          [degC per degC]

so its area-weighted global mean is exactly 1 and `delta_T * pattern` is the
local warming for a global-mean warming of `delta_T`. Monthly means are
weighted by month length; areas come from the model's own latitude bounds.

The source stores are the public Pangeo CMIP6 Zarr copies. Their time chunks are
about 100 MB each, so this reads four chunks (about 230 MB) and should not run
in a browser: hence a baked pack.

Output: a Zarr v3 group (float32, small gzip chunks, plus `lat` and `lon`) and a
`manifest.json` recording sources, licence, attribution, grid and checksums.
gzip, not zstd: on this field the two are the same size (177 KB), and browsers
decode gzip natively while the zstd decoder is a 750 KB download.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import shutil
import time
from datetime import date
from pathlib import Path

import numpy as np
import xarray as xr
import zarr

MODEL = "GFDL-ESM4"
MEMBER = "r1i1p1f1"
GRID_LABEL = "gr1"
BUCKET = "https://storage.googleapis.com/cmip6/CMIP6"
BASELINE = {
    "experiment": "historical",
    "years": (1995, 2014),
    "url": f"{BUCKET}/CMIP/NOAA-GFDL/{MODEL}/historical/{MEMBER}/Amon/tas/{GRID_LABEL}/v20190726/",
    "doi": "10.22033/ESGF/CMIP6.8597",
    "citation": "Krasting, J. P., John, J. G., Blanton, C., et al. (2018). NOAA-GFDL GFDL-ESM4 model output "
    "prepared for CMIP6 CMIP historical. Version 20190726. Earth System Grid Federation. "
    "https://doi.org/10.22033/ESGF/CMIP6.8597",
}
FUTURE = {
    "experiment": "ssp585",
    "years": (2081, 2100),
    "url": f"{BUCKET}/ScenarioMIP/NOAA-GFDL/{MODEL}/ssp585/{MEMBER}/Amon/tas/{GRID_LABEL}/v20180701/",
    "doi": "10.22033/ESGF/CMIP6.8706",
    "citation": "John, J. G., Blanton, C., McHugh, C., et al. (2018). NOAA-GFDL GFDL-ESM4 model output "
    "prepared for CMIP6 ScenarioMIP ssp585. Version 20180701. Earth System Grid Federation. "
    "https://doi.org/10.22033/ESGF/CMIP6.8706",
}
# The licence each modelling centre currently grants is in the CMIP6 controlled
# vocabulary; files published before June 2022 still carry the older text.
LICENCE_REGISTRY = "https://github.com/WCRP-CMIP/CMIP6_CVs/blob/main/CMIP6_source_id.json"
CMIP6_ACKNOWLEDGEMENT = (
    "We acknowledge the World Climate Research Programme, which, through its Working Group on Coupled "
    "Modelling, coordinated and promoted CMIP6. We thank the climate modeling groups for producing and "
    "making available their model output, the Earth System Grid Federation (ESGF) for archiving the data "
    "and providing access, and the multiple funding agencies who support CMIP6 and ESGF."
)

ARRAY = "pattern"
ZARR_DIR = "tas-pattern.zarr"
CHUNKS = (90, 144)  # four chunks of about 45 KB: small enough to show partial reads


def period_mean(spec: dict) -> tuple[xr.DataArray, xr.Dataset]:
    """Month-length-weighted mean of tas over the period, read from the public store."""
    # trust_env lets the HTTP client honour HTTPS_PROXY where one is configured.
    ds = xr.open_zarr(spec["url"], consolidated=True, chunks=None, storage_options={"client_kwargs": {"trust_env": True}})
    first, last = spec["years"]
    tas = ds["tas"].sel(time=slice(f"{first}-01", f"{last}-12"))
    months = 12 * (last - first + 1)
    if tas.sizes["time"] != months:
        raise SystemExit(f"{spec['experiment']}: expected {months} months, found {tas.sizes['time']}")
    started = time.perf_counter()
    tas = tas.load()
    print(f"{spec['experiment']}: read {tas.nbytes / 1e6:.0f} MB (decoded) in {time.perf_counter() - started:.1f} s")
    weights = tas["time"].dt.days_in_month
    return tas.astype("float64").weighted(weights).mean("time"), ds


def regular(values: np.ndarray, name: str) -> tuple[float, float]:
    """First value and step of an evenly spaced coordinate, or exit."""
    steps = np.diff(values)
    if not np.allclose(steps, steps[0], rtol=0, atol=1e-9):
        raise SystemExit(f"{name} is not evenly spaced; regrid before packing")
    return float(values[0]), float(steps[0])


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def build(out: Path) -> dict:
    baseline, ds = period_mean(BASELINE)
    future, future_ds = period_mean(FUTURE)
    for axis in ("lat", "lon"):
        if not np.array_equal(ds[axis].values, future_ds[axis].values):
            raise SystemExit(f"the two experiments are on different {axis} grids")
    diff = future - baseline

    lat, lon = ds["lat"].values, ds["lon"].values
    lat_bnds = ds["lat_bnds"].values
    # Exact areas of latitude bands on the sphere, from the model's own bounds.
    area = np.sin(np.deg2rad(lat_bnds[:, 1])) - np.sin(np.deg2rad(lat_bnds[:, 0]))
    weights = area / area.sum()
    global_mean = float((diff.mean("lon").values * weights).sum())
    pattern = (diff.values / global_mean).astype("float32")
    check = float((pattern.astype("float64").mean(axis=1) * weights).sum())
    if abs(check - 1) > 1e-5 or not np.isfinite(pattern).all():
        raise SystemExit(f"pattern does not average to 1 (got {check}) or has non-finite cells")

    lat0, dlat = regular(lat, "lat")
    lon0, dlon = regular(lon, "lon")
    covers_globe = np.isclose(lat_bnds[0, 0], -90) and np.isclose(lat_bnds[-1, 1], 90) and np.isclose(dlon * lon.size, 360)
    if not covers_globe:
        raise SystemExit("grid does not cover the globe")

    store = out / ZARR_DIR
    if store.exists():
        shutil.rmtree(store)
    out.mkdir(parents=True, exist_ok=True)
    root = zarr.create_group(store, zarr_format=3, attributes={"title": f"{MODEL} warming pattern per degree of global warming"})
    gzip = zarr.codecs.GzipCodec(level=9)
    root.create_array(
        ARRAY,
        data=pattern,
        chunks=CHUNKS,
        compressors=gzip,
        dimension_names=("lat", "lon"),
        attributes={
            "long_name": "Near-surface air temperature change per degree of global-mean warming",
            "units": "degC degC-1",
            "cell_methods": "time: mean",
            "source_id": MODEL,
            "variant_label": MEMBER,
        },
    )
    for name, values, units in (("lat", lat, "degrees_north"), ("lon", lon, "degrees_east")):
        root.create_array(name, data=values.astype("float64"), chunks=values.shape, compressors=gzip, dimension_names=(name,), attributes={"units": units})

    # Read back what a client will see.
    written = zarr.open_group(store, mode="r")[ARRAY][:]
    if not np.array_equal(written, pattern):
        raise SystemExit("read-back differs from what was written")

    files = [
        {"file": p.relative_to(out).as_posix(), "bytes": p.stat().st_size, "sha256": sha256(p)}
        for p in sorted(store.rglob("*"))
        if p.is_file()
    ]
    sources = [
        {
            "name": f"CMIP6 {MODEL} {spec['experiment']} {MEMBER} Amon tas {GRID_LABEL}, {spec['years'][0]}-{spec['years'][1]}",
            "url": spec["url"],
            "version": spec["url"].rstrip("/").rsplit("/", 1)[-1],
            "doi": spec["doi"],
            "tracking_id": attrs.get("tracking_id", "").split("\n"),
            "further_info_url": attrs.get("further_info_url"),
            "licence": "CC BY 4.0",
            "licence_in_file": attrs.get("license"),
            "licence_note": "The file's own attribute predates 2022-06-08, when NOAA-GFDL relaxed its CMIP6 "
            f"licence from CC BY-SA 4.0 to CC BY 4.0 (see {LICENCE_REGISTRY}; the DOI record also states CC BY 4.0).",
            "attribution": spec["citation"],
            "retrieved": date.today().isoformat(),
        }
        for spec, attrs in ((BASELINE, ds.attrs), (FUTURE, future_ds.attrs))
    ]
    manifest = {
        "format": 1,
        "kind": "array",
        "name": "patterns",
        "title": f"Warming pattern per degree of global warming ({MODEL})",
        "description": (
            f"Near-surface air temperature change per degree of global-mean warming from one CMIP6 model, "
            f"{MODEL} member {MEMBER}: the mean of {FUTURE['years'][0]}-{FUTURE['years'][1]} under SSP5-8.5 minus the mean of "
            f"{BASELINE['years'][0]}-{BASELINE['years'][1]} (historical), divided by the area-weighted global mean of that "
            "difference. One model and one member, so it includes that member's internal variability; it is not a "
            "multi-model pattern."
        ),
        "placeholder": False,
        "synthetic": False,
        "built": date.today().isoformat(),
        "built_with": {"script": "pipeline/build_pattern_pack.py", "xarray": xr.__version__, "zarr": zarr.__version__, "numpy": np.__version__},
        "licence": "CC BY 4.0",
        "attribution": CMIP6_ACKNOWLEDGEMENT + " " + BASELINE["citation"] + " " + FUTURE["citation"],
        "terms": "https://pcmdi.llnl.gov/CMIP6/TermsOfUse",
        "sources": sources,
        "arrays": [
            {
                "id": "tas-pattern",
                "store": ZARR_DIR,
                "zarr_format": 3,
                "array": ARRAY,
                "dtype": "float32",
                "shape": list(pattern.shape),
                "chunks": list(CHUNKS),
                "codecs": ["bytes(little)", "gzip(9)"],
                "dimensions": ["lat", "lon"],
                "units": "degC per degC of global-mean warming",
                "missing": None,
                "grid": {
                    "type": "regular_lonlat",
                    "registration": "cell_centre",
                    "crs": "spherical lon/lat as supplied by the model (no datum)",
                    "nlon": int(lon.size),
                    "nlat": int(lat.size),
                    "lon_first_centre": lon0,
                    "lon_step": dlon,
                    "lat_first_centre": lat0,
                    "lat_step": dlat,
                    "lon_wraps": True,
                    "lon_range": "0 to 360 degrees east",
                    "row_order": "south to north",
                    "native_grid": ds.attrs.get("grid"),
                },
                "statistics": {
                    "area_weighted_mean": round(check, 6),
                    "min": round(float(pattern.min()), 4),
                    "max": round(float(pattern.max()), 4),
                    "model_global_mean_warming_between_periods_degC": round(global_mean, 4),
                },
            }
        ],
        "files": files,
        "bytes": sum(f["bytes"] for f in files),
        # Same rule as the graph packs: a hash over the files' hashes.
        "sha256": hashlib.sha256("\n".join(f"{f['file']}:{f['sha256']}" for f in files).encode()).hexdigest(),
    }
    (out / "manifest.json").write_text(json.dumps(manifest, indent="\t", ensure_ascii=False) + "\n", encoding="utf-8")
    return manifest


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("out", type=Path, help="pack directory, for example app/static/packs/patterns")
    manifest = build(parser.parse_args().out)
    stats = manifest["arrays"][0]["statistics"]
    print(f"wrote {manifest['bytes']} bytes in {len(manifest['files'])} files; pattern {stats}")


if __name__ == "__main__":
    main()
