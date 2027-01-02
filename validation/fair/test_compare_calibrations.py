"""Offline comparison checks for the pinned Python FaIR 2.3.0 environment."""

import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import compare_calibrations as comparison
from compare_calibrations import HERE, Pack, load_calibration, np


class Comparison(unittest.TestCase):
    def test_committed_comparison_matches_registered_releases(self):
        second = HERE / "calibrations" / f"{comparison.RELEASES[1]}.json"
        if second.exists():
            comparison.compare(check=True)
        else:
            self.assertFalse(comparison.REPORT.exists())
            with self.assertRaisesRegex(ValueError, "unknown calibration"):
                comparison.compare(check=True)

    def test_whole_years_and_linear_percentiles(self):
        bounds = np.array([[0, 1], [2, 3], [6, 8], [10, 12]])
        np.testing.assert_array_equal(comparison.period(bounds, 2000, 2001, 2002), [6, 7.75])
        with self.assertRaises(ValueError):
            comparison.period(bounds, 2000, 2001, 2003)
        np.testing.assert_array_equal(comparison.quantiles(np.array([20, 0]), 2), [1, 10, 19])
        for invalid in (np.array([20]), np.array([1, np.nan]), np.array([np.inf, 1])):
            with self.assertRaises(ValueError):
                comparison.quantiles(invalid, 2)

    def test_history_agrees_with_the_committed_deterministic_run(self):
        pack = Pack(load_calibration("1.4.1"))
        directory = HERE / "golden/fair-2.3"
        index = json.loads((directory / "index.json").read_text())
        arrays = {a["name"]: a for a in index["arrays"] if a["file"] == "deterministic.bin"}
        data = np.fromfile(directory / "deterministic.bin", dtype="<f8")

        def values(name):
            entry = arrays[name]
            offset = entry["offset"]
            shape = entry["shape"]
            return data[offset:offset + np.prod(shape)].reshape(shape)[0]

        members = arrays["temperature"]["members"]
        scenario = arrays["temperature"]["scenarios"][0]
        emissions, forcing = pack.inputs([scenario])
        inputs = {scenario: emissions[scenario].loc[:2022.5]}, forcing.loc[:2023]
        model, _ = comparison.run(pack, [scenario], members, inputs=inputs)
        result = comparison.statistics(model, len(members))
        surface = values("temperature")[:, :, 0]
        year = index["start_year"]
        mid = (surface[:, :-1] + surface[:, 1:]) / 2
        baseline = mid[:, 1850 - year:1901 - year].mean(axis=1)
        for first, last in ((1995, 2014), (2003, 2022)):
            delta = mid[:, first - year:last + 1 - year].mean(axis=1) - baseline
            np.testing.assert_allclose(
                result[f"Warming in {first}–{last} (°C)"],
                np.percentile(delta, [5, 50, 95]), rtol=1e-10, atol=0,
            )
        gain = values("ocean_heat_content_change")[:, 2022 - year] / 1e21
        np.testing.assert_allclose(
            result["Ocean heat gain to end 2021 (ZJ)"],
            np.percentile(gain, [5, 50, 95]), rtol=1e-10, atol=0,
        )
        self.assertEqual(len(result), 6)

    def test_no_report_written_or_accepted_without_both_packs(self):
        with TemporaryDirectory() as scratch:
            target = Path(scratch) / "report.md"
            with patch.object(comparison, "RELEASES", ("1.4.1", "0.0.0")):
                for check in (True, False):
                    with self.assertRaisesRegex(ValueError, "unknown calibration"):
                        comparison.compare(check, target)
                self.assertFalse(target.exists())

    def test_a_stale_report_is_rejected_without_rewriting_it(self):
        with TemporaryDirectory() as scratch:
            target = Path(scratch) / "report.md"
            first = Pack(load_calibration())
            second = unittest.mock.Mock(path=Path(scratch), model={"scenarios": ["historical"]})
            with (patch.object(comparison, "load_calibration"),
                  patch.object(comparison, "Pack", side_effect=[first, second] * 3),
                  patch.object(comparison, "report", return_value="fixture\n")):
                comparison.compare(False, target)
                comparison.compare(True, target)
                target.write_text("outdated\n")
                with self.assertRaisesRegex(ValueError, "stale"):
                    comparison.compare(True, target)
                self.assertEqual(target.read_text(), "outdated\n")


if __name__ == "__main__":
    unittest.main()
