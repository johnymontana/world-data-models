#!/usr/bin/env python3
"""Check the scenario pack and the golden files against their recorded hashes.

The tests check values for a few members and scenarios only, so a damaged value
elsewhere in the pack would pass them. This checks every byte:

* ``packs/scenarios``: each file has the size and SHA-256 its ``manifest.json``
  gives, no listed file is missing and no data file is unlisted;
* ``validation/fair/golden/*``: each data file has the SHA-256 in
  ``index.json``, and the pack it was made from is the pack that is here.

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


def check_golden(golden: pathlib.Path, pack: pathlib.Path) -> list[str]:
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
    for path in sorted(pack.glob("*.csv")):
        if path.name not in made_from:
            problems.append(f"{path}: not among the inputs recorded in {where}")
    return problems


def check(root: pathlib.Path) -> tuple[list[str], int]:
    """Problems found, and the number of golden sets looked at."""
    pack = root / "packs" / "scenarios"
    problems = check_pack(pack)
    sets = sorted((root / "validation" / "fair" / "golden").glob("*/index.json"))
    if not sets:
        problems.append("no golden sets found")
    for index in sets:
        problems += check_golden(index.parent, pack)
    return problems, len(sets)


def main() -> int:
    root = pathlib.Path(sys.argv[1]) if len(sys.argv) > 1 else pathlib.Path(__file__).resolve().parents[2]
    problems, sets = check(root)
    for problem in problems:
        print(problem)
    if problems:
        print(f"{len(problems)} problem(s)")
        return 1
    print(f"the scenario pack and {sets} golden sets match their checksums")
    return 0


if __name__ == "__main__":
    sys.exit(main())
