"""Build heat-climatology offline from one verified snapshot. See heat-climatology.md."""

from __future__ import annotations

import argparse
from datetime import date, datetime, timezone
import gzip
import hashlib
import importlib.metadata
import json
from pathlib import Path
import tempfile
import urllib.request

import numpy as np
import zarr

import build_pattern_pack as existing
import heat_baseline as baseline
import heat_patterns as patterns
import heat_sources as cmip
from pack_dir import pack_files

NAME = "heat-climatology"
STORE = "monthly.zarr"
PATTERNS = Path(__file__).resolve().parents[1] / "app/static/packs/patterns"
LIMIT = 120_000_000
ERA = "reanalysis-era5-single-levels-monthly-means"
CATALOGUE = "https://cds.climate.copernicus.eu/api/catalogue/v1/collections/" + ERA
DOI = "10.24381/cds.f17050d7"
LICENCE = "CC-BY-4.0"
CC_BY = existing.LICENCES[LICENCE]
SHAPE = (12, existing.NLAT, existing.NLON)
# Array name, unit, integer step. A share is a fraction, not a percentage.
FIELDS = {
    "tas": ("degC", baseline.STEP),
    "hurs": ("%", baseline.STEP),
    "tas_change": ("degC degC-1", patterns.TAS_STEP),
    "hurs_change": ("percentage points degC-1", patterns.HURS_STEP),
    "tas_agree": ("1", 0.0001),
    "hurs_agree": ("1", 0.0001),
}


def digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def encode(record: dict) -> bytes:
    return (json.dumps(record, indent=2, ensure_ascii=False, allow_nan=False) + "\n").encode()


def product(raw: bytes) -> dict:
    record = json.loads(raw)
    if (record["id"] != ERA or record["sci:doi"] != DOI or record["license"] != LICENCE
            or record.get("cads:disabled_reason")
            or not any(link["rel"] == "license" and link.get("id") == "cc-by"
                       for link in record["links"])):
        raise ValueError("review changed ERA5 product or terms before fetching data")
    return record


def public_inputs(cache: Path) -> None:
    """Check the public catalogue and comparator before the owner-run CDS step."""
    cache.mkdir(exist_ok=False, parents=True)
    for url, name in ((CATALOGUE, "product.json"), (baseline.PULSE_URL, "pulse.csv")):
        with urllib.request.urlopen(url, timeout=60) as response:
            data = response.read(8_000_001)
        if len(data) > 8_000_000:
            raise ValueError(f"unexpected size for {name}")
        (cache / name).write_bytes(data)
        if name == "product.json":
            product(data)
        else:
            baseline.pulse_source(cache / name)
    (cache / "retrieved").write_text(datetime.now(timezone.utc).date().isoformat())


def era_source(cache: Path, files: dict) -> dict:
    raw = (cache / "product.json").read_bytes()
    record = product(raw)
    when = date.fromisoformat(files["retrieved"])
    return {
        "name": record["title"], "url": "https://cds.climate.copernicus.eu/datasets/" + ERA,
        "version": "ERA5, catalogue updated " + record["updated"][:10],
        "doi": DOI, "retrieved": when.isoformat(), "licence": LICENCE, "licence_url": CC_BY,
        "licence_note": f"CC BY 4.0 in the monthly product record at {CATALOGUE}",
        "attribution": (
            f"Contains modified Copernicus Climate Change Service information {when.year}. "
            "Copernicus Climate Change Service (2019), ERA5 monthly averaged data on single levels "
            "from 1940 to present. Copernicus Climate Change Service (C3S) Climate Data Store "
            f"(CDS), https://doi.org/{DOI}. Accessed {when.isoformat()}. "
            "Neither the European Commission nor ECMWF is responsible for any use "
            "that may be made of the Copernicus information or data it contains."
        ),
        "catalogue_sha256": digest(raw), "inputs": files["files"],
        "sha256": digest(encode(files)),
    }


def reduce_models(cache: Path, patterns_path: Path) -> tuple[dict, list, list, list]:
    layers = {"tas": [], "hurs": []}
    checks, sources, omitted = [], [], []
    for index, runs, records, omission in cmip.models(cache, patterns_path):
        result = patterns.reduce_months(runs, index, patterns_path)
        layers["tas"].append(result["tas"])
        if omission is None:
            layers["hurs"].append(result["hurs"])
        else:
            omitted.append(omission)
        checks.append(result["check"])
        sources.extend(records)
    if len(checks) != len(existing.MODELS) or not layers["hurs"]:
        raise ValueError("expected every temperature model and at least one humidity model")
    fields = {}
    for key, data in layers.items():
        fields[key + "_change"], fields[key + "_agree"] = patterns.summarise(
            np.stack(data), FIELDS[key + "_change"][1]
        )
    return fields, checks, sources, omitted


def write_fields(store: Path, fields: dict) -> None:
    root = zarr.open_group(store, mode="w-", zarr_format=3)
    for name, (unit, step) in FIELDS.items():
        data = fields[name]
        if data.shape != SHAPE or not np.isfinite(data).all() or np.abs(data / step).max() > 32767:
            raise ValueError(f"{name}: missing or unrepresentable data")
        if name.endswith("_agree") and (data.min() < 0 or data.max() > 1):
            raise ValueError(f"{name}: invalid sign agreement")
        # Round from float64 once, before conversion to the map's float32 array type.
        packed = np.rint(data / step) * step
        root.create_array(
            name, data=packed.astype("<f4"), chunks=(1, *SHAPE[1:]),
            dimension_names=("month", "lat", "lon"), attributes={"units": unit},
            filters=[zarr.codecs.ScaleOffset(offset=0, scale=1 / step),
                     zarr.codecs.CastValue(data_type="int16", rounding="nearest-even")],
            compressors=zarr.codecs.GzipCodec(level=9), config={"write_empty_chunks": True},
        )
    existing.strip_gzip_times(store)


def read_back(store: Path, expected: dict, daily: Path) -> dict:
    """Read the byte stream independently of the encoder and check every integer."""
    decoded = {}
    for name, (_, step) in FIELDS.items():
        array = store / name
        spec = json.loads((array / "zarr.json").read_bytes())
        if (spec["zarr_format"] != 3 or spec["shape"] != list(SHAPE)
                or spec["dimension_names"] != ["month", "lat", "lon"]
                or spec["chunk_grid"]["configuration"]["chunk_shape"] != [1, *SHAPE[1:]]
                or spec["codecs"] != [
                    {"name": "scale_offset", "configuration": {"scale": 1 / step}},
                    {"name": "cast_value", "configuration": {"data_type": "int16"}},
                    {"name": "bytes", "configuration": {"endian": "little"}},
                    {"name": "gzip", "configuration": {"level": 9}},
                ]):
            raise ValueError(f"{name}: unexpected Zarr encoding")
        steps = np.stack([
            np.frombuffer(gzip.decompress((array / f"c/{month}/0/0").read_bytes()), "<i2")
            for month in range(12)
        ]).reshape(SHAPE)
        if not np.array_equal(steps, np.rint(expected[name] / step)):
            raise ValueError(f"{name}: decoded values differ")
        decoded[name] = steps * step
    return baseline.verify_baseline(decoded["tas"], decoded["hurs"], daily)

def describe_files(out: Path, sources: list[dict]) -> list[dict]:
    files = []
    humid = {s["model"] for s in sources if s.get("variable") == "hurs"}
    for path in pack_files(out):
        name = path.relative_to(out).as_posix()
        field = name.split("/")[1]
        if field == "zarr.json":
            inputs = list(range(len(sources)))
        elif field in ("tas", "hurs"):
            inputs = [0]  # the comparator supplies no grid values
        else:
            # Temperature supplies every global warming denominator.
            if field.startswith("hurs_"):
                inputs = [i for i, s in enumerate(sources) if s.get("model") in humid]
            else:
                inputs = [i for i, s in enumerate(sources) if s.get("variable") == "tas"]
        refs = [sources[i] for i in inputs]
        credit = []
        if 0 in inputs:
            credit.append(sources[0]["attribution"])
        if 1 in inputs:
            credit.append(sources[1]["attribution"])
        if any(i >= 2 for i in inputs):
            credit.append(existing.CMIP6_ACKNOWLEDGEMENT)
            credit.append("Individual model citations are in the indexed sources.")
        files.append({
            "file": name, "sha256": digest(path.read_bytes()), "bytes": path.stat().st_size,
            "source_indices": inputs, "source": [s["url"] for s in refs],
            "doi": [s["doi"] for s in refs], "version": [s["version"] for s in refs],
            "licence": LICENCE, "licence_url": CC_BY, "attribution": " ".join(credit),
        })
    return files


def readme(manifest: dict) -> str:
    checks = manifest["checks"]
    initial = checks["baseline"]
    omissions = "\n".join(f"- {o['model']}. {o['reason']}" for o in manifest["omitted"])
    return f"""# Monthly temperature and relative humidity

For heat stress, 1995–2014. This pack uses ERA5 monthly reanalysis and a sample
of CMIP6 simulations. Monthly means hide hot days, daily maxima and times when
heat and humidity occur together. Calculating a heat index from these fields
cannot give the mean or extremes of an hourly index.

## Reading the arrays

`monthly.zarr` holds twelve layers per array in calendar order, January first.
Each chunk holds a 180 × 288 grid starting at 89.5° S, 0.625° E, running north
and east. The manifest gives units and steps for the gzip-compressed int16 data.

- `tas` and `hurs` give the baseline in °C and percent. Humidity is estimated
  over liquid water from each monthly mean temperature and dew point before
  averaging months of the same name across years. It is an approximation.
- `tas_change` and `hurs_change` give the model means in °C and percentage
  points per degree of global warming. They compare 2081–2100 under the
  SSP5-8.5 stress test with 1995–2014. Each model supplies one member.
- `tas_agree` and `hurs_agree` give the larger fraction of models showing
  either sign. Zero votes for neither. These fractions measure agreement
  within a small sample. They do not estimate a probability.

## Checks and sources

The data files take {manifest['bytes']:,} bytes. After unpacking, the largest
absolute monthly temperature difference from the global Climate Pulse series
is {initial['max_abs_error_degC']:.6f} °C. The limit is {baseline.TOLERANCE} °C.
For all {len(checks['annual'])} temperature models the annual check passed.
The largest absolute discrepancy was {max(c['annual_max_abs_error'] for c in checks['annual']):.6f} °C/°C.
Per-month errors, per-model checks and the calendar adjustment are in the manifest.

{omissions or "All selected models supplied both variables."}

{manifest['attribution']}

The manifest lists every source, citation and licence. The build and the
reference calculations are described in `pipeline/heat-climatology.md`.
"""


def build(cache: Path, out: Path, patterns_path: Path = PATTERNS) -> dict:
    """Publish to a fresh directory only after independent decoding succeeds."""
    import heat_era5

    if out.exists() or out.is_symlink():
        raise FileExistsError(f"{out} already exists. Use a fresh destination.")
    out.parent.mkdir(parents=True, exist_ok=True)
    daily = cache / "public/pulse.csv"
    when = date.fromisoformat((cache / "public/retrieved").read_text()).isoformat()
    paths, inputs = heat_era5.verified_inputs(cache / "era5")
    era = era_source(cache / "public", inputs)
    pulse = {**baseline.pulse_source(daily, when), "retrieved": when}
    base = baseline.reduce_baseline(paths, daily)
    layers, checks, records, omitted = reduce_models(cache / "cmip6", patterns_path)
    sources = [era, pulse, *records]
    fields = {"tas": base["tas"], "hurs": base["hurs"], **layers}
    with tempfile.TemporaryDirectory(dir=out.parent) as tmp:
        stage = Path(tmp) / NAME
        stage.mkdir()
        write_fields(stage / STORE, fields)
        decoded = read_back(stage / STORE, fields, daily)
        files = describe_files(stage, sources)
        manifest = {
            "format": 3, "kind": "array", "name": NAME, "version": "1",
            "title": "Monthly temperature and relative humidity for heat stress",
            "description": "ERA5 baseline, CMIP6 monthly changes per degree of global warming and sign agreement.",
            "built": when, "placeholder": False, "synthetic": False,
            "built_with": {
                "script": "pipeline/build_heat_pack.py",
                **{p: importlib.metadata.version(p) for p in (
                    "numpy", "cftime", "xarray", "h5netcdf", "h5py", "zarr", "cast-value-rs"
                )},
            },
            "licence": LICENCE, "licence_url": CC_BY,
            "attribution": " ".join([era["attribution"], pulse["attribution"], existing.CMIP6_ACKNOWLEDGEMENT]),
            "sources": sources, "omitted": omitted,
            "period": {"baseline": list(existing.BASELINE), "future": list(existing.FUTURE), "scenario": "ssp585"},
            "grid": json.loads((patterns_path / "manifest.json").read_bytes())["grid"],
            "zarr_format": 3, "store": STORE, "dimensions": ["month", "lat", "lon"],
            "fields": {k: {"unit": u, "step": s} for k, (u, s) in FIELDS.items()},
            "input_checksums": (
                "ERA5 hashes cover the annual NetCDF files and their canonical request index. "
                "Climate Pulse hashes cover the file and the date and temperature subset. "
                "Each CMIP6 hash covers the stated years as calendar-ordered little-endian float32. "
                "The slice hash covers the saved native grid, calendar and study years. "
                "File source indices are zero-based positions in the sources list."
            ),
            "checks": {"baseline": {**base["check"], **decoded}, "annual": checks},
            "files": files, "bytes": sum(f["bytes"] for f in files),
            "sha256": digest("\n".join(f"{f['file']}:{f['sha256']}" for f in files).encode()),
        }
        (stage / "README.md").write_text(readme(manifest), encoding="utf-8")
        (stage / "manifest.json").write_bytes(encode(manifest))
        total = sum(p.stat().st_size for p in stage.rglob("*") if p.is_file())
        if total > LIMIT:
            raise ValueError(f"heat pack is {total} bytes, over {LIMIT}")
        if out.exists() or out.is_symlink():
            raise FileExistsError(out)
        stage.rename(out)
    print(f"{out}: {total} bytes including metadata and README. SHA-256 {manifest['sha256']}")
    return manifest


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    for cmd in ("public", "models", "build"):
        sub = commands.add_parser(cmd)
        sub.add_argument("cache", type=Path)
        if cmd == "build":
            sub.add_argument("out", type=Path)
    args = parser.parse_args()
    if args.command == "public":
        public_inputs(args.cache / "public")
    elif args.command == "models":
        when = datetime.now(timezone.utc).date().isoformat()
        cmip.acquire(args.cache / "cmip6", PATTERNS, when)
    else:
        build(args.cache, args.out)


if __name__ == "__main__":
    main()
