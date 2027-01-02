#!/usr/bin/env python
"""Run the Python reference implementation of FaIR and write golden outputs.

The model set-up follows the upstream recipe for the fair-calibrate v1.4.1
constrained SSP projections (``05_constrained-ssp-projections.py`` in the
Zenodo archive), reading every input from the selected pack so that the
reference and the Rust port are driven by the same bytes.

Golden files are raw little-endian float64 arrays plus a JSON index.

Usage::

    # committed subset, for the fair version installed in this environment
    python make_golden.py --calibration 1.4.1

    # every member and scenario, into a scratch directory (not committed)
    python make_golden.py --full OUTDIR

    # the same two for the RCMIP experiments in rcmip/ (see rcmip_inputs.py)
    python make_golden.py --rcmip
    python make_golden.py --rcmip --full OUTDIR

For the default calibration the subset goes to ``golden/fair-<major.minor>/``
and holds deterministic runs for a spread of members and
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

OpenBLAS chooses its kernel by processor too, and ``scipy.linalg.expm`` takes its
last bits from it. The committed reference and the Rust port follow the kernel
``SkylakeX``. With ``Haswell``, fair 2.3.0 differs by up to 1.3e-13 of a series'
range. Next to a zero crossing that is a part in 1e9 of ocean heat and 3.5e-6 of
the energy imbalance (README.md says how this was measured). So the script asks for
``SkylakeX`` and stops if SciPy did not load it. It needs a processor with AVX-512.
"""

from __future__ import annotations

import argparse
import ctypes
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
BLAS_KERNEL = "SkylakeX"


def has_avx512() -> bool:
    """Whether Linux reports AVX-512. Forcing the kernel without it crashes Python."""
    try:
        return " avx512f " in pathlib.Path("/proc/cpuinfo").read_text()
    except OSError:
        return False


if has_avx512():
    os.environ["OPENBLAS_CORETYPE"] = BLAS_KERNEL

import numpy as np
import pandas as pd
import scipy
import scipy.linalg
import xarray as xr

import fair
from fair import FAIR
from fair.interface import fill, initialise
from fair.io import read_properties

from calibration import DEFAULT_CALIBRATION, load_calibration, sha256
from rcmip_inputs import EXPERIMENTS, LICENCE, PACK as RCMIP_PACK, attribution, source
from verify_checksums import check_manifest, check_rcmip

HERE = pathlib.Path(__file__).resolve().parent
RCMIP = HERE / "rcmip"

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


def blas_kernel() -> str:
    """The kernel in use by the OpenBLAS that came with SciPy, or "unknown"."""
    try:
        maps = pathlib.Path("/proc/self/maps").read_text().splitlines()
    except OSError:
        return "unknown"
    libraries = {line.split(maxsplit=5)[5] for line in maps if "scipy.libs/libscipy_openblas" in line}
    for path in libraries:
        corename = ctypes.CDLL(path).scipy_openblas_get_corename
        corename.restype = ctypes.c_char_p
        return corename().decode()
    return "unknown"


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


class Pack:
    """Use a single verified pack for all runs of a given calibration."""

    def __init__(self, config: dict, packs: pathlib.Path = HERE.parents[1] / "packs"):
        self.path = packs / config["pack"]
        self.files = config["pack_files"]
        self.golden = config["golden"]
        self.calibration = f"fair-calibrate v{config['version']}"
        problems = check_manifest(self.path, config)
        if problems:
            raise ValueError("\n".join(problems))
        self.model = json.loads((self.path / "manifest.json").read_text())["model"]
        posterior = self.path / self.files["posterior"]
        if sha256(posterior) != config["sources"]["posterior"]["sha256"]:
            raise ValueError(f"{posterior}: SHA-256 differs from {self.calibration}")
        self.posterior = read_exact_csv(posterior)
        if len(self.posterior) != self.model["members"]:
            raise ValueError(f"{self.path}: posterior row count differs from manifest")
        self.species_file = self.path / self.files["species"]
        read_exact_csv(self.species_file)  # precision check only
        self.forcing = read_exact_csv(self.path / self.files["forcing"])
        years = np.arange(self.model["start_year"], self.model["end_year"] + 1)
        if not np.array_equal(self.forcing.index, years):
            raise ValueError(f"{self.path}: forcing years differ from manifest")

    def inputs(self, scenarios) -> tuple[dict, pd.DataFrame]:
        """Emissions by scenario, and natural forcing, from the scenario pack."""
        history = read_exact_csv(self.path / self.files["history"])
        emissions = {}
        for scenario in scenarios:
            future = self.path / self.files["scenario"].format(scenario=scenario)
            emissions[scenario] = pd.concat([history, read_exact_csv(future)])
        return emissions, self.forcing


def rcmip_inputs(pack: Pack, experiment: str) -> tuple[dict, pd.DataFrame]:
    """The same for one RCMIP experiment, which covers its own years only."""
    emissions = read_exact_csv(RCMIP / f"emissions_{experiment}.csv")
    first, last = int(emissions.index[0] - 0.5), int(emissions.index[-1] + 0.5)
    forcing = pack.forcing.loc[first:last]
    if not EXPERIMENTS[experiment]["natural"]:
        forcing = forcing * 0.0
    return {experiment: emissions}, forcing


def build(
    pack: Pack, scenarios, member_positions=None, stochastic=False, inputs=None
) -> tuple[FAIR, pd.DataFrame]:
    """Configure FaIR as fair-calibrate v1.4.1 does for its SSP projections."""
    emissions_by_scenario, forcing = inputs or pack.inputs(scenarios)
    start_year, end_year = int(forcing.index[0]), int(forcing.index[-1])
    species_file = pack.species_file
    df_configs = pack.posterior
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


def run(pack: Pack, scenarios, member_positions=None, stochastic=False, inputs=None):
    f, df_configs = build(pack, scenarios, member_positions, stochastic, inputs)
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


def warming_summary(f: FAIR, periods: list[list[int]]) -> dict:
    """Ensemble percentiles of warming, defined as in the upstream script.

    Periods are averages of mid-year values: a period of N years covers N+1
    timebounds with half weight on the first and last.
    """
    t = f.temperature.sel(layer=0).values  # time, scenario, config
    start_year = int(f.timebounds[0])

    def period(first, last):
        if first < start_year or last >= f.timebounds[-1]:
            raise ValueError(f"run does not cover the full period {first}-{last}")
        sl = slice(first - start_year, last - start_year + 2)
        w = np.ones(sl.stop - sl.start)
        w[0] = w[-1] = 0.5
        return np.average(t[sl], weights=w, axis=0)

    base = period(1850, 1900)
    recent = period(1995, 2014)
    out = {}
    for i, scenario in enumerate(f.scenarios):
        entry = {}
        for first, last in periods:
            p = period(first, last)
            entry[f"{first}-{last}"] = {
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


def base_index(pack: Pack) -> dict:
    return {
        "format": 1,
        "dtype": "<f8",
        "reference": environment(),
        "calibration": pack.calibration,
        "start_year": pack.model["start_year"],
        "n_timebounds": pack.model["end_year"] - pack.model["start_year"] + 1,
        "n_members_total": pack.model["members"],
        "pack_sha256": {
            p.name: sha256(p) for p in sorted(pack.path.glob("*.csv"))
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


def write_subset(pack: Pack, outdir: pathlib.Path) -> None:
    version = fair.__version__
    series = ".".join(version.split(".")[:2])
    golden = pack.golden
    index = base_index(pack)
    scenarios = golden["scenarios"]
    index["scenarios"] = scenarios
    arrays = []

    members = golden["members"][series]
    f, _ = run(pack, scenarios, members, stochastic=False)
    writer = Writer(outdir, "deterministic.bin")
    meta = dict(run="deterministic", members=members, scenarios=scenarios)
    for name, (array, dims) in series_arrays(f).items():
        extra = {"species": GHG_OUTPUT_SPECIES} if name == "concentration" else {}
        writer.add(name, array, dims, **meta, **extra)
    arrays += writer.close()

    if series == "2.3":
        # all-species snapshots from the same run
        writer = Writer(outdir, "snapshots.bin")
        steps = [y - index["start_year"] for y in golden["snapshot_years"]]
        meta = dict(
            run="deterministic",
            members=members,
            scenarios=scenarios,
            years=golden["snapshot_years"],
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
    members = golden["stochastic_members"]
    scenarios = [golden["stochastic_scenario"]]
    f, _ = run(pack, scenarios, members, stochastic=True)
    writer = Writer(outdir, "stochastic.bin")
    meta = dict(run="stochastic", members=members, scenarios=scenarios)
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
    members = list(range(0, index["n_members_total"], golden["ebm_stride"]))
    f, _ = build(pack, [golden["ebm_scenario"]], members, stochastic=False)
    f._make_ebms()
    writer = Writer(outdir, "ebm.bin")
    meta = dict(members=members)
    writer.add(
        "eb_matrix_d", f.ebms["eb_matrix_d"].values, ["member", "row", "col"], **meta
    )
    writer.add(
        "forcing_vector_d", f.ebms["forcing_vector_d"].values, ["member", "row"], **meta
    )
    writer.add("ecs", f.ebms["ecs"].values, ["member"], **meta)
    writer.add("tcr", f.ebms["tcr"].values, ["member"], **meta)
    if series == "2.3":
        cov = np.stack([noise_covariance_v23(pack.posterior.iloc[m]) for m in members])
        writer.add("noise_covariance", cov, ["member", "row", "col"], **meta)
    arrays += writer.close()

    write_index(outdir, index, arrays)
    total = sum(p.stat().st_size for p in outdir.iterdir())
    print(f"fair {version}: wrote {len(arrays)} arrays, {total / 1e6:.2f} MB, to {outdir}")


def write_full(pack: Pack, outdir: pathlib.Path, stochastic_summary: bool) -> None:
    """All members, one scenario at a time (memory), plus warming summaries."""
    outdir.mkdir(parents=True, exist_ok=True)
    index = base_index(pack)
    index["scenarios"] = pack.model["scenarios"]
    periods = pack.golden["warming_periods"]
    arrays = []
    summary = {"deterministic": {}, "stochastic": {}}
    for scenario in index["scenarios"]:
        t0 = time.time()
        f, _ = run(pack, [scenario], None, stochastic=False)
        writer = Writer(outdir, f"full_{scenario}.bin")
        meta = dict(run="deterministic", members="all", scenarios=[scenario])
        for name, (array, dims) in series_arrays(f).items():
            extra = {"species": GHG_OUTPUT_SPECIES} if name == "concentration" else {}
            writer.add(name, array, dims, **meta, **extra)
        arrays += writer.close()
        summary["deterministic"].update(warming_summary(f, periods))
        del f
        if stochastic_summary:
            f, _ = run(pack, [scenario], None, stochastic=True)
            summary["stochastic"].update(warming_summary(f, periods))
            del f
        print(f"{scenario}: {time.time() - t0:.0f} s", flush=True)
    index["warming_summary"] = summary
    write_index(outdir, index, arrays)
    (outdir / "warming_summary.json").write_text(json.dumps(summary, indent=1) + "\n")


def write_rcmip(pack: Pack, outdir: pathlib.Path, full: bool) -> None:
    """The RCMIP experiments: three members, or with ``full`` all of them.

    Each experiment has years of its own, so its arrays are separate and say
    which year they start in.
    """
    outdir.mkdir(parents=True, exist_ok=True)
    index = base_index(pack)
    del index["start_year"], index["n_timebounds"]  # given for each array instead
    index["inputs"] = "rcmip"
    index["inputs_sha256"] = {p.name: sha256(p) for p in sorted(RCMIP.glob("*.csv"))}
    index["licence"] = LICENCE
    index["attribution"] = attribution([e["fill"] for e in EXPERIMENTS.values()])
    index["source"] = source()
    index["scenarios"] = list(EXPERIMENTS)
    members = None if full else pack.golden["rcmip_members"]
    series = ".".join(fair.__version__.split(".")[:2])
    writer = None if full else Writer(outdir, "deterministic.bin")
    snapshots = Writer(outdir, "snapshots.bin") if series == "2.3" and not full else None
    arrays = []
    for name in EXPERIMENTS:
        t0 = time.time()
        f, _ = run(pack, [name], members, inputs=rcmip_inputs(pack, name))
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
            years = [
                y for y in pack.golden["rcmip_snapshot_years"] if start < y <= f.timebounds[-1]
            ]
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


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument(
        "--calibration", default=DEFAULT_CALIBRATION,
        help=f"fair-calibrate version (default: {DEFAULT_CALIBRATION})",
    )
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
    parser.add_argument(
        "--allow-other-blas-kernel",
        action="store_true",
        help=f"with --full or --out, run even if SciPy does not use the kernel {BLAS_KERNEL}",
    )
    args = parser.parse_args(argv)
    if args.allow_other_blas_kernel and not (args.full or args.out):
        parser.error("--allow-other-blas-kernel would change the committed files: add --full or --out")
    series = ".".join(fair.__version__.split(".")[:2])
    try:
        config = load_calibration(args.calibration)
        pack = Pack(config)
        if args.rcmip:
            # These experiments use emissions and credits from a particular pack.
            if pack.path != RCMIP_PACK:
                parser.error(f"RCMIP inputs were built with {RCMIP_PACK.name}")
            problems = check_rcmip(RCMIP, pack.path)
            if problems:
                parser.error("\n".join(problems))
    except (OSError, ValueError, KeyError) as exc:
        parser.error(str(exc))
    if not args.full and series not in pack.golden["members"]:
        parser.error(f"{pack.calibration} has no subset for fair {series}")
    if not transcendentals_match_libm():
        message = (
            "NumPy's exp/log/expm1 do not match the C library on this machine, so "
            "the reference would not be reproducible (see the module docstring). "
            "Set NPY_DISABLE_CPU_FEATURES to the SIMD features NumPy dispatches to."
        )
        if not args.allow_simd_transcendentals:
            sys.exit(message)
        print("warning: " + message, file=sys.stderr)
    prefix = "rcmip-" if args.rcmip else ""
    default_dir = HERE / config["golden_dir"] / f"{prefix}fair-{series}"
    outdir = pathlib.Path(args.full or args.out or default_dir)
    index = outdir / "index.json"
    if index.exists() and json.loads(index.read_text()).get("calibration") != pack.calibration:
        parser.error(f"{outdir} already holds a different calibration")
    if blas_kernel() != BLAS_KERNEL:
        message = (
            f"SciPy uses the OpenBLAS kernel {blas_kernel()}, and the reference needs "
            f"{BLAS_KERNEL} (see the module docstring). Run this on x86-64 Linux with a "
            "processor that has AVX-512. On GitHub, run the failed job again: not every "
            "runner has one."
        )
        if not args.allow_other_blas_kernel:
            sys.exit(message)
        print("warning: " + message, file=sys.stderr)
    outdir.mkdir(parents=True, exist_ok=True)
    if args.rcmip:
        write_rcmip(pack, outdir, full=bool(args.full))
    elif args.full:
        write_full(pack, outdir, not args.no_stochastic_summary)
    else:
        write_subset(pack, outdir)
    return 0


if __name__ == "__main__":
    sys.exit(main())
