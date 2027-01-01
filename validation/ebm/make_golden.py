"""Reference outputs for crates/wdm-ebm.

    python validation/ebm/make_golden.py

Runs climlab's energy balance models, and SciPy's integrator on the two-layer
equations, and writes golden/climlab.txt and golden/two_layer.txt. Each line
is a name, a tab and numbers with every digit. See README.md.
"""

import os
import platform
import warnings
from pathlib import Path

warnings.filterwarnings("ignore")
# Small matrices: threads only cost time.
os.environ.setdefault("OPENBLAS_NUM_THREADS", "1")

import climlab  # noqa: E402
import numpy as np  # noqa: E402
import scipy  # noqa: E402
import xarray  # noqa: E402
from climlab import constants as const  # noqa: E402
from climlab.solar.insolation import daily_insolation  # noqa: E402
from scipy.integrate import solve_ivp  # noqa: E402

OUT = Path(__file__).parent / "golden"
ALBEDO = dict(a0=0.3, a2=0.078, ai=0.62)
DOUBLING = 5.35 * np.log(2)


class Writer:
    def __init__(self, name, note):
        self.file = open(OUT / name, "w")
        self.file.write(f"# {note}\n# Written by validation/ebm/make_golden.py\n")
        self.file.write(
            f"# climlab {climlab.__version__}, numpy {np.__version__}, scipy {scipy.__version__}, "
            f"xarray {xarray.__version__}, python {platform.python_version()}, {platform.machine()}\n"
        )

    def put(self, name, values):
        numbers = " ".join(repr(float(v)) for v in np.ravel(values))
        self.file.write(f"{name}\t{numbers}\n")


def model(kind, bands, start, **parameters):
    """`start` is a uniform temperature, or None for climlab's own start."""
    ebm = kind(num_lat=bands, **{**ALBEDO, **parameters})
    if start is not None:
        ebm.Ts[:] = start
    return ebm


def settle(ebm, crit=1e-10):
    """Step until a year changes no band by more than `crit` K (rounding is near 1e-12)."""
    for _ in range(1000):
        before = np.array(ebm.Ts)
        ebm.integrate_years(1.0, verbose=False)
        if np.max(np.abs(np.array(ebm.Ts) - before)) < crit:
            break
    else:
        raise RuntimeError("no equilibrium after 1000 years")
    # The diagnostics are those of the start of the last step; refresh them.
    ebm.compute_diagnostics()


def put_case(out, name, ebm, start, parameters):
    p = {"S0": const.S0, "A": 210.0, "B": 2.0, "D": 0.555, **ALBEDO, "Tf": -10.0, **parameters}
    out.put(f"{name}/parameters", [p[k] for k in ("S0", "A", "B", "D", "a0", "a2", "ai", "Tf")])
    out.put(f"{name}/start", [np.nan if start is None else start])
    out.put(f"{name}/insolation", ebm.insolation)
    out.put(f"{name}/temperature", ebm.Ts)
    out.put(f"{name}/albedo", ebm.albedo)
    out.put(f"{name}/asr", ebm.ASR)
    out.put(f"{name}/olr", ebm.OLR)
    out.put(f"{name}/heat_transport", ebm.heat_transport)
    out.put(f"{name}/icelat", ebm.icelat)
    out.put(f"{name}/global_mean", [ebm.global_mean_temperature()])


def climlab_cases():
    out = Writer("climlab.txt", "Equilibria and one transient of climlab's EBM and EBM_annual")
    orbit = const.orb_present
    out.put("orbit", [orbit["ecc"], orbit["obliquity"], orbit["long_peri"]])

    # Annual mean insolation averaged over many days. climlab's model averages
    # over 90 days; this is the same function with the sampling error removed.
    lat = np.linspace(-89.0, 89.0, 90)
    days = (np.arange(36000) + 0.5) / 36000 * const.days_per_year
    for name, orb in {
        "present": orbit,
        "tilted": {"ecc": 0.05, "obliquity": 30.0, "long_peri": 100.0},
    }.items():
        out.put(f"insolation/{name}/orbit", [orb["ecc"], orb["obliquity"]])
        out.put(f"insolation/{name}/values", daily_insolation(lat, days, orb=orb).mean(axis=1))

    annual, legendre = climlab.EBM_annual, climlab.EBM
    # Uniform hot and frozen starts lead to the warmest and the coldest
    # equilibrium, which are the same for any scheme on the same grid.
    cases = [
        ("warm", annual, 90, 60.0, {}),
        ("warm-doubled-co2", annual, 90, 60.0, {"A": 210.0 - DOUBLING}),
        ("caps-1340", annual, 90, 60.0, {"S0": 1340.0}),
        ("caps-1340-doubled-co2", annual, 90, 60.0, {"S0": 1340.0, "A": 210.0 - DOUBLING}),
        ("caps-1270", annual, 90, 60.0, {"S0": 1270.0}),
        ("caps-1270-fine", annual, 180, 60.0, {"S0": 1270.0}),
        ("caps-weak-transport", annual, 90, 60.0, {"D": 0.3, "B": 1.6}),
        ("frozen", annual, 90, -60.0, {}),
        ("frozen-1830", annual, 90, -60.0, {"S0": 1830.0}),
        ("melted-1845", annual, 90, -60.0, {"S0": 1845.0}),
        ("legendre-1340", legendre, 90, 60.0, {"S0": 1340.0}),
    ]
    for name, kind, bands, start, parameters in cases:
        ebm = model(kind, bands, start, **parameters)
        settle(ebm)
        put_case(out, name, ebm, start, parameters)
        print(name, ebm.icelat, float(ebm.global_mean_temperature()), flush=True)

    # Two years after climlab's own start, in steps of 1/1800 year.
    steps_per_year = 1800
    ebm = model(annual, 90, None, timestep=const.seconds_per_year / steps_per_year)
    ebm.subprocess["insolation"].S0 = 1300.0
    # Averaged over 1800 days now, so record it with the run.
    means = []
    for _ in range(8):
        for _ in range(steps_per_year // 4):
            ebm.step_forward()
        means.append(float(ebm.global_mean_temperature()))
    ebm.compute_diagnostics()
    put_case(out, "transient-1300", ebm, None, {"S0": 1300.0})
    out.put("transient-1300/means", means)


def two_layer_cases():
    out = Writer("two_layer.txt", "The two-layer equations integrated by SciPy's DOP853")
    years = np.arange(0.0, 301.0)
    pathways = {
        "step": np.full(301, 3.45),
        "ramp": np.minimum(years, 70.0) * 3.45 / 70.0,
        "wiggle": 0.01 * years + 1.5 * np.sin(years) - 2.0 * (years % 37 == 5),
    }
    parameters = {
        "mean": (7.3, 106.0, 1.13, 0.73, 1.0),
        "efficacy": (8.2, 109.0, 1.18, 0.67, 1.28),
    }
    for pathway, forcing in pathways.items():
        for label, (c, c0, feedback, exchange, efficacy) in parameters.items():

            def rate(t, x):
                f = np.interp(t, years, forcing)
                flow = exchange * (x[0] - x[1])
                return [(f - feedback * x[0] - efficacy * flow) / c, flow / c0]

            # One year at a time: the forcing has a corner at each year.
            state, rows = [0.0, 0.0], [[0.0, 0.0]]
            for year in years[:-1]:
                s = solve_ivp(rate, (year, year + 1), state, method="DOP853", rtol=1e-13, atol=1e-14)
                state = s.y[:, -1]
                rows.append(state)
            rows = np.array(rows)
            uptake = exchange * (rows[:, 0] - rows[:, 1])
            name = f"{pathway}-{label}"
            out.put(f"{name}/parameters", [c, c0, feedback, exchange, efficacy])
            out.put(f"{name}/forcing", forcing)
            out.put(f"{name}/surface", rows[:, 0])
            out.put(f"{name}/deep", rows[:, 1])
            out.put(f"{name}/imbalance", forcing - feedback * rows[:, 0] - (efficacy - 1) * uptake)


if __name__ == "__main__":
    OUT.mkdir(exist_ok=True)
    two_layer_cases()
    climlab_cases()
