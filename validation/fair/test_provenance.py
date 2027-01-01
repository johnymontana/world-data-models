#!/usr/bin/env python
"""Checks on what the repository says about its data, licences and measurements.

Standard library only, reads committed files only, needs no network::

    python validation/fair/test_provenance.py

It covers the scenario pack's manifest (checksums, and no file labelled more
permissively than an upstream dataset whose values it contains), the data
sources the research document calls usable, and the spike write-ups against the
results files committed beside them.
"""

from __future__ import annotations

import hashlib
import json
import pathlib
import re
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[2]
PACK = ROOT / "packs" / "scenarios"
SHARE_ALIKE = "CC-BY-SA-4.0"


def read(path: str) -> str:
    return (ROOT / path).read_text(encoding="utf-8")


def one_line(path: str) -> str:
    return re.sub(r"\s+", " ", read(path))


def table_row(text: str, label: str) -> str:
    rows = [line for line in text.splitlines() if line.startswith(f"| {label}")]
    if len(rows) != 1:
        raise AssertionError(f"{len(rows)} table rows start with {label!r}")
    return rows[0]


class ScenarioPack(unittest.TestCase):
    def setUp(self):
        self.manifest = json.loads((PACK / "manifest.json").read_text())
        self.files = {f["path"]: f for f in self.manifest["files"]}
        self.upstreams = self.manifest.get("upstreams", {})

    def contained(self, entry):
        return [
            self.upstreams[u["ref"]]
            for u in entry.get("upstream", [])
            if u["relation"] == "values"
        ]

    def test_checksums_and_sizes(self):
        on_disk = {p.name for p in PACK.glob("*.csv")}
        self.assertEqual(on_disk, set(self.files))
        for name, entry in self.files.items():
            data = (PACK / name).read_bytes()
            self.assertEqual(len(data), entry["bytes"], name)
            self.assertEqual(hashlib.sha256(data).hexdigest(), entry["sha256"], name)

    def test_every_file_names_its_upstream_datasets(self):
        for name, entry in self.files.items():
            self.assertTrue(entry.get("upstream"), f"{name}: no upstream recorded")
            for use in entry["upstream"]:
                self.assertIn(use["ref"], self.upstreams, name)
                self.assertIn(use["relation"], ("values", "fitted"), name)
                self.assertTrue(use["use"], name)

    def test_every_upstream_has_source_licence_and_date(self):
        self.assertTrue(self.upstreams)
        for ref, up in self.upstreams.items():
            self.assertTrue(up["name"] and up["version"] and up["url"], ref)
            self.assertRegex(up["retrieved"], r"^\d{4}-\d{2}-\d{2}$", ref)
            licence = up["licence"]
            self.assertTrue(licence["statement"] and licence["evidence"], ref)
            # No standard licence found <=> flagged as unresolved.
            self.assertEqual(
                licence["spdx"] == "NOASSERTION", licence["status"] == "unresolved", ref
            )

    def test_rcmip_is_recorded_as_share_alike(self):
        rcmip = [u for u in self.upstreams.values() if u.get("doi") == "10.5281/zenodo.4589756"]
        self.assertEqual(len(rcmip), 1)
        self.assertEqual(rcmip[0]["licence"]["spdx"], SHARE_ALIKE)
        for name, entry in self.files.items():
            if name.startswith("emissions_"):
                self.assertIn(rcmip[0], self.contained(entry), name)

    def test_no_file_is_more_permissive_than_what_it_contains(self):
        seen = 0
        for name, entry in self.files.items():
            licences = {u["licence"]["spdx"] for u in self.contained(entry)}
            for spdx in licences:
                self.assertNotRegex(spdx, r"-N[CD]\b", f"{name}: {spdx}")
            if SHARE_ALIKE in licences:
                seen += 1
                self.assertIn(SHARE_ALIKE, entry["licence"]["spdx"], name)
                self.assertTrue(entry["licence_note"], name)
            unresolved = "NOASSERTION" in licences
            self.assertEqual(entry.get("licence_status") == "unresolved", unresolved, name)
        self.assertGreater(seen, 0)

    def test_readme_and_notice_name_the_share_alike_terms(self):
        for path in (
            "packs/scenarios/README.md",
            "crates/wdm-fair/NOTICE",
            "validation/fair/README.md",
        ):
            text = one_line(path)
            named = re.search(r"CC BY-SA 4\.0|Attribution-ShareAlike 4\.0", text)
            self.assertTrue(named, f"{path}: share-alike licence not named")
            self.assertTrue("10.5281/zenodo.4589756" in text, f"{path}: RCMIP not cited")


class Sources(unittest.TestCase):
    RESEARCH = "docs/research/05-data-and-browser-stack.md"

    def test_berkeley_earth_is_marked_non_commercial(self):
        row = table_row(read(self.RESEARCH), "Berkeley Earth")
        self.assertIn("BY-NC 4.0", row)
        self.assertNotIn("| CC BY 4.0", row)
        self.assertNotIn("LIVE", row)

    def test_berkeley_earth_is_on_no_list_of_usable_sources(self):
        live = read(self.RESEARCH).split("**Read live**")[1].split("**Bake everything")[0]
        listed = [line for line in live.splitlines() if line.startswith("- ")]
        self.assertTrue(listed)
        self.assertFalse([line for line in listed if "Berkeley" in line])
        probe = read("pipeline/live-data-probe.mjs")
        self.assertFalse("berkeley-earth" in probe, "Berkeley Earth is still probed")
        row = table_row(read("docs/spikes/05-live-data.md"), "indicators | Berkeley Earth")
        self.assertIn("non-commercial", row)

    def test_current_primap_hist_is_marked_non_commercial(self):
        row = table_row(read(self.RESEARCH), "CEDS, EDGAR 2026, PRIMAP-hist")
        self.assertIn("BY-NC-SA 4.0", row)
        self.assertIn("2.6.1", row)


class Science(unittest.TestCase):
    def test_fair_2_is_not_called_the_ar6_emulator(self):
        for path in sorted((ROOT / "docs" / "research").glob("*.md")):
            text = path.read_text(encoding="utf-8")
            claim = re.search(r"Central AR6 WG1/WG3 emulator|This is the AR6 emulator", text)
            self.assertIsNone(claim, path.name)
            for line in text.splitlines():
                if re.search(r"AR6 used MAGICC7? and FaIR", line):
                    self.fail(f"{path.name}: does not say which model classified")


def spans(cell: str) -> list[tuple[float, float]]:
    """The 'a–b' ranges of a table cell, in order.

    Printed bounds are rounded, so each range is widened by half a unit of the
    last digit printed.
    """
    found = []
    for low, high in re.findall(r"(\d[\d,]*(?:\.\d+)?)–(\d[\d,]*(?:\.\d+)?)", cell):
        slack = 0.5 * 10 ** -len(high.partition(".")[2]) + 1e-9
        number = [float(v.replace(",", "")) for v in (low, high)]
        found.append((number[0] - slack, number[1] + slack))
    return found


class Spikes(unittest.TestCase):
    """The committed run has to lie inside the range the write-up states."""

    def check(self, doc: str, label: str, values: list[float], column: int = 2):
        cell = table_row(read(doc), label).split("|")[column]
        ranges = spans(cell)
        self.assertGreaterEqual(len(ranges), len(values), f"{label}: {cell}")
        for value, (low, high) in zip(values, ranges):
            self.assertTrue(low <= value <= high, f"{label}: {value} in {cell}")

    def test_spike_2_ranges_contain_the_committed_run(self):
        data = json.loads(read("docs/spikes/02-multi-store.results.json"))
        doc = "docs/spikes/02-multi-store.md"
        t, load = data["timings"], data["load"]
        cold, stores = t["coldBoot"], t["coldBoot"]["stores"]
        memory, queries = load["memory"], load["memory"]["queries"]
        for label, values in {
            "Cold start": [cold["navigationToReadyMs"] / 1000],
            "Fetch and compile": [cold["engineFetchAndCompileMs"]],
            "Same, second visit": [t["warmBoot"]["engineFetchAndCompileMs"]],
            "Seed `knowledge`": [
                stores["knowledge"]["seedLoadMs"], stores["knowledge"]["seedFetchMs"]],
            "Seed `atlas`": [stores["atlas"]["seedLoadMs"], stores["atlas"]["seedFetchMs"]],
            "Open an empty OPFS": [stores["workspace"]["openMs"]],
            "Reopen `workspace`": [t["warmBoot"]["workspaceReopenMs"]],
            "Warm start": [t["warmBoot"]["navigationToReadyMs"] / 1000],
            "Fork `atlas`": [t["forkAtlasMs"]],
            "Recover `workspace`": [t["recoverWorkspaceCrashMs"]],
            "Recover `reference`": [t["recoverReferenceTrapMs"]],
            "Hand `workspace`": [t["handoverMs"]],
            "First tab reclaims": [t["reclaimAfterTabCloseMs"]],
            "Replace an idle worker": [memory["recycleWorkerMs"]],
            "Node insert": [memory["nodesPerSecond"]],
            "Relationship insert": [memory["relationshipsPerSecond"]],
            "`avg` over": [queries["avgOverAllNodes"]["engineMs"]],
            "Group by over": [queries["groupByBand"]["engineMs"]],
            "Lookup by": [queries["keyLookup"]["roundTripMs"]],
            "Three-hop": [queries["threeHopExpand"]["roundTripMs"]],
            "Return 10,000": [
                queries["return10kRows"]["roundTripMs"], queries["return10kRows"]["engineMs"]],
            "Reopen the OPFS": [load["opfs"]["reopenAfterKillMs"]],
            "Reopen the same": [load["opfs"]["reopenAfterCleanCloseMs"]],
        }.items():
            with self.subTest(label):
                self.check(doc, label, values)
        self.assertFalse("the JSON file holds the last run" in one_line(doc), "wrong run named")

    def test_bundle_open_time_agrees_everywhere(self):
        bundle = json.loads(read("docs/spikes/02-multi-store.results.json"))["bundle"]
        spike4 = "docs/spikes/04-bundle.md"
        self.check(spike4, "`knowledge`, from fetch", [bundle["bundleRoute"]["fetchVerifyAndOpenMs"]])
        self.check(spike4, "`knowledge`, from fetch", [bundle["packRoute"]["totalMs"]], column=3)
        cell = table_row(read(spike4), "`knowledge`, from fetch").split("|")[2].strip()
        quoted = f"{cell} against" in one_line("docs/spikes/02-multi-store.md")
        self.assertTrue(quoted, f"spike 2 does not quote {cell}")

    def test_spike_4_says_which_point_in_region_time_it_reports(self):
        data = json.loads(read("docs/spikes/04-bundle.native-atlas.results.json"))
        found = {}

        def walk(node):
            if isinstance(node, dict):
                for key, value in node.items():
                    found.setdefault(key, value)
                    walk(value)
            elif isinstance(node, list):
                for value in node:
                    walk(value)

        walk(data)
        text = read("docs/spikes/04-bundle.md")
        warm = table_row(text, "Point in region, 5,000 random points")
        first = table_row(text, "Point in region, first 12 named points")
        low, high = spans(warm)[0]
        self.assertTrue(low <= found["randomPointMs"] <= high)
        self.assertIn(str(found["pointInRegionMsPerProbe"]), first)


class Plan(unittest.TestCase):
    def test_status_line_does_not_deny_the_work(self):
        self.assertFalse("Nothing is built yet" in read("docs/PLAN.md"), "stale status line")


if __name__ == "__main__":
    unittest.main()
