"""python3 pipeline/test_coast_extract.py"""

import copy
import json
import unittest
from pathlib import Path

from coast_extract import extract_id

HERE = Path(__file__).resolve().parent
PLACES = json.loads((HERE / "places.json").read_text("utf-8"))["places"]


class ExtractId(unittest.TestCase):
    def test_a_changed_selection_is_another_extract(self):
        place = PLACES[0]
        box, hospital = copy.deepcopy(place), copy.deepcopy(place)
        box["box"] = [-80.05, 32.74, -79.83, 32.88]
        hospital["hospitals"].pop()
        self.assertEqual(len({extract_id(p) for p in (place, box, hospital)}), 3)

    def test_what_selects_nothing_does_not_rename_it(self):
        place = PLACES[0]
        self.assertEqual(extract_id({**place, "reason": "", "hospitals": place["hospitals"][::-1]}), extract_id(place))

    def test_the_extract_of_every_place_is_pinned(self):
        pinned = json.loads((HERE / "coast_inputs.json").read_text("utf-8"))["row_sha256"]
        wanted = {f"{extract_id(place)}/{name}" for place in PLACES for name in ("segment", "connector", "place")}
        self.assertLessEqual(wanted, set(pinned))


if __name__ == "__main__":
    unittest.main()
