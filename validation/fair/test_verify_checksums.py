"""Tests of verify_checksums.py: it passes on the repository and notices damage.

    python3 validation/fair/test_verify_checksums.py
"""

import pathlib
import shutil
import tempfile
import unittest

from verify_checksums import check

ROOT = pathlib.Path(__file__).resolve().parents[2]
PACK = "packs/scenarios"
GOLDEN = "validation/fair/golden"


class VerifyChecksums(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.root = pathlib.Path(scratch.name)
        for part in (PACK, GOLDEN):
            shutil.copytree(ROOT / part, self.root / part)

    def problems(self):
        return "\n".join(check(self.root)[0])

    def edit(self, name, old, new):
        path = self.root / name
        data = path.read_bytes()
        self.assertIn(old, data)
        path.write_bytes(data.replace(old, new, 1))

    def test_the_repository_is_intact(self):
        self.assertEqual(check(self.root), ([], 2))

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


if __name__ == "__main__":
    unittest.main()
