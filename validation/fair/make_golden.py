#!/usr/bin/env python
"""Run the Python reference implementation of FaIR and write golden outputs.

The model set-up follows the upstream recipe for the fair-calibrate v1.4.1
constrained SSP projections (``05_constrained-ssp-projections.py`` in the
Zenodo archive), reading every input from ``packs/scenarios`` so that the
reference and the Rust port are driven by the same bytes.

Golden files are raw little-endian float64 arrays plus a JSON index.

Usage::

    # committed subset, for the fair version installed in this environment
    python make_golden.py

    # every member and scenario, into a scratch directory (not committed)
    python make_golden.py --full OUTDIR

    # the same two for the RCMIP experiments in rcmip/ (see rcmip_inputs.py)
    python make_golden.py --rcmip
    python make_golden.py --rcmip --full OUTDIR

The subset is written to ``golden/fair-<major.minor>/`` and holds, for the
installed ``fair`` version: deterministic runs for a spread of members and
three scenarios, a seeded stochastic run together with the noise fair drew,
and the energy-balance matrices, ECS and TCR of every fourth member. For
fair 2.3 it also holds all-species snapshots and one-step noise covariances.

``golden/rcmip-fair-<major.minor>/`` holds deterministic runs of three members
for each RCMIP experiment, and for fair 2.3 all-species snapshots.

NumPy's AVX-512 kernels for ``exp``, ``log`` and friends are switched off
before NumPy is imported, so that the reference uses the C library's
functions on every machine. This matters: fair 2.2.5 evaluates
``1 - exp(-x)`` for a gas box with a lifetime of 1e9 years, where one unit in
the last place of ``exp`` moves the result by a part in 1e7, and NumPy's
AVX-512 ``exp`` differs from the C library in about one call in ten. With the
kernels on, fair 2.2.5 differs from itself by up to 5e-8 in CO2 concentration
(fair 2.3.0, which uses ``expm1`` there, is stable to 1e-12). The script
checks that the switch worked and stops if it did not.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import pathlib
import platform
import sys
import time
import warnings

# Must happen before NumPy is imported; see the module docstring.
os.environ.setdefault("NPY_DISABLE_CPU_FEATURES", "X86_V4 AVX512_ICL AVX512_SPR")

import numpy as np
import pandas as pd
import scipy
import scipy.linalg
import xarray as xr

import fair
from fair import FAIR
from fair.interface import fill, initialise
from fair.io import read_properties

from rcmip_inputs import EXPERIMENTS, LICENCE, attribution, source

HERE = pathlib.Path(__file__).resolve().parent
PACK = HERE.parents[1] / "packs" / "scenarios"
RCMIP = HERE / "rcmip"

START_YEAR = 1750
END_YEAR = 2300
ALL_SCENARIOS = [
    "ssp119",
    "ssp126",
    "ssp245",
    "ssp370",
    "ssp434",
    "ssp460",
    "ssp534-over",
    "ssp585",
]
GOLDEN_SCENARIOS = ["ssp119", "ssp245", "ssp585"]
#: Positions (rows of the calibration file) of the members in the committed set,
#: by fair major.minor version.
GOLDEN_MEMBERS = {
    "2.3": [0, 168, 336, 504, 672, 840],
    "2.2": [0, 420, 840],
}
#: Members in the committed set of RCMIP experiments, for either version.
RCMIP_MEMBERS = [0, 420, 840]
#: Two members, not one: NumPy adds up a list of species in a different order
#: when a run has a single scenario and a single member, and ensembles are
#: what the port is meant to reproduce.
STOCHASTIC_MEMBERS = [420, 421]
STOCHASTIC_SCENARIO = "ssp245"
#: Members whose energy balance matrices are stored (every fourth).
EBM_MEMBERS = list(range(0, 841, 4))
#: Timebounds (years) at which all-species snapshots are stored.
SNAPSHOT_YEARS = [1751, 1800, 1850, 1900, 1950, 1980, 2000, 2020, 2050, 2100, 2200, 2300]
#: The same for the RCMIP experiments; those outside an experiment are left out.
#: 1861 is the year after the pulse.
RCMIP_SNAPSHOT_YEARS = [1766, 1851, 1861, 1900, 1950, 2000, 2049, 2100, 2200, 2300]
GHG_OUTPUT_SPECIES = ["CO2", "CH4", "N2O"]

MINOR_GHG = [
    "CFC-11", "CFC-12", "CFC-113", "CFC-114", "CFC-115", "HCFC-22", "HCFC-141b",
    "HCFC-142b", "CCl4", "CHCl3", "CH2Cl2", "CH3Cl", "CH3CCl3", "CH3Br",
    "Halon-1211", "Halon-1301", "Halon-2402", "CF4", "C2F6", "C3F8", "c-C4F8",
    "C4F10", "C5F12", "C6F14", "C7F16", "C8F18", "NF3", "SF6", "SO2F2", "HFC-125",
    "HFC-134a", "HFC-143a", "HFC-152a", "HFC-227ea", "HFC-23", "HFC-236fa",
    "HFC-245fa", "HFC-32", "HFC-365mfc", "HFC-4310mee",
]  # fmt: skip
ARI_SPECIES = [
    "BC", "CH4", "N2O", "NH3", "NOx", "OC", "Sulfur", "VOC",
    "Equivalent effective stratospheric chlorine",
]  # fmt: skip
OZONE_SPECIES = [
    "CH4", "N2O", "Equivalent effective stratospheric chlorine", "CO", "VOC", "NOx",
]  # fmt: skip
FSCALE_SPECIES = [
    "CO2", "CH4", "N2O", "Stratospheric water vapour",
    "Light absorbing particles on snow and ice", "Land use",
]  # fmt: skip


def sha256(path: pathlib.Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def transcendentals_match_libm() -> bool:
    """Whether NumPy's exp, log and expm1 agree bit for bit with the C library."""
    rng = np.random.default_rng(0)
    checks = [
        (np.exp, math.exp, -(10 ** rng.uniform(-9, 0, 20000))),
        (np.exp, math.exp, rng.uniform(-3, 8, 20000)),
        (np.log, math.log, rng.uniform(0.2, 5, 20000)),
        (np.expm1, math.expm1, -(10 ** rng.uniform(-9, 0, 20000))),
    ]
    return all(
        np.array_equal(vector(x), np.array([scalar(v) for v in x]))
        for vector, scalar, x in checks
    )


def read_exact_csv(path: pathlib.Path, index_col=0) -> pd.DataFrame:
    """Read a CSV and insist that floats were parsed to the nearest double.

    The Rust port parses decimals with correct rounding. If pandas were off by
    one unit in the last place the two models would start from different
    numbers, so check rather than assume.
    """
    df = pd.read_csv(path, index_col=index_col)
    text = pd.read_csv(path, index_col=index_col, dtype=str)
    for column in df.columns:
        if df[column].dtype.kind != "f":
            continue
        want = np.array([float(v) for v in text[column]])
        if not np.array_equal(df[column].values, want, equal_nan=True):
            raise RuntimeError(f"{path.name}: column {column} not parsed exactly")
    return df


def load_emissions(scenario: str) -> pd.DataFrame:
    history = read_exact_csv(PACK / "emissions_historical.csv")
    future = read_exact_csv(PACK / f"emissions_{scenario}.csv")
    return pd.concat([history, future])


def pack_inputs(scenarios) -> tuple[dict, pd.DataFrame]:
    """Emissions by scenario, and natural forcing, from the scenario pack."""
    forcing = read_exact_csv(PACK / "forcing_solar_volcanic.csv")
    return {scenario: load_emissions(scenario) for scenario in scenarios}, forcing


def rcmip_inputs(experiment: str) -> tuple[dict, pd.DataFrame]:
    """The same for one RCMIP experiment, which covers its own years only."""
    emissions = read_exact_csv(RCMIP / f"emissions_{experiment}.csv")
    first, last = int(emissions.index[0] - 0.5), int(emissions.index[-1] + 0.5)
    forcing = read_exact_csv(PACK / "forcing_solar_volcanic.csv").loc[first:last]
    if not EXPERIMENTS[experiment]["natural"]:
        forcing = forcing * 0.0
    return {experiment: emissions}, forcing


def build(
    scenarios, member_positions=None, stochastic=False, inputs=None
) -> tuple[FAIR, pd.DataFrame]:
    """Configure FaIR as fair-calibrate v1.4.1 does for its SSP projections."""
    emissions_by_scenario, forcing = inputs or pack_inputs(scenarios)
    start_year, end_year = int(forcing.index[0]), int(forcing.index[-1])
    species_file = PACK / "species_configs_properties.csv"
    read_exact_csv(species_file)  # precision check only
    df_configs = read_exact_csv(PACK / "calibrated_constrained_parameters.csv")
    if member_positions is not None:
        df_configs = df_configs.iloc[list(member_positions)]
    n_configs = len(df_configs)

    f = FAIR(ch4_method="Thornhill2021")
    f.define_time(start_year, end_year, 1)
    f.define_scenarios(list(scenarios))
    f.define_configs(list(df_configs.index))
    species, properties = read_properties(filename=str(species_file))
    f.define_species(species, properties)
    f.allocate()

    # emissions: the same for every member
    for scenario in scenarios:
        emissions = emissions_by_scenario[scenario]
        assert np.array_equal(emissions.index, f.timepoints)
        for specie in emissions.columns:
            fill(
                f.emissions,
                emissions[specie].values[:, None] * np.ones((1, n_configs)),
                scenario=scenario,
                specie=specie,
            )

    # solar and volcanic forcing, scaled per member
    volcanic_forcing = forcing["volcanic_erf"].values
    solar_forcing = forcing["solar_erf"].values
    trend_shape = forcing["solar_trend_shape"].values
    fill(
        f.forcing,
        volcanic_forcing[:, None, None] * df_configs["fscale_Volcanic"].values.squeeze(),
        specie="Volcanic",
    )
    fill(
        f.forcing,
        solar_forcing[:, None, None]
        * df_configs["fscale_solar_amplitude"].values.squeeze()
        + trend_shape[:, None, None] * df_configs["fscale_solar_trend"].values.squeeze(),
        specie="Solar",
    )

    # climate response
    fill(
        f.climate_configs["ocean_heat_capacity"],
        df_configs.loc[:, "clim_c1":"clim_c3"].values,
    )
    fill(
        f.climate_configs["ocean_heat_transfer"],
        df_configs.loc[:, "clim_kappa1":"clim_kappa3"].values,
    )
    fill(f.climate_configs["deep_ocean_efficacy"], df_configs["clim_epsilon"].values)
    fill(f.climate_configs["gamma_autocorrelation"], df_configs["clim_gamma"].values)
    fill(f.climate_configs["sigma_eta"], df_configs["clim_sigma_eta"].values)
    fill(f.climate_configs["sigma_xi"], df_configs["clim_sigma_xi"].values)
    fill(f.climate_configs["seed"], df_configs["seed"].values)
    fill(f.climate_configs["stochastic_run"], stochastic)
    fill(f.climate_configs["use_seed"], True)
    fill(f.climate_configs["forcing_4co2"], df_configs["clim_F_4xCO2"].values)

    # species defaults, including the calibration-wide values baked into the pack
    f.fill_species_configs(str(species_file))

    # carbon cycle
    fill(f.species_configs["iirf_0"], df_configs["cc_r0"].values, specie="CO2")
    fill(f.species_configs["iirf_airborne"], df_configs["cc_rA"].values, specie="CO2")
    fill(f.species_configs["iirf_uptake"], df_configs["cc_rU"].values, specie="CO2")
    fill(f.species_configs["iirf_temperature"], df_configs["cc_rT"].values, specie="CO2")

    # aerosol-cloud interactions
    fill(f.species_configs["aci_scale"], df_configs["aci_beta"].values)
    fill(f.species_configs["aci_shape"], df_configs["aci_shape_so2"].values, specie="Sulfur")
    fill(f.species_configs["aci_shape"], df_configs["aci_shape_bc"].values, specie="BC")
    fill(f.species_configs["aci_shape"], df_configs["aci_shape_oc"].values, specie="OC")

    # aerosol-radiation interactions
    for specie in ARI_SPECIES:
        fill(
            f.species_configs["erfari_radiative_efficiency"],
            df_configs[f"ari_{specie}"].values,
            specie=specie,
        )

    # forcing scaling
    for specie in FSCALE_SPECIES:
        fill(
            f.species_configs["forcing_scale"],
            df_configs[f"fscale_{specie}"].values,
            specie=specie,
        )
    for specie in MINOR_GHG:
        fill(
            f.species_configs["forcing_scale"],
            df_configs["fscale_minorGHG"].values,
            specie=specie,
        )

    # ozone
    for specie in OZONE_SPECIES:
        fill(
            f.species_configs["ozone_radiative_efficiency"],
            df_configs[f"o3_{specie}"].values,
            specie=specie,
        )

    # 1750 CO2 concentration (initial condition; not the forcing reference)
    fill(
        f.species_configs["baseline_concentration"],
        df_configs["cc_co2_concentration_1750"].values,
        specie="CO2",
    )

    initialise(f.concentration, f.species_configs["baseline_concentration"])
    initialise(f.forcing, 0)
    initialise(f.temperature, 0)
    initialise(f.cumulative_emissions, 0)
    initialise(f.airborne_emissions, 0)
    initialise(f.ocean_heat_content_change, 0)
    return f, df_configs


def run(scenarios, member_positions=None, stochastic=False, inputs=None):
    f, df_configs = build(scenarios, member_positions, stochastic, inputs)
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        f.run(progress=False)
    return f, df_configs


class Writer:
    """Append float64 arrays to one binary file and describe them in an index."""

    def __init__(self, directory: pathlib.Path, filename: str):
        self.directory = directory
        self.filename = filename
        self.handle = open(directory / filename, "wb")
        self.offset = 0
        self.arrays = []

    def add(self, name: str, array, dims: list[str], **meta) -> None:
        data = np.ascontiguousarray(array, dtype="<f8")
        assert len(dims) == data.ndim, (name, dims, data.shape)
        self.handle.write(data.tobytes())
        self.arrays.append(
            {
                "name": name,
                "file": self.filename,
                "offset": self.offset,
                "shape": list(data.shape),
                "dims": dims,
                **meta,
            }
        )
        self.offset += data.size

    def close(self) -> list[dict]:
        self.handle.close()
        return self.arrays


def series_arrays(f: FAIR) -> dict:
    """Key outputs as (scenario, member, time[, k]) arrays."""

    def smt(da):  # (time, scenario, config, ...) -> (scenario, config, time, ...)
        return np.moveaxis(da.values, 0, 2)

    out = {
        "temperature": (smt(f.temperature), ["scenario", "member", "time", "layer"]),
        "forcing_sum": (smt(f.forcing_sum), ["scenario", "member", "time"]),
        "concentration": (
            smt(f.concentration.sel(specie=GHG_OUTPUT_SPECIES)),
            ["scenario", "member", "time", "ghg"],
        ),
        "ocean_heat_content_change": (
            smt(f.ocean_heat_content_change),
            ["scenario", "member", "time"],
        ),
        "toa_imbalance": (smt(f.toa_imbalance), ["scenario", "member", "time"]),
    }
    out["airborne_fraction_co2"] = (
        smt(f.airborne_fraction.sel(specie="CO2")),
        ["scenario", "member", "time"],
    )
    return out


def warming_summary(f: FAIR) -> dict:
    """Ensemble percentiles of warming, defined as in the upstream script.

    Periods are averages of mid-year values: a period of N years covers N+1
    timebounds with half weight on the first and last.
    """
    t = f.temperature.sel(layer=0).values  # time, scenario, config

    def period(first, last):
        sl = slice(first - START_YEAR, last - START_YEAR + 2)
        w = np.ones(sl.stop - sl.start)
        w[0] = w[-1] = 0.5
        return np.average(t[sl], weights=w, axis=0)

    base = period(1850, 1900)
    recent = period(1995, 2014)
    out = {}
    for i, scenario in enumerate(f.scenarios):
        entry = {}
        for label, (first, last) in {
            "2021-2040": (2021, 2040),
            "2041-2060": (2041, 2060),
            "2081-2100": (2081, 2100),
        }.items():
            p = period(first, last)
            entry[label] = {
                "rel_1850_1900_p05_p50_p95": np.percentile(
                    p[i] - base[i], (5, 50, 95)
                ).tolist(),
                "rel_1995_2014_p05_p50_p95": np.percentile(
                    p[i] - recent[i], (5, 50, 95)
                ).tolist(),
            }
        entry["1995-2014"] = {
            "rel_1850_1900_p05_p50_p95": np.percentile(
                recent[i] - base[i], (5, 50, 95)
            ).tolist()
        }
        out[str(scenario)] = entry
    return out


def environment() -> dict:
    return {
        "fair": fair.__version__,
        "numpy": np.__version__,
        "scipy": scipy.__version__,
        "pandas": pd.__version__,
        "xarray": xr.__version__,
        "python": platform.python_version(),
        "machine": platform.machine(),
        "transcendentals": "C library (NumPy AVX-512 kernels disabled)",
    }


def base_index(df_all: pd.DataFrame) -> dict:
    return {
        "format": 1,
        "dtype": "<f8",
        "reference": environment(),
        "calibration": "fair-calibrate v1.4.1",
        "start_year": START_YEAR,
        "n_timebounds": END_YEAR - START_YEAR + 1,
        "n_members_total": len(df_all),
        "pack_sha256": {
            p.name: sha256(p) for p in sorted(PACK.glob("*.csv"))
        },
    }


def write_index(outdir: pathlib.Path, index: dict, arrays: list[dict]) -> None:
    """Write index.json, with a checksum of every data file the arrays are in."""
    index["files_sha256"] = {
        name: sha256(outdir / name) for name in sorted({a["file"] for a in arrays})
    }
    index["arrays"] = arrays
    (outdir / "index.json").write_text(json.dumps(index, indent=1) + "\n")


def noise_covariance_v23(row: pd.Series) -> np.ndarray:
    """The one-step noise covariance, computed the way fair 2.3.0 does.

    fair does not keep this matrix, so it is recomputed here with the same
    formula and SciPy routines as ``EnergyBalanceModel.stochastic_d``.
    """
    from fair.energy_balance_model import EnergyBalanceModel

    ebm = EnergyBalanceModel(
        ocean_heat_capacity=row.loc["clim_c1":"clim_c3"].values.astype(float),
        ocean_heat_transfer=row.loc["clim_kappa1":"clim_kappa3"].values.astype(float),
        deep_ocean_efficacy=row["clim_epsilon"],
        gamma_autocorrelation=row["clim_gamma"],
        sigma_eta=row["clim_sigma_eta"],
        sigma_xi=row["clim_sigma_xi"],
        timestep=1,
    )
    eb_matrix = ebm._eb_matrix()
    q_mat = np.zeros((4, 4))
    q_mat[0, 0] = ebm.sigma_eta**2 * ebm.timestep
    q_mat[1, 1] = (ebm.sigma_xi / ebm.ocean_heat_capacity[0]) ** 2 / ebm.timestep
    stationary = scipy.linalg.solve_continuous_lyapunov(eb_matrix, -q_mat)
    eb_matrix_d = scipy.linalg.expm(eb_matrix)
    q_mat_d = stationary - eb_matrix_d @ stationary @ eb_matrix_d.T
    return (q_mat_d + q_mat_d.T) / 2


def write_exp_probe(outdir: pathlib.Path) -> list[dict]:
    """What exp() returns on this machine for small negative arguments.

    The tests use it to tell whether their platform's exp() is the same
    function. It matters for fair 2.2 only; see the module docstring.
    """
    rng = np.random.default_rng(2025)
    x = -(10 ** rng.uniform(-9.5, 0.5, 2000))
    writer = Writer(outdir, "libm.bin")
    writer.add("exp_probe", np.stack([x, np.exp(x)], axis=1), ["sample", "x_and_exp"])
    return writer.close()


def write_subset(outdir: pathlib.Path) -> None:
    version = fair.__version__
    series = ".".join(version.split(".")[:2])
    df_all = read_exact_csv(PACK / "calibrated_constrained_parameters.csv")
    index = base_index(df_all)
    index["scenarios"] = GOLDEN_SCENARIOS
    arrays = []

    members = GOLDEN_MEMBERS[series]
    f, df = run(GOLDEN_SCENARIOS, members, stochastic=False)
    writer = Writer(outdir, "deterministic.bin")
    meta = dict(run="deterministic", members=members, scenarios=GOLDEN_SCENARIOS)
    for name, (array, dims) in series_arrays(f).items():
        extra = {"species": GHG_OUTPUT_SPECIES} if name == "concentration" else {}
        writer.add(name, array, dims, **meta, **extra)
    arrays += writer.close()

    if series == "2.3":
        # all-species snapshots from the same run
        writer = Writer(outdir, "snapshots.bin")
        steps = [y - START_YEAR for y in SNAPSHOT_YEARS]
        meta = dict(
            run="deterministic",
            members=members,
            scenarios=GOLDEN_SCENARIOS,
            years=SNAPSHOT_YEARS,
            species=[str(s) for s in f.species],
        )
        for name in ["forcing", "concentration"]:
            array = np.moveaxis(getattr(f, name).values[steps], 0, 2)
            writer.add(
                f"snapshot_{name}",
                array,
                ["scenario", "member", "time", "specie"],
                **meta,
            )
        arrays += writer.close()

    # seeded stochastic run, with the noise that fair drew
    f, df = run([STOCHASTIC_SCENARIO], STOCHASTIC_MEMBERS, stochastic=True)
    writer = Writer(outdir, "stochastic.bin")
    meta = dict(
        run="stochastic", members=STOCHASTIC_MEMBERS, scenarios=[STOCHASTIC_SCENARIO]
    )
    writer.add(
        "noise",
        np.moveaxis(f.ebms["stochastic_d"].values, 0, 1),
        ["member", "time", "state"],
        **meta,
    )
    for name, (array, dims) in series_arrays(f).items():
        extra = {"species": GHG_OUTPUT_SPECIES} if name == "concentration" else {}
        writer.add(name, array[0], dims[1:], **meta, **extra)
    writer.add(
        "stochastic_forcing",
        np.moveaxis(f.stochastic_forcing.values, 0, 2)[0],
        ["member", "time"],
        **meta,
    )
    arrays += writer.close()

    arrays += write_exp_probe(outdir)

    # energy balance matrices and emergent parameters
    f, df = build(["ssp245"], EBM_MEMBERS, stochastic=False)
    f._make_ebms()
    writer = Writer(outdir, "ebm.bin")
    meta = dict(members=EBM_MEMBERS)
    writer.add(
        "eb_matrix_d", f.ebms["eb_matrix_d"].values, ["member", "row", "col"], **meta
    )
    writer.add(
        "forcing_vector_d", f.ebms["forcing_vector_d"].values, ["member", "row"], **meta
    )
    writer.add("ecs", f.ebms["ecs"].values, ["member"], **meta)
    writer.add("tcr", f.ebms["tcr"].values, ["member"], **meta)
    if series == "2.3":
        cov = np.stack([noise_covariance_v23(df_all.iloc[m]) for m in EBM_MEMBERS])
        writer.add("noise_covariance", cov, ["member", "row", "col"], **meta)
    arrays += writer.close()

    write_index(outdir, index, arrays)
    total = sum(p.stat().st_size for p in outdir.iterdir())
    print(f"fair {version}: wrote {len(arrays)} arrays, {total / 1e6:.2f} MB, to {outdir}")


def write_full(outdir: pathlib.Path, stochastic_summary: bool) -> None:
    """All members, one scenario at a time (memory), plus warming summaries."""
    outdir.mkdir(parents=True, exist_ok=True)
    df_all = read_exact_csv(PACK / "calibrated_constrained_parameters.csv")
    index = base_index(df_all)
    index["scenarios"] = ALL_SCENARIOS
    arrays = []
    summary = {"deterministic": {}, "stochastic": {}}
    for scenario in ALL_SCENARIOS:
        t0 = time.time()
        f, _ = run([scenario], None, stochastic=False)
        writer = Writer(outdir, f"full_{scenario}.bin")
        meta = dict(run="deterministic", members="all", scenarios=[scenario])
        for name, (array, dims) in series_arrays(f).items():
            extra = {"species": GHG_OUTPUT_SPECIES} if name == "concentration" else {}
            writer.add(name, array, dims, **meta, **extra)
        arrays += writer.close()
        summary["deterministic"].update(warming_summary(f))
        del f
        if stochastic_summary:
            f, _ = run([scenario], None, stochastic=True)
            summary["stochastic"].update(warming_summary(f))
            del f
        print(f"{scenario}: {time.time() - t0:.0f} s", flush=True)
    index["warming_summary"] = summary
    write_index(outdir, index, arrays)
    (outdir / "warming_summary.json").write_text(json.dumps(summary, indent=1) + "\n")


def write_rcmip(outdir: pathlib.Path, full: bool) -> None:
    """The RCMIP experiments: three members, or with ``full`` all of them.

    Each experiment has years of its own, so its arrays are separate and say
    which year they start in.
    """
    outdir.mkdir(parents=True, exist_ok=True)
    df_all = read_exact_csv(PACK / "calibrated_constrained_parameters.csv")
    index = base_index(df_all)
    del index["start_year"], index["n_timebounds"]  # given for each array instead
    index["inputs"] = "rcmip"
    index["inputs_sha256"] = {p.name: sha256(p) for p in sorted(RCMIP.glob("*.csv"))}
    index["licence"] = LICENCE
    index["attribution"] = attribution([e["fill"] for e in EXPERIMENTS.values()])
    index["source"] = source()
    index["scenarios"] = list(EXPERIMENTS)
    members = None if full else RCMIP_MEMBERS
    series = ".".join(fair.__version__.split(".")[:2])
    writer = None if full else Writer(outdir, "deterministic.bin")
    snapshots = Writer(outdir, "snapshots.bin") if series == "2.3" and not full else None
    arrays = []
    for name in EXPERIMENTS:
        t0 = time.time()
        f, _ = run([name], members, inputs=rcmip_inputs(name))
        start = int(f.timebounds[0])
        meta = dict(
            run="deterministic", members=members or "all", scenarios=[name], start_year=start
        )
        target = Writer(outdir, f"full_{name}.bin") if full else writer
        for key, (array, dims) in series_arrays(f).items():
            extra = {"species": GHG_OUTPUT_SPECIES} if key == "concentration" else {}
            target.add(key, array, dims, **meta, **extra)
        if full:
            arrays += target.close()
        if snapshots:
            years = [y for y in RCMIP_SNAPSHOT_YEARS if start < y <= f.timebounds[-1]]
            steps = [y - start for y in years]
            for key in ["forcing", "concentration"]:
                snapshots.add(
                    f"snapshot_{key}",
                    np.moveaxis(getattr(f, key).values[steps], 0, 2),
                    ["scenario", "member", "time", "specie"],
                    **meta,
                    years=years,
                    species=[str(s) for s in f.species],
                )
        print(f"{name}: {time.time() - t0:.0f} s", flush=True)
    if not full:
        arrays += writer.close()
        arrays += snapshots.close() if snapshots else []
        arrays += write_exp_probe(outdir)
    write_index(outdir, index, arrays)
    total = sum(p.stat().st_size for p in outdir.iterdir())
    print(f"fair {fair.__version__}: wrote {len(arrays)} arrays, {total / 1e6:.2f} MB, to {outdir}")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--full", metavar="OUTDIR", help="write the full ensemble here")
    parser.add_argument(
        "--rcmip", action="store_true", help="run the RCMIP experiments instead of the SSPs"
    )
    parser.add_argument(
        "--no-stochastic-summary",
        action="store_true",
        help="with --full, skip the seeded stochastic runs used only for statistics",
    )
    parser.add_argument("--out", metavar="DIR", help="override the golden directory")
    parser.add_argument(
        "--allow-simd-transcendentals",
        action="store_true",
        help="run even if NumPy's exp/log differ from the C library (not for goldens)",
    )
    args = parser.parse_args()
    if not transcendentals_match_libm():
        message = (
            "NumPy's exp/log/expm1 do not match the C library on this machine, so "
            "the reference would not be reproducible (see the module docstring). "
            "Set NPY_DISABLE_CPU_FEATURES to the SIMD features NumPy dispatches to."
        )
        if not args.allow_simd_transcendentals:
            sys.exit(message)
        print("warning: " + message, file=sys.stderr)
    if args.full and args.rcmip:
        write_rcmip(pathlib.Path(args.full), full=True)
        return 0
    if args.full:
        write_full(pathlib.Path(args.full), not args.no_stochastic_summary)
        return 0
    series = ".".join(fair.__version__.split(".")[:2])
    prefix = "rcmip-" if args.rcmip else ""
    outdir = pathlib.Path(args.out) if args.out else HERE / "golden" / f"{prefix}fair-{series}"
    outdir.mkdir(parents=True, exist_ok=True)
    if args.rcmip:
        write_rcmip(outdir, full=False)
        return 0
    write_subset(outdir)
    return 0


if __name__ == "__main__":
    sys.exit(main())
