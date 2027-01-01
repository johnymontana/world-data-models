"""python3 pipeline/test_pack_dir.py"""

import json
import tempfile
import unittest
from pathlib import Path

from pack_dir import check_replaceable, clear_pack, pack_files

ROOT = Path(__file__).resolve().parent.parent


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

    def test_keeps_the_readme_and_does_not_list_it(self):
        self.write({**self.pack(), "README.md": "by hand"})
        self.assertEqual(pack_files(self.out), [self.out / "old.zarr/c/0"])
        clear_pack(self.out, "patterns")
        self.assertEqual(self.files(), ["README.md"])
        self.assertEqual((self.out / "README.md").read_text(), "by hand")

    def test_a_readme_elsewhere_is_not_expected(self):
        self.write({**self.pack(), "old.zarr/README.md": "mine"})
        self.refused()

    def test_the_committed_packs_can_be_built_again_in_place(self):
        for pack, name in (("packs/coast-charleston", "coast-charleston"), ("app/static/packs/patterns", "patterns")):
            out = ROOT / pack
            check_replaceable(out, name)
            listed = [f["file"] for f in json.loads((out / "manifest.json").read_text("utf-8"))["files"]]
            self.assertEqual([p.relative_to(out).as_posix() for p in pack_files(out)], listed)

    def test_a_manifest_that_cannot_be_read_is_no_permission(self):
        for text in ("", "[]", "{}", '{"name": "patterns"}'):
            self.write({"manifest.json": text})
            self.refused()


if __name__ == "__main__":
    unittest.main()
