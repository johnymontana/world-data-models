"""Offline self-test: python3 -m unittest discover -s pipeline/observations

The files in fixtures/ are a few lines each, cut from the publishers' files on
2027-01-01 (licences as in sources.py). The expected numbers are worked out
here by hand or from those lines, not with the parsers.
"""

import csv
import json
import shutil
import sys
import tempfile
import threading
import unittest
from dataclasses import replace
from datetime import date, timedelta
from http.server import BaseHTTPRequestHandler, HTTPServer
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


    def test_months_are_those_the_value_covers(self):
        """One for a month's mean, none where the publisher's file does not say."""
        ice = p.osisaf_extent(2)(files(monthly="osisaf-sh.txt"))
        self.assertEqual({(r.months, r.status) for r in ice}, {(1, "complete")})
        for rows in (p.igcc_ocean_heat(files(annual="igcc-energy.csv")), p.jma_ocean_heat(files(annual="jma-ohc.txt"))):
            self.assertEqual({(r.months, r.status) for r in rows}, {(None, "complete")})
        self.assertEqual([r.months for r in p.noaa_gml(files(annual="noaa-gml.csv"))][0], 12)
        self.assertEqual([r.months for r in p.jma_temperature(files(annual="jma-temperature.csv"))], [12, None])

    def test_a_row_cut_short_is_refused(self):
        with self.assertRaisesRegex(ValueError, "cut short"):
            p.jma_temperature({"annual": p.Download("u", b"Year,Global,Land\n2025,0.48,0.7\n2026")})


class Checks(unittest.TestCase):
    def check(self, values, **changes):
        rows = [p.Row(2000 + i, v) for i, v in enumerate(values)]
        p.check_series(rows, **({"first": 2000, "minimum": -5, "maximum": 5, "baseline": None} | changes))

    def test_a_file_that_ends_before_its_baseline_does_is_refused(self):
        for baseline in ((2010, 2011), (2001, 2004)):
            with self.assertRaisesRegex(ValueError, "years of its baseline"):
                self.check([0, 0, 0], baseline=baseline)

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
        transformation="t", limits={"first": 2000, "minimum": 0, "maximum": 1000}, max_lag=None,
    )  # fmt: skip


class Fetch(unittest.TestCase):
    """The real fetch() against a local server."""

    def serve(self, cut):
        """A server that closes the connection in the middle of the body for the first `cut` requests."""
        seen = []

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):
                seen.append(self.path)
                self.send_response(200)
                self.send_header("Content-Length", "10")
                self.end_headers()
                self.wfile.write(b"0123" if len(seen) <= cut else b"0123456789")

            def log_message(self, *_):
                pass

        server = HTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        for patch in (mock.patch.object(mirror.time, "sleep"), mock.patch.dict("os.environ", {"no_proxy": "127.0.0.1"})):
            patch.start()
            self.addCleanup(patch.stop)
        return f"http://127.0.0.1:{server.server_port}/", seen

    def test_a_body_cut_off_is_fetched_again(self):
        url, seen = self.serve(cut=2)
        self.assertEqual(mirror.fetch(url), b"0123456789")
        self.assertEqual(len(seen), 3)

    def test_a_body_always_cut_off_is_an_ordinary_failure(self):
        url, seen = self.serve(cut=99)
        with self.assertRaisesRegex(OSError, "IncompleteRead"):
            mirror.fetch(url, attempts=3)
        self.assertEqual(len(seen), 3)


class Releases(unittest.TestCase):
    """Files and citations that change with the publisher's releases."""

    def source(self, name):
        return next(s for s in sources.SOURCES if s.id == name)

    def wgms(self, release, year):
        data = f"https://wgms.ch/data/faq/mb_ref.csv?db={release}"
        return {
            "https://wgms.ch/global-glacier-state/": f'<a href="{data}">here</a>'.encode(),
            data: b"Year,REF_regionAVG_cum-rel-1970\n2025,-1000\n",
            "https://wgms.ch/data_databaseversions/": (
                f'<strong>Citation:</strong> WGMS ({year}): Fluctuations of Glaciers (FoG) Database. World Glacier Monitoring Service (WGMS), Zurich, Switzerland. '
                f'<a href="https://doi.org/10.5904/wgms-fog-{release}">https://doi.org/10.5904/wgms-fog-{release}</a>'
            ).encode(),
        }

    def cite(self, name, web, today):
        source = self.source(name)
        files = mirror.download(source, web.__getitem__)
        return files, mirror.citation_of(source, mirror.release_of(source, files), today, web.__getitem__)

    def test_wgms_cites_the_database_that_was_fetched(self):
        for release, year in (("2026-02-10", "2026"), ("2027-02-11", "2027")):
            _, citation = self.cite("glaciers-wgms", self.wgms(release, year), "2027-03-01")
            self.assertIn(f"WGMS ({year}). ", citation)
            self.assertIn(f"https://doi.org/10.5904/wgms-fog-{release}. Series as retrieved 2027-03-01.", citation)

    def test_a_release_the_publisher_does_not_say_how_to_cite_is_refused(self):
        web = self.wgms("2027-02-11", "2027")
        web["https://wgms.ch/data_databaseversions/"] = self.wgms("2026-02-10", "2026")["https://wgms.ch/data_databaseversions/"]
        with self.assertRaisesRegex(ValueError, "how to cite release 2027-02-11"):
            self.cite("glaciers-wgms", web, "2027-03-01")

    def hadcrut(self, *releases):
        home = "https://www.metoffice.gov.uk/hadobs/hadcrut5/"
        links = "".join(f'<a href="data/HadCRUT.{r}/download.html">download page</a>' for r in releases)
        web = {home: f"<strong>Data set version updated to HadCRUT.{releases[0]} on 18/09/2028; see the release notes</strong>{links}".encode()}
        for r in releases:
            for name in ("annual", "monthly"):
                web[f"{home}data/HadCRUT.{r}/analysis/diagnostics/HadCRUT.{r}.analysis.summary_series.global.{name}.csv"] = b"Time\n"
        return web

    def test_hadcrut5_follows_the_current_release(self):
        files, citation = self.cite("temperature-hadcrut5", self.hadcrut("5.10.0.0", "5.9.0.0"), "2029-01-08")
        self.assertEqual({"HadCRUT.5.10.0.0" in f.url for f in files.values()}, {True})
        self.assertIn("HadCRUT.5.10.0.0 data were obtained", citation)
        # First published in 2028, downloaded in 2029.
        self.assertIn("on 2029-01-08 and are © British Crown Copyright, Met Office 2028,", citation)

    def test_era5_cites_the_year_of_the_download(self):
        for day in ("2027-01-01", "2028-02-07"):
            self.assertIn(f"Service information {day[:4]}:", mirror.citation_of(self.source("temperature-era5"), "x", day, lambda _: b""))


class Refresh(unittest.TestCase):
    """The whole run against a made-up network."""

    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.pack = Path(self.dir.name) / "main"
        self.proposal = Path(self.dir.name).resolve() / "proposal"
        headlines = (HERE / "fixtures" / "igcc-human-induced.csv").read_bytes()
        self.web = {"a": b"year,mean,unc\n2000,1,0\n2001,2,0\n", "b": b"year,mean,unc\n2000,5,1\n", sources.HUMAN_INDUCED.files["headlines"]: headlines}
        patch = mock.patch.object(sources, "SOURCES", [fake_source("one", "a"), fake_source("two", "b")])
        patch.start()
        self.addCleanup(patch.stop)

    def run_on(self, day, *, pack=None, previous_pack=None):
        def get(url):
            if url not in self.web:
                raise OSError(f"{url}: unreachable")
            return self.web[url]

        pack = pack or self.pack
        result = mirror.refresh(pack, get, day, log=lambda _: None, previous_pack=previous_pack)
        manifest = json.loads((pack / "manifest.json").read_text())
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

        # HadCRUT's annual file stays the same, but its running year loses seven months.
        source = replace(
            fake_source("monthly", "a"), parse=p.hadcrut5, files={"annual": "a", "monthly": "m"},
            limits={"first": 2025, "minimum": -5, "maximum": 5},
        )
        self.web["a"] = (HERE / "fixtures/hadcrut5-annual.csv").read_bytes()
        months = (HERE / "fixtures/hadcrut5-monthly.csv").read_bytes()
        with mock.patch.object(sources, "SOURCES", [source]):
            self.web["m"] = months
            self.run_on("2027-01-08")
            path = self.pack / "data/monthly.csv"
            kept = path.read_bytes()
            self.web["m"] = months.split(b"2026-04")[0]
            result, entries, _ = self.run_on("2027-01-15")
            self.assertEqual(result["failed"], ["monthly"])
            self.assertEqual(path.read_bytes(), kept)
            self.assertEqual(entries["monthly"]["check"]["state"], "stale")
            self.assertIn("3 months", entries["monthly"]["check"]["error"])
            self.web["m"] = months + b"2026-11,1,0,2\n"
            result, entries, _ = self.run_on("2027-01-22")
            self.assertEqual(result["changed"], ["monthly"])
            self.assertEqual(entries["monthly"]["check"]["state"], "current")
            self.assertTrue(path.read_bytes().endswith(b"partial,11\n"))

    def test_same_day_proposal_keeps_the_longer_series_and_main_on_a_tie(self):
        source = replace(
            fake_source("monthly", "a"), parse=p.hadcrut5, files={"annual": "a", "monthly": "m"},
            limits={"first": 2025, "minimum": -5, "maximum": 5},
        )
        self.web["a"] = (HERE / "fixtures/hadcrut5-annual.csv").read_bytes()
        months = (HERE / "fixtures/hadcrut5-monthly.csv").read_bytes()
        with mock.patch.object(sources, "SOURCES", [source, fake_source("two", "b")]):
            self.web["m"] = months.split(b"2026-04")[0]
            _, main, _ = self.run_on("2027-01-01")
            self.web["m"] = months + b"2026-11,1,0,2\n"
            self.web["b"] = self.web["b"].replace(b"2000,5", b"2000,6")
            _, proposed, _ = self.run_on("2027-01-01", pack=self.proposal)
            del self.web["m"], self.web["b"]
            result, entries, _ = self.run_on("2027-01-08", previous_pack=self.proposal)
            self.assertEqual(result["failed"], ["monthly", "two"])
            self.assertEqual(result["changed"], ["monthly"])
            self.assertEqual(entries["monthly"]["sha256"], proposed["monthly"]["sha256"])
            self.assertEqual(entries["monthly"]["check"]["state"], "stale")
            self.assertEqual(entries["two"]["sha256"], main["two"]["sha256"])
            self.assertNotEqual(entries["two"]["sha256"], proposed["two"]["sha256"])
            self.assertEqual(mirror.verify(self.pack), [])

    def test_an_unknown_month_count_does_not_shorten_a_year(self):
        previous = None
        for months in (12, None, 3):
            rows = [p.Row(2000, 1), p.Row(2001, 2, months=months, complete=months == 12)]
            source = replace(fake_source("one", "a"), parse=mock.Mock(return_value=rows))
            previous, _ = mirror.tidy(source, {}, previous, "2027-01-01")

    def propose(self, data):
        self.run_on("2027-01-01")
        shutil.copytree(self.pack, self.proposal)
        self.web["a"] = data
        _, entries, _ = self.run_on("2027-01-08", pack=self.proposal)
        return entries["one"]

    def test_failure_keeps_the_open_pull_requests_revision_and_its_citation(self):
        # Even a revision with no extra years is a newer retrieval.
        proposed = self.propose(self.web["a"].replace(b"2001,2", b"2001,3"))
        del self.web["a"]
        self.web["b"] += b"2001,6,1\n"
        result, entries, _ = self.run_on("2027-01-15", previous_pack=self.proposal)
        self.assertEqual((result["changed"], result["failed"]), (["one", "two"], ["one"]))
        self.assertEqual((self.pack / "data/one.csv").read_bytes(), (self.proposal / "data/one.csv").read_bytes())
        check = entries["one"]["check"]
        self.assertEqual((check["state"], check["date"]), ("stale", "2027-01-15"))
        self.assertIn("unreachable", check["error"])
        self.assertEqual(entries["one"], proposed | {"check": check})
        self.assertEqual(mirror.verify(self.pack), [])

    def test_download_is_compared_with_the_newer_pull_request_file(self):
        proposed = self.propose(self.web["a"] + b"2002,3,0\n")
        self.web["a"] = self.web["a"].split(b"2002")[0]
        result, entries, _ = self.run_on("2027-01-15", previous_pack=self.proposal)
        self.assertEqual(result["failed"], ["one"])
        self.assertEqual(entries["one"]["sha256"], proposed["sha256"])
        self.assertEqual(entries["one"]["check"]["state"], "stale")
        self.assertEqual(mirror.verify(self.pack), [])

    def test_newer_main_retrieval_wins_even_if_the_pull_request_was_checked_later(self):
        self.propose(self.web["a"] + b"2002,3,0\n")
        self.web["a"] += b"2003,4,0\n"
        _, main, _ = self.run_on("2027-01-15")
        del self.web["a"]
        self.run_on("2027-01-22", pack=self.proposal)
        result, entries, _ = self.run_on("2027-01-29", previous_pack=self.proposal)
        self.assertEqual(result["changed"], [])
        self.assertEqual(entries["one"]["sha256"], main["one"]["sha256"])
        self.assertEqual(entries["one"]["check"]["state"], "stale")
        self.assertEqual(mirror.verify(self.pack), [])

    def test_a_broken_proposal_stops_the_refresh_before_writing(self):
        self.propose(self.web["a"] + b"2002,3,0\n")
        del self.web["a"]
        before = (self.pack / "manifest.json").read_bytes()
        path = self.proposal / "manifest.json"
        manifest = json.loads(path.read_text())
        for key, bad, error in (
            ("path", "../main/data/one.csv", "expected data/one.csv"), ("licence", {}, "licence"),
            ("publisher", "unknown", "publisher"), ("unit", "unknown", "unit"),
        ):
            with mock.patch.dict(manifest["files"][0], {key: bad}):
                path.write_text(json.dumps(manifest))
                with self.assertRaisesRegex(ValueError, error):
                    self.run_on("2027-01-15", previous_pack=self.proposal)
        path.write_text(json.dumps(manifest))
        data = self.proposal / "data/one.csv"
        data.write_bytes(b"tampered")
        with self.assertRaisesRegex(ValueError, "checksum"):
            self.run_on("2027-01-15", previous_pack=self.proposal)
        data.unlink()
        data.symlink_to(self.pack / "data/one.csv")
        with self.assertRaisesRegex(ValueError, "regular file"):
            self.run_on("2027-01-15", previous_pack=self.proposal)
        self.assertEqual((self.pack / "manifest.json").read_bytes(), before)
        self.assertEqual(mirror.verify(self.pack), [])

    def test_no_kind_of_failure_stops_the_others(self):
        self.run_on("2027-01-01")
        for error in (AttributeError("a"), ZeroDivisionError("b"), RuntimeError("c")):
            self.web["b"] += b"%d,6,1\n" % (2000 + self.web["b"].count(b"\n") - 1)
            with mock.patch.object(sources, "SOURCES", [replace(fake_source("one", "a"), parse=mock.Mock(side_effect=error)), fake_source("two", "b")]):
                result, entries, _ = self.run_on("2027-01-08")
            self.assertEqual((result["changed"], result["failed"]), (["two"], ["one"]))
            self.assertIn(type(error).__name__, entries["one"]["check"]["error"])
            self.assertEqual(mirror.verify(self.pack), [])

    def test_an_interrupted_run_leaves_the_pack_as_it_was(self):
        self.run_on("2027-01-01")
        self.web["a"] += b"2002,3,0\n"
        with mock.patch.object(sources, "SOURCES", [fake_source("one", "a"), replace(fake_source("two", "b"), parse=mock.Mock(side_effect=KeyboardInterrupt))]):
            with self.assertRaises(KeyboardInterrupt):
                self.run_on("2027-01-08")
        self.assertEqual(mirror.verify(self.pack), [])

    def test_a_file_that_is_no_longer_updated_is_flagged(self):
        """A superseded release stays online: the same bytes, year after year."""
        with mock.patch.object(sources, "SOURCES", [replace(fake_source("one", "a"), max_lag=2), fake_source("two", "b")]):
            _, entries, _ = self.run_on("2003-12-29")
            self.assertEqual(entries["one"]["check"]["state"], "current")
            result, entries, _ = self.run_on("2004-01-05")
        self.assertEqual(result["failed"], ["one"])
        self.assertEqual(entries["one"]["check"]["state"], "stale")
        self.assertIn("newest full year is 2001", entries["one"]["check"]["error"])

    def test_the_same_data_from_a_new_release_keeps_version_and_citation_together(self):
        versioned = replace(fake_source("one", "a"), version="R{}", version_from=("annual", r"#(\d+)"), citation="Release {release}, {retrieved}")
        with mock.patch.object(sources, "SOURCES", [versioned]):
            self.web["a"] = b"#1\nyear,mean,unc\n2000,1,0\n"
            self.run_on("2027-01-01")
            self.web["a"] = self.web["a"].replace(b"#1", b"#2")
            _, entries, _ = self.run_on("2027-01-08")
            self.assertEqual((entries["one"]["version"], entries["one"]["citation"]), ("R1", "Release 1, 2027-01-01"))
            self.web["a"] += b"2001,2,0\n"
            _, entries, _ = self.run_on("2027-01-15")
            self.assertEqual((entries["one"]["version"], entries["one"]["citation"]), ("R2", "Release 2, 2027-01-15"))

    def test_a_source_never_reached_is_listed_as_missing(self):
        del self.web["b"]
        _, entries, manifest = self.run_on("2027-01-01")
        self.assertNotIn("two", entries)
        self.assertEqual([m["id"] for m in manifest["missing"]], ["two"])

    def test_verify_notices_a_changed_file(self):
        self.run_on("2027-01-01")
        (self.pack / "data/one.csv").write_text("tampered")
        self.assertEqual(mirror.verify(self.pack), ["data/one.csv: does not match its checksum"])



class TemperatureRefresh(unittest.TestCase):
    """Synthetic histories cover the real calendar years, so all the normal checks run."""

    def test_an_outage_keeps_just_the_failed_temperature_series_stale(self):
        ids = ["temperature-berkeley", "temperature-noaaglobaltemp", "temperature-gistemp"]
        berkeley, noaa, nasa = [next(s for s in sources.SOURCES if s.id == name) for name in ids]
        b, listing, g = (s.files["annual"] for s in (berkeley, noaa, nasa))
        filename = "aravg.ann.land_ocean.90S.90N.v6.1.0.202611.asc"
        n = listing.listing + filename
        fixtures = HERE / "fixtures"
        csv_header = (fixtures / "synthetic-gistemp.csv").read_text().splitlines()[:2]
        best_header = (fixtures / "synthetic-berkeley-earth.txt").read_text().splitlines()[:2]

        def web(value):
            return {
                b: ("\n".join(["% The land analysis was run on 01-Jan-2026", *best_header, *(
                    f"{y} {value if y == 2025 else 0} 0.03 NaN NaN" for y in range(1850, 2026)
                )]) + "\n").encode(),
                listing.listing: f'<a href="{filename}">global</a>'.encode(),
                n: "".join(f"{y} {value if y == 2025 else 0} -999.000000 -999.000000 -999.000000 -999.000000\n"
                           for y in range(1850, 2027)).encode(),
                g: ("\n".join([*csv_header, *(
                    str(y) + ("," + str(value if y == 2025 else 0)) * 18 for y in range(1880, 2026)
                )]) + "\n").encode(),
                sources.GISTEMP: b"GISTEMP Team, 2026:",
            }

        for name, missing in zip(ids, (b, n, g), strict=True):
            with self.subTest(source=name), tempfile.TemporaryDirectory() as tmp:
                pack = Path(tmp)
                result = mirror.refresh(pack, web(0.123456).__getitem__, "2027-01-02", only=ids, log=lambda _: None)
                self.assertEqual(result["changed"], ids)
                self.assertIn("0.123456", (pack / "data/temperature-noaaglobaltemp.csv").read_text())
                saved = pack / f"data/{name}.csv"
                first = saved.read_bytes()
                changed = web(0.8)
                del changed[missing]
                result = mirror.refresh(pack, changed.__getitem__, "2027-01-09", only=ids, log=lambda _: None)
                self.assertEqual(result["failed"], [name])
                self.assertEqual(result["changed"], [i for i in ids if i != name])
                self.assertEqual(first, saved.read_bytes())
                entries = json.loads((pack / "manifest.json").read_text())["files"]
                self.assertEqual([f["id"] for f in entries if f["check"]["state"] == "stale"], [name])
                self.assertEqual(mirror.verify(pack), [])

                # This time an open proposal has a newer revision. Carry the file
                # and its own terms forward when the same publisher is unavailable.
                proposal = pack / "proposal"
                proposed = mirror.refresh(proposal, web(0.9).__getitem__, "2027-01-16", only=ids, log=lambda _: None)
                self.assertEqual(proposed["changed"], ids)
                result = mirror.refresh(pack, changed.__getitem__, "2027-01-23", only=ids,
                                        previous_pack=proposal, log=lambda _: None)
                self.assertEqual(result["failed"], [name])
                self.assertEqual(result["changed"], [name])
                self.assertNotEqual(first, saved.read_bytes())
                self.assertEqual((proposal / f"data/{name}.csv").read_bytes(), saved.read_bytes())
                entries = json.loads((pack / "manifest.json").read_text())["files"]
                newest = next(e for e in entries if e["id"] == name)
                self.assertEqual(newest["retrieved"], "2027-01-16")
                self.assertEqual(newest["licence"]["checked"], "2027-01-02")
                self.assertEqual(newest["attribution"], newest["citation"])
                self.assertEqual(newest["check"]["state"], "stale")
                self.assertEqual(mirror.verify(pack), [])


class ShippedPack(unittest.TestCase):
    def test_pack_matches_its_manifest(self):
        self.assertEqual(mirror.verify(mirror.PACK), [])

    def test_sea_ice_values_cover_one_month(self):
        for pole in ("arctic", "antarctic"):
            with open(mirror.PACK / f"data/{pole}-sea-ice-osisaf.csv") as file:
                self.assertEqual({r["months"] for r in csv.DictReader(file)}, {"1"})

    def test_only_the_three_named_temperature_series_have_these_terms(self):
        manifest = json.loads((mirror.PACK / "manifest.json").read_text())
        allowed = {"CC-BY-4.0", "OGL-UK-3.0", "LicenseRef-Japan-PDL-1.0", "LicenseRef-US-public-domain", "LicenseRef-NOAA-STAR", "LicenseRef-US-public-domain AND CC-BY-4.0"}
        exceptions = {
            "temperature-berkeley": "CC-BY-NC-4.0",
            "temperature-noaaglobaltemp": "LicenseRef-US-Government-no-statement",
            "temperature-gistemp": "LicenseRef-US-Government-no-statement",
        }
        by_id = {f["id"]: f for f in manifest["files"]}
        self.assertEqual({k: f["licence"]["spdx"] for k, f in by_id.items() if f["licence"]["spdx"] not in allowed}, exceptions)
        for name in exceptions:
            self.assertEqual(by_id[name]["attribution"], by_id[name]["citation"])
            self.assertEqual(by_id[name]["licence"]["checked"], "2027-01-02")
        self.assertIn("www.berkeleyearth.org", by_id["temperature-berkeley"]["citation"])
        self.assertIn("10.25921/vvaa-wq11", by_id["temperature-noaaglobaltemp"]["citation"])
        self.assertIn("10.1029/2023JD040179", by_id["temperature-gistemp"]["citation"])
        self.assertFalse(exceptions.keys() & {e.get("id") for e in manifest["missing"]})
        self.assertFalse(any("berkeley" in json.dumps(f).lower() for k, f in by_id.items() if k != "temperature-berkeley"))

    def test_noaa_mauna_loa_carries_the_licence_of_its_scripps_values(self):
        manifest = json.loads((mirror.PACK / "manifest.json").read_text())
        licence = {f["id"]: f["licence"]["spdx"] for f in manifest["files"]}
        self.assertEqual(licence["co2-noaa-mauna-loa"], f"{licence['co2-noaa-global']} AND {licence['co2-scripps-mauna-loa']}")


if __name__ == "__main__":
    unittest.main()
