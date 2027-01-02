"""Offline integration checks for the heat-climatology commands.

The annual reference, native fields and daily temperatures below are synthetic.
Only the map's input identities, grid and encoding come from the repository.
"""

import calendar
import gzip
import hashlib
import io
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch
from urllib.error import HTTPError

import numpy as np
import zarr

import build_heat_pack as heat
import heat_era5 as era5
from test_heat_baseline import daily_csv, dataset


def sha(data):
    return hashlib.sha256(data).hexdigest()


def cli(*args):
    with patch.object(sys, "argv", ["build_heat_pack.py", *map(str, args)]):
        heat.main()


PRODUCT = {
    "id": heat.ERA, "sci:doi": heat.DOI, "license": "CC-BY-4.0",
    "links": [{"rel": "license", "id": "cc-by"}],
    "title": "Synthetic monthly means", "updated": "2026-01-01",
}


def monthly_inputs(cache):
    """Twenty annual NetCDF containers, with one saturated layer per calendar month."""
    cache.mkdir()
    files = []
    for year in era5.YEARS:
        path = cache / f"{year}.nc"
        values = np.arange(12)[:, None, None] + 8.004
        dataset(year, values, values).to_netcdf(path, engine="h5netcdf")
        files.append(era5.file_record(path, year))
    record = {"dataset": heat.ERA, "retrieved": "2027-01-02", "files": files}
    (cache / "era5.json").write_text(json.dumps(record))


def model_inputs(cache, patterns):
    """Ten tiny native grids. One member has no humidity, the other nine split 6 to 3."""
    cache.mkdir()
    patterns.mkdir()
    original = json.loads((heat.PATTERNS / "manifest.json").read_bytes())
    annual = {"name": "patterns", "grid": original["grid"], "period": original["period"],
              "files": [], "sources": [], "models": []}

    def reference(name, data):
        path = patterns / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
        annual["files"].append({"file": name, "bytes": len(data), "sha256": sha(data)})

    prefix = "tas-patterns.zarr/pattern/"
    reference(prefix + "zarr.json", (heat.PATTERNS / prefix / "zarr.json").read_bytes())
    chunk = gzip.compress(np.full((180, 288), 1000, dtype="<i2").tobytes(), mtime=0)
    models = []
    for index, pair in enumerate(heat.cmip._pins(heat.PATTERNS)):
        model = pair[0]["model"]
        annual["models"].append({"id": model, "member": pair[0]["member"], "warming_between_periods_degC": 4})
        reference(prefix + f"c/{index}/0/0", chunk)
        omission = {"model": model, "variable": "hurs", "reason": "No humidity fixture"} if index == 9 else None
        records = []
        for var in (["tas"] if omission else ["tas", "hurs"]):
            for pin in pair:
                experiment = pin["experiment"]
                first, last = heat.patterns.PERIODS[experiment]
                days = [calendar.monthrange(y, m)[1] for y in range(first, last + 1) for m in range(1, 13)]
                data = np.full((240, 2, 2), 280 if var == "tas" else 50, dtype="<f4")
                if experiment == "ssp585":
                    data += -4 if var == "hurs" and index < 3 else 4
                    if var == "tas" and index == 0:
                        # January and March have equal weights. Preserve the 4 K annual mean.
                        data[0::12] -= 5
                        data[2::12] += 5
                path = cache / f"{index}-{var}-{experiment}.npz"
                np.savez(path, data=data, days=days, lat=[-90, 0, 90], lon=[0, 180, 360])
                entry = dict(pin, variable=var, url=pin["url"].replace("/tas/", f"/{var}/"),
                             sha256=sha(data), slice_sha256=sha(path.read_bytes()))
                if var == "tas":
                    annual["sources"].append(entry)
                records.append(entry)
        models.append({"sources": records, "omission": omission})
    manifest = json.dumps(annual).encode()
    (patterns / "manifest.json").write_bytes(manifest)
    index = json.dumps({"models": models, "patterns_sha256": sha(manifest)}).encode()
    (cache / "index.json").write_bytes(index)
    (cache / "index.sha256").write_text(sha(index))


class HeatPack(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.cache = self.root / "cache"
        self.out = self.root / "heat-climatology"
        self.patterns = self.root / "patterns"
        self.network = self.enterContext(patch("urllib.request.urlopen", side_effect=AssertionError("network")))

    def prepare(self):
        daily = self.root / "days.csv"
        pin = daily_csv(daily, lambda day: day.month + 7.004)
        self.enterContext(patch.object(heat.baseline, "PULSE_PIN", pin))
        self.enterContext(patch.object(heat.baseline, "SPACING", 90))
        with patch("urllib.request.urlopen", side_effect=[
            io.BytesIO(json.dumps(PRODUCT).encode()), io.BytesIO(daily.read_bytes()),
        ]) as fetch:
            cli("public", self.cache)
            self.assertEqual([c.args[0] for c in fetch.call_args_list], [heat.CATALOGUE, heat.baseline.PULSE_URL])
        monthly_inputs(self.cache / "era5")
        model_inputs(self.cache / "cmip6", self.patterns)

    def test_two_complete_builds_match_and_every_cell_decodes(self):
        self.prepare()
        other = self.root / "second"
        for destination in (self.out, other):
            heat.build(self.cache, destination, self.patterns)
        self.network.assert_not_called()

        def contents(root):
            return {p.relative_to(root).as_posix(): p.read_bytes() for p in root.rglob("*") if p.is_file()}

        first = contents(self.out)
        self.assertEqual(first, contents(other))
        self.assertLessEqual(sum(map(len, first.values())), 120_000_000)
        manifest = json.loads(first.pop("manifest.json"))
        self.assertIn("Monthly means hide", first.pop("README.md").decode())
        self.assertEqual(len(first), 1 + 6 * (1 + 12))  # Group, arrays and monthly chunks.
        self.assertEqual(set(first), {item["file"] for item in manifest["files"]})
        self.assertEqual(len(first), len(manifest["files"]))
        self.assertEqual(manifest["bytes"], sum(map(len, first.values())))
        self.assertEqual(manifest["sha256"], sha("\n".join(
            f"{name}:{sha(data)}" for name, data in sorted(first.items())
        ).encode()))
        self.assertEqual(len(manifest["checks"]["annual"]), 10)
        for model in manifest["checks"]["annual"]:
            self.assertEqual(model["baseline_month_days"][1], 565)
            self.assertEqual(model["future_month_days"][1], 564)
            self.assertEqual(model["annual_max_abs_error"], 0)
            self.assertEqual(model["annual_tolerance"], 0.001)
        check = manifest["checks"]["baseline"]
        self.assertAlmostEqual(check["max_abs_error_degC"], 0.004)
        self.assertEqual(check["tolerance_degC"], 0.05)
        self.assertEqual(len(manifest["omitted"]), 1)
        omitted = manifest["omitted"][0]["model"]
        self.assertIn("Contains modified Copernicus", manifest["attribution"])
        self.assertEqual(manifest["dimensions"], ["month", "lat", "lon"])
        self.assertEqual(manifest["period"], {
            "baseline": [1995, 2014], "future": [2081, 2100], "scenario": "ssp585",
        })
        self.assertEqual(manifest["fields"], {
            "tas": {"unit": "degC", "step": 0.01},
            "hurs": {"unit": "%", "step": 0.01},
            "tas_change": {"unit": "degC degC-1", "step": 0.001},
            "hurs_change": {"unit": "percentage points degC-1", "step": 0.001},
            "tas_agree": {"unit": "1", "step": 0.0001},
            "hurs_agree": {"unit": "1", "step": 0.0001},
        })
        for entry in manifest["files"]:
            name = entry["file"]
            self.assertEqual((entry["bytes"], entry["sha256"]), (len(first[name]), sha(first[name])))
            self.assertTrue(entry["attribution"])
            self.assertEqual(entry["licence"], "CC-BY-4.0")
            self.assertEqual(entry["licence_url"], heat.CC_BY)
            refs = [manifest["sources"][i] for i in entry["source_indices"]]
            self.assertTrue(refs)
            for key, field in (("source", "url"), ("doi", "doi"), ("version", "version")):
                self.assertEqual(entry[key], [s[field] for s in refs])
            array = name.split("/")[1]
            if array in ("tas", "hurs"):
                self.assertEqual(entry["doi"], [heat.DOI])
            elif array.startswith("hurs_"):
                self.assertEqual(len(refs), 9 * 4)
                self.assertNotIn(omitted, {s["model"] for s in refs})
            elif array.startswith("tas_"):
                self.assertEqual(len(refs), 10 * 2)
                self.assertEqual({s["variable"] for s in refs}, {"tas"})

        expected = {
            "tas": np.arange(8, 20), "hurs": [100] * 12,
            "tas_change": [0.875, 1, 1.125] + [1] * 9, "tas_agree": [0.9] + [1] * 11,
            "hurs_change": [0.333] * 12, "hurs_agree": [0.6667] * 12,
        }
        self.assertEqual(manifest["zarr_format"], 3)
        self.assertEqual(manifest["store"], "monthly.zarr")
        group = zarr.open_group(self.out / manifest["store"], mode="r")
        self.assertEqual(set(group.array_keys()), set(expected))
        self.assertEqual(set(manifest["fields"]), set(expected))
        for name, values in expected.items():
            array = group[name]
            self.assertEqual(array.shape, (12, 180, 288))
            self.assertEqual(array.chunks, (1, 180, 288))
            spec = manifest["fields"][name]
            self.assertEqual(array.attrs["units"], spec["unit"])
            raw = array[:]
            for month, value in enumerate(values):
                chunk = first[f"monthly.zarr/{name}/c/{month}/0/0"]
                self.assertEqual(chunk[4:8], bytes(4))
                steps = np.frombuffer(gzip.decompress(chunk), dtype="<i2")
                self.assertEqual(steps.size, 180 * 288)
                np.testing.assert_array_equal(steps, round(value / spec["step"]))
                np.testing.assert_array_equal(raw[month], np.float32(value))

    def test_input_corruption_and_oversize_cannot_publish(self):
        self.prepare()
        with patch.object(heat, "LIMIT", 1), self.assertRaisesRegex(ValueError, "over 1"):
            heat.build(self.cache, self.out, self.patterns)
        self.assertFalse(self.out.exists())
        (self.cache / "cmip6/0-tas-historical.npz").write_bytes(b"damaged")
        with self.assertRaisesRegex(ValueError, "slice checksum"):
            heat.build(self.cache, self.out, self.patterns)
        self.assertFalse(self.out.exists())

    def test_readback_rejects_one_wrong_cell_and_unphysical_humidity(self):
        daily = self.root / "days.csv"
        pin = daily_csv(daily, lambda day: 0)
        fields = {k: np.zeros(heat.SHAPE) for k in heat.FIELDS}
        store = self.root / "monthly.zarr"
        fields["hurs"][-1, -1, -1] = 100.01
        heat.write_fields(store, fields)
        with patch.object(heat.baseline, "PULSE_PIN", pin), self.assertRaisesRegex(ValueError, "humidity"):
            heat.read_back(store, fields, daily)
        fields["hurs"][-1, -1, -1] = 100
        with self.assertRaisesRegex(ValueError, "decoded values differ"):
            heat.read_back(store, fields, daily)

    def test_public_refusal_or_changed_terms_stops_before_fetching_daily_values(self):
        for response in [HTTPError("fixture", 403, "refused", {}, None), HTTPError("fixture", 429, "limit", {}, None),
                         io.BytesIO(json.dumps(dict(PRODUCT, license="unverified")).encode())]:
            target = self.root / str(id(response))
            with patch("urllib.request.urlopen", side_effect=[response]) as fetch, self.assertRaises((HTTPError, ValueError)):
                cli("public", target)
            fetch.assert_called_once_with(heat.CATALOGUE, timeout=60)
            self.assertFalse((target / "public/retrieved").exists())

    def test_models_cli_stops_on_rate_limit_without_recording_an_index(self):
        self.network.side_effect = HTTPError("fixture", 429, "limit", {}, None)
        with self.assertRaises(HTTPError):
            cli("models", self.cache)
        self.network.assert_called_once_with(heat.existing.VOCABULARY, timeout=120)
        self.assertFalse((self.cache / "cmip6/index.json").exists())

    def test_cli_never_overwrites_an_existing_destination(self):
        self.out.mkdir()
        marker = self.out / "untouched"
        marker.write_text("existing")
        with self.assertRaises(FileExistsError):
            cli("build", self.cache, self.out)
        self.assertEqual(marker.read_text(), "existing")


if __name__ == "__main__":
    unittest.main()
