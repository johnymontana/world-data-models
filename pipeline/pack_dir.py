"""Replacing a pack directory without touching anything else. Standard library only."""

from __future__ import annotations

import json
import shutil
from pathlib import Path

# About the pack and not part of its data, so a manifest does not list it. Most are written by hand, so a build does not remove it.
README = "README.md"


def check_replaceable(out: Path, name: str) -> None:
    """Exit unless `out` is absent, empty, or holds the pack `name` and nothing besides the files its manifest lists and a README.md."""
    if not out.exists():
        return
    if not out.is_dir():
        raise SystemExit(f"{out} is not a directory")
    if not any(out.iterdir()):
        return
    path = out / "manifest.json"
    try:
        manifest = json.loads(path.read_text(encoding="utf-8"))
        if manifest["name"] != name:
            raise SystemExit(f"{out} holds the pack {manifest['name']!r}, not {name!r}; nothing was changed")
        listed = {"manifest.json", README, *(f["file"] for f in manifest["files"])}
    except (OSError, ValueError, KeyError, TypeError) as err:
        raise SystemExit(f"{out} is not empty and has no manifest of the pack {name!r}; nothing was changed ({err!r})") from err
    extra = sorted(p.relative_to(out).as_posix() for p in out.rglob("*") if (p.is_symlink() or not p.is_dir()) and p.relative_to(out).as_posix() not in listed)
    if extra:
        raise SystemExit(f"{out} holds {len(extra)} files its manifest does not list, first {extra[0]}; nothing was changed")


def clear_pack(out: Path, name: str) -> None:
    """Empty the pack directory except for its README.md, checked again first because a build can take long after the first check."""
    check_replaceable(out, name)
    out.mkdir(parents=True, exist_ok=True)
    for path in out.iterdir():
        if path.is_dir() and not path.is_symlink():
            shutil.rmtree(path)
        elif path.name != README:
            path.unlink()


def pack_files(out: Path) -> list[Path]:
    """The files a manifest lists: all that was built, without the manifest and the README.md."""
    return sorted(p for p in out.rglob("*") if p.is_file() and p not in (out / "manifest.json", out / README))
