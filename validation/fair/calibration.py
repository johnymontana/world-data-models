"""Shared description of the inputs, pack and reference runs of a calibration."""

from __future__ import annotations

import hashlib
import json
import pathlib
import re

from upstreams import require_reviewed_sources

HERE = pathlib.Path(__file__).resolve().parent
CALIBRATIONS = HERE / "calibrations"
DEFAULT_CALIBRATION = "1.4.1"


def sources_dir(config: dict) -> pathlib.Path:
    """Keep the existing cache and give later releases their own directory."""
    cache = HERE / ".sources"
    return cache if config["version"] == DEFAULT_CALIBRATION else cache / config["version"]


def model_calibration(config: dict) -> str:
    return f"fair-calibrate v{config['version']} ({config['constraint_set']} constraint set)"


def sha256(path: pathlib.Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def pack_paths(config: dict) -> list[str]:
    names = config["pack_files"]
    return [names[k] for k in ("posterior", "species", "forcing", "history")] + [
        names["scenario"].replace("{scenario}", s) for s in config["scenarios"]
    ]


def _validate(config: dict) -> None:
    # This recipe includes the licence and lineage checks in upstreams.py.
    # A new recipe needs its own upstream review before building anything.
    if config["recipe"] != "harmonised-ssp":
        raise ValueError("unsupported calibration recipe")
    for record in [config["record"], config["rcmip"]["record"]]:
        if not re.fullmatch(r"[0-9]+", record):
            raise ValueError("invalid Zenodo record")

    sources = config["sources"]
    direct = {"posterior", "ch4", "landuse", "lapsi"}
    archived = {"emissions", "solar", "volcanic", "projection"}
    if sources.keys() != direct | archived or any(
        ("member" in source) != (role in archived) or "record" in source
        for role, source in sources.items()
    ):
        raise ValueError("unexpected set of calibration sources")
    inputs = [*sources.values(), config["rcmip"]]
    for source in [*inputs, config["default_species"]]:
        if not re.fullmatch(r"[0-9a-f]{64}", source["sha256"]):
            raise ValueError("invalid SHA-256")
    paths = [sources[role]["member"] for role in archived]
    for path in [*paths, config["default_species"]["path"]]:
        for part in path.split("/"):
            _name(part)
    if len(set(paths)) != len(paths) or "member" in config["rcmip"]:
        raise ValueError("invalid archive members")

    scenarios = config["scenarios"]
    files = config["pack_files"]
    if len(scenarios) < 2 or files["scenario"].count("{scenario}") != 1:
        raise ValueError("expected multiple SSPs and a scenario filename template")
    outputs = pack_paths(config)
    names = [source["name"] for source in inputs]
    for key in ["pack", "golden_dir", "archive"]:
        _name(config[key])
    for name in [*scenarios, *names, *outputs]:
        _name(name)
    if len(set(names)) != len(names) or len(set(outputs)) != len(outputs):
        raise ValueError("duplicate source or pack filename")
    if not all(name.endswith(".csv") for name in outputs):
        raise ValueError("expected CSV pack files")

    for field in ["members", "start_year", "end_year", "harmonised_year", "solar_trend_end_year",
                  "observations_through"]:
        if type(config[field]) is not int:
            raise ValueError(f"expected an integer for {field}")
    start, end = config["start_year"], config["end_year"]
    if not (start <= config["observations_through"] <= end
            and start < config["solar_trend_end_year"] <= end
            and start < config["harmonised_year"] < end):
        raise ValueError("invalid calibration year range")
    if not config["removed_species"]:
        raise ValueError("expected excluded species for SSP recipe")
    _validate_golden(config["golden"], scenarios, config["members"], start, end)
    require_reviewed_sources(config)


def _validate_golden(golden: dict, scenarios: dict, members: int, start: int, end: int) -> None:
    selected = [*golden["scenarios"], golden["ebm_scenario"], golden["stochastic_scenario"]]
    if not golden["scenarios"] or set(selected) - scenarios.keys():
        raise ValueError("unknown or missing golden scenario")
    if not golden["members"]:
        raise ValueError("no reference versions selected")
    # Single-member arrays can change the evaluation order in NumPy.
    subsets = [*golden["members"].values(), golden["rcmip_members"], golden["stochastic_members"]]
    for subset in subsets:
        if (
            len(subset) < 2
            or len(set(subset)) != len(subset)
            or any(type(i) is not int or not 0 <= i < members for i in subset)
        ):
            raise ValueError("invalid golden member subset")
    stride = golden["ebm_stride"]
    if type(stride) is not int or not 0 < stride < members:
        raise ValueError("invalid EBM stride")
    for years in [golden["snapshot_years"], golden["rcmip_snapshot_years"]]:
        if not years or not all(type(year) is int and start <= year <= end for year in years):
            raise ValueError("invalid snapshot year")
    for first, last in golden["warming_periods"]:
        if type(first) is not int or type(last) is not int or not start <= first <= last < end:
            raise ValueError("invalid warming period")


def _name(name: str) -> None:
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]*", name):
        raise ValueError(f"invalid name {name!r}")


def load_calibration(
    version: str = DEFAULT_CALIBRATION, directory: pathlib.Path = CALIBRATIONS
) -> dict:
    """Load only a checked-in release name, never a path passed by the caller."""
    if not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", version):
        raise ValueError(f"invalid calibration version {version!r}")
    path = directory / f"{version}.json"
    if not path.is_file():
        raise ValueError(f"unknown calibration {version} (no {path.name})")
    try:
        config = json.loads(path.read_text(encoding="utf-8"))
        if config["version"] != version:
            raise ValueError("calibration version does not match filename")
        _validate(config)
    except (KeyError, AttributeError, TypeError, ValueError) as exc:
        raise ValueError(f"invalid calibration {path.name}: {exc}") from exc
    return config
