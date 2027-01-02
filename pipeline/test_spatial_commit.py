"""python3 pipeline/test_spatial_commit.py — local Git checkout and a stand-in for Cargo."""

import json
import os
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from spatial_commit import checked_commit

# Each executable contains the source as it stood when built. Like Cargo, use
# --target-dir ahead of CARGO_TARGET_DIR and report where the binary was put.
CARGO = """#!/usr/bin/env python3
import json, os, subprocess, sys
from pathlib import Path

args = sys.argv[1:]
assert args[0] == 'build' and '--release' in args and '--locked' in args
assert '--message-format=json-render-diagnostics' in args
target = Path(args[args.index('--target-dir') + 1] if '--target-dir' in args else os.environ['CARGO_TARGET_DIR'])
for i, arg in enumerate(args):
    if arg != '-p':
        continue
    name = args[i + 1]
    path = target / os.environ.get('CARGO_BUILD_TARGET', '') / 'release' / name
    path.parent.mkdir(parents=True, exist_ok=True)
    fresh = path.is_file() or os.environ.get('STALE_CACHE') == '1'
    if not fresh:
        path.write_bytes(Path('source').read_bytes())
    Path(os.environ['BUILD_LOG']).write_text(str(path) + ':' + ('cached' if fresh else path.read_text()))
    print(json.dumps({'reason': 'compiler-artifact', 'target': {'name': name}, 'executable': str(path), 'fresh': fresh}))
if os.environ.get('MOVE_HEAD'):
    subprocess.run(['git', 'switch', '-q', '--detach', 'HEAD^'], check=True)
"""


class SpatialCommit(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name).resolve()
        self.repo = root / "checkout"
        self.repo.mkdir()
        self.config = root / "config"
        self.installed = self.config / "relate/extensions"
        env = patch.dict(os.environ, {
            "PATH": str(root) + os.pathsep + os.environ["PATH"], "HOME": str(root), "GIT_CONFIG_NOSYSTEM": "1",
            "SPATIAL_REPO": str(self.repo), "SPATIAL_CONFIG_HOME": str(self.config),
            "BUILD_LOG": str(root / "log"), "CARGO_TARGET_DIR": str(root / "other"), "ATLAS_REPO": str(root / "no-download"),
        }, clear=True)
        env.start()
        self.addCleanup(env.stop)
        cargo = root / "cargo"
        cargo.write_text(CARGO)
        cargo.chmod(0o755)
        self.git("init", "-q")
        (self.repo / ".gitignore").write_text("/target/\n")
        self.commit("first")
        for name in ("geo-analyze", "geo-import", "geo-enrich"):
            directory = self.installed / name
            directory.mkdir(parents=True)
            (directory / "extension.json").write_text(json.dumps({"executable": name}))
            (directory / name).write_text("first")

    def git(self, *args):
        return subprocess.check_output(["git", *args], cwd=self.repo, text=True).strip()

    def commit(self, source):
        (self.repo / "source").write_text(source)
        self.git("add", "source", ".gitignore")
        self.git("-c", "user.name=fixture", "-c", "user.email=", "commit", "-qm", source)

    def test_pattern_rebuilds_after_checkout_even_with_an_older_source_timestamp(self):
        self.assertEqual(checked_commit("geo-analyze"), self.git("rev-parse", "HEAD"))
        cached = self.repo / "target/release/geo-analyze"
        cached.parent.mkdir(parents=True)
        cached.write_text("first")
        self.commit("second")
        os.utime(self.repo / "source", (1, 1))
        with self.assertRaisesRegex(SystemExit, "installed geo-analyze"):
            checked_commit("geo-analyze")
        self.assertEqual(cached.read_text(), "first")
        self.assertTrue(Path(os.environ["BUILD_LOG"]).read_text().endswith("/release/geo-analyze:second"))
        (self.installed / "geo-analyze/geo-analyze").write_text("second")
        self.assertEqual(checked_commit("geo-analyze"), self.git("rev-parse", "HEAD"))

    def test_atlas_refuses_one_stale_extension_before_loading_data(self):
        relate = self.repo.parent / "relate"
        package = Path(__file__).resolve().parents[1] / "app/package.json"
        os.environ["FIXTURE_VERSION"] = json.loads(package.read_text())["dependencies"]["@relate/relate-wasm"]
        relate.write_text("""#!/bin/sh
if [ "$1" = --version ]; then
    echo "Relate v$FIXTURE_VERSION"
else
    echo "geo-import v1"
    echo "geo-enrich v1"
fi
""")
        relate.chmod(0o755)
        checked_commit("geo-import", "geo-enrich")
        self.commit("second")
        (self.installed / "geo-import/geo-import").write_text("second")
        result = subprocess.run(["bash", Path(__file__).with_name("build_atlas.sh")], capture_output=True, text=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("installed geo-enrich", result.stderr)

    def test_reused_artifact_is_not_proof_of_a_build(self):
        os.environ["STALE_CACHE"] = "1"
        with self.assertRaisesRegex(SystemExit, "expected location"):
            checked_commit("geo-analyze")

    def test_a_cross_build_does_not_vouch_for_an_old_host_binary(self):
        checked_commit("geo-analyze")
        self.commit("second")
        os.environ["CARGO_BUILD_TARGET"] = "other-platform"
        with self.assertRaisesRegex(SystemExit, "expected location"):
            checked_commit("geo-analyze")

    def test_dirty_checkout_and_a_commit_change_during_the_build_are_refused(self):
        (self.repo / "source").write_text("changed")
        with self.assertRaisesRegex(SystemExit, "uncommitted"):
            checked_commit("geo-analyze")
        self.commit("first again")
        (self.installed / "geo-analyze/geo-analyze").write_text("first again")
        os.environ["MOVE_HEAD"] = "1"
        with self.assertRaisesRegex(SystemExit, "HEAD changed"):
            checked_commit("geo-analyze")

    def test_the_installed_manifest_must_run_the_binary_we_check(self):
        (self.installed / "geo-analyze/extension.json").write_text('{"executable": "other"}')
        with self.assertRaisesRegex(SystemExit, "extension.json"):
            checked_commit("geo-analyze")


if __name__ == "__main__":
    unittest.main()
