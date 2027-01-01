#!/usr/bin/env python
"""Build the RCMIP inputs of the reference comparison from the published file.

The RCMIP protocol v5.1.0 (Nicholls et al. 2020,
https://doi.org/10.5194/gmd-13-5175-2020; data
https://doi.org/10.5281/zenodo.4589756, CC BY-SA 4.0) gives emissions under its
own names and units. This script writes one CSV per experiment to ``rcmip/``, in
the names and units of the scenario pack, with a manifest. The values are
RCMIP's as published: they are not harmonised to the history the calibration was
made with, so the runs test the port and not the climate.

``SPECIES`` is the only place where names and units are mapped. What else is
done to the numbers, all of it recorded in the manifest:

* years that RCMIP leaves out are interpolated linearly, and a series that stops
  before the experiment does keeps its last value, which is what Python FaIR's
  ``fill_from_rcmip`` does;
* a species RCMIP does not give takes the scenario pack's values (``fill``).

Usage, after ``fetch_sources.py``::

    python rcmip_inputs.py [SOURCES_DIR]
    python rcmip_inputs.py --cross-check [SOURCES_DIR]   # needs the fair package

The first needs the standard library only. The second writes nothing: it reads the
same scenarios with ``fill_from_rcmip``, which has a name and unit table of its
own, and compares the result with the files in ``rcmip/``.
"""

from __future__ import annotations

import csv
import hashlib
import json
import pathlib
import sys

from fetch_sources import RCMIP_EMISSIONS, RCMIP_FILES, RCMIP_RECORD

HERE = pathlib.Path(__file__).resolve().parent
PACK = HERE.parents[1] / "packs" / "scenarios"
OUT = HERE / "rcmip"
#: The pack's solar and volcanic forcing ends at this timebound.
END_YEAR = 2300

#: Pack species -> (RCMIP variable, RCMIP unit, pack unit), in the pack's order.
#: The units are written out on both sides so that the factor between them is
#: computed and not typed; the builder checks the RCMIP unit against the file.
#: RCMIP's "NOx" is NO2 by mass, as FaIR's is (but see the README on burning).
SPECIES = {
    "CO2 FFI": ("Emissions|CO2|MAGICC Fossil and Industrial", "Mt CO2/yr", "Gt CO2/yr"),
    "CO2 AFOLU": ("Emissions|CO2|MAGICC AFOLU", "Mt CO2/yr", "Gt CO2/yr"),
    "CH4": ("Emissions|CH4", "Mt CH4/yr", "Mt CH4/yr"),
    "N2O": ("Emissions|N2O", "kt N2O/yr", "Mt N2O/yr"),
    "Sulfur": ("Emissions|Sulfur", "Mt SO2/yr", "Mt SO2/yr"),
    "BC": ("Emissions|BC", "Mt BC/yr", "Mt BC/yr"),
    "OC": ("Emissions|OC", "Mt OC/yr", "Mt OC/yr"),
    "NH3": ("Emissions|NH3", "Mt NH3/yr", "Mt NH3/yr"),
    "NOx": ("Emissions|NOx", "Mt NOx/yr", "Mt NOx/yr"),
    "VOC": ("Emissions|VOC", "Mt VOC/yr", "Mt VOC/yr"),
    "CO": ("Emissions|CO", "Mt CO/yr", "Mt CO/yr"),
    "CFC-11": ("Emissions|Montreal Gases|CFC|CFC11", "kt CFC11/yr", "kt CFC11/yr"),
    "CFC-12": ("Emissions|Montreal Gases|CFC|CFC12", "kt CFC12/yr", "kt CFC12/yr"),
    "CFC-113": ("Emissions|Montreal Gases|CFC|CFC113", "kt CFC113/yr", "kt CFC113/yr"),
    "CFC-114": ("Emissions|Montreal Gases|CFC|CFC114", "kt CFC114/yr", "kt CFC114/yr"),
    "CFC-115": ("Emissions|Montreal Gases|CFC|CFC115", "kt CFC115/yr", "kt CFC115/yr"),
    "HCFC-22": ("Emissions|Montreal Gases|HCFC22", "kt HCFC22/yr", "kt HCFC22/yr"),
    "HCFC-141b": ("Emissions|Montreal Gases|HCFC141b", "kt HCFC141b/yr", "kt HCFC141b/yr"),
    "HCFC-142b": ("Emissions|Montreal Gases|HCFC142b", "kt HCFC142b/yr", "kt HCFC142b/yr"),
    "CCl4": ("Emissions|Montreal Gases|CCl4", "kt CCl4/yr", "kt CCl4/yr"),
    "CHCl3": ("Emissions|Montreal Gases|CHCl3", "kt CHCl3/yr", "kt CHCl3/yr"),
    "CH2Cl2": ("Emissions|Montreal Gases|CH2Cl2", "kt CH2Cl2/yr", "kt CH2Cl2/yr"),
    "CH3Cl": ("Emissions|Montreal Gases|CH3Cl", "kt CH3Cl/yr", "kt CH3Cl/yr"),
    "CH3CCl3": ("Emissions|Montreal Gases|CH3CCl3", "kt CH3CCl3/yr", "kt CH3CCl3/yr"),
    "CH3Br": ("Emissions|Montreal Gases|CH3Br", "kt CH3Br/yr", "kt CH3Br/yr"),
    "Halon-1211": ("Emissions|Montreal Gases|Halon1211", "kt Halon1211/yr", "kt Halon1211/yr"),
    "Halon-1301": ("Emissions|Montreal Gases|Halon1301", "kt Halon1301/yr", "kt Halon1301/yr"),
    "Halon-2402": ("Emissions|Montreal Gases|Halon2402", "kt Halon2402/yr", "kt Halon2402/yr"),
    "CF4": ("Emissions|F-Gases|PFC|CF4", "kt CF4/yr", "kt CF4/yr"),
    "C2F6": ("Emissions|F-Gases|PFC|C2F6", "kt C2F6/yr", "kt C2F6/yr"),
    "C3F8": ("Emissions|F-Gases|PFC|C3F8", "kt C3F8/yr", "kt C3F8/yr"),
    "c-C4F8": ("Emissions|F-Gases|PFC|cC4F8", "kt cC4F8/yr", "kt cC4F8/yr"),
    "C4F10": ("Emissions|F-Gases|PFC|C4F10", "kt C4F10/yr", "kt C4F10/yr"),
    "C5F12": ("Emissions|F-Gases|PFC|C5F12", "kt C5F12/yr", "kt C5F12/yr"),
    "C6F14": ("Emissions|F-Gases|PFC|C6F14", "kt C6F14/yr", "kt C6F14/yr"),
    "C7F16": ("Emissions|F-Gases|PFC|C7F16", "kt C7F16/yr", "kt C7F16/yr"),
    "C8F18": ("Emissions|F-Gases|PFC|C8F18", "kt C8F18/yr", "kt C8F18/yr"),
    "NF3": ("Emissions|F-Gases|NF3", "kt NF3/yr", "kt NF3/yr"),
    "SF6": ("Emissions|F-Gases|SF6", "kt SF6/yr", "kt SF6/yr"),
    "SO2F2": ("Emissions|F-Gases|SO2F2", "kt SO2F2/yr", "kt SO2F2/yr"),
    "HFC-125": ("Emissions|F-Gases|HFC|HFC125", "kt HFC125/yr", "kt HFC125/yr"),
    "HFC-134a": ("Emissions|F-Gases|HFC|HFC134a", "kt HFC134a/yr", "kt HFC134a/yr"),
    "HFC-143a": ("Emissions|F-Gases|HFC|HFC143a", "kt HFC143a/yr", "kt HFC143a/yr"),
    "HFC-152a": ("Emissions|F-Gases|HFC|HFC152a", "kt HFC152a/yr", "kt HFC152a/yr"),
    "HFC-227ea": ("Emissions|F-Gases|HFC|HFC227ea", "kt HFC227ea/yr", "kt HFC227ea/yr"),
    "HFC-23": ("Emissions|F-Gases|HFC|HFC23", "kt HFC23/yr", "kt HFC23/yr"),
    "HFC-236fa": ("Emissions|F-Gases|HFC|HFC236fa", "kt HFC236fa/yr", "kt HFC236fa/yr"),
    "HFC-245fa": ("Emissions|F-Gases|HFC|HFC245fa", "kt HFC245fa/yr", "kt HFC245fa/yr"),
    "HFC-32": ("Emissions|F-Gases|HFC|HFC32", "kt HFC32/yr", "kt HFC32/yr"),
    "HFC-365mfc": ("Emissions|F-Gases|HFC|HFC365mfc", "kt HFC365mfc/yr", "kt HFC365mfc/yr"),
    "HFC-4310mee": ("Emissions|F-Gases|HFC|HFC4310mee", "kt HFC4310mee/yr", "kt HFC4310mee/yr"),
}

#: The experiments, by their name in the protocol.
#:
#: ``scenario``: the rows of the emissions file, which drops the protocol's
#: "esm-" and "-allGHG". ``natural``: whether solar and volcanic forcing follow
#: the pack's series or stay at zero. ``fill``: where a species that RCMIP does
#: not give comes from, the pack's 1750 value kept constant ("1750") or the
#: pack's history followed by one of its scenarios. ``emissions_only``: the
#: protocol holds the other greenhouse gases at pre-industrial concentrations,
#: which the model cannot do, so only the emission rows are run and the result is
#: not the protocol's experiment. They are the runs in which RCMIP gives zero for
#: every gas but CO2.
EXPERIMENTS = {
    "esm-bell-1000PgC": {
        "scenario": "esm-bell-1000PgC",
        "natural": False,
        "fill": "1750",
        "emissions_only": True,
    },
    "esm-pi-CO2pulse": {
        "scenario": "esm-pi-CO2pulse",
        "natural": False,
        "fill": "1750",
        "emissions_only": True,
    },
    "esm-pi-cdr-pulse": {
        "scenario": "esm-pi-cdr-pulse",
        "natural": False,
        "fill": "1750",
        "emissions_only": True,
    },
    "esm-rcp85-allGHG": {
        "scenario": "rcp85",
        "natural": True,
        "fill": "ssp585",
        "emissions_only": False,
    },
    "esm-ssp370-lowNTCF-gidden-allGHG": {
        "scenario": "ssp370-lowNTCF-gidden",
        "natural": True,
        "fill": None,
        "emissions_only": False,
    },
}

#: Kilotonnes in one of each mass prefix. Integers, so that factors are exact.
KILOTONNES = {"kt": 1, "Mt": 1000, "Gt": 1_000_000}

LICENCE = {
    "spdx": "CC-BY-SA-4.0",
    "url": "https://creativecommons.org/licenses/by-sa/4.0/",
}
ATTRIBUTION = (
    "Adapted from the Reduced Complexity Model Intercomparison Project (RCMIP) "
    "protocol v5.1.0, Nicholls, Z. and Lewis, J. (2021), "
    "https://doi.org/10.5281/zenodo.4589756, CC BY-SA 4.0, described in Nicholls, Z. "
    "et al. (2020), https://doi.org/10.5194/gmd-13-5175-2020."
)
EMISSIONS_ONLY = (
    "RCMIP's emissions for this experiment, not the experiment as the protocol "
    "specifies it: the other greenhouse gases are at zero emissions here, where the "
    "protocol keeps them at pre-industrial concentrations."
)


def pack_files(fill: str | None) -> list[str]:
    """The files of the scenario pack that a ``fill`` takes values from."""
    if fill is None:
        return []
    future = [] if fill == "1750" else [f"emissions_{fill}.csv"]
    return ["emissions_historical.csv", *future]


def attribution(fills: list[str | None]) -> str:
    """Credit for RCMIP and for what the pack supplies, in the pack's own words.

    The pack's text is copied and not summarised, because its files hold values of
    other share-alike datasets, each of which has to be named.
    """
    manifest = json.loads((PACK / "manifest.json").read_text())
    entries = {f["path"]: f for f in manifest["files"]}
    names = list(dict.fromkeys(name for fill in fills for name in pack_files(fill)))
    if not names:
        return ATTRIBUTION
    credits: list[str] = []
    for name in names:
        if entries[name]["licence"] != LICENCE:
            raise RuntimeError(f"{name} is no longer under {LICENCE['spdx']}")
        text = entries[name]["attribution"]
        if not any(text in credit for credit in credits):
            credits.append(text)
    return (
        f"{ATTRIBUTION} Species that RCMIP does not give: adapted from "
        f"{' and '.join(names)} of packs/scenarios, CC BY-SA 4.0. Credits of those "
        f"files: {' '.join(credits)}"
    )


def source() -> dict:
    """Where every file made from RCMIP comes from."""
    return {
        "url": f"https://zenodo.org/records/{RCMIP_RECORD}/files/{RCMIP_EMISSIONS}",
        "doi": f"10.5281/zenodo.{RCMIP_RECORD}",
        "version": "5.1.0",
        "upstream_sha256": RCMIP_FILES[RCMIP_EMISSIONS],
    }


def convert(value: float, unit: str, wanted: str) -> float:
    """``value`` in ``unit`` as a number in ``wanted``, for one substance."""
    (prefix, substance), (wanted_prefix, wanted_substance) = unit.split(" "), wanted.split(" ")
    if substance != wanted_substance:
        raise ValueError(f"cannot convert {unit!r} to {wanted!r}")
    numerator, denominator = KILOTONNES[prefix], KILOTONNES[wanted_prefix]
    # one correctly rounded operation: multiply by, or divide by, a whole number
    if numerator >= denominator:
        return value * (numerator // denominator)
    return value / (denominator // numerator)


def fill_years(series: dict[int, float], years: range) -> list[float]:
    """One value per year: linear between the years given, the last one after them."""
    known = sorted(series)
    if years[0] < known[0]:
        raise ValueError(f"no value for {years[0]}, the series starts in {known[0]}")
    out, k = [], 0
    for year in years:
        while k + 1 < len(known) and known[k + 1] <= year:
            k += 1
        low = known[k]
        if year == low or k + 1 == len(known):
            out.append(series[low])
        else:
            high = known[k + 1]
            weight = (year - low) / (high - low)
            out.append(series[low] + weight * (series[high] - series[low]))
    return out


def read_rcmip(path: pathlib.Path, scenarios: set[str]) -> dict:
    """{scenario: {variable: (unit, {year: value})}} for the whole world."""
    found: dict[str, dict] = {name: {} for name in scenarios}
    with open(path, newline="") as handle:
        reader = csv.reader(handle)
        header = next(reader)
        at = {name: header.index(name) for name in ("Scenario", "Region", "Variable", "Unit")}
        years = [(i, int(name)) for i, name in enumerate(header) if name.isdigit()]
        for row in reader:
            if row[at["Scenario"]] not in found or row[at["Region"]] != "World":
                continue
            variables = found[row[at["Scenario"]]]
            name = row[at["Variable"]]
            if name in variables:
                raise RuntimeError(f"{row[at['Scenario']]}: {name} is given twice")
            variables[name] = (
                row[at["Unit"]],
                {year: float(row[i]) for i, year in years if row[i] != ""},
            )
    return found


def read_pack(name: str) -> dict[str, dict[int, float]]:
    """A CSV of the scenario pack as {species: {year: value}}."""
    with open(PACK / name, newline="") as handle:
        rows = list(csv.DictReader(handle))
    columns = [c for c in rows[0] if c != "year"]
    return {c: {int(float(r["year"])): float(r[c]) for r in rows} for c in columns}


def experiment_table(variables: dict, fill: str | None) -> tuple[range, dict, list[str]]:
    """Years, {species: values in pack units} and the species taken from the pack."""
    given = {s: variables[v] for s, (v, _, _) in SPECIES.items() if v in variables}
    first = min(min(series) for _, series in given.values())
    last = max(max(series) for _, series in given.values())
    years = range(first, min(last, END_YEAR - 1) + 1)
    history = read_pack("emissions_historical.csv")
    future = read_pack(f"emissions_{fill}.csv") if fill not in (None, "1750") else {}
    columns, filled = {}, []
    for specie, (variable, unit, wanted) in SPECIES.items():
        if specie in given:
            found, series = given[specie]
            if found != unit:
                raise RuntimeError(f"{variable} is in {found!r}, the table says {unit!r}")
            columns[specie] = [convert(v, unit, wanted) for v in fill_years(series, years)]
            continue
        filled.append(specie)
        if fill is None:
            raise RuntimeError(f"RCMIP does not give {specie}")
        if fill == "1750":
            columns[specie] = [history[specie][1750]] * len(years)
        else:
            both = {**history[specie], **future[specie]}
            columns[specie] = [both[year] for year in years]
    unit, total = variables["Emissions|CO2"]
    for i, want in enumerate(fill_years(total, years)):
        got = columns["CO2 FFI"][i] + columns["CO2 AFOLU"][i]
        if abs(got - convert(want, unit, "Gt CO2/yr")) > 1e-6:
            raise RuntimeError(f"CO2 in {years[i]}: the parts do not add up to the total")
    return years, columns, filled


def build(sources: pathlib.Path) -> None:
    path = sources / RCMIP_EMISSIONS
    if hashlib.sha256(path.read_bytes()).hexdigest() != RCMIP_FILES[RCMIP_EMISSIONS]:
        raise RuntimeError(f"{path} is not the published file")
    data = read_rcmip(path, {e["scenario"] for e in EXPERIMENTS.values()})
    OUT.mkdir(exist_ok=True)
    files = []
    for name, experiment in EXPERIMENTS.items():
        years, columns, filled = experiment_table(data[experiment["scenario"]], experiment["fill"])
        target = OUT / f"emissions_{name}.csv"
        with open(target, "w", newline="") as handle:
            writer = csv.writer(handle, lineterminator="\n")
            writer.writerow(["year", *SPECIES])
            for i, year in enumerate(years):
                writer.writerow([f"{year}.5", *(repr(columns[s][i]) for s in SPECIES)])
        modification = (
            "World totals of the 51 species of the scenario pack, in its names and "
            "units; years that RCMIP leaves out interpolated linearly, the last value "
            "kept to the end of the experiment."
        )
        if filled:
            origin = (
                "the 1750 value of packs/scenarios, kept constant"
                if experiment["fill"] == "1750"
                else f"the history and {experiment['fill']} of packs/scenarios"
            )
            modification += f" Species that RCMIP does not give ({', '.join(filled)}): {origin}."
        content = target.read_bytes()
        files.append(
            {
                "path": target.name,
                "bytes": len(content),
                "sha256": hashlib.sha256(content).hexdigest(),
                "title": f"RCMIP experiment {name}, emissions {years[0]}-{years[-1]}",
                "experiment": name,
                "rcmip_scenario": experiment["scenario"],
                "natural_forcing": experiment["natural"],
                "source": source(),
                "licence": LICENCE,
                "attribution": attribution([experiment["fill"]]),
                "modified": True,
                "modification": modification,
                "filled_from_pack": filled,
                "pack_files": pack_files(experiment["fill"]),
                **({"protocol_note": EMISSIONS_ONLY} if experiment["emissions_only"] else {}),
            }
        )
        print(f"{target.name}: {years[0]}-{years[-1]}, {len(content)} bytes, {len(filled)} filled")
    manifest = {
        "id": "rcmip-validation-inputs",
        "title": "RCMIP v5.1.0 emissions, as inputs of the FaIR reference comparison",
        "description": (
            "Test inputs only: the calibration was not made for these emissions, so the "
            "results are not shown to users. Built by validation/fair/rcmip_inputs.py."
        ),
        "licence": LICENCE,
        "files": files,
    }
    (OUT / "manifest.json").write_text(json.dumps(manifest, indent=1) + "\n")


def cross_check(sources: pathlib.Path) -> None:
    """Compare the files with what FaIR's own RCMIP reader gives."""
    import numpy as np
    from fair import FAIR
    from fair.io import fill_from, read_properties

    # fill_from_rcmip downloads three files; only the emissions are used here
    fill_from.pooch.retrieve = lambda url, known_hash: str(sources / RCMIP_EMISSIONS)
    worst = 0.0
    for name, experiment in EXPERIMENTS.items():
        with open(OUT / f"emissions_{name}.csv", newline="") as handle:
            rows = list(csv.DictReader(handle))
        manifest = json.loads((OUT / "manifest.json").read_text())
        entry = next(f for f in manifest["files"] if f["experiment"] == name)
        species = [s for s in SPECIES if s not in entry["filled_from_pack"]]
        f = FAIR()
        first = int(float(rows[0]["year"]))
        f.define_time(first, first + len(rows), 1)
        f.define_scenarios([experiment["scenario"]])
        f.define_configs(["one"])
        _, properties = read_properties(filename=str(PACK / "species_configs_properties.csv"))
        f.define_species(species, {s: properties[s] for s in species})
        f.allocate()
        fill_from.fill_from_rcmip(f)
        for specie in species:
            want = f.emissions.sel(specie=specie).values.squeeze()
            got = np.array([float(row[specie]) for row in rows])
            scale = np.abs(want).max()
            error = np.abs(got - want).max() / scale if scale else np.abs(got).max()
            if not error < 1e-12:
                sys.exit(f"{name}: {specie} differs from fill_from_rcmip by {error:.1e}")
            worst = max(worst, error)
        print(f"{name}: {len(species)} species agree with fill_from_rcmip")
    print(f"largest difference, relative to the series' largest value: {worst:.1e}")


def main() -> int:
    args = sys.argv[1:]
    check = "--cross-check" in args
    if check:
        args.remove("--cross-check")
    sources = pathlib.Path(args[0]) if args else HERE / ".sources"
    (cross_check if check else build)(sources)
    return 0


if __name__ == "__main__":
    sys.exit(main())
