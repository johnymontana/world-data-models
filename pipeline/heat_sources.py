"""CMIP6 inputs for heat-climatology. Fetch once, then replay the same cache offline.

Keep the warming map's exact experiments, members, grids and versions. Each
tas series must match the SHA-256 in its manifest. Pin hurs independently.
A missing consolidated hurs store is an explicit omission for this
model only. Refusals, missing chunks or bad metadata stop the entire build.
"""

from __future__ import annotations

import hashlib
import itertools
import json
import tempfile
import urllib.error
import urllib.request
from datetime import date
from pathlib import Path

import numpy as np
import xarray as xr

import build_pattern_pack as existing

EXPERIMENTS = {
    "historical": ("CMIP", (1850, 2014), existing.BASELINE),
    "ssp585": ("ScenarioMIP", (2015, 2100), existing.FUTURE),
}
UNITS = {"tas": "K", "hurs": "%"}
# Amon hurs, historical then ssp585, same member and grid as the map.
# See heat-climatology.md for the catalogue date and checksum.
HURS = {
    "CanESM5": ("v20190429", "v20190429"),
    "EC-Earth3-Veg-LR": ("v20200217", "v20201201"),
    "GFDL-ESM4": ("v20190726", "v20180701"),
    "GISS-E2-1-G": ("v20190702", "v20200115"),
    "INM-CM5-0": ("v20190610", "v20190724"),
    "MIROC6": ("v20181212", "v20190627"),
    "MPI-ESM1-2-LR": ("v20190815", "v20190815"),
    "MRI-ESM2-0": ("v20190222", "v20191108"),
    "NorESM2-LM": ("v20190815", "v20191108"),
    "UKESM1-0-LL": ("v20190406", "v20190507"),
}


def variable_pin(pin: dict, variable: str) -> dict:
    """Adjust the archive path and citation together. The experiment DOI is shared."""
    if variable == "tas":
        return pin
    if variable != "hurs":
        raise ValueError("unexpected CMIP6 variable")
    version = HURS[pin["model"]][list(EXPERIMENTS).index(pin["experiment"])]
    base, previous, _ = pin["url"].rsplit("/", 2)
    citation = f"Version {previous[1:]}."
    if previous != pin["version"] or citation not in pin["attribution"]:
        raise ValueError("check the CMIP6 version in the citation")
    return {
        **pin, "variable": variable, "version": version,
        "url": base.replace("/Amon/tas/", "/Amon/hurs/") + f"/{version}/",
        "attribution": pin["attribution"].replace(citation, f"Version {version[1:]}."),
    }


def _get(url: str) -> bytes:
    # Explicit requests let us distinguish absence from a refusal. Do not use
    # the older pattern builder's retrying fetch or infer missing chunks from NaN.
    with urllib.request.urlopen(url, timeout=120) as response:
        # One file at a time, and never an unbounded response in memory.
        limit = 256 * 1024 * 1024
        data = response.read(limit + 1)
        if len(data) > limit:
            raise ValueError(f"{url}: unexpected size for a CMIP6 chunk or metadata")
        return data


def _sha(path: Path) -> str:
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def _pins(patterns_path: Path) -> list[list[dict]]:
    """Tie each source to the approved map run before contacting a service."""
    manifest = json.loads((patterns_path / "manifest.json").read_bytes())
    if manifest["name"] != "patterns" or [(m["id"], m["member"]) for m in manifest["models"]] != [
        (m, member) for m, _, member, *_ in existing.MODELS
    ]:
        raise ValueError("the selected CMIP6 models differ from patterns")
    pins = []
    for model, institution, member, grid, *runs in existing.MODELS:
        pair = []
        for (experiment, (activity, years, _)), (version, number) in zip(EXPERIMENTS.items(), runs, strict=True):
            pin, = [s for s in manifest["sources"] if s.get("model") == model
                    and s["variable"] == "tas" and s["experiment"] == experiment]
            url = f"{existing.BUCKET}/{activity}/{institution}/{model}/{experiment}/{member}/Amon/tas/{grid}/{version}/"
            if (pin["url"] != url or pin["version"] != version or pin["member"] != member
                    or pin["doi"] != f"10.22033/ESGF/CMIP6.{number}" or pin["years"] != list(years)
                    or not pin["attribution"] or not pin["licence_in_file"] or not pin["sha256"]
                    or pin["licence_url"] != existing.LICENCES[pin["licence"]]):
                raise ValueError(f"{model} {experiment}: invalid tas source in patterns")
            pair.append(pin)
        pins.append(pair)
    return pins


def _rights(pin: dict, vocabulary: dict) -> str:
    """The DOI covers the whole run, including both Amon variables."""
    info = vocabulary[pin["model"]]["license_info"]
    doi = pin["doi"]
    record = json.loads(_get(f"https://api.datacite.org/dois/{doi}"))["data"]["attributes"]
    title = record["titles"][0]["title"]
    activity = EXPERIMENTS[pin["experiment"]][0]
    if (record["doi"].lower() != doi.lower() or title not in pin["attribution"]
            or not title.endswith(f"{activity} {pin['experiment']}")):
        raise ValueError(f"unexpected DOI record for {pin['name']}")
    rights = {existing.SPDX.get(r.get("rightsIdentifier"), r.get("rights")) for r in record["rightsList"]}
    licence = existing.SPDX.get(info["id"])
    if licence != pin["licence"] or rights != {licence}:
        raise ValueError(f"{doi}: vocabulary, DOI and patterns licences must agree")
    # The embedded terms in these runs precede the centres' licence changes.
    history = info["history"]
    if "CC BY-SA 4.0" not in history or f"relaxed to {info['id']}" not in history:
        raise ValueError(f"{doi}: check changed CMIP6 licence history")
    return (f"CMIP6 controlled vocabulary ({existing.VOCABULARY}) for {pin['model']}: {history}. "
            f"The DOI record also states {info['id']}. The file retains the earlier terms.")


def _metadata(pin: dict, variable: str) -> tuple[str, dict | None]:
    url = variable_pin(pin, variable)["url"]
    try:
        metadata = json.loads(_get(url + ".zmetadata"))
    except urllib.error.HTTPError as error:
        if variable == "hurs" and error.code == 404:
            return url, None
        raise
    if metadata["zarr_consolidated_format"] != 1:
        raise ValueError(f"{url}: expected consolidated Zarr v2")
    entries = metadata["metadata"]
    attrs = entries[".zattrs"]
    expected = {
        "source_id": pin["model"], "variant_label": pin["member"],
        "experiment_id": pin["experiment"], "grid_label": url.split("/")[-3],
        "variable_id": variable, "table_id": "Amon",
    }
    for key, value in expected.items():
        if attrs.get(key) != value:
            raise ValueError(f"{url}: wrong or missing {key}")
    # A new or different in-file statement needs a new licence reading.
    if attrs.get("license") != pin["licence_in_file"]:
        raise ValueError(f"{url}: embedded licence differs from the approved run")
    if entries[f"{variable}/.zattrs"]["units"] != UNITS[variable]:
        raise ValueError(f"{url}: unexpected units")
    return url, entries


def _local_store(directory: Path, url: str, entries: dict, variable: str) -> None:
    """Copy the required Zarr v2 arrays, each chunk once, into one temporary store."""
    bounds = entries["lat/.zattrs"].get("bounds", "lat_bnds")
    if bounds not in {"lat_bnds", "lat_bounds"}:
        raise ValueError(f"{url}: unknown latitude bounds")
    keep = {".zgroup": entries[".zgroup"], ".zattrs": entries[".zattrs"]}
    for name in ("time", "lat", "lon", bounds, variable):
        array = entries[f"{name}/.zarray"]
        keep[f"{name}/.zarray"] = array
        keep[f"{name}/.zattrs"] = entries[f"{name}/.zattrs"]
        separator = array.get("dimension_separator", ".")
        if (array["zarr_format"] != 2 or separator not in {".", "/"}
                or np.dtype(array["dtype"]).kind not in "fiu"
                or array["filters"] or ((array["compressor"] or {}).get("id") not in (None, "blosc", "zlib", "gzip"))):
            raise ValueError(f"{url}{name}: unsupported encoding")
        shape, chunks = array["shape"], array["chunks"]
        if (not 1 <= len(shape) <= 3 or len(shape) != len(chunks)
                or any(type(n) is not int or n <= 0 for n in shape + chunks)
                or max(shape + chunks) > 5000 or np.prod(shape) > 400_000_000
                or np.prod(chunks) * np.dtype(array["dtype"]).itemsize > 256 * 1024 * 1024):
            raise ValueError(f"{url}{name}: unexpected CMIP6 shape or chunk size")
        axes = [range((n + k - 1) // k) for n, k in zip(shape, chunks, strict=True)]
        if np.prod([len(axis) for axis in axes]) > 20_000:
            raise ValueError(f"{url}{name}: unexpected number of CMIP6 chunks")
        for indices in itertools.product(*axes):
            chunk = name + "/" + separator.join(map(str, indices))
            path = directory / chunk
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(_get(url + chunk))
    (directory / ".zgroup").write_text(json.dumps(keep[".zgroup"]))
    (directory / ".zmetadata").write_text(json.dumps({"zarr_consolidated_format": 1, "metadata": keep}))


def _extract(dataset: xr.Dataset, pin: dict, variable: str) -> tuple[dict, str]:
    """Sort before hashing, including MPI's out-of-order SSP months."""
    time = dataset["time"].dt
    dates = time.year.values * 12 + time.month.values - 1
    _, years, window = EXPERIMENTS[pin["experiment"]]
    # Only tas has a pinned full-series hash. Some historical copies of
    # other variables start later, so require the whole study window for hurs.
    first, last = years if variable == "tas" else window
    order = np.argsort(dates, kind="stable")
    order = order[(dates[order] >= first * 12) & (dates[order] < (last + 1) * 12)]
    if not np.array_equal(dates[order], np.arange(first * 12, (last + 1) * 12)):
        raise ValueError(f"{pin['model']} {variable}: missing or duplicate month")
    lat, lon = existing.edges(dataset)
    values = dataset[variable].transpose("time", "lat", "lon").values
    selected = np.ascontiguousarray(values[order], dtype="<f4")
    if not np.isfinite(selected).all():
        raise ValueError(f"{pin['model']} {variable}: non-finite values")
    checksum = hashlib.sha256(selected).hexdigest()
    if variable == "tas" and checksum != pin["sha256"]:
        raise ValueError(f"{pin['name']}: SHA-256 differs from patterns")
    start = (window[0] - first) * 12
    end = (window[1] + 1 - first) * 12
    return {
        "lat": lat, "lon": lon, "days": time.days_in_month.values[order[start:end]],
        "data": selected[start:end].copy(),
    }, checksum


def _download(cache: Path, index: int, pin: dict, variable: str, url: str, entries: dict,
              terms: str, retrieved: str) -> dict:
    with tempfile.TemporaryDirectory() as temporary:
        directory = Path(temporary)
        _local_store(directory, url, entries, variable)
        with xr.open_zarr(directory, consolidated=True, chunks=None, zarr_format=2) as dataset:
            run, checksum = _extract(dataset, pin, variable)
    experiment = pin["experiment"]
    attrs = entries[".zattrs"]
    tracking = [line for line in attrs["tracking_id"].splitlines() if line]
    if not tracking or (variable == "tas" and tracking != pin["tracking_id"]):
        raise ValueError(f"{url}: missing or changed tracking identifier")
    file = cache / f"{index}-{variable}-{experiment}.npz"
    np.savez(file, **run)
    years = pin["years"] if variable == "tas" else list(EXPERIMENTS[experiment][2])
    name = f"CMIP6 {pin['model']} {experiment} {pin['member']} Amon {variable} {attrs['grid_label']}, {years[0]}-{years[1]}"
    return {
        **variable_pin(pin, variable), "name": name, "url": url, "variable": variable, "years": years,
        "sha256": checksum, "retrieved": retrieved, "licence_note": terms,
        "tracking_id": tracking, "further_info_url": attrs.get("further_info_url"),
        "slice_sha256": _sha(file),
    }


def acquire(cache: Path, patterns_path: Path, retrieved: str) -> None:
    """Fetch exactly once into a new or empty directory. Only a complete cache has an index."""
    date.fromisoformat(retrieved)
    cache.mkdir(parents=True, exist_ok=True)
    if any(cache.iterdir()):
        raise ValueError("use an empty CMIP6 input directory")
    pins = _pins(patterns_path)
    vocabulary = json.loads(_get(existing.VOCABULARY))["source_id"]
    records = []
    for index, pair in enumerate(pins):
        terms = [_rights(pin, vocabulary) for pin in pair]
        sources, omission = [], None
        for variable in UNITS:
            stores = []
            for pin in pair:
                url, entries = _metadata(pin, variable)
                if entries is None:
                    omission = {
                        "model": pin["model"], "variable": variable,
                        "reason": f"No consolidated store for the pinned {pin['experiment']} run (HTTP 404 at {url}.zmetadata)",
                    }
                    break
                stores.append((url, entries))
            if len(stores) == len(pair):
                for pin, (url, entries), note in zip(pair, stores, terms, strict=True):
                    sources.append(_download(cache, index, pin, variable, url, entries, note, retrieved))
        records.append({"sources": sources, "omission": omission})
    if all(r["omission"] for r in records):
        raise ValueError("no member has both humidity runs")
    index_path = cache / "index.json"
    record = {"patterns_sha256": _sha(patterns_path / "manifest.json"), "models": records}
    index_path.write_text(json.dumps(record, indent=2) + "\n")
    (cache / "index.sha256").write_text(_sha(index_path) + "\n")


def models(cache: Path, patterns_path: Path):
    """Yield (model index, runs, source records, omission or None) without using the network."""
    index_path = cache / "index.json"
    if _sha(index_path) != (cache / "index.sha256").read_text().strip():
        raise ValueError("CMIP6 cache index checksum mismatch")
    record = json.loads(index_path.read_bytes())
    if record["patterns_sha256"] != _sha(patterns_path / "manifest.json"):
        raise ValueError("CMIP6 inputs belong to another patterns manifest")
    for index, (pair, model) in enumerate(zip(_pins(patterns_path), record["models"], strict=True)):
        runs = {}
        omission = model["omission"]
        variables = ["tas"] if omission else list(UNITS)
        expected = [(v, variable_pin(p, v)) for v in variables for p in pair]
        for (variable, pin), source in zip(expected, model["sources"], strict=True):
            experiment = pin["experiment"]
            if (source["variable"] != variable or (variable == "tas" and source["sha256"] != pin["sha256"])
                    or any(source[k] != pin[k] for k in ("experiment", "member", "model", "doi", "licence",
                                                         "version", "url", "attribution"))):
                raise ValueError(f"{pin['model']}: wrong run in CMIP6 cache")
            file = cache / f"{index}-{variable}-{experiment}.npz"
            if _sha(file) != source["slice_sha256"]:
                raise ValueError(f"{file.name}: input slice checksum mismatch")
            with np.load(file, allow_pickle=False) as arrays:
                runs[variable, experiment] = {
                    **{name: arrays[name] for name in ("lat", "lon", "days", "data")},
                    "years": EXPERIMENTS[experiment][2],
                    "attrs": {"source_id": pin["model"], "variant_label": pin["member"]},
                }
        yield index, runs, model["sources"], omission
