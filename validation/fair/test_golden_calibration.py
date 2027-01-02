"""Run with each pinned FaIR environment on the reference machine class.

    python validation/fair/test_golden_calibration.py

Regenerates the committed subsets in scratch space. Check binary identity
and all metadata, including the exact Python patch version.
"""

import contextlib
import io
import json
import pathlib
import shutil
import tempfile
import unittest
from types import SimpleNamespace
from unittest.mock import patch

import make_golden as golden  # sets the NumPy CPU features before import
import numpy as np
import xarray as xr


class GoldenCalibration(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.root = pathlib.Path(scratch.name)

    def test_pinned_calibration_reproduces_both_subsets(self):
        series = ".".join(golden.fair.__version__.split(".")[:2])
        for prefix, flags in [("", []), ("rcmip-", ["--rcmip"])]:
            name = f"{prefix}fair-{series}"
            with self.subTest(name=name):
                expected = golden.HERE / "golden" / name
                actual = self.root / name
                args = ["--calibration", "1.4.1", "--out", str(actual), *flags]
                self.assertEqual(golden.main(args), 0)
                self.assertEqual(
                    {p.name for p in actual.iterdir()}, {p.name for p in expected.iterdir()}
                )
                for path in expected.glob("*.bin"):
                    self.assertEqual(
                        (actual / path.name).read_bytes(), path.read_bytes(), path.name
                    )

                recorded = (expected / "index.json").read_bytes()
                generated = (actual / "index.json").read_bytes()
                reference = json.loads(generated)["reference"]
                self.assertEqual(reference, golden.environment())
                self.assertEqual(generated, recorded, name)

    def test_rejects_incorrect_member_count_even_if_description_matches_manifest(self):
        config = golden.load_calibration()
        pack = self.root / config["pack"]
        shutil.copytree(golden.HERE.parents[1] / "packs" / config["pack"], pack)
        manifest = pack / "manifest.json"
        data = json.loads(manifest.read_text())
        config["members"] += 1
        data["model"]["members"] = config["members"]
        manifest.write_text(json.dumps(data))
        with self.assertRaisesRegex(ValueError, "posterior row count"):
            golden.Pack(config, self.root)

    def test_unknown_calibration_does_not_fall_back_to_default(self):
        with contextlib.redirect_stderr(io.StringIO()) as error, self.assertRaises(SystemExit):
            golden.main(["--calibration", "999.0.0", "--out", str(self.root)])
        self.assertIn("unknown calibration", error.getvalue())
        self.assertEqual(list(self.root.iterdir()), [])

    def test_cannot_overwrite_a_different_calibration(self):
        index = self.root / "index.json"
        original = '{"calibration": "another release"}'
        index.write_text(original)
        with contextlib.redirect_stderr(io.StringIO()) as error, self.assertRaises(SystemExit):
            golden.main(["--out", str(self.root)])
        self.assertIn("different calibration", error.getvalue())
        self.assertEqual(index.read_text(), original)
        self.assertEqual(list(self.root.iterdir()), [index])

    def test_warming_summary_uses_run_start_and_whole_years(self):
        # A linear ramp makes each period's mean exactly its midpoint.
        years = np.arange(1850, 2024)
        run = SimpleNamespace(
            timebounds=years,
            scenarios=["ramp"],
            temperature=xr.DataArray(
                years[:, None, None, None], dims=["time", "scenario", "config", "layer"]
            ),
        )
        summary = golden.warming_summary(run, [[2003, 2022]])["ramp"]
        self.assertEqual(summary["2003-2022"]["rel_1850_1900_p05_p50_p95"], [137.5] * 3)
        self.assertEqual(summary["2003-2022"]["rel_1995_2014_p05_p50_p95"], [8.0] * 3)
        with self.assertRaisesRegex(ValueError, "full period"):
            golden.warming_summary(run, [[2003, 2023]])

    def test_refuses_another_blas_kernel_before_writing(self):
        out = self.root / "other-kernel"
        with (
            patch.object(golden, "transcendentals_match_libm", return_value=True),
            patch.object(golden, "blas_kernel", return_value="Haswell"),
            self.assertRaisesRegex(SystemExit, "kernel Haswell, and the reference needs SkylakeX"),
        ):
            golden.main(["--out", str(out)])
        self.assertFalse(out.exists())

    def test_another_kernel_cannot_replace_the_committed_files(self):
        with contextlib.redirect_stderr(io.StringIO()) as error, self.assertRaises(SystemExit):
            golden.main(["--allow-other-blas-kernel"])
        self.assertIn("add --full or --out", error.getvalue())


if __name__ == "__main__":
    unittest.main()
