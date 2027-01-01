#!/usr/bin/env python
"""Build ``packs/scenarios`` from the upstream sources.

The pack is what the app ships and what both the Rust port and the Python
reference run read, so the two are always fed byte-identical inputs. Run
``fetch_sources.py`` first.

What is written:

``calibrated_constrained_parameters.csv``
    The 841-member constrained posterior, copied verbatim from Zenodo.

``species_configs_properties.csv``
    FaIR's default species table (from the installed ``fair`` package) with the
    calibration-wide values of fair-calibrate v1.4.1 applied, exactly as the
    upstream projection script ``05_constrained-ssp-projections.py`` applies
    them: methane lifetime and its chemical sensitivities, the land-use and
    snow-albedo scale factors, 1750 baseline emissions and the volcanic
    efficacy. The three species that calibration leaves out are removed. Cells
    that are not overridden keep the exact text of the upstream file.

``emissions_historical.csv`` and ``emissions_<scenario>.csv``
    Annual emissions on FaIR's timepoints (mid-year). The eight SSPs share one
    history to 2021 because fair-calibrate harmonises them to observed
    emissions; each scenario file holds 2022 onwards. Only species that take
    emissions are kept and the series stop at ``END_YEAR``.

``forcing_solar_volcanic.csv``
    Solar and volcanic effective radiative forcing on FaIR's timebounds, plus
    the linear ramp that the calibration multiplies by its solar trend factor.

``manifest.json``
    Source, version, licence, attribution and SHA-256 for every file, and the
    datasets behind fair-calibrate with their own licences (``upstreams.py``).
    A file is labelled with the strictest licence among the datasets whose
    values it contains, which for most files is stricter than the CC BY 4.0
    that fair-calibrate states.

Usage::

    python build_pack.py [SOURCES_DIR] [PACK_DIR]
"""

from __future__ import annotations

import csv
import hashlib
import importlib.metadata
import importlib.resources
import json
import pathlib
import shutil
import sys

import numpy as np
import pandas as pd
import xarray as xr

from upstreams import (
    FORCING,
    HISTORY,
    POSTERIOR,
    SCENARIO,
    SPECIES_TABLE,
    UPSTREAMS,
    provenance,
)

START_YEAR = 1750
END_YEAR = 2300  # last timebound kept; emissions run to END_YEAR - 0.5
SOLAR_TREND_END_YEAR = 2020  # the ramp is linspace(0, 1) over 1750..2020

SCENARIOS = [
    "ssp119",
    "ssp126",
    "ssp245",
    "ssp370",
    "ssp434",
    "ssp460",
    "ssp534-over",
    "ssp585",
]
SCENARIO_TITLES = {
    "ssp119": "SSP1-1.9",
    "ssp126": "SSP1-2.6",
    "ssp245": "SSP2-4.5",
    "ssp370": "SSP3-7.0",
    "ssp434": "SSP4-3.4",
    "ssp460": "SSP4-6.0",
    "ssp534-over": "SSP5-3.4-overshoot",
    "ssp585": "SSP5-8.5",
}

#: Species that fair-calibrate v1.4.1 removes from FaIR's default list.
REMOVED_SPECIES = ["Halon-1202", "NOx aviation", "Contrails"]

#: 1750 baseline emissions hard-coded in the upstream projection script.
BASELINE_EMISSIONS = {
    "CH4": "38.246272",
    "N2O": "0.92661989",
    "NOx": "19.41683292",
    "Sulfur": "2.293964929",
    "CO": "348.4549732",
    "VOC": "60.62284009",
    "BC": "2.096765609",
    "OC": "15.44571911",
    "NH3": "6.656462698",
    "CCl4": "0.02129917",
    "CHCl3": "202.7251231",
    "CH2Cl2": "211.0095537",
    "CH3Cl": "4544.519056",
    "CH3Br": "111.4920237",
    "Halon-1211": "0.008146006",
    "SO2F2": "0.000010554155",
    "CF4": "0",
}

ZENODO_DOI = "10.5281/zenodo.10566813"
ZENODO_URL = "https://zenodo.org/records/10566813"
ZENODO_ATTRIBUTION = (
    "Smith, C. (2024). FaIR calibration data (v1.4.1) [Data set]. Zenodo. "
    "https://doi.org/10.5281/zenodo.10566813"
)
BURNING_ATTRIBUTION = (
    "Biomass burning before 1997: van Marle et al. (2017), "
    "https://doi.org/10.5194/gmd-10-3329-2017, data "
    "https://doi.org/10.22033/ESGF/input4MIPs.1117."
)
CONCENTRATION_ATTRIBUTION = (
    "Early concentrations of halogenated gases: Meinshausen et al. (2017), "
    "https://doi.org/10.5194/gmd-10-2057-2017, data "
    "https://doi.org/10.22033/ESGF/input4MIPs.1118."
)
SOLAR_ATTRIBUTION = (
    "Solar forcing: Matthes et al. (2017), "
    "https://doi.org/10.5194/gmd-10-2247-2017, data "
    "https://doi.org/10.22033/ESGF/input4MIPs.1122, as used in IPCC AR6. Volcanic "
    "forcing: Forster et al. (2023), https://doi.org/10.5194/essd-15-2295-2023."
)
CC_BY = {
    "spdx": "CC-BY-4.0",
    "url": "https://creativecommons.org/licenses/by/4.0/",
}
CC_BY_SA = {
    "spdx": "CC-BY-SA-4.0",
    "url": "https://creativecommons.org/licenses/by-sa/4.0/",
}
APACHE = {
    "spdx": "Apache-2.0",
    "url": "https://www.apache.org/licenses/LICENSE-2.0",
}


def sha256(path: pathlib.Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def exact(text: str) -> float:
    """Parse a decimal string; pandas and Python must agree on every bit."""
    return float(text)


def build_species_table(sources: pathlib.Path, dest: pathlib.Path) -> dict:
    default = importlib.resources.files("fair") / (
        "defaults/data/ar6/species_configs_properties.csv"
    )
    with importlib.resources.as_file(default) as path:
        upstream_sha = sha256(path)
        with open(path, newline="") as handle:
            rows = list(csv.reader(handle))
    header, body = rows[0], rows[1:]
    col = {name: i for i, name in enumerate(header)}
    table = {row[0]: row for row in body if row[0] not in REMOVED_SPECIES}
    if len(table) != len(body) - len(REMOVED_SPECIES):
        raise RuntimeError("species to remove not found in the default table")

    def put(specie: str, column: str, value: str) -> None:
        float(value)  # must be numeric
        table[specie][col[column]] = value

    ch4 = pd.read_csv(sources / "CH4_lifetime.csv", index_col=0, dtype=str)
    ch4 = ch4.loc["historical_best"]
    for box in range(4):
        put("CH4", f"unperturbed_lifetime{box}", ch4["base"])
    sensitivity = "ch4_lifetime_chemical_sensitivity"
    put("CH4", sensitivity, ch4["CH4"])
    put("N2O", sensitivity, ch4["N2O"])
    put("VOC", sensitivity, ch4["VOC"])
    put("NOx", sensitivity, ch4["NOx"])
    put("Equivalent effective stratospheric chlorine", sensitivity, ch4["HC"])
    put("CH4", "lifetime_temperature_sensitivity", ch4["temp"])

    landuse = pd.read_csv(sources / "landuse_scale_factor.csv", index_col=0, dtype=str)
    put(
        "CO2 AFOLU",
        "land_use_cumulative_emissions_to_forcing",
        landuse.loc["historical_best", "CO2_AFOLU"],
    )
    lapsi = pd.read_csv(sources / "lapsi_scale_factor.csv", index_col=0, dtype=str)
    put("BC", "lapsi_radiative_efficiency", lapsi.loc["historical_best", "BC"])

    for specie, value in BASELINE_EMISSIONS.items():
        put(specie, "baseline_emissions", value)
    put("Volcanic", "forcing_efficacy", "0.6")

    with open(dest, "w", newline="") as handle:
        writer = csv.writer(handle, lineterminator="\n")
        writer.writerow(header)
        for row in body:
            if row[0] in table:
                writer.writerow(table[row[0]])
    return {
        "species": [row[0] for row in body if row[0] in table],
        "upstream_sha256": upstream_sha,
        "fair_version": importlib.metadata.version("fair"),
    }


def write_series(path: pathlib.Path, index_name, index, columns, values) -> None:
    """Write a wide CSV with shortest round-trip floats (exact f64 values)."""
    with open(path, "w", newline="") as handle:
        writer = csv.writer(handle, lineterminator="\n")
        writer.writerow([index_name, *columns])
        for label, row in zip(index, values):
            writer.writerow([repr(float(label)), *(repr(float(v)) for v in row)])


def main() -> int:
    here = pathlib.Path(__file__).resolve().parent
    sources = pathlib.Path(sys.argv[1]) if len(sys.argv) > 1 else here / ".sources"
    pack = (
        pathlib.Path(sys.argv[2])
        if len(sys.argv) > 2
        else here.parents[1] / "packs" / "scenarios"
    )
    pack.mkdir(parents=True, exist_ok=True)
    files = []

    def record(name: str, **meta) -> None:
        path = pack / name
        files.append(
            {"path": name, "bytes": path.stat().st_size, "sha256": sha256(path), **meta}
        )

    # 1. calibration, verbatim -------------------------------------------------
    name = "calibrated_constrained_parameters.csv"
    shutil.copyfile(sources / name, pack / name)
    members = len(pd.read_csv(pack / name, index_col=0))
    record(
        name,
        title="FaIR constrained posterior, fair-calibrate v1.4.1 (841 members)",
        description=(
            "One row per ensemble member: energy balance, carbon cycle, aerosol, "
            "ozone and forcing-scale parameters, the 1750 CO2 concentration and "
            "the seed for internal variability. Calibrated with FaIR 2.1.3 and "
            "constrained to observations up to 2022. Unmodified copy."
        ),
        source={
            "url": f"{ZENODO_URL}/files/{name}",
            "doi": ZENODO_DOI,
            "version": "1.4.1",
            "upstream_sha256": sha256(sources / name),
        },
        licence=CC_BY,
        **provenance(POSTERIOR, "posterior"),
        attribution=ZENODO_ATTRIBUTION,
        modified=False,
    )

    # 2. species table ---------------------------------------------------------
    name = "species_configs_properties.csv"
    info = build_species_table(sources, pack / name)
    species = info["species"]
    record(
        name,
        title="FaIR species definitions and default parameters for calibration v1.4.1",
        description=(
            "FaIR's default species table with the calibration-wide values of "
            "fair-calibrate v1.4.1 applied (methane lifetime and chemical "
            "sensitivities, land-use and snow-albedo scale factors, 1750 baseline "
            "emissions, volcanic efficacy 0.6) and Halon-1202, NOx aviation and "
            "Contrails removed, following the upstream script "
            "05_constrained-ssp-projections.py. Built by "
            "validation/fair/build_pack.py."
        ),
        source=[
            {
                "url": "https://github.com/OMS-NetZero/FAIR/blob/v"
                + info["fair_version"]
                + "/src/fair/defaults/data/ar6/species_configs_properties.csv",
                "version": "fair " + info["fair_version"],
                "upstream_sha256": info["upstream_sha256"],
                "licence": APACHE,
            },
            {
                "url": ZENODO_URL,
                "doi": ZENODO_DOI,
                "version": "1.4.1",
                "files": [
                    "CH4_lifetime.csv",
                    "landuse_scale_factor.csv",
                    "lapsi_scale_factor.csv",
                    "fair_calibrate.zip: input/fair-2.1.3/v1.4/all-2022/"
                    "constraining/05_constrained-ssp-projections.py",
                ],
                "licence": CC_BY,
            },
        ],
        licence={
            "spdx": "Apache-2.0 AND CC-BY-SA-4.0",
            "url": CC_BY_SA["url"],
        },
        **provenance(SPECIES_TABLE, "species"),
        attribution=(
            "FaIR default species configuration: Smith, C. et al., FaIR "
            "(https://github.com/OMS-NetZero/FAIR), Apache-2.0. Calibrated values: "
            + ZENODO_ATTRIBUTION
            + " " + BURNING_ATTRIBUTION
            + " " + CONCENTRATION_ATTRIBUTION
        ),
        modified=True,
    )

    # 3. emissions -------------------------------------------------------------
    da = xr.load_dataarray(sources / "ssps_harmonized_1750-2499.nc", engine="h5netcdf")
    da = da.loc[dict(config="unspecified")]
    if list(da.specie.values) != species:
        raise RuntimeError("species order of the emissions file and table differ")
    n_timepoints = END_YEAR - START_YEAR
    timepoints = da.timepoints.values[:n_timepoints]
    if timepoints[0] != START_YEAR + 0.5 or timepoints[-1] != END_YEAR - 0.5:
        raise RuntimeError("unexpected time axis in the emissions file")
    values = da.sel(scenario=SCENARIOS).values[:n_timepoints]  # time, scenario, specie
    emitted = [i for i in range(len(species)) if not np.all(np.isnan(values[..., i]))]
    emitted_names = [species[i] for i in emitted]
    values = values[..., emitted]
    if np.isnan(values).any():
        raise RuntimeError("missing emissions for an emitted species")
    differs = np.any(values != values[:, 0:1, :], axis=(1, 2))
    split = int(np.argmax(differs))  # first timepoint where scenarios diverge
    emissions_source = {
        "url": f"{ZENODO_URL}/files/fair_calibrate.zip",
        "doi": ZENODO_DOI,
        "version": "1.4.1",
        "file_in_archive": "output/fair-2.1.3/v1.4/all-2022/emissions/"
        "ssps_harmonized_1750-2499.nc",
        "upstream_sha256": sha256(sources / "ssps_harmonized_1750-2499.nc"),
    }
    emissions_attribution = (
        ZENODO_ATTRIBUTION
        + " Historical emissions there are compiled from the Global Carbon "
        "Project, PRIMAP-hist, GFED and CEDS; the scenarios are the CMIP6 SSPs "
        "of the RCMIP protocol v5.1.0 (Nicholls et al. 2020, "
        "https://doi.org/10.5194/gmd-13-5175-2020, data "
        "https://doi.org/10.5281/zenodo.4589756), harmonised to 2022."
    )
    name = "emissions_historical.csv"
    write_series(pack / name, "year", timepoints[:split], emitted_names, values[:split, 0])
    record(
        name,
        title="Historical emissions shared by all scenarios",
        description=(
            f"Annual emissions for {len(emitted_names)} species on FaIR timepoints "
            f"{timepoints[0]}..{timepoints[split - 1]} in FaIR's native units "
            "(GtCO2/yr for CO2, Mt/yr for CH4, N2O and short-lived species, kt/yr "
            "for halogenated gases). Identical in every scenario of the source "
            "file; extracted without changing any value."
        ),
        source=emissions_source,
        licence=CC_BY_SA,
        **provenance(HISTORY, "history"),
        attribution=" ".join(
            [emissions_attribution, BURNING_ATTRIBUTION, CONCENTRATION_ATTRIBUTION]
        ),
        modified=True,
        modification="Subset: one scenario's history, species with emissions only.",
    )
    for i, scenario in enumerate(SCENARIOS):
        name = f"emissions_{scenario}.csv"
        write_series(pack / name, "year", timepoints[split:], emitted_names, values[split:, i])
        record(
            name,
            title=f"{SCENARIO_TITLES[scenario]} emissions, harmonised to 2022",
            description=(
                f"Annual emissions on FaIR timepoints {timepoints[split]}.."
                f"{timepoints[-1]}; continues emissions_historical.csv. Same "
                "species and units."
            ),
            scenario=scenario,
            source=emissions_source,
            licence=CC_BY_SA,
            **provenance(SCENARIO, "scenario"),
            attribution=emissions_attribution,
            modified=True,
            modification=(
                f"Subset: scenario {scenario}, {timepoints[split]} to "
                f"{timepoints[-1]}, species with emissions only."
            ),
        )

    # 4. solar and volcanic forcing --------------------------------------------
    solar = pd.read_csv(sources / "solar_erf_timebounds.csv", index_col="year")
    volcanic = pd.read_csv(
        sources / "volcanic_ERF_1750-2101_timebounds.csv", index_col="timebounds"
    )
    timebounds = np.arange(START_YEAR, END_YEAR + 1)
    solar_erf = solar["erf"].loc[START_YEAR:END_YEAR].values
    volcanic_erf = np.zeros(len(timebounds))
    last = min(int(volcanic.index.max()), END_YEAR)
    volcanic_erf[: last - START_YEAR + 1] = volcanic["erf"].loc[START_YEAR:last].values
    trend = np.ones(len(timebounds))
    ramp = SOLAR_TREND_END_YEAR - START_YEAR + 1
    trend[:ramp] = np.linspace(0, 1, ramp)
    name = "forcing_solar_volcanic.csv"
    write_series(
        pack / name,
        "year",
        timebounds,
        ["solar_erf", "volcanic_erf", "solar_trend_shape"],
        np.stack([solar_erf, volcanic_erf, trend], axis=1),
    )
    record(
        name,
        title="Solar and volcanic effective radiative forcing",
        description=(
            f"W m-2 on FaIR timebounds {START_YEAR}..{END_YEAR}. Volcanic forcing "
            "is zero after the end of the source series (2101). "
            "solar_trend_shape is the ramp from 0 in 1750 to 1 in "
            f"{SOLAR_TREND_END_YEAR} (1 afterwards) used by the calibration: "
            "solar forcing of a member is solar_erf * fscale_solar_amplitude + "
            "solar_trend_shape * fscale_solar_trend, and volcanic forcing is "
            "volcanic_erf * fscale_Volcanic."
        ),
        source={
            "url": f"{ZENODO_URL}/files/fair_calibrate.zip",
            "doi": ZENODO_DOI,
            "version": "1.4.1",
            "files_in_archive": {
                "data/forcing/solar_erf_timebounds.csv": sha256(
                    sources / "solar_erf_timebounds.csv"
                ),
                "data/forcing/volcanic_ERF_1750-2101_timebounds.csv": sha256(
                    sources / "volcanic_ERF_1750-2101_timebounds.csv"
                ),
            },
        },
        licence=CC_BY_SA,
        **provenance(FORCING, "forcing"),
        attribution=ZENODO_ATTRIBUTION + " " + SOLAR_ATTRIBUTION,
        modified=True,
        modification=(
            "Two series joined on one time axis, trimmed to "
            f"{START_YEAR}..{END_YEAR}, volcanic zero-filled after 2101, ramp added."
        ),
    )

    manifest = {
        "pack": "scenarios",
        "format": 1,
        "description": (
            "Inputs for the FaIR reduced-complexity climate model: the "
            "fair-calibrate v1.4.1 constrained ensemble and the eight SSP "
            "emissions scenarios it is run with."
        ),
        "model": {
            "name": "FaIR",
            "calibration": "fair-calibrate v1.4.1 (all-2022 constraint set)",
            "members": members,
            "species": species,
            "emitted_species": emitted_names,
            "scenarios": SCENARIOS,
            "start_year": START_YEAR,
            "end_year": END_YEAR,
            "history_end_year": float(timepoints[split - 1]),
            "timestep_years": 1,
        },
        "built_by": "validation/fair/build_pack.py",
        "upstreams": UPSTREAMS,
        "files": files,
    }
    (pack / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
    total = sum(f["bytes"] for f in files) + (pack / "manifest.json").stat().st_size
    print(f"wrote {len(files) + 1} files, {total / 1e6:.2f} MB, to {pack}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
