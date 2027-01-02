"""Offline checks of the monthly CMIP6 reduction against analytic native grids."""

import calendar
import gzip
import hashlib
import json
import tempfile
import unittest
from pathlib import Path

import numpy as np

import build_pattern_pack as existing
from heat_patterns import ANNUAL_TOLERANCE, HURS_STEP, TAS_STEP, _annual_steps, reduce_months, summarise

PATTERNS = Path(__file__).resolve().parents[1] / "app/static/packs/patterns"
ARRAY = "tas-patterns.zarr/pattern"
CHUNK = f"{ARRAY}/c/0/0/0"
META = f"{ARRAY}/zarr.json"
MODEL, _, MEMBER, *_ = existing.MODELS[0]


def constant_run(value):
    return {
        "data": np.full((240, 2, 2), value, dtype=np.float32),
        "days": np.full(240, 30.0),
        "lat": np.array([-90, 0, 90]),
        "lon": np.array([-90, 90, 270]),
        "attrs": {"source_id": MODEL, "variant_label": MEMBER},
    }


class Patterns(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.root = Path(work.name)
        self.runs = {
            ("tas", "historical"): constant_run(280),
            ("tas", "ssp585"): constant_run(284),
            ("hurs", "historical"): constant_run(50),
            ("hurs", "ssp585"): constant_run(54),
        }
        self.expected = np.full((180, 288), 1000, dtype="<i2")
        self.write_reference()

    def write_reference(self, warming=4.0):
        """Fixture with the real Zarr encoding and synthetic values."""
        manifest = {
            "name": "patterns",
            "period": {"baseline": [1995, 2014], "future": [2081, 2100], "scenario": "ssp585"},
            "models": [{"id": MODEL, "member": MEMBER, "warming_between_periods_degC": round(warming, 4)}],
            "files": [],
        }
        for name, data in [(META, (PATTERNS / META).read_bytes()), (CHUNK, gzip.compress(self.expected.tobytes(), mtime=0))]:
            path = self.root / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(data)
            manifest["files"].append({"file": name, "bytes": len(data), "sha256": hashlib.sha256(data).hexdigest()})
        (self.root / "manifest.json").write_text(json.dumps(manifest))

    def reduce(self):
        return reduce_months(self.runs, 0, self.root)

    def test_all_committed_annual_layers_match_their_hashes_and_global_normalisation(self):
        models = json.loads((PATTERNS / "manifest.json").read_bytes())["models"]
        self.assertEqual(len(models), len(existing.MODELS))
        for i, model in enumerate(models):
            with self.subTest(model=model["id"]):
                steps = _annual_steps(PATTERNS, i, model["warming_between_periods_degC"])
                # Same normalisation limit as the annual pattern builder.
                self.assertAlmostEqual(existing.global_mean(steps * existing.STEP), 1, delta=1e-4)

    def test_wrapping_and_division_by_annual_global_warming_for_both_variables(self):
        self.runs["tas", "ssp585"]["data"][:] = [282, 286]
        self.runs["hurs", "ssp585"]["data"][:] = [48, 54]
        self.expected[:] = 500
        self.expected[:, 72:216] = 1500
        self.write_reference()
        result = self.reduce()
        self.assertEqual(result["check"]["annual_max_abs_error"], 0)
        self.assertEqual(result["check"]["warming_between_periods_degC"], 4)
        self.assertEqual(result["check"]["annual_tolerance"], (TAS_STEP + existing.STEP) / 2)
        for variable, low, high in (("tas", .5, 1.5), ("hurs", -.5, 1)):
            values = result[variable]
            self.assertEqual(values.shape, (12, 180, 288))
            np.testing.assert_array_equal(values[:, :, :72], low)
            np.testing.assert_array_equal(values[:, :, 72:216], high)
            np.testing.assert_array_equal(values[:, :, 216:], low)

    def test_monthly_pattern_retains_the_seasonal_cycle_without_humidity(self):
        del self.runs["hurs", "historical"], self.runs["hurs", "ssp585"]
        self.runs["tas", "ssp585"]["data"][0::12] = 279
        self.runs["tas", "ssp585"]["data"][1::12] = 289
        result = self.reduce()
        self.assertIsNone(result["hurs"])
        np.testing.assert_array_equal(result["tas"][:, 0, 0], [-.25, 2.25, *([1.] * 10)])

    def test_gregorian_2100_and_daily_weights_within_months(self):
        for (variable, experiment), run in self.runs.items():
            first = 1995 if experiment == "historical" else 2081
            run["years"] = (first, first + 19)
            days = run["days"] = np.array([calendar.monthrange(y, m)[1] for y in range(first, first + 20) for m in range(1, 13)])
            if variable == "tas":
                run["data"][1::12] -= 60
            elif experiment == "ssp585":
                run["data"][days == 29] += 20
        correction = 60 * (565 / 7305 - 564 / 7304)
        warming = 4 + correction
        self.write_reference(warming)
        result = self.reduce()
        self.assertGreater(abs(4 / warming - 1), ANNUAL_TOLERANCE)
        self.assertAlmostEqual(result["check"]["max_abs_calendar_correction_degC"], correction)
        np.testing.assert_array_equal(result["tas"], 1)
        expected = (4 + 20 * 4 * 29 / 564) / warming
        self.assertAlmostEqual(result["hurs"][1, 0, 0], expected, delta=HURS_STEP / 2)

    def test_one_cell_outside_the_combined_packing_bound_stops_the_build(self):
        self.expected[-1, -1] += 2
        self.write_reference()
        with self.assertRaisesRegex(ValueError, "annual pattern"):
            self.reduce()

    def test_missing_and_tampered_references_fail(self):
        for name in (META, CHUNK, "manifest.json"):
            self.write_reference()
            (self.root / name).unlink()
            with self.assertRaises(FileNotFoundError):
                self.reduce()
        for name in (META, CHUNK):
            self.write_reference()
            path = self.root / name
            path.write_bytes(path.read_bytes()[::-1])
            with self.assertRaisesRegex(ValueError, "checksum"):
                self.reduce()

    def test_partial_inputs_and_mismatched_grids_are_rejected(self):
        hurs = self.runs.pop(("hurs", "historical"))
        with self.assertRaisesRegex(ValueError, "both hurs"):
            self.reduce()
        self.runs["hurs", "historical"] = hurs
        hurs["days"][0] = 31
        with self.assertRaisesRegex(ValueError, "calendars differ"):
            self.reduce()
        hurs["lat"][1] = 1
        with self.assertRaisesRegex(ValueError, "different lat"):
            self.reduce()
        del self.runs["tas", "historical"]
        with self.assertRaisesRegex(ValueError, "both tas"):
            self.reduce()

    def test_malformed_temperatures_or_wrong_member_stop_the_build(self):
        future = self.runs["tas", "ssp585"]
        future["data"][:] = 280
        with self.assertRaisesRegex(ValueError, "positive"):
            self.reduce()
        future["data"][0] = np.nan
        with self.assertRaisesRegex(ValueError, "missing"):
            self.reduce()
        future["data"] = future["data"][:-1]
        with self.assertRaisesRegex(ValueError, "incomplete"):
            self.reduce()
        future["attrs"]["variant_label"] = "other"
        with self.assertRaisesRegex(ValueError, "wrong model or member"):
            self.reduce()

    def test_sign_share_counts_zero_only_in_the_denominator(self):
        cells = np.array([[1, -2, 0], [-1, -1, 0], [.0004, 1, 0]])
        stack = np.broadcast_to(cells[:, None, None, :], (3, 12, 1, 3))
        mean, agree = summarise(stack, TAS_STEP)
        np.testing.assert_array_equal(agree[0, 0], [1 / 3, 2 / 3, 0])
        np.testing.assert_array_equal(mean[0, 0], [0, -2 / 3, 0])
        for invalid in (stack[:0], stack[:, :11], stack * np.nan, stack * 100):
            with self.assertRaises(ValueError):
                summarise(invalid, TAS_STEP)


if __name__ == "__main__":
    unittest.main()
