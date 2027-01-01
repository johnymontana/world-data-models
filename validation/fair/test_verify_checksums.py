"""Tests of verify_checksums.py: it passes on the repository and notices damage.

    python3 validation/fair/test_verify_checksums.py
"""

import json
import pathlib
import shutil
import tempfile
import unittest

from verify_checksums import check

ROOT = pathlib.Path(__file__).resolve().parents[2]
PACK = "packs/scenarios"
GOLDEN = "validation/fair/golden"
RCMIP = "validation/fair/rcmip"


class VerifyChecksums(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.root = pathlib.Path(scratch.name)
        for part in (PACK, GOLDEN, RCMIP):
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
