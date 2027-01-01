"""Offline self-test: python3 -m unittest discover -s pipeline/observations

The files in fixtures/ are a few lines each, cut from the publishers' files on
2027-01-01 (licences as in sources.py). The expected numbers are worked out
here by hand or from those lines, not with the parsers.
"""

import json
import sys
import tempfile
import unittest
from datetime import date, timedelta
from pathlib import Path
from unittest import mock

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import mirror  # noqa: E402
import parsers as p  # noqa: E402
import sources  # noqa: E402


def files(url="https://example.org/file", **names):
    return {k: p.Download(url, (HERE / "fixtures" / v).read_bytes()) for k, v in names.items()}


class Parsers(unittest.TestCase):
    def test_hadcrut5_counts_the_months_of_the_running_year(self):
        done, running = p.hadcrut5(files(annual="hadcrut5-annual.csv", monthly="hadcrut5-monthly.csv"))
        self.assertEqual((done.year, done.value, done.lower, done.upper, done.status), (2025, 1.0732167, 1.0322274, 1.1142058, "complete"))
        self.assertEqual((running.year, running.months, running.status), (2026, 10, "partial"))

    def test_jma_asterisk_means_unfinished(self):
        rows = p.jma_temperature(files(annual="jma-temperature.csv"))
        self.assertEqual([(r.year, r.value, r.status) for r in rows], [(2025, 0.48, "complete"), (2026, 0.62, "partial")])

    def test_era5_uses_complete_months_of_final_values(self):
        lines, day = ["# Last updated: x", "date,2t,clim_91-20,ano_91-20,status"], date(2025, 1, 1)
        while day <= date(2026, 2, 27):
            value, state = (1.0, "FINAL") if day.year == 2025 else (2.0, "FINAL")
            if day == date(2025, 7, 1):
                value = 366.0
            lines.append(f"{day},10,9,{value},{state}")
            day += timedelta(days=1)
        rows = p.era5_daily({"daily": p.Download("u", "\n".join(lines).encode())})
        self.assertEqual([(r.year, r.months) for r in rows], [(2025, 12), (2026, 1)])
        self.assertAlmostEqual(rows[0].value, 2.0)
        self.assertEqual(rows[1].value, 2.0)
        # One preliminary day takes its whole month out.
        lines[3] = lines[3].replace("FINAL", "PRELIMINARY")
        self.assertEqual(p.era5_daily({"daily": p.Download("u", "\n".join(lines).encode())})[0].months, 11)

    def test_noaa_gml(self):
        rows = p.noaa_gml(files(annual="noaa-gml.csv"))
        self.assertEqual((rows[0].year, rows[0].value), (1984, 1644.84))
        self.assertAlmostEqual(rows[0].upper - rows[0].lower, 1.2)

    def test_scripps_needs_all_twelve_months(self):
        rows = p.scripps_co2(files(monthly="scripps.csv"))
        self.assertEqual([r.year for r in rows], [1959])
        self.assertTrue(315.9 < rows[0].value < 316.1, rows[0].value)

    def test_igcc_row_without_a_year_is_dropped(self):
        (row,) = p.igcc_ocean_heat(files(annual="igcc-energy.csv"))
        self.assertEqual(row.year, 2024)
        self.assertAlmostEqual(row.value, 329.7 + 141.2002367)
        self.assertIsNone(row.lower)

    def test_human_induced_takes_the_newest_decade_and_the_sr15_year(self):
        decade, year = p.igcc_human_induced(files(headlines="igcc-human-induced.csv"))
        self.assertEqual([decade[k] for k in ("from", "to", "value", "lower", "upper")], ["2016", "2025", "1.24", "1", "1.5"])
        self.assertEqual([year[k] for k in ("from", "to", "value")], ["2025", "2025", "1.37"])

    def test_ocean_heat_units(self):
        first, second = p.jma_ocean_heat(files(annual="jma-ohc.txt"))
        self.assertEqual((first.year, second.year), (1955, 1956))
        self.assertAlmostEqual(second.value, 21.7)
        self.assertAlmostEqual(second.upper, 21.7 + 36.7)

    def test_igcc_temperature(self):
        text = "time,timebound_lower,timebound_upper,GMST\n1850.5,1850,1851,-0.046\n2025.5,2025,2026,1.391\n,,,\n"
        rows = p.igcc_temperature({"annual": p.Download("u", text.encode())})
        self.assertEqual([(r.year, r.value) for r in rows], [(1850, -0.046), (2025, 1.391)])

    def test_sea_ice_skips_missing_values_and_unfinished_months(self):
        rows = p.osisaf_extent(2)(files(monthly="osisaf-sh.txt"))
        self.assertEqual([(r.year, r.value) for r in rows], [(1979, rows[0].value), (2025, 2.488771), (2026, 3.242334)])
        text = (HERE / "fixtures" / "osisaf-sh.txt").read_text()
        early = text.replace("Creation date: 2026-12-31", "Creation date: 2026-02-20")
        self.assertEqual(p.osisaf_extent(2)({"monthly": p.Download("u", early.encode())})[-1].year, 2025)

    def test_altimetry_averages_missions_by_month_and_drops_short_years(self):
        lines = ["#title", "year,A,B"] + [f"1993.{int((m + 0.5) / 12 * 10000):04d},{m}.0,{m + 2}.0" for m in range(12)] + ["1994.0500,5.0,"]
        (row,) = p.noaa_altimetry({"series": p.Download("u", "\n".join(lines).encode())})
        self.assertEqual((row.year, row.value), (1993, 6.5))


class Checks(unittest.TestCase):
    def check(self, values, **changes):
        rows = [p.Row(2000 + i, v) for i, v in enumerate(values)]
        p.check_series(rows, **({"first": 2000, "minimum": -5, "maximum": 5, "baseline": None} | changes))

    def test_refusals(self):
        self.check([0, 1, 2])
        for bad in ({"values": [0, 99]}, {"values": [0, 1], "first": 1999}, {"values": [1, 1], "baseline": (2000, 2001)}, {"values": []}, {"values": [float("nan")]}):
            with self.assertRaises(ValueError, msg=str(bad)):
                self.check(**bad)
        with self.assertRaisesRegex(ValueError, "2001"):
            p.check_series([p.Row(2000, 0), p.Row(2002, 0)], first=2000, minimum=-5, maximum=5, baseline=None)


def fake_source(name, url):
    return sources.Source(
        id=name, indicator="co2", title=name, publisher="p", homepage="h", version="1", files={"annual": url}, parse=p.noaa_gml, unit="ppm",
        baseline="None", uncertainty="u", licence=sources.CC_BY | {"found": "test", "foundAt": "h"}, citation="Accessed {retrieved}",
        transformation="t", limits={"first": 2000, "minimum": 0, "maximum": 1000},
    )  # fmt: skip


class Refresh(unittest.TestCase):
    """The whole run against a made-up network."""

    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.pack = Path(self.dir.name)
        headlines = (HERE / "fixtures" / "igcc-human-induced.csv").read_bytes()
        self.web = {"a": b"year,mean,unc\n2000,1,0\n2001,2,0\n", "b": b"year,mean,unc\n2000,5,1\n", sources.HUMAN_INDUCED.files["headlines"]: headlines}
        patch = mock.patch.object(sources, "SOURCES", [fake_source("one", "a"), fake_source("two", "b")])
        patch.start()
        self.addCleanup(patch.stop)

    def run_on(self, day):
        def get(url):
            if url not in self.web:
                raise OSError(f"{url}: unreachable")
            return self.web[url]

        result = mirror.refresh(self.pack, get, day, log=lambda _: None)
        manifest = json.loads((self.pack / "manifest.json").read_text())
        return result, {f["id"]: f for f in manifest["files"]}, manifest

    def test_first_run_then_nothing_new(self):
        result, entries, _ = self.run_on("2027-01-01")
        self.assertEqual(result["changed"], ["one", "two", "human-induced-warming-igcc"])
        self.assertEqual(mirror.verify(self.pack), [])
        result, entries, _ = self.run_on("2027-01-08")
        self.assertEqual((result["changed"], result["failed"]), ([], []))
        self.assertEqual(entries["one"]["retrieved"], "2027-01-01")
        self.assertEqual(entries["one"]["citation"], "Accessed 2027-01-01")
        self.assertEqual(entries["one"]["check"], {"state": "current", "date": "2027-01-08"})

    def test_an_unreachable_source_keeps_its_file_and_is_flagged(self):
        _, before, _ = self.run_on("2027-01-01")
        del self.web["a"]
        self.web["b"] = b"year,mean,unc\n2000,5,1\n2001,6,1\n"
        result, entries, _ = self.run_on("2027-01-08")
        self.assertEqual((result["changed"], result["failed"]), (["two"], ["one"]))
        self.assertEqual(entries["one"]["sha256"], before["one"]["sha256"])
        self.assertEqual(entries["one"]["check"]["state"], "stale")
        self.assertIn("unreachable", entries["one"]["check"]["error"])
        self.assertEqual(mirror.verify(self.pack), [])
        self.assertIn("- `one`: the previous file was kept", mirror.summary(result, self.pack))

    def test_a_shorter_or_broken_file_is_refused(self):
        self.run_on("2027-01-01")
        kept = (self.pack / "data/one.csv").read_bytes()
        for bad in (b"year,mean,unc\n2000,1,0\n", b"<html>down for maintenance</html>", b"year,mean,unc\n2000,x,0\n"):
            self.web["a"] = bad
            result, entries, _ = self.run_on("2027-01-08")
            self.assertEqual(result["failed"], ["one"], bad)
            self.assertEqual((self.pack / "data/one.csv").read_bytes(), kept)
            self.assertEqual(entries["one"]["check"]["state"], "stale")

    def test_a_source_never_reached_is_listed_as_missing(self):
        del self.web["b"]
        _, entries, manifest = self.run_on("2027-01-01")
        self.assertNotIn("two", entries)
        self.assertEqual([m["id"] for m in manifest["missing"]], ["two"])

    def test_verify_notices_a_changed_file(self):
        self.run_on("2027-01-01")
        (self.pack / "data/one.csv").write_text("tampered")
        self.assertEqual(mirror.verify(self.pack), ["data/one.csv: does not match its checksum"])


class ShippedPack(unittest.TestCase):
    def test_pack_matches_its_manifest(self):
        self.assertEqual(mirror.verify(mirror.PACK), [])

    def test_no_dataset_with_a_non_commercial_licence(self):
        manifest = json.loads((mirror.PACK / "manifest.json").read_text())
        allowed = {"CC-BY-4.0", "OGL-UK-3.0", "PDL-1.0", "US-public-domain"}
        self.assertEqual({f["licence"]["id"] for f in manifest["files"]} - allowed, set())
        self.assertFalse([f["id"] for f in manifest["files"] if "berkeley" in json.dumps(f).lower()])


if __name__ == "__main__":
    unittest.main()
