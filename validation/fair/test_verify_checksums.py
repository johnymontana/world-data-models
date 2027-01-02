"""Tests of verify_checksums.py: it passes on the repository and notices damage.

    python3 validation/fair/test_verify_checksums.py
"""

import json
import pathlib
import shutil
import tempfile
import unittest
from unittest.mock import patch

from verify_checksums import check

ROOT = pathlib.Path(__file__).resolve().parents[2]
PACK = "packs/scenarios"
GOLDEN = "validation/fair/golden"
RCMIP = "validation/fair/rcmip"
DESCRIPTIONS = "validation/fair/calibrations"


class VerifyChecksums(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.root = pathlib.Path(scratch.name)
        for part in (PACK, GOLDEN, RCMIP, DESCRIPTIONS):
            shutil.copytree(ROOT / part, self.root / part)

    def problems(self):
        return "\n".join(check(self.root)[0])

    def edit(self, name, old, new):
        path = self.root / name
        data = path.read_bytes()
        self.assertIn(old, data)
        path.write_bytes(data.replace(old, new, 1))

    def test_the_repository_is_intact(self):
        self.assertEqual(check(self.root), ([], 4))

    def test_a_missing_set_is_noticed_even_when_the_others_are_intact(self):
        shutil.rmtree(self.root / GOLDEN / "fair-2.2")
        self.assertIn("fair-2.2: missing golden set", self.problems())

    def test_a_golden_set_from_another_release_is_noticed(self):
        self.edit(f"{GOLDEN}/fair-2.3/index.json", b"fair-calibrate v1.4.1", b"fair-calibrate v0.0.0")
        self.assertIn("wrong golden set", self.problems())

    def test_history_and_timestep_must_match_the_recipe(self):
        self.edit(f"{PACK}/manifest.json", b"2021.5", b"2022.5")
        self.assertIn("history_end_year", self.problems())
        self.edit(f"{PACK}/manifest.json", b"2022.5", b"2021.5")
        self.edit(f"{PACK}/manifest.json", b'"timestep_years": 1', b'"timestep_years": 2')
        self.assertIn("timestep_years", self.problems())

    def test_inputs_must_match_the_reviewed_source_and_file_names(self):
        path = self.root / PACK / "manifest.json"
        original = path.read_text()
        for field, changed in [
            ("doi", "10.5281/zenodo.0"),
            ("version", "0.0.1"),
            ("upstream_sha256", "0" * 64),
        ]:
            with self.subTest(field=field):
                manifest = json.loads(original)
                manifest["files"][0]["source"][field] = changed
                path.write_text(json.dumps(manifest))
                self.assertIn("source differs from calibration description", self.problems())
        path.write_text(original)
        self.edit(f"{DESCRIPTIONS}/1.4.1.json", b"emissions_historical.csv", b"missing.csv")
        self.assertIn("file list differs from description", self.problems())

    def test_the_selected_members_are_checked(self):
        path = self.root / DESCRIPTIONS / "1.4.1.json"
        config = json.loads(path.read_text())
        config["golden"]["members"]["2.3"][1] += 1
        path.write_text(json.dumps(config))
        self.assertIn("deterministic members differ", self.problems())

    @patch("upstreams.REVIEWED_SSP", {("1.4.1", "10566813", "4589756"), ("0.0.1", "10566813", "4589756")})
    def test_a_second_description_checks_its_own_inputs_and_outputs(self):
        # Copy the existing bytes into an isolated fixture with a different identity.
        descriptions = self.root / DESCRIPTIONS
        config = json.loads((descriptions / "1.4.1.json").read_text())
        config.update(version="0.0.1", pack="fixture", golden_dir="fixture-golden")
        config["attribution"] = "Synthetic fixture for the second release"
        (descriptions / "0.0.1.json").write_text(json.dumps(config))
        shutil.copytree(self.root / PACK, self.root / "packs/fixture")
        path = self.root / "packs/fixture/manifest.json"
        manifest = json.loads(path.read_text())
        manifest["pack"] = "fixture"
        manifest["model"]["calibration"] = manifest["model"]["calibration"].replace("v1.4.1", "v0.0.1")
        for entry in manifest["files"]:
            entry["attribution"] = config["attribution"]
            source = entry["source"]
            (source[-1] if isinstance(source, list) else source)["version"] = config["version"]
        path.write_text(json.dumps(manifest))
        for subset in ("fair-2.2", "fair-2.3"):
            name = f"validation/fair/fixture-golden/{subset}"
            shutil.copytree(self.root / GOLDEN / subset, self.root / name)
            self.edit(f"{name}/index.json", b"fair-calibrate v1.4.1", b"fair-calibrate v0.0.1")
        self.assertEqual(check(self.root), ([], 6))
        self.edit("packs/fixture/emissions_ssp434.csv", b"2050.5,", b"2050.6,")
        del manifest["files"][1]["source"][0]["version"]
        path.write_text(json.dumps(manifest))
        problems = self.problems()
        self.assertIn("fixture/emissions_ssp434.csv: SHA-256 differs", problems)
        self.assertIn("licence, attribution or source missing", problems)
        self.assertIn("fair-2.2/index.json, which was made from it", problems)
        self.assertNotIn("packs/scenarios/", problems)

    @patch("upstreams.REVIEWED_SSP", {("1.4.1", "10566813", "4589756"), ("0.0.1", "10566813", "4589756")})
    def test_a_release_may_not_share_an_output_directory(self):
        descriptions = self.root / DESCRIPTIONS
        config = json.loads((descriptions / "1.4.1.json").read_text())
        config.update(version="0.0.1")
        (descriptions / "0.0.1.json").write_text(json.dumps(config))
        self.assertIn("separate packs and golden directories", self.problems())

    def test_an_edited_scenario_no_test_reads_is_noticed(self):
        # same length: only the hash can tell
        self.edit(f"{PACK}/emissions_ssp434.csv", b"2050.5,", b"2050.6,")
        self.assertIn("emissions_ssp434.csv: SHA-256 differs from manifest.json", self.problems())
        self.assertIn("fair-2.3/index.json", self.problems())

    def test_a_pack_rebuilt_without_new_golden_files_is_noticed(self):
        import hashlib

        path = self.root / PACK / "emissions_ssp434.csv"
        old = hashlib.sha256(path.read_bytes()).hexdigest().encode()
        self.edit(f"{PACK}/emissions_ssp434.csv", b"2050.5,", b"2050.6,")
        new = hashlib.sha256(path.read_bytes()).hexdigest().encode()
        self.edit(f"{PACK}/manifest.json", old, new)
        self.assertNotIn("differs from manifest.json", self.problems())
        self.assertIn("fair-2.2/index.json, which was made from it", self.problems())

    def test_a_damaged_golden_file_is_noticed(self):
        path = self.root / GOLDEN / "fair-2.2/deterministic.bin"
        data = bytearray(path.read_bytes())
        data[-1] ^= 1
        path.write_bytes(data)
        self.assertIn("deterministic.bin: SHA-256 differs", self.problems())

    def test_missing_and_unlisted_files_are_noticed(self):
        (self.root / PACK / "emissions_ssp460.csv").rename(self.root / PACK / "emissions_new.csv")
        (self.root / GOLDEN / "fair-2.3/extra.bin").write_bytes(b"")
        found = self.problems()
        self.assertIn("emissions_ssp460.csv: missing", found)
        self.assertIn("emissions_new.csv: not listed in manifest.json", found)
        self.assertIn("extra.bin: no checksum", found)

    def test_an_edited_rcmip_file_is_noticed(self):
        self.edit(f"{RCMIP}/emissions_esm-rcp85-allGHG.csv", b"2050.5,", b"2050.6,")
        found = self.problems()
        self.assertIn("emissions_esm-rcp85-allGHG.csv: SHA-256 differs from manifest.json", found)
        self.assertIn("rcmip-fair-2.3/index.json, which was made from it", found)
        self.assertNotIn(" fair-2.3/index.json", found)

    def test_an_rcmip_file_without_its_licence_or_source_is_noticed(self):
        for name, entry in (
            (f"{RCMIP}/manifest.json", lambda data: data["files"][1]),
            (f"{GOLDEN}/rcmip-fair-2.2/index.json", lambda data: data),
        ):
            path = self.root / name
            intact = path.read_text()
            for field in ("licence", "attribution", "source"):
                with self.subTest(f"{name}: {field}"):
                    data = json.loads(intact)
                    del entry(data)[field]
                    path.write_text(json.dumps(data))
                    self.assertIn("licence, attribution or source missing", self.problems())
            path.write_text(intact)

    def test_credits_of_the_pack_that_are_left_out_are_noticed(self):
        # the share-alike dataset behind the early halogenated gases
        for name, entry in (
            (f"{RCMIP}/manifest.json", lambda data: data["files"][0]),
            (f"{GOLDEN}/rcmip-fair-2.3/index.json", lambda data: data),
        ):
            with self.subTest(name):
                path = self.root / name
                intact = path.read_text()
                data = json.loads(intact)
                credit = entry(data)["attribution"]
                self.assertIn("input4MIPs.1118", credit)
                entry(data)["attribution"] = credit.replace("input4MIPs.1118", "")
                path.write_text(json.dumps(data))
                self.assertIn(
                    "attribution lacks the credits of emissions_historical.csv", self.problems()
                )
                path.write_text(intact)

    def test_filled_species_without_their_pack_files_are_noticed(self):
        path = self.root / RCMIP / "manifest.json"
        data = json.loads(path.read_text())
        del data["files"][0]["pack_files"]
        path.write_text(json.dumps(data))
        self.assertIn("lacks the credits of (pack_files of", self.problems())


if __name__ == "__main__":
    unittest.main()
