"""Offline CMIP6 acquisition fixtures. Run with python pipeline/test_heat_sources.py."""

import hashlib
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from urllib.error import HTTPError

import numpy as np
import xarray as xr

import heat_sources as sources

PATTERNS = Path(__file__).resolve().parents[1] / "app/static/packs/patterns"


def store(root: Path, pin: dict, variable: str) -> dict[str, bytes]:
    """Tiny native grid. Reverse the stored months to test ordering before hashing."""
    start, end = pin["years"]
    dates = np.arange(f"{start}-01", f"{end + 1}-01", dtype="datetime64[M]").astype("datetime64[s]")
    time = np.arange(len(dates), dtype="float32")
    field = np.broadcast_to((time / 100 + (270 if variable == "tas" else 50))[:, None, None], (len(time), 2, 4))
    if variable == "tas":
        pin["sha256"] = hashlib.sha256(field.astype("<f4").tobytes()).hexdigest()
    data = xr.Dataset(
        data_vars={
            variable: (("time", "lat", "lon"), field[::-1], {"units": sources.UNITS[variable]}),
            "lat_bnds": (("lat", "bnds"), [[-90.0, 0.0], [0.0, 90.0]]),
        },
        coords={"time": dates[::-1], "lat": [-45.0, 45.0], "lon": [45.0, 135.0, 225.0, 315.0]},
        attrs={
            "license": pin["licence_in_file"], "source_id": pin["model"], "variant_label": pin["member"],
            "experiment_id": pin["experiment"], "grid_label": pin["url"].split("/")[-3],
            "variable_id": variable, "table_id": "Amon", "tracking_id": "\n".join(pin["tracking_id"]),
        },
    )
    url = pin["url"].replace("/Amon/tas/", f"/Amon/{variable}/")
    with tempfile.TemporaryDirectory(dir=root) as temp:
        data.to_zarr(temp, mode="w", consolidated=True, zarr_format=2)
        return {url + p.relative_to(temp).as_posix(): p.read_bytes() for p in Path(temp).rglob("*") if p.is_file()}


class Acquisition(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.cache = self.root / "cache"
        self.patterns = self.root / "patterns"
        self.patterns.mkdir()
        self.manifest = self.patterns / "manifest.json"
        self.pairs = sources._pins(PATTERNS)[:2]
        selection = patch.object(sources.existing, "MODELS", sources.existing.MODELS[:2])
        selection.start()
        self.addCleanup(selection.stop)
        vocabulary, self.web = {}, {}
        for pair in self.pairs:
            for pin in pair:
                title = pin["attribution"].split("). ", 1)[1].split(". Version")[0]
                self.web["https://api.datacite.org/dois/" + pin["doi"]] = json.dumps({"data": {"attributes": {
                    "doi": pin["doi"].lower(), "titles": [{"title": title}],
                    "rightsList": [{"rightsIdentifier": pin["licence"].lower()}],
                }}}).encode()
                vocabulary[pin["model"]] = {"license_info": {
                    "id": "CC BY 4.0", "history": "CC BY-SA 4.0 relaxed to CC BY 4.0",
                }}
        self.web[sources.existing.VOCABULARY] = json.dumps({"source_id": vocabulary}).encode()
        self.save_pins()

    def save_pins(self):
        self.manifest.write_text(json.dumps({
            "name": "patterns",
            "models": [{"id": p["model"], "member": p["member"]} for p, _ in self.pairs],
            "sources": [p for pair in self.pairs for p in pair],
        }))

    def test_acquire_once_replay_twice_and_detect_corruption(self):
        for pair in self.pairs:
            for pin in pair:
                for variable in sources.UNITS:
                    self.web.update(store(self.root, pin, variable))
        self.save_pins()
        missing = self.pairs[1][1]["url"].replace("/tas/", "/hurs/") + ".zmetadata"
        seen = set()

        def read(url):
            self.assertNotIn(url, seen)
            seen.add(url)
            if url == missing:
                raise HTTPError(url, 404, "not found", {}, None)
            return self.web[url]

        with patch.object(sources, "_get", side_effect=read):
            sources.acquire(self.cache, self.patterns, "2027-01-01")
            with self.assertRaisesRegex(ValueError, "empty"):
                sources.acquire(self.cache, self.patterns, "2027-01-01")
        with patch.object(sources, "_get", side_effect=AssertionError("network during offline build")):
            first, second = (list(sources.models(self.cache, self.patterns)) for _ in range(2))
        self.assertEqual(len(first), 2)
        for (index, runs, records, omission), (_, replay, records2, omitted2) in zip(first, second, strict=True):
            self.assertEqual((records, omission), (records2, omitted2))
            self.assertEqual(len(runs), 4 if index == 0 else 2)
            for record in records:
                key = record["variable"], record["experiment"]
                self.assertEqual(runs[key]["data"].shape, (240, 2, 4))
                self.assertTrue(np.all(np.diff(runs[key]["data"][:, 0, 0]) > 0))
                self.assertEqual(runs[key]["days"][13], 29 if key[1] == "historical" else 28)
                np.testing.assert_array_equal(runs[key]["data"], replay[key]["data"])
                self.assertEqual(record["retrieved"], "2027-01-01")
                self.assertEqual(record["licence"], "CC-BY-4.0")
                self.assertIn(record["doi"], record["attribution"])
                if key[0] == "hurs":
                    self.assertEqual(record["sha256"], hashlib.sha256(runs[key]["data"]).hexdigest())
            if index == 0:
                self.assertIsNone(omission)
            else:
                self.assertIn(missing, omission["reason"])
                self.assertEqual(omission["variable"], "hurs")
                self.assertEqual(set(runs), {("tas", e) for e in sources.EXPERIMENTS})
        chunk = self.cache / "0-tas-historical.npz"
        chunk.write_bytes(chunk.read_bytes()[:-1])
        with self.assertRaisesRegex(ValueError, "slice checksum"):
            list(sources.models(self.cache, self.patterns))
        self.manifest.write_text(self.manifest.read_text() + "\n")
        with self.assertRaisesRegex(ValueError, "another patterns manifest"):
            list(sources.models(self.cache, self.patterns))
        (self.cache / "index.json").write_text("{}")
        with self.assertRaisesRegex(ValueError, "index checksum"):
            list(sources.models(self.cache, self.patterns))

    def test_humidity_pins_are_independent_of_temperature_releases(self):
        # Use all committed pins, independent of the two-model network fixture.
        manifest = json.loads((PATTERNS / "manifest.json").read_bytes())
        self.assertEqual({m["id"] for m in manifest["models"]}, sources.HURS.keys())
        for pin in manifest["sources"]:
            if pin.get("variable") != "tas":
                continue
            release = sources.variable_pin(pin, "hurs")
            expected = "v20190815" if pin["model"] == "MPI-ESM1-2-LR" else pin["version"]
            self.assertEqual(release["version"], expected)
            self.assertEqual(release["url"], pin["url"].replace("/tas/", "/hurs/").replace(pin["version"], expected))
            self.assertIn(f"Version {expected[1:]}.", release["attribution"])
            self.assertEqual(release["doi"], pin["doi"])
            with patch.object(sources, "_get", side_effect=HTTPError("fixture", 404, "missing", {}, None)) as fetch:
                self.assertIsNone(sources._metadata(pin, "hurs")[1])
                fetch.assert_called_once_with(release["url"] + ".zmetadata")

    def test_refusal_rate_limit_and_missing_temperature_stop_without_retry(self):
        for code, variable in ((403, "hurs"), (429, "hurs"), (500, "hurs"), (404, "tas")):
            with self.subTest(code=code):
                with patch.object(sources, "_get", side_effect=HTTPError("fixture", code, "failure", {}, None)) as fetch:
                    with self.assertRaises(HTTPError):
                        sources._metadata(self.pairs[0][0], variable)
                self.assertEqual(fetch.call_count, 1)

    def test_mismatched_doi_terms_stop_before_zarr(self):
        pin = self.pairs[0][0]
        doi_url = "https://api.datacite.org/dois/" + pin["doi"]
        self.web[doi_url] = self.web[doi_url].replace(b"cc-by-4.0", b"cc-by-nc-4.0")
        with patch.object(sources, "_get", side_effect=self.web.__getitem__) as fetch:
            with self.assertRaisesRegex(ValueError, "licences"):
                sources.acquire(self.cache, self.patterns, "2027-01-01")
            self.assertEqual(fetch.call_count, 2)
        self.assertFalse((self.cache / "index.json").exists())

    def test_changed_controlled_vocabulary_is_refused(self):
        pin = self.pairs[0][0]
        vocabulary = json.loads(self.web[sources.existing.VOCABULARY])["source_id"]
        vocabulary[pin["model"]]["license_info"]["id"] = "CC0 1.0"
        with patch.object(sources, "_get", side_effect=self.web.__getitem__):
            with self.assertRaisesRegex(ValueError, "licences"):
                sources._rights(pin, vocabulary)

    def test_mismatched_pin_fails_before_acquisition(self):
        self.pairs[0][0]["url"] += "another/"
        self.save_pins()
        with patch.object(sources, "_get", side_effect=AssertionError):
            with self.assertRaisesRegex(ValueError, "invalid tas"):
                sources.acquire(self.cache, self.patterns, "2027-01-01")

    def test_unexpected_file_metadata_is_refused(self):
        pin = self.pairs[0][0]
        url = pin["url"].replace("/tas/", "/hurs/") + ".zmetadata"
        metadata = store(self.root, pin, "hurs")[url]
        for key, wrong in (("source_id", "other"), ("variant_label", "r2i1p1f1"), ("grid_label", "gr"),
                           ("experiment_id", "ssp585"), ("license", "new terms"), ("units", "1")):
            with self.subTest(key=key):
                record = json.loads(metadata)
                record["metadata"]["hurs/.zattrs" if key == "units" else ".zattrs"][key] = wrong
                with patch.object(sources, "_get", return_value=json.dumps(record).encode()):
                    with self.assertRaises(ValueError):
                        sources._metadata(pin, "hurs")

    def test_missing_or_duplicate_month_is_not_an_omission(self):
        pin = self.pairs[0][0]
        time = np.arange("1995-01", "2015-01", dtype="datetime64[M]").astype("datetime64[s]")
        for dates in (time[1:], np.append(time, time[-1])):
            with self.assertRaisesRegex(ValueError, "missing or duplicate month"):
                sources._extract(xr.Dataset(coords={"time": dates}), pin, "hurs")

    def test_rejects_bad_chunk_metadata_before_fetching(self):
        pin = self.pairs[0][0]
        url = pin["url"]
        metadata = json.loads(store(self.root, pin, "tas")[url + ".zmetadata"])["metadata"]
        metadata["time/.zarray"]["chunks"] = [0]
        with patch.object(sources, "_get", side_effect=AssertionError):
            with self.assertRaisesRegex(ValueError, "shape or chunk size"):
                sources._local_store(self.root, url, metadata, "tas")

    def test_missing_chunk_and_mismatched_series_are_errors(self):
        pin = self.pairs[0][0]
        web = store(self.root, pin, "tas")
        with patch.object(sources, "_get", side_effect=web.__getitem__):
            url, meta = sources._metadata(pin, "tas")
            pin["sha256"] = "0" * 64
            with self.assertRaisesRegex(ValueError, "differs from patterns"):
                sources._download(self.root, 0, pin, "tas", url, meta, "fixture", "2027-01-01")
            del web[url + "tas/0.0.0"]
            with self.assertRaises(KeyError):
                sources._download(self.root, 0, pin, "tas", url, meta, "fixture", "2027-01-01")


if __name__ == "__main__":
    unittest.main()
