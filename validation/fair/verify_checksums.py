#!/usr/bin/env python3
"""Check the scenario pack, the RCMIP inputs and the golden files against their recorded hashes.

The tests check values for a few members and scenarios only, so a damaged value
elsewhere in the pack would pass them. This checks every byte:

* Each calibration pack: each file has the size and SHA-256 its ``manifest.json``
  gives, no listed file is missing and no data file is unlisted;
* ``validation/fair/rcmip``: the same, and each file names its licence,
  attribution, source address, version and DOI, and repeats the credits of the
  pack files that it takes values from;
* ``validation/fair/golden/*``: each data file has the SHA-256 in
  ``index.json``, and the pack it was made from is the pack that is here, as are
  the RCMIP inputs of the sets made from those.

Needs only the Python standard library. Exits non-zero and names every
problem if something does not match. An optional argument gives another
repository root.
"""

from __future__ import annotations

import json
import pathlib
import sys

from calibration import DEFAULT_CALIBRATION, load_calibration, model_calibration, pack_paths, sha256
from upstreams import require_reviewed_sources

#: Files of the pack that describe it and are not in the manifest.
NOT_LISTED = {"manifest.json", "README.md"}


def compare(directory: pathlib.Path, recorded: dict[str, str], where: str) -> list[str]:
    problems = []
    for name, want in recorded.items():
        path = directory / name
        if not path.is_file():
            problems.append(f"{path}: missing, but listed in {where}")
        elif sha256(path) != want:
            problems.append(f"{path}: SHA-256 differs from {where}")
    return problems


def check_pack(pack: pathlib.Path) -> list[str]:
    files = json.loads((pack / "manifest.json").read_text())["files"]
    problems = compare(pack, {f["path"]: f["sha256"] for f in files}, "manifest.json")
    for entry in files:
        path = pack / entry["path"]
        if path.is_file() and path.stat().st_size != entry["bytes"]:
            problems.append(f"{path}: size differs from manifest.json")
    listed = {entry["path"] for entry in files} | NOT_LISTED
    for path in sorted(pack.rglob("*")):
        if path.is_file() and path.relative_to(pack).as_posix() not in listed:
            problems.append(f"{path}: not listed in manifest.json")
    return problems


def names_its_source(entry: dict) -> bool:
    """Whether a file made from RCMIP says so, as CC BY-SA 4.0 asks."""
    source = entry.get("source", {})
    return bool(
        entry.get("licence", {}).get("spdx") == "CC-BY-SA-4.0"
        and entry["licence"].get("url")
        and "zenodo.4589756" in entry.get("attribution", "")
        and source.get("url")
        and source.get("version") == "5.1.0"
        and source.get("doi") == "10.5281/zenodo.4589756"
    )


def missing_credits(attribution: str, filled: list[dict], pack: pathlib.Path) -> list[str]:
    """Pack files behind the ``filled`` RCMIP files whose credits ``attribution`` lacks.

    The pack holds values of other share-alike datasets, so its own text has to
    be passed on with them.
    """
    credits = {
        entry["path"]: entry["attribution"]
        for entry in json.loads((pack / "manifest.json").read_text())["files"]
    }
    missing = []
    for entry in filled:
        names = entry.get("pack_files", [])
        if bool(names) != bool(entry.get("filled_from_pack")):
            missing.append(f"(pack_files of {entry['path']})")
        missing += [name for name in names if credits.get(name, name) not in attribution]
    return sorted(set(missing))


def check_rcmip(rcmip: pathlib.Path, pack: pathlib.Path) -> list[str]:
    problems = check_pack(rcmip)
    for entry in json.loads((rcmip / "manifest.json").read_text())["files"]:
        where = f"{rcmip / entry['path']}"
        if not names_its_source(entry):
            problems.append(f"{where}: licence, attribution or source missing in manifest.json")
        for name in missing_credits(entry.get("attribution", ""), [entry], pack):
            problems.append(f"{where}: attribution lacks the credits of {name}")
    return problems


def check_golden(golden: pathlib.Path, pack: pathlib.Path, rcmip: pathlib.Path) -> list[str]:
    index = json.loads((golden / "index.json").read_text())
    where = f"{golden.name}/index.json"
    recorded = index["files_sha256"]
    problems = compare(golden, recorded, where)
    present = {path.name for path in golden.iterdir()} - {"index.json"}
    used = {array["file"] for array in index["arrays"]}
    for name in sorted((present | used) - set(recorded)):
        problems.append(f"{golden / name}: no checksum in {where}")
    made_from = index["pack_sha256"]
    problems += compare(pack, made_from, f"{where}, which was made from it")
    inputs = [(pack, made_from)]
    if index.get("inputs") == "rcmip":
        inputs.append((rcmip, index["inputs_sha256"]))
        problems += compare(rcmip, index["inputs_sha256"], f"{where}, which was made from it")
        if not names_its_source(index):
            problems.append(f"{golden}: licence, attribution or source missing in {where}")
        files = json.loads((rcmip / "manifest.json").read_text())["files"]
        for name in missing_credits(index.get("attribution", ""), files, pack):
            problems.append(f"{golden}: attribution lacks the credits of {name}")
    for directory, recorded_inputs in inputs:
        for path in sorted(directory.glob("*.csv")):
            if path.name not in recorded_inputs:
                problems.append(f"{path}: not among the inputs recorded in {where}")
    return problems


def matches_description(entry: dict, config: dict) -> bool:
    """A release's credits and component hashes belong to that release only."""
    names = config["pack_files"]
    pinned = config["sources"]
    source = entry.get("source")
    if entry["path"] == names["species"]:
        if not isinstance(source, list) or len(source) != 2:
            return False
        defaults, source = source
        if (defaults.get("upstream_sha256") != config["default_species"]["sha256"]
                or defaults.get("version") != "fair " + config["pack_fair_version"]):
            return False
    if not (isinstance(source, dict)
            and source.get("doi") == f"10.5281/zenodo.{config['record']}"
            and source.get("version") == config["version"]
            and config["attribution"] in entry.get("attribution", "")):
        return False
    if entry["path"] == names["species"]:
        return source.get("files") == [
            *(pinned[k]["name"] for k in ("ch4", "landuse", "lapsi")),
            f"{config['archive']}: {pinned['projection']['member']}",
        ]
    if entry["path"] == names["forcing"]:
        return source.get("files_in_archive") == {
            pinned[k]["member"]: pinned[k]["sha256"] for k in ("solar", "volcanic")
        }
    if entry["path"] == names["posterior"]:
        return entry["sha256"] == source.get("upstream_sha256") == pinned["posterior"]["sha256"]
    return (source.get("file_in_archive") == pinned["emissions"]["member"]
            and source.get("upstream_sha256") == pinned["emissions"]["sha256"])


def check_manifest(pack: pathlib.Path, config: dict) -> list[str]:
    require_reviewed_sources(config)
    manifest = json.loads((pack / "manifest.json").read_text())
    problems = check_pack(pack)
    model = manifest["model"]
    if manifest["pack"] != config["pack"] or model["calibration"] != model_calibration(config):
        problems.append(f"{pack}: pack or calibration differs from description")
    for key in ("members", "start_year", "end_year"):
        if model[key] != config[key]:
            problems.append(f"{pack}: {key} differs from description")
    if model["timestep_years"] != 1 or model["history_end_year"] != config["harmonised_year"] - 0.5:
        problems.append(f"{pack}: timestep_years or history_end_year differs from description")
    if model["scenarios"] != list(config["scenarios"]):
        problems.append(f"{pack}: scenarios differ from description")
    if sorted(f["path"] for f in manifest["files"]) != sorted(pack_paths(config)):
        problems.append(f"{pack}: file list differs from description")
    for entry in manifest["files"]:
        sources = entry.get("source", [])
        if isinstance(sources, dict):
            sources = [sources]
        if not (entry.get("attribution") and entry.get("licence", {}).get("spdx") and sources
                and all(s.get("url") and (s.get("version") or s.get("doi")) for s in sources)):
            problems.append(f"{pack / entry['path']}: licence, attribution or source missing in manifest.json")
        elif not matches_description(entry, config):
            problems.append(f"{pack / entry['path']}: source differs from calibration description")
    return problems


def check(root: pathlib.Path) -> tuple[list[str], int]:
    """Verify every named release against its own pack and its own golden sets."""
    fair = root / "validation" / "fair"
    directory = fair / "calibrations"
    versions = {p.stem for p in directory.glob("*.json")} | {DEFAULT_CALIBRATION}
    problems = []
    count = 0
    packs, outputs = set(), set()
    for version in sorted(versions):
        config = load_calibration(version, directory)
        pack = root / "packs" / config["pack"]
        golden = fair / config["golden_dir"]
        if pack in packs or golden in outputs:
            problems.append(f"{version}: calibrations must have separate packs and golden directories")
        packs.add(pack)
        outputs.add(golden)
        problems += check_manifest(pack, config)
        rcmip = fair / "rcmip"
        expected = {f"fair-{series}" for series in config["golden"]["members"]}
        if version == DEFAULT_CALIBRATION:
            problems += check_rcmip(rcmip, pack)
            expected |= {f"rcmip-{name}" for name in expected}
        sets = sorted(golden.glob("*/index.json"))
        for missing in sorted(expected - {p.parent.name for p in sets}):
            problems.append(f"{golden / missing}: missing golden set")
        for path in sets:
            index = json.loads(path.read_text())
            prefix = "rcmip-" if index.get("inputs") == "rcmip" else ""
            series = ".".join(index["reference"]["fair"].split(".")[:2])
            subset = config["golden"]["rcmip_members"] if prefix else config["golden"]["members"].get(series)
            arrays = [a for a in index["arrays"] if a["file"] == "deterministic.bin"]
            if not arrays or any(a["members"] != subset for a in arrays):
                problems.append(f"{path}: deterministic members differ from description")
            if not prefix and index["scenarios"] != config["golden"]["scenarios"]:
                problems.append(f"{path}: golden scenarios differ from description")
            if (path.parent.name != f"{prefix}fair-{series}" or path.parent.name not in expected
                    or index["calibration"] != f"fair-calibrate v{version}"
                    or index["n_members_total"] != config["members"]):
                problems.append(f"{path}: wrong golden set for calibration {version}")
            problems += check_golden(path.parent, pack, rcmip)
        count += len(sets)
    return problems, count


def main() -> int:
    root = pathlib.Path(sys.argv[1]) if len(sys.argv) > 1 else pathlib.Path(__file__).resolve().parents[2]
    problems, sets = check(root)
    for problem in problems:
        print(problem)
    if problems:
        print(f"{len(problems)} problem(s)")
        return 1
    print(f"all calibration packs, the RCMIP inputs and {sets} golden sets match their checksums")
    return 0


if __name__ == "__main__":
    sys.exit(main())
