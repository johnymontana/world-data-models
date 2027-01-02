"""Offline checks of the release description and downloader. Standard library only."""

import contextlib
import hashlib
import io
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch
import zipfile

from calibration import HERE, load_calibration, sha256, sources_dir
import fetch_sources


class Calibration(unittest.TestCase):
    def test_default_and_explicit_release_agree(self):
        config = load_calibration("1.4.1")
        self.assertEqual(load_calibration(), config)
        self.assertEqual(sources_dir(config), HERE / ".sources")
        for args in ([], ["--calibration", "1.4.1"]):
            with patch.object(sys, "argv", ["fetch_sources.py", *args]):
                with patch.object(fetch_sources, "fetch") as fetch:
                    fetch_sources.main()
                    fetch.assert_called_once_with(config, HERE / ".sources")

    def test_pins_match_the_published_pack(self):
        config = load_calibration("1.4.1")
        manifest = json.loads((HERE.parents[1] / "packs/scenarios/manifest.json").read_text())
        files = {entry["path"]: entry["source"] for entry in manifest["files"]}
        names = config["pack_files"]
        sources = config["sources"]
        doi = f"10.5281/zenodo.{config['record']}"
        self.assertEqual(files[names["posterior"]]["doi"], doi)
        self.assertEqual(
            files[names["posterior"]]["upstream_sha256"], sources["posterior"]["sha256"]
        )
        self.assertEqual(
            files[names["species"]][0]["upstream_sha256"], config["default_species"]["sha256"]
        )
        scenarios = [names["scenario"].format(scenario=s) for s in config["scenarios"]]
        for name in [names["history"], *scenarios]:
            self.assertEqual(files[name]["doi"], doi)
            self.assertEqual(files[name]["upstream_sha256"], sources["emissions"]["sha256"])
            self.assertEqual(files[name]["file_in_archive"], sources["emissions"]["member"])
        self.assertEqual(files[names["forcing"]]["files_in_archive"], {
            sources[k]["member"]: sources[k]["sha256"] for k in ["solar", "volcanic"]
        })

    def test_bad_release_or_paths_fail_before_fetch(self):
        with tempfile.TemporaryDirectory() as tmp:
            for version in ["0.0.0", "../1.4.1", "1.4.1.json", ""]:
                with self.assertRaises(ValueError):
                    load_calibration(version, Path(tmp))
            for path, value in [
                (["version"], "0.0.1"),
                (["recipe"], "unknown"),
                (["record"], "1/2"),
                (["record"], "9999999"),
                (["rcmip", "record"], "9999999"),
                (["observations_through"], 2500),
                (["pack"], ".."),
                (["pack_files", "scenario"], "../{scenario}.csv"),
                (["sources", "ch4", "name"], "../config"),
                (["sources", "solar", "sha256"], "unknown"),
                (["start_year"], 2100),
                (["golden", "scenarios"], ["missing"]),
                (["golden", "stochastic_members"], [1]),
                (["golden", "members", "2.3"], [0, 841]),
                (["golden", "warming_periods"], [[2000, 2300]]),
            ]:
                config = load_calibration()
                target = config
                for key in path[:-1]:
                    target = target[key]
                target[path[-1]] = value
                (Path(tmp) / "1.4.1.json").write_text(json.dumps(config))
                with self.subTest(path=path), self.assertRaises(ValueError):
                    load_calibration("1.4.1", Path(tmp))

    def test_pinned_downloads_range_reads_and_cache_use_local_fixtures(self):
        config = load_calibration()
        config.update(version="0.0.1", record="1234", archive="fixture.zip")
        self.assertEqual(sources_dir(config), HERE / ".sources/0.0.1")
        whole = {}
        archive = io.BytesIO()
        sources = [*config["sources"].values(), config["rcmip"]]
        base = "https://zenodo.org/api/records"
        with zipfile.ZipFile(archive, "w", zipfile.ZIP_DEFLATED) as z:
            for source in sources:
                data = source["name"].encode()
                source["sha256"] = hashlib.sha256(data).hexdigest()
                if "member" in source:
                    z.writestr(source["member"], data)
                else:
                    record = source.get("record", "1234")
                    whole[f"{base}/{record}/files/{source['name']}/content"] = data

        def read_fixture(url, byte_range=None):
            if byte_range is None:
                return whole.pop(url)
            self.assertEqual(url, f"{base}/1234/files/fixture.zip/content")
            start, end = byte_range
            return archive.getvalue()[start : end + 1]

        with (
            tempfile.TemporaryDirectory() as tmp,
            contextlib.redirect_stdout(io.StringIO()),
            patch.object(fetch_sources, "http_get", side_effect=read_fixture) as get,
            patch.object(fetch_sources, "zip_size", return_value=len(archive.getvalue())) as size,
        ):
            dest = Path(tmp)
            fetch_sources.fetch(config, dest)
            self.assertFalse(whole)
            for source in sources:
                self.assertEqual(sha256(dest / source["name"]), source["sha256"])
            get.reset_mock()
            fetch_sources.fetch(config, dest)
            get.assert_not_called()
            size.assert_called_once()

    def test_corrupt_response_is_never_cached_or_retried(self):
        with tempfile.TemporaryDirectory() as tmp:
            with patch.object(fetch_sources, "http_get", return_value=b"bad") as get:
                with self.assertRaisesRegex(RuntimeError, "SHA-256 mismatch"):
                    fetch_sources.fetch(load_calibration(), Path(tmp))
                get.assert_called_once()
            self.assertEqual(list(Path(tmp).iterdir()), [])


if __name__ == "__main__":
    unittest.main()
