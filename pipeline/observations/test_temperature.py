"""Offline parser checks. The three synthetic fixtures have the publishers' column layouts."""

import sys
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import mirror  # noqa: E402
import parsers as p  # noqa: E402
from sources import SOURCES  # noqa: E402


BERKELEY = (HERE / "fixtures/synthetic-berkeley-earth.txt").read_bytes()
GISTEMP = (HERE / "fixtures/synthetic-gistemp.csv").read_bytes()
NOAA = (HERE / "fixtures/synthetic-noaaglobaltemp.asc").read_bytes()
ANNUAL = "aravg.ann.land_ocean.90S.90N.v6.1.0.202611.asc"


def annual(data, name="annual"):
    return {"annual": p.Download("https://example.org/" + name, data)}


class Temperature(unittest.TestCase):
    def test_berkeley_earth_annual_values_and_intervals(self):
        first, last = p.berkeley_earth(annual(BERKELEY))
        self.assertEqual(first, p.Row(2024, 0.75, 0.625, 0.875, months=12))
        self.assertEqual(last, p.Row(2025, 1.0, 0.95, 1.05, months=12))

    def test_gistemp_uses_calendar_year_and_marks_the_year_in_progress(self):
        first, last = p.gistemp(annual(GISTEMP))
        self.assertEqual(first, p.Row(2025, 0.66, months=12))
        self.assertEqual((last.year, last.months, last.status), (2026, 3, "partial"))
        self.assertAlmostEqual(last.value, 1.1)

    def test_gistemp_refuses_a_missing_middle_month_or_inconsistent_annual_mean(self):
        for changed in (GISTEMP.replace(b"1.20", b"***"), GISTEMP.replace(b".66,.64", b"***,.64")):
            with self.assertRaisesRegex(ValueError, "inconsistent"):
                p.gistemp(annual(changed))

    def test_noaa_listing_selects_the_newest_global_annual_land_ocean_file_of_the_pinned_version(self):
        source = next(s for s in SOURCES if s.id == "temperature-noaaglobaltemp")
        base = source.files["annual"].listing
        later = ANNUAL.replace("202611", "202612")
        links = [
            ANNUAL.replace("202611", "202609"), ANNUAL, ANNUAL.replace("202611", "202613"),
            later.replace("land_ocean", "land"), later.replace("90S", "00N"), later.replace("ann", "mon"),
            later.replace("v6.1.0", "v6.1.1"), later + ".bak",
        ]
        web = {base: "".join(f'<a href="{name}">{name}</a>' for name in links).encode(), base + ANNUAL: NOAA}
        files = mirror.download(source, web.__getitem__)
        self.assertEqual(files["annual"].url, base + ANNUAL)
        self.assertEqual(mirror.release_of(source, files), "202611")
        first, last = source.parse(files)
        self.assertEqual(first, p.Row(2025, 0.5, months=12))
        self.assertEqual(last, p.Row(2026, 0.75, months=11, complete=False))
        self.assertEqual(p.noaa_global_temp(annual(NOAA, later))[-1], p.Row(2026, 0.75, months=12))

    def test_noaa_issue_and_data_must_agree(self):
        for name in (ANNUAL.replace("202611", "202511"), ANNUAL.replace("202611", "202711"), ANNUAL.replace("v6.1.0", "v6.0.0")):
            with self.assertRaises(ValueError):
                p.noaa_global_temp(annual(NOAA, name))

    def test_refuse_a_changed_layout(self):
        for parse, changed in (
            (p.berkeley_earth, annual(BERKELEY.replace(b"Annual Anomaly, Annual Unc.", b"Annual Unc., Annual Anomaly"))),
            (p.gistemp, annual(GISTEMP.replace(b"J-D,D-N", b"D-N,J-D"))),
            (p.noaa_global_temp, annual(NOAA.replace(b"0.500000", b"0.500000 1.000000"), ANNUAL)),
            (p.noaa_global_temp, annual(NOAA.replace(b"-999.000000", b"0.125000"), ANNUAL)),
        ):
            with self.subTest(parser=parse.__name__), self.assertRaises(ValueError):
                parse(changed)
