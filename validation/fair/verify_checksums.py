#!/usr/bin/env python3
"""Check the scenario pack, the RCMIP inputs and the golden files against their recorded hashes.

The tests check values for a few members and scenarios only, so a damaged value
elsewhere in the pack would pass them. This checks every byte:

* ``packs/scenarios``: each file has the size and SHA-256 its ``manifest.json``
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

import hashlib
import json
import pathlib
import sys

#: Files of the pack that describe it and are not in the manifest.
NOT_LISTED = {"manifest.json", "README.md"}


def sha256(path: pathlib.Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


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


def check(root: pathlib.Path) -> tuple[list[str], int]:
    """Problems found, and the number of golden sets looked at."""
    pack = root / "packs" / "scenarios"
    rcmip = root / "validation" / "fair" / "rcmip"
    problems = check_pack(pack) + check_rcmip(rcmip, pack)
    sets = sorted((root / "validation" / "fair" / "golden").glob("*/index.json"))
    if not sets:
        problems.append("no golden sets found")
    for index in sets:
        problems += check_golden(index.parent, pack, rcmip)
    return problems, len(sets)


def main() -> int:
    root = pathlib.Path(sys.argv[1]) if len(sys.argv) > 1 else pathlib.Path(__file__).resolve().parents[2]
    problems, sets = check(root)
    for problem in problems:
        print(problem)
    if problems:
        print(f"{len(problems)} problem(s)")
        return 1
    print(f"the scenario pack, the RCMIP inputs and {sets} golden sets match their checksums")
    return 0


if __name__ == "__main__":
    sys.exit(main())
