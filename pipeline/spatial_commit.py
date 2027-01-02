"""Identify the spatially-relate code used by the atlas and pattern builders."""

import json
import os
import subprocess
import tempfile
from pathlib import Path


def checked_commit(*extensions: str) -> str:
    """Build from a clean checkout, then check the extensions that Relate will run."""
    if not (checkout := os.environ.get("SPATIAL_REPO")):
        raise SystemExit("set SPATIAL_REPO to the spatially-relate checkout")
    repo = Path(checkout).resolve()
    home = Path(os.environ.get("SPATIAL_CONFIG_HOME") or os.environ.get("XDG_CONFIG_HOME") or Path.home() / ".config")

    def git(*args: str) -> str:
        return subprocess.check_output(["git", *args], cwd=repo, text=True).strip()

    def clean_head() -> str:
        if git("status", "--porcelain", "--untracked-files=normal"):
            raise SystemExit(f"{repo} has uncommitted changes")
        return git("rev-parse", "HEAD")

    if Path(git("rev-parse", "--show-toplevel")).resolve() != repo:
        raise SystemExit(f"SPATIAL_REPO must name the root of the checkout, got {repo}")
    commit = clean_head()
    # A restored target cache can be newer than the checked-out source even
    # when its code is older. Start with empty build and output directories.
    with tempfile.TemporaryDirectory(prefix="check-spatial-") as tmp:
        target = Path(tmp).resolve()
        command = ["cargo", "build", "--release", "--locked", "--target-dir", str(target),
                   "--message-format=json-render-diagnostics"]
        for name in extensions:
            command.extend(["-p", name])
        output = subprocess.check_output(command, cwd=repo, text=True, env={**os.environ, "CARGO_BUILD_BUILD_DIR": str(target)})
        built = {
            artifact["target"]["name"]: Path(artifact["executable"])
            for artifact in map(json.loads, output.splitlines())
            if artifact["reason"] == "compiler-artifact" and artifact.get("executable") and not artifact.get("fresh")
        }
        for name in extensions:
            binary = target / "release" / name
            if built.get(name) != binary:
                raise SystemExit(f"Cargo did not build {binary} in the expected location")
            directory = home / "relate" / "extensions" / name
            manifest = directory / "extension.json"
            installed = directory / name
            if not manifest.is_file() or json.loads(manifest.read_text()).get("executable") != name:
                raise SystemExit(f"expected {manifest} to name the {name} executable")
            if not installed.is_file() or installed.read_bytes() != binary.read_bytes():
                raise SystemExit(f"the installed {name} is not the one built in {repo}")
    if clean_head() != commit:
        raise SystemExit(f"HEAD changed during the build in {repo}")
    return commit


if __name__ == "__main__":
    # The atlas shell script captures only the commit on stdout.
    print(checked_commit("geo-import", "geo-enrich"))
