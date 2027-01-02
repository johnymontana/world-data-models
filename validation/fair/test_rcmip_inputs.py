"""Tests of the RCMIP inputs and of the table that maps their names and units.

    python3 validation/fair/test_rcmip_inputs.py

Standard library and committed files only. ``rcmip_inputs.py --cross-check`` does
more: it compares the files with what Python FaIR's own RCMIP reader gives.
"""

import csv
import json
import pathlib
import re
import unittest

import rcmip_inputs as rcmip

HERE = pathlib.Path(__file__).resolve().parent
PACK = HERE.parents[1] / "packs" / "scenarios"


def header(path: pathlib.Path) -> list[str]:
    with open(path, newline="") as handle:
        return next(csv.reader(handle))[1:]


def emission_types() -> dict[str, str]:
    """{species: type} of the species whose emissions drive the model."""
    with open(PACK / "species_configs_properties.csv", newline="") as handle:
        return {r["name"]: r["type"] for r in csv.DictReader(handle) if r["input_mode"] == "emissions"}


def unit_problems(species: dict) -> list[str]:
    """Species whose units are not what RCMIP writes and the pack documents.

    Written from the other side than the table: RCMIP gives CO2 and the
    short-lived species in Mt and every other gas, N2O included, in kt; the pack
    (packs/scenarios/README.md) has CO2 in Gt, CH4, N2O and the short-lived
    species in Mt and the halogenated gases in kt. The substance is the last part
    of the RCMIP variable, apart from sulfur, which is given as SO2.
    """
    problems = []
    for name, kind in emission_types().items():
        variable, unit, wanted = species[name]
        halogenated = kind in ("cfc-11", "other halogen", "f-gas")
        parts = [p for p in variable.split("|")[1:] if not p.startswith("MAGICC")]
        substance = {"Sulfur": "SO2"}.get(parts[-1], parts[-1])
        prefix = "kt" if halogenated or name == "N2O" else "Mt"
        wanted_prefix = "kt" if halogenated else "Gt" if name.startswith("CO2") else "Mt"
        if unit != f"{prefix} {substance}/yr" or wanted != f"{wanted_prefix} {substance}/yr":
            problems.append(name)
    return problems


class Table(unittest.TestCase):
    def test_it_covers_every_species_in_the_order_of_the_pack(self):
        names = header(PACK / "emissions_historical.csv")
        self.assertEqual(len(names), 51)
        self.assertEqual(list(rcmip.SPECIES), names)
        self.assertEqual(set(rcmip.SPECIES), set(emission_types()))

    def test_every_name_is_the_same_substance(self):
        for name, (variable, _, _) in rcmip.SPECIES.items():
            if name.startswith("CO2"):
                part = {"FFI": "Fossil and Industrial", "AFOLU": "AFOLU"}[name.split()[1]]
                self.assertEqual(variable, f"Emissions|CO2|MAGICC {part}")
            else:
                self.assertEqual(variable.split("|")[-1], name.replace("-", ""))
        self.assertEqual(len({v for v, _, _ in rcmip.SPECIES.values()}), 51)

    def test_the_units_are_right(self):
        self.assertEqual(unit_problems(rcmip.SPECIES), [])

    def test_one_wrong_unit_is_noticed(self):
        for name, (variable, unit, wanted) in rcmip.SPECIES.items():
            for side in (1, 2):
                for prefix in rcmip.KILOTONNES:
                    entry = [variable, unit, wanted]
                    entry[side] = f"{prefix} {entry[side].split(' ')[1]}"
                    if entry[side] in (unit, wanted)[side - 1]:
                        continue
                    wrong = {**rcmip.SPECIES, name: tuple(entry)}
                    self.assertEqual(unit_problems(wrong), [name], entry)

    def test_conversion(self):
        self.assertEqual(rcmip.convert(36554.1, "Mt CO2/yr", "Gt CO2/yr"), 36.5541)
        self.assertEqual(rcmip.convert(12811.0, "kt N2O/yr", "Mt N2O/yr"), 12.811)
        self.assertEqual(rcmip.convert(0.5, "Gt CO2/yr", "Mt CO2/yr"), 500.0)
        self.assertEqual(rcmip.convert(7.04, "kt SF6/yr", "kt SF6/yr"), 7.04)
        with self.assertRaisesRegex(ValueError, "cannot convert"):
            rcmip.convert(1.0, "Mt C/yr", "Gt CO2/yr")

    def test_the_builder_refuses_a_unit_the_source_does_not_use(self):
        # a small source: every species, one year, one of them in another unit
        def variables():
            data = {v: (unit, {1850: 0.0}) for v, unit, _ in rcmip.SPECIES.values()}
            return {**data, "Emissions|CO2": ("Mt CO2/yr", {1850: 0.0})}

        rcmip.experiment_table(variables(), None)
        for name, (variable, unit, _) in rcmip.SPECIES.items():
            data = variables()
            data[variable] = ("t" + unit, {1850: 0.0})
            with self.assertRaisesRegex(RuntimeError, re.escape(variable), msg=name):
                rcmip.experiment_table(data, None)


class Years(unittest.TestCase):
    def test_gaps_are_linear_and_the_end_is_kept(self):
        got = rcmip.fill_years({2014: 1.0, 2015: 2.0, 2020: 12.0}, range(2014, 2023))
        self.assertEqual(got, [1.0, 2.0, 4.0, 6.0, 8.0, 10.0, 12.0, 12.0, 12.0])
        with self.assertRaisesRegex(ValueError, "no value for 2013"):
            rcmip.fill_years({2014: 1.0}, range(2013, 2015))


class Files(unittest.TestCase):
    def setUp(self):
        self.manifest = json.loads((rcmip.OUT / "manifest.json").read_text())
        self.files = {f["experiment"]: f for f in self.manifest["files"]}

    def rows(self, experiment: str) -> dict[int, dict[str, float]]:
        with open(rcmip.OUT / self.files[experiment]["path"], newline="") as handle:
            return {
                int(float(r["year"])): {k: float(v) for k, v in r.items()}
                for r in csv.DictReader(handle)
            }

    def test_the_manifest_is_the_table_of_experiments(self):
        self.assertEqual(list(self.files), list(rcmip.EXPERIMENTS))
        for name, experiment in rcmip.EXPERIMENTS.items():
            entry = self.files[name]
            self.assertEqual(entry["rcmip_scenario"], experiment["scenario"])
            self.assertEqual(entry["natural_forcing"], experiment["natural"])
            self.assertEqual(entry["source"], rcmip.source())
            self.assertEqual(header(rcmip.OUT / entry["path"]), list(rcmip.SPECIES))

    def test_2014_is_within_a_factor_of_thirty_of_the_pack(self):
        # A factor of a thousand, in the table or in the code, cannot hide here.
        pack = rcmip.read_pack("emissions_historical.csv")
        largest = 0.0
        for specie, value in self.rows("esm-ssp370-lowNTCF-gidden-allGHG")[2014].items():
            if specie != "year":
                ratio = value / pack[specie][2014]
                largest = max(largest, ratio, 1 / ratio)
                self.assertTrue(1 / 30 < ratio < 30, f"{specie}: {ratio}")
        self.assertGreater(largest, 1.01)  # not the pack's own numbers

    def test_the_idealised_runs_hold_the_carbon_their_names_say(self):
        # 1 Gt of carbon is 44/12 Gt of CO2 in RCMIP
        for name, carbon in (
            ("esm-bell-1000PgC", 1000),
            ("esm-pi-CO2pulse", 100),
            ("esm-pi-cdr-pulse", -100),
        ):
            total = sum(row["CO2 FFI"] + row["CO2 AFOLU"] for row in self.rows(name).values())
            self.assertAlmostEqual(total * 12 / 44 / carbon, 1, places=2, msg=name)

    def test_what_rcmip_does_not_give_comes_from_the_pack(self):
        pack = rcmip.read_pack("emissions_historical.csv")
        future = rcmip.read_pack("emissions_ssp585.csv")
        readme = (HERE / "README.md").read_text()
        for name, entry in self.files.items():
            self.assertEqual(len(entry["filled_from_pack"]), 13 if "ssp" not in name else 0)
            for specie in entry["filled_from_pack"]:
                self.assertIn(specie, entry["modification"])
                self.assertTrue(specie in readme, f"{specie} is not in the README")
                for year, row in self.rows(name).items():
                    want = pack[specie][1750]
                    if rcmip.EXPERIMENTS[name]["fill"] != "1750":
                        want = {**pack[specie], **future[specie]}[year]
                    self.assertEqual(row[specie], want, f"{name}: {specie} in {year}")

    def test_experiments_without_their_other_gases_are_labelled_emissions_only(self):
        # RCMIP gives zero methane emissions throughout both pulses and the
        # bell curve. FaIR lets the concentration change in all three.
        for name, experiment in rcmip.EXPERIMENTS.items():
            methane = any(row["CH4"] for row in self.rows(name).values())
            self.assertEqual(experiment["emissions_only"], not methane, name)
            if methane:
                self.assertNotIn("protocol_note", self.files[name], name)
            else:
                self.assertEqual(self.files[name]["protocol_note"], rcmip.EMISSIONS_ONLY, name)

    def test_the_readme_lists_every_experiment_that_is_run(self):
        readme = (HERE / "README.md").read_text()
        for name, experiment in rcmip.EXPERIMENTS.items():
            status = "**run, emissions only**" if experiment["emissions_only"] else "**run**"
            self.assertTrue(f"| `{name}` | {status} |" in readme, name)

    def test_the_readme_gives_each_experiment_of_the_protocol_once(self):
        readme = (HERE / "README.md").read_text()
        table = readme.split("### Which experiments")[1].split("### What is done")[0]
        count: dict[str, int] = {}
        names = []
        for line in table.splitlines():
            if line.startswith("| `"):
                _, first, status, _ = line.split("|", 3)
                found = re.findall(r"`([^`]+)`", first)
                names += found
                count[status.strip()] = count.get(status.strip(), 0) + len(found)
        self.assertEqual(len(names), len(set(names)))
        self.assertEqual(
            count,
            {
                "**run**": 2,
                "**run, emissions only**": 3,
                "possible, not run": 16,
                "emissions only, not run": 3,
                "not possible": 68,
            },
        )


if __name__ == "__main__":
    unittest.main()
