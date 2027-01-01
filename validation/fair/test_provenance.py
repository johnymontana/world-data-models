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

import csv
import hashlib
import json
import pathlib
import re
import sys
import unittest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import upstreams as lineage  # noqa: E402

ROOT = pathlib.Path(__file__).resolve().parents[2]
PACK = ROOT / "packs" / "scenarios"
SHARE_ALIKE = "CC-BY-SA-4.0"
SCENARIOS = "ssp119 ssp126 ssp245 ssp370 ssp434 ssp460 ssp534-over ssp585".split()

# What each file is expected to say, written out here rather than derived from
# upstreams.py so that dropping a dataset there fails a test:
# licence, share-alike datasets and datasets without a named licence whose values
# it contains, and the datasets its parameters were fitted to.
_SCENARIO = (SHARE_ALIKE, {"rcmip"}, {"gfed", "gcb"}, {"igcc-2022", "cmip6-ghg"})
EXPECTED = {
    "emissions_historical.csv": (
        SHARE_ALIKE,
        {"rcmip", "bb4cmip6", "cmip6-ghg"},
        {"gfed", "gcb"},
        {"igcc-2022", "cmip6-ghg"},
    ),
    **{f"emissions_{s}.csv": _SCENARIO for s in SCENARIOS},
    "forcing_solar_volcanic.csv": (
        SHARE_ALIKE,
        {"solaris-heppa"},
        {"satire-m", "cmip6-strat-aerosol", "glossac"},
        set(),
    ),
    "species_configs_properties.csv": (
        "Apache-2.0 AND CC-BY-SA-4.0",
        {"bb4cmip6", "cmip6-ghg"},
        set(),
        {"igcc-2022", "cmip6-ghg", "primap-hist", "ceds", "covid-blip", "bb4cmip6",
         "gfed", "gcb"},
    ),
    "calibrated_constrained_parameters.csv": (
        "CC-BY-4.0",
        set(),
        set(),
        {"igcc-2022", "gcb", "primap-hist", "ceds", "covid-blip", "bb4cmip6", "gfed",
         "cmip6-ghg", "rcmip", "ar6-annex-iii", "solaris-heppa", "satire-m", "holvol",
         "cmip6-strat-aerosol", "glossac"},
    ),
}
LINKS = {
    "emissions_historical.csv": (lineage.HISTORY, "history"),
    **{f"emissions_{s}.csv": (lineage.SCENARIO, "scenario") for s in SCENARIOS},
    "forcing_solar_volcanic.csv": (lineage.FORCING, "forcing"),
    "species_configs_properties.csv": (lineage.SPECIES_TABLE, "species"),
    "calibrated_constrained_parameters.csv": (lineage.POSTERIOR, "posterior"),
}


def table(name: str) -> dict[str, dict[str, str]]:
    """A pack CSV as {first column: row}."""
    with open(PACK / name, newline="") as handle:
        reader = csv.DictReader(handle)
        return {row[reader.fieldnames[0]]: row for row in reader}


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

    def test_licence_and_lineage_of_every_file(self):
        self.assertEqual(set(EXPECTED), set(self.files))
        for name, (licence, share_alike, unresolved, fitted) in EXPECTED.items():
            with self.subTest(name):
                entry = self.files[name]
                held = {u["ref"] for u in entry["upstream"] if u["relation"] == "values"}
                spdx = {ref: self.upstreams[ref]["licence"]["spdx"] for ref in held}
                self.assertEqual(entry["licence"]["spdx"], licence)
                self.assertEqual({r for r in held if spdx[r] == SHARE_ALIKE}, share_alike)
                self.assertEqual({r for r in held if spdx[r] == "NOASSERTION"}, unresolved)
                self.assertEqual(
                    {u["ref"] for u in entry["upstream"] if u["relation"] == "fitted"}, fitted
                )

    def test_manifest_was_rebuilt_from_upstreams_py(self):
        self.assertEqual(self.upstreams, lineage.UPSTREAMS)
        for name, (links, note) in LINKS.items():
            for key, value in lineage.provenance(links, note).items():
                self.assertEqual(self.files[name].get(key), value, f"{name}: {key}")

    def test_notes_do_not_state_the_withdrawn_licence_rule(self):
        # Non-commercial data has been allowed, labelled, since 2027-01-01.
        for ref, up in self.upstreams.items():
            self.assertNotRegex(up.get("note", ""), r"project (?:does not|never) ", ref)
        note = self.upstreams["primap-hist"]["note"]
        self.assertIn("CC BY-NC-SA 4.0", note)
        self.assertIn("labelled non-commercial", note)

    def test_fitted_factors_follow_from_the_emissions_named(self):
        # Scripts 15 and 16 of fair-calibrate. The land-use factor is a fit to the
        # Global Carbon Budget, the snow-albedo one to CEDS plus burning.
        history, species = table("emissions_historical.csv"), table("species_configs_properties.csv")
        land_use = sum(float(history[f"{y}.5"]["CO2 AFOLU"]) for y in range(1750, 2020))
        black_carbon = float(history["2019.5"]["BC"]) - float(history["1750.5"]["BC"])
        for specie, column, expected in (
            ("CO2 AFOLU", "land_use_cumulative_emissions_to_forcing", -0.2 / land_use),
            ("BC", "lapsi_radiative_efficiency", 0.08 / black_carbon),
        ):
            value = float(species[specie][column])
            self.assertLess(abs(value / expected - 1), 1e-12, specie)

    def test_history_is_recorded_as_rescaled(self):
        # The baseline table holds N2O before the scale factor, the history after.
        history, species = table("emissions_historical.csv"), table("species_configs_properties.csv")
        factor = float(history["1750.5"]["N2O"]) / float(species["N2O"]["baseline_emissions"])
        for name in ("emissions_historical.csv", *(f"emissions_{s}.csv" for s in SCENARIOS)):
            said = " ".join(u["use"] for u in self.files[name]["upstream"])
            self.assertIn("scale factor", said, name)
            self.assertIn(f"N2O by {factor:.2f}", said, name)
            self.assertNotRegex(said, r"ratios match", name)

    def test_readme_and_notice_name_every_share_alike_dataset(self):
        dois = [
            u["doi"] for u in self.upstreams.values() if u["licence"]["spdx"] == SHARE_ALIKE
        ]
        self.assertEqual(len(dois), 4)
        for path in ("packs/scenarios/README.md", "crates/wdm-fair/NOTICE"):
            for doi in dois:
                self.assertIn(doi, one_line(path), path)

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
        self.assertIn("flagged non-commercial", row)

    def test_non_commercial_live_sources_are_flagged_wherever_they_are_listed(self):
        live = read(self.RESEARCH).split("**Read live**")[1].split("**Bake everything")[0]
        listed = [line for line in live.splitlines() if line.startswith("- ")]
        self.assertTrue(listed)
        probe = read("pipeline/live-data-probe.mjs").splitlines()
        spike = read("docs/spikes/05-live-data.md")
        for name, label in (
            ("Berkeley Earth", "indicators | Berkeley Earth"),
            ("Open-Meteo", "local series | Open-Meteo"),
        ):
            with self.subTest(name):
                lines = [line for line in listed if name in line]
                self.assertEqual(len(lines), 1)
                self.assertIn("Non-commercial", lines[0])
                sources = [line for line in probe if f'name: "{name}' in line]
                self.assertEqual(len(sources), 1)
                self.assertIn("nonCommercial: true", sources[0])
                self.assertIn("**Non-commercial**", table_row(spike, label))

    def test_hazard_sources_state_what_was_found_about_their_licence(self):
        section = read(self.RESEARCH).split("### 2.5 Hazards")[1].split("\n### ")[0]
        items = [line for line in section.splitlines() if line.startswith("- ")]
        self.assertGreater(len(items), 5)
        for item in items:
            self.assertRegex(item, r"\[[LM]\]|[Ll]icence not read", item)
        ibtracs = [item for item in items if "IBTrACS" in item]
        self.assertEqual(len(ibtracs), 1)
        self.assertIn("no licence found", ibtracs[0])

    def test_us_government_series_follow_the_owners_decision(self):
        text = read(self.RESEARCH)
        legend = next(line for line in text.splitlines() if line.startswith("- **[L]**"))
        for name in ("NOAAGlobalTemp", "NASA GISTEMP", "NOAA greenhouse gas records"):
            self.assertIn(name, legend)
        for label in ("NASA GISTEMP v4", "NOAAGlobalTemp v6", "NOAA GML CO2/CH4"):
            with self.subTest(label):
                self.assertIn("may be committed (section 0)", table_row(text, label))
        # The decision does not name this one, so nothing may say it is cleared.
        self.assertNotIn("may be committed", table_row(text, "Ocean heat content"))
        self.assertIn("Ocean heat content is a NOAA series too, but the decision does not name it", text)

    def test_readme_says_that_ci_runs_this_file(self):
        self.assertIn("validation/fair/test_provenance.py", read(".github/workflows/ci.yml"))
        readme = read("validation/fair/README.md")
        self.assertIn("CI runs them", readme)
        self.assertNotIn("not part\nof the CI", readme)

    def test_current_primap_hist_is_marked_non_commercial(self):
        row = table_row(read(self.RESEARCH), "CEDS, EDGAR 2026, PRIMAP-hist")
        self.assertIn("BY-NC-SA 4.0", row)
        self.assertIn("flagged non-commercial", row)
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
