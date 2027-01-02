"""Offline pack round trip with the pinned FaIR 2.2.5 environment.

The inputs below are fixtures made from the committed pack, not Zenodo source
files. Their hashes are different by design. This checks the transformation
independently of the download and the original input pins.
"""

import csv
import json
from pathlib import Path
import shutil
import tempfile
import unittest
from unittest.mock import patch

import numpy as np
import xarray as xr

from build_pack import build, main
from calibration import HERE, load_calibration, sha256

PACK = HERE.parents[1] / "packs" / "scenarios"


def fixtures(config: dict, sources: Path) -> None:
    """Put the published values into the table and array shapes the recipe expects."""
    names = config["pack_files"]
    paths = {key: sources / src["name"] for key, src in config["sources"].items()}
    shutil.copyfile(PACK / names["posterior"], paths["posterior"])
    paths["projection"].write_text("# Reference only, never executed.\n")
    with (PACK / names["species"]).open() as handle:
        species = {row["name"]: row for row in csv.DictReader(handle)}
    ch4 = species["CH4"]
    sensitivity = "ch4_lifetime_chemical_sensitivity"
    chemicals = ["CH4", "N2O", "VOC", "NOx", "Equivalent effective stratospheric chlorine"]
    with paths["ch4"].open("w") as handle:
        writer = csv.writer(handle)
        writer.writerow(["", "base", "CH4", "N2O", "VOC", "NOx", "HC", "temp"])
        writer.writerow([
            "historical_best", ch4["unperturbed_lifetime0"],
            *(species[k][sensitivity] for k in chemicals),
            ch4["lifetime_temperature_sensitivity"],
        ])
    landuse = species["CO2 AFOLU"]["land_use_cumulative_emissions_to_forcing"]
    lapsi = species["BC"]["lapsi_radiative_efficiency"]
    paths["landuse"].write_text(f",CO2_AFOLU\nhistorical_best,{landuse}\n")
    paths["lapsi"].write_text(f",BC\nhistorical_best,{lapsi}\n")

    with (PACK / names["forcing"]).open() as handle:
        forcing = list(csv.DictReader(handle))
    for key, index in [("solar", "year"), ("volcanic", "timebounds")]:
        with paths[key].open("w") as handle:
            writer = csv.writer(handle)
            writer.writerow([index, "erf"])
            for row in forcing:
                year = int(float(row["year"]))
                if key != "volcanic" or year <= 2101:
                    writer.writerow([year, row[f"{key}_erf"]])

    years = np.arange(config["start_year"], config["end_year"]) + 0.5
    scenarios = list(config["scenarios"])
    coords = dict(
        timepoints=years, scenario=scenarios, config=["unspecified"], specie=list(species)
    )
    data = xr.DataArray(np.nan, coords=coords, dims=list(coords)).copy()
    for s in scenarios:
        for name in [names["history"], names["scenario"].format(scenario=s)]:
            with (PACK / name).open() as handle:
                reader = csv.reader(handle)
                columns = next(reader)[1:]
                rows = np.asarray(list(reader), dtype=float)
            index = dict(scenario=s, config="unspecified", timepoints=rows[:, 0], specie=columns)
            data.loc[index] = rows[:, 1:]
    data.to_netcdf(paths["emissions"], engine="h5netcdf")
    for key, path in paths.items():
        config["sources"][key]["sha256"] = sha256(path)


class PackBuilder(unittest.TestCase):
    def test_cli_paths(self):
        config = load_calibration("1.4.1")
        for args in ([], ["--calibration", "1.4.1"]):
            with patch("sys.argv", ["build_pack.py", *args]), patch("build_pack.build") as call:
                main()
                call.assert_called_once_with(config, HERE / ".sources", PACK)
        with (
            patch("sys.argv", ["build_pack.py", "cache", "out", "--calibration", "1.4.1"]),
            patch("build_pack.build") as call,
        ):
            main()
            call.assert_called_once_with(config, Path("cache"), Path("out"))

    @patch("upstreams.REVIEWED_SSP", {("1.4.1", "10566813", "4589756"), ("0.0.1", "10566813", "4589756")})
    def test_a_different_description_selects_its_own_members_scenarios_and_files(self):
        with tempfile.TemporaryDirectory() as tmp:
            sources = Path(tmp)
            config = load_calibration()
            config.update(version="0.0.1", pack="fixture", golden_dir="fixture-golden", members=6)
            config["scenarios"] = {s: config["scenarios"][s] for s in config["golden"]["scenarios"]}
            config["golden"].update(
                members={"2.3": [0, 5]}, stochastic_members=[1, 2], rcmip_members=[3, 4]
            )
            fixtures(config, sources)
            posterior = config["sources"]["posterior"]
            source = sources / posterior["name"]
            source.write_bytes(b"".join(source.read_bytes().splitlines(keepends=True)[:7]))
            posterior["sha256"] = sha256(source)
            names = config["pack_files"]
            names.update(history="past.csv", scenario="future_{scenario}.csv")
            (sources / "0.0.1.json").write_text(json.dumps(config))
            pack = sources / "fixture"
            build(load_calibration("0.0.1", sources), sources, pack)
            manifest = json.loads((pack / "manifest.json").read_text())
            self.assertEqual(manifest["pack"], "fixture")
            self.assertEqual(manifest["model"]["members"], 6)
            self.assertEqual(manifest["model"]["scenarios"], ["ssp119", "ssp245", "ssp585"])
            self.assertEqual(sha256(pack / "past.csv"), sha256(PACK / "emissions_historical.csv"))
            self.assertEqual(sha256(pack / "future_ssp245.csv"), sha256(PACK / "emissions_ssp245.csv"))
            before = {p.name: sha256(p) for p in pack.iterdir()}
            names["history"] = "past_v2.csv"
            with self.assertRaisesRegex(RuntimeError, "unlisted.*past.csv"):
                build(config, sources, pack)
            self.assertEqual(before, {p.name: sha256(p) for p in pack.iterdir()})

    def test_round_trip(self):
        with tempfile.TemporaryDirectory() as tmp:
            sources = Path(tmp)
            pack = sources / "pack"
            config = load_calibration("1.4.1")
            fixtures(config, sources)
            config["members"] -= 1
            with self.assertRaisesRegex(RuntimeError, "posterior size"):
                build(config, sources, pack)
            self.assertFalse(pack.exists())
            config["members"] += 1
            build(config, sources, pack)

            # Only the archived fixtures' SHA-256 values differ in the manifest.
            expected = (PACK / "manifest.json").read_text()
            original = load_calibration("1.4.1")
            for key in ["emissions", "solar", "volcanic"]:
                expected = expected.replace(
                    original["sources"][key]["sha256"], config["sources"][key]["sha256"]
                )
            for entry in json.loads(expected)["files"]:
                name = entry["path"]
                self.assertEqual(sha256(pack / name), sha256(PACK / name), name)
            self.assertEqual((pack / "manifest.json").read_bytes(), expected.encode())
            other = dict(config, version="0.0.1")
            with self.assertRaisesRegex(RuntimeError, "another calibration"):
                build(other, sources, pack)
            (sources / config["sources"]["solar"]["name"]).write_bytes(b"corrupt")
            with self.assertRaisesRegex(RuntimeError, "SHA-256 mismatch"):
                build(config, sources, pack)


if __name__ == "__main__":
    unittest.main()
