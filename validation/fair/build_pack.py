#!/usr/bin/env python
"""Build a scenario pack from the upstream sources.

The pack is what the app ships and what both the Rust port and the Python
reference run read, so the two are always fed byte-identical inputs. Run
``fetch_sources.py`` first.

What is written for the default release:

``calibrated_constrained_parameters.csv``
    The constrained posterior, copied verbatim from Zenodo.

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
    emissions are kept and the series stop at the last timebound.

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

    python build_pack.py [--calibration VERSION] [SOURCES_DIR] [PACK_DIR]
"""

from __future__ import annotations

import argparse
import csv
import importlib.metadata
import importlib.resources
import json
import pathlib
import shutil
import sys
import tempfile

import numpy as np
import pandas as pd
import xarray as xr

from calibration import (
    DEFAULT_CALIBRATION,
    HERE,
    load_calibration,
    model_calibration,
    pack_paths,
    sha256,
    sources_dir,
)
from upstreams import (
    FORCING,
    HISTORY,
    POSTERIOR,
    SCENARIO,
    SPECIES_TABLE,
    UPSTREAMS,
    provenance,
    require_reviewed_sources,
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


def build_species_table(config: dict, inputs: dict, dest: pathlib.Path) -> dict:
    default = importlib.resources.files("fair") / config["default_species"]["path"]
    removed_species = config["removed_species"]
    with importlib.resources.as_file(default) as path:
        upstream_sha = sha256(path)
        if upstream_sha != config["default_species"]["sha256"]:
            raise RuntimeError("SHA-256 mismatch for the installed FaIR species table")
        with open(path, newline="") as handle:
            rows = list(csv.reader(handle))
    header, body = rows[0], rows[1:]
    col = {name: i for i, name in enumerate(header)}
    table = {row[0]: row for row in body if row[0] not in removed_species}
    if len(table) != len(body) - len(removed_species):
        raise RuntimeError("species to remove not found in the default table")

    def put(specie: str, column: str, value: str) -> None:
        float(value)  # must be numeric
        table[specie][col[column]] = value

    ch4 = pd.read_csv(inputs["ch4"], index_col=0, dtype=str)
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

    landuse = pd.read_csv(inputs["landuse"], index_col=0, dtype=str)
    put(
        "CO2 AFOLU",
        "land_use_cumulative_emissions_to_forcing",
        landuse.loc["historical_best", "CO2_AFOLU"],
    )
    lapsi = pd.read_csv(inputs["lapsi"], index_col=0, dtype=str)
    put("BC", "lapsi_radiative_efficiency", lapsi.loc["historical_best", "BC"])

    for specie, value in config["baseline_emissions"].items():
        put(specie, "baseline_emissions", value)
    put("Volcanic", "forcing_efficacy", config["volcanic_efficacy"])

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


def build(config: dict, sources: pathlib.Path, pack: pathlib.Path) -> None:
    """Stage a whole pack so an invalid input cannot leave a partial rebuild."""
    manifest = pack / "manifest.json"
    if manifest.exists():
        previous = json.loads(manifest.read_text())
        if (previous.get("pack") != config["pack"]
                or previous.get("model", {}).get("calibration") != model_calibration(config)):
            raise RuntimeError(f"refusing to overwrite another calibration in {pack}")
    require_reviewed_sources(config)
    if pack.exists():
        allowed = set(pack_paths(config)) | {"manifest.json", "README.md"}
        for path in pack.iterdir():
            if path.name not in allowed or not path.is_file() or path.is_symlink():
                raise RuntimeError(f"unlisted or unexpected path in output pack: {path.name}")
    pack.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=pack.parent) as tmp:
        staged = pathlib.Path(tmp)
        _build(config, sources, staged)
        pack.mkdir(exist_ok=True)
        for path in staged.iterdir():
            if path.name != manifest.name:
                path.replace(pack / path.name)
        (staged / manifest.name).replace(manifest)
    print(f"wrote pack to {pack}")


def _build(config: dict, sources: pathlib.Path, pack: pathlib.Path) -> None:
    version = config["version"]
    start, end = config["start_year"], config["end_year"]
    harmonised = config["harmonised_year"]
    ramp_end = config["solar_trend_end_year"]
    scenarios = list(config["scenarios"])
    names = config["pack_files"]
    zenodo = f"https://zenodo.org/records/{config['record']}"
    doi = f"10.5281/zenodo.{config['record']}"
    archive = config["archive"]
    attribution = config["attribution"]
    pinned = config["sources"]

    # A user may supply a cache directly. Check it again before writing a pack.
    if importlib.metadata.version("fair") != config["pack_fair_version"]:
        raise RuntimeError(f"build v{version} with fair=={config['pack_fair_version']}")
    inputs = {}
    for role, source in pinned.items():
        path = sources / source["name"]
        if sha256(path) != source["sha256"]:
            raise RuntimeError(f"SHA-256 mismatch for {path.name}")
        inputs[role] = path
    members = len(pd.read_csv(inputs["posterior"], index_col=0))
    if members != config["members"]:
        raise RuntimeError(f"unexpected posterior size: {members} members")

    files = []

    def record(name: str, **meta) -> None:
        path = pack / name
        files.append(
            {"path": name, "bytes": path.stat().st_size, "sha256": sha256(path), **meta}
        )

    # 1. calibration, verbatim -------------------------------------------------
    name = names["posterior"]
    shutil.copyfile(inputs["posterior"], pack / name)
    record(
        name,
        title=f"FaIR constrained posterior, fair-calibrate v{version} ({members} members)",
        description=(
            "One row per ensemble member: energy balance, carbon cycle, aerosol, "
            f"ozone and forcing-scale parameters, the {start} CO2 concentration and "
            "the seed for internal variability. Calibrated with FaIR "
            f"{config['calibrated_with']} and "
            f"constrained to observations up to {config['observations_through']}. Unmodified copy."
        ),
        source={
            "url": f"{zenodo}/files/{inputs['posterior'].name}",
            "doi": doi,
            "version": version,
            "upstream_sha256": pinned["posterior"]["sha256"],
        },
        licence=CC_BY,
        **provenance(POSTERIOR, "posterior"),
        attribution=attribution,
        modified=False,
    )

    # 2. species table ---------------------------------------------------------
    name = names["species"]
    info = build_species_table(config, inputs, pack / name)
    removed = config["removed_species"]
    removed_names = removed[0]
    if len(removed) > 1:
        removed_names = ", ".join(removed[:-1]) + " and " + removed[-1]
    species = info["species"]
    record(
        name,
        title=f"FaIR species definitions and default parameters for calibration v{version}",
        description=(
            "FaIR's default species table with the calibration-wide values of "
            f"fair-calibrate v{version} applied (methane lifetime and chemical "
            f"sensitivities, land-use and snow-albedo scale factors, {start} baseline "
            f"emissions, volcanic efficacy {config['volcanic_efficacy']}) and "
            f"{removed_names} removed, following the upstream script "
            f"{inputs['projection'].name}. Built by "
            "validation/fair/build_pack.py."
        ),
        source=[
            {
                "url": "https://github.com/OMS-NetZero/FAIR/blob/v"
                + info["fair_version"]
                + "/src/fair/" + config["default_species"]["path"],
                "version": "fair " + info["fair_version"],
                "upstream_sha256": info["upstream_sha256"],
                "licence": APACHE,
            },
            {
                "url": zenodo,
                "doi": doi,
                "version": version,
                "files": [
                    inputs["ch4"].name,
                    inputs["landuse"].name,
                    inputs["lapsi"].name,
                    f"{archive}: {pinned['projection']['member']}",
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
            + attribution
            + " " + BURNING_ATTRIBUTION
            + " " + CONCENTRATION_ATTRIBUTION
        ),
        modified=True,
    )

    # 3. emissions -------------------------------------------------------------
    da = xr.load_dataarray(inputs["emissions"], engine="h5netcdf")
    da = da.loc[dict(config="unspecified")]
    if list(da.specie.values) != species:
        raise RuntimeError("species order of the emissions file and table differ")
    n_timepoints = end - start
    timepoints = da.timepoints.values[:n_timepoints]
    if not np.array_equal(timepoints, np.arange(start, end) + 0.5):
        raise RuntimeError("unexpected time axis in the emissions file")
    values = da.sel(scenario=scenarios).values[:n_timepoints]  # time, scenario, specie
    emitted = [i for i in range(len(species)) if not np.all(np.isnan(values[..., i]))]
    emitted_names = [species[i] for i in emitted]
    values = values[..., emitted]
    if np.isnan(values).any():
        raise RuntimeError("missing emissions for an emitted species")
    differs = np.any(values != values[:, 0:1, :], axis=(1, 2))
    split = int(np.argmax(differs))  # first timepoint where scenarios diverge
    if split != harmonised - start:
        raise RuntimeError("unexpected first year of diverging emissions")
    emissions_source = {
        "url": f"{zenodo}/files/{archive}",
        "doi": doi,
        "version": version,
        "file_in_archive": pinned["emissions"]["member"],
        "upstream_sha256": pinned["emissions"]["sha256"],
    }
    emissions_attribution = (
        attribution
        + " Historical emissions there are compiled from the Global Carbon "
        "Project, PRIMAP-hist, GFED and CEDS; the scenarios are the CMIP6 SSPs "
        "of the RCMIP protocol v5.1.0 (Nicholls et al. 2020, "
        "https://doi.org/10.5194/gmd-13-5175-2020, data "
        f"https://doi.org/10.5281/zenodo.{config['rcmip']['record']}), harmonised to {harmonised}."
    )
    name = names["history"]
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
    for i, scenario in enumerate(scenarios):
        name = names["scenario"].format(scenario=scenario)
        write_series(pack / name, "year", timepoints[split:], emitted_names, values[split:, i])
        record(
            name,
            title=f"{config['scenarios'][scenario]} emissions, harmonised to {harmonised}",
            description=(
                f"Annual emissions on FaIR timepoints {timepoints[split]}.."
                f"{timepoints[-1]}; continues {names['history']}. Same "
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
    solar = pd.read_csv(inputs["solar"], index_col="year")
    volcanic = pd.read_csv(inputs["volcanic"], index_col="timebounds")
    timebounds = np.arange(start, end + 1)
    solar_erf = solar["erf"].loc[timebounds].values
    volcanic_erf = np.zeros(len(timebounds))
    volcanic_end = int(volcanic.index.max())
    last = min(volcanic_end, end)
    volcanic_erf[: last - start + 1] = volcanic["erf"].loc[np.arange(start, last + 1)].values
    trend = np.ones(len(timebounds))
    ramp = ramp_end - start + 1
    trend[:ramp] = np.linspace(0, 1, ramp)
    name = names["forcing"]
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
            f"W m-2 on FaIR timebounds {start}..{end}. Volcanic forcing "
            f"is zero after the end of the source series ({volcanic_end}). "
            f"solar_trend_shape is the ramp from 0 in {start} to 1 in "
            f"{ramp_end} (1 afterwards) used by the calibration: "
            "solar forcing of a member is solar_erf * fscale_solar_amplitude + "
            "solar_trend_shape * fscale_solar_trend, and volcanic forcing is "
            "volcanic_erf * fscale_Volcanic."
        ),
        source={
            "url": f"{zenodo}/files/{archive}",
            "doi": doi,
            "version": version,
            "files_in_archive": {
                pinned[role]["member"]: pinned[role]["sha256"]
                for role in ("solar", "volcanic")
            },
        },
        licence=CC_BY_SA,
        **provenance(FORCING, "forcing"),
        attribution=attribution + " " + SOLAR_ATTRIBUTION,
        modified=True,
        modification=(
            "Two series joined on one time axis, trimmed to "
            f"{start}..{end}, volcanic zero-filled after {volcanic_end}, ramp added."
        ),
    )

    manifest = {
        "pack": config["pack"],
        "format": 1,
        "description": config["pack_description"],
        "model": {
            "name": "FaIR",
            "calibration": model_calibration(config),
            "members": members,
            "species": species,
            "emitted_species": emitted_names,
            "scenarios": scenarios,
            "start_year": start,
            "end_year": end,
            "history_end_year": float(timepoints[split - 1]),
            "timestep_years": 1,
        },
        "built_by": "validation/fair/build_pack.py",
        "upstreams": UPSTREAMS,
        "files": files,
    }
    (pack / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
    total = sum(f["bytes"] for f in files) + (pack / "manifest.json").stat().st_size
    print(f"{len(files) + 1} files, {total / 1e6:.2f} MB")


def main() -> int:
    parser = argparse.ArgumentParser(description="Build a FaIR scenario pack")
    parser.add_argument(
        "--calibration", default=DEFAULT_CALIBRATION,
        help=f"fair-calibrate version (default: {DEFAULT_CALIBRATION})",
    )
    parser.add_argument("sources", nargs="?", type=pathlib.Path)
    parser.add_argument("pack", nargs="?", type=pathlib.Path)
    args = parser.parse_args()
    try:
        config = load_calibration(args.calibration)
    except ValueError as exc:
        parser.error(str(exc))
    sources = args.sources or sources_dir(config)
    pack = args.pack or HERE.parents[1] / "packs" / config["pack"]
    build(config, sources, pack)
    return 0


if __name__ == "__main__":
    sys.exit(main())
