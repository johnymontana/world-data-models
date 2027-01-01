"""python3 pipeline/test_pack_dir.py"""

import json
import tempfile
import unittest
from pathlib import Path

from pack_dir import clear_pack


class ClearPack(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.out = Path(work.name, "patterns")

    def write(self, files: dict[str, str]) -> None:
        for file, text in files.items():
            path = self.out / file
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(text)

    def files(self) -> list[str]:
        return sorted(p.relative_to(self.out).as_posix() for p in self.out.rglob("*") if p.is_file())

    def pack(self, name="patterns") -> dict[str, str]:
        return {"manifest.json": json.dumps({"name": name, "files": [{"file": "old.zarr/c/0"}]}), "old.zarr/c/0": "x"}

    def refused(self) -> None:
        before = self.files()
        with self.assertRaisesRegex(SystemExit, "nothing was changed"):
            clear_pack(self.out, "patterns")
        self.assertEqual(self.files(), before)

    def test_replaces_its_own_pack_and_starts_a_new_one(self):
        clear_pack(self.out, "patterns")
        self.write(self.pack())
        clear_pack(self.out, "patterns")
        self.assertEqual(list(self.out.iterdir()), [])

    def test_leaves_a_directory_of_other_things_alone(self):
        self.write({"other-pack/manifest.json": "{}", "notes.txt": "mine"})
        self.refused()

    def test_leaves_another_pack_alone(self):
        self.write(self.pack("atlas"))
        self.refused()

    def test_leaves_files_the_manifest_does_not_list_alone(self):
        self.write({**self.pack(), "notes.txt": "mine"})
        self.refused()

    def test_a_manifest_that_cannot_be_read_is_no_permission(self):
        for text in ("", "[]", "{}", '{"name": "patterns"}'):
            self.write({"manifest.json": text})
            self.refused()


if __name__ == "__main__":
    unittest.main()
