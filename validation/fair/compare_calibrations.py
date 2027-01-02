"""Compare deterministic full posteriors using each calibration's own emissions."""

from __future__ import annotations

import argparse
import pathlib

# This module disables the AVX-512 transcendental kernels before importing NumPy.
from make_golden import Pack, fair, load_calibration, np, run, sha256, transcendentals_match_libm

HERE = pathlib.Path(__file__).resolve().parent
REPORT = HERE / "compare_calibrations.md"
RELEASES = ("1.4.1", "1.6.1")
AEROSOLS = ["Aerosol-radiation interactions", "Aerosol-cloud interactions"]


def period(values, start, first, last):
    """Average the two bounding values of each calendar year, then average years."""
    if start > first or first > last or start + len(values) - 1 < last + 1:
        raise ValueError(f"missing timebounds for {first}–{last}")
    window = values[first - start:last - start + 2]
    return ((window[:-1] + window[1:]) / 2).mean(axis=0)


def quantiles(values, members):
    if values.shape != (members,) or not np.isfinite(values).all():
        raise ValueError("expected a finite value for every ensemble member")
    return np.percentile(values, [5, 50, 95], method="linear")


def statistics(f, members):
    """Report each run separately. Never pool the different posteriors or scenarios."""
    start = int(f.timebounds[0])
    if start != 1750 or not np.array_equal(f.timebounds, np.arange(start, 2024)):
        raise ValueError("expected annual timebounds from 1750 through the start of 2023")

    def series(data):
        return data.isel(scenario=0).transpose("timebounds", "config").values

    surface = series(f.temperature.sel(layer=0))
    baseline = period(surface, start, 1850, 1900)
    aerosol = sum(series(f.forcing.sel(specie=name)) for name in AEROSOLS)
    ocean = series(f.ocean_heat_content_change)
    values = {
        "Warming in 1995–2014 (°C)": period(surface, start, 1995, 2014) - baseline,
        "Warming in 2003–2022 (°C)": period(surface, start, 2003, 2022) - baseline,
        "ECS (°C)": f.ebms["ecs"].values,
        "TCR (°C)": f.ebms["tcr"].values,
        "Aerosol ERF in 1995–2014 (W m⁻²)": period(aerosol, start, 1995, 2014),
        "Ocean heat gain to end 2021 (ZJ)": (ocean[2022 - start] - ocean[0]) / 1e21,
    }
    return {name: quantiles(y, members) for name, y in values.items()}


def history(pack: Pack, scenario: str):
    """Use this pack alone, with no extrapolation or cross-calibration substitution."""
    emissions, forcing = pack.inputs([scenario])
    inputs = {scenario: emissions[scenario].loc[:2022.5]}, forcing.loc[:2023]
    f, _ = run(pack, [scenario], stochastic=False, inputs=inputs)
    return statistics(f, pack.model["members"])


def report(packs):
    lines = [
        "# Comparing FaIR calibrations", "",
        f"Python FaIR {fair.__version__}, deterministic runs of every member. "
        "Each cell gives the 5th, 50th and 95th percentiles in that order. "
        "The percentiles use linear interpolation between ordered members.", "",
        "Warming is relative to each member’s 1850–1900 mean. Annual means average "
        "the two bounding values. Aerosol effective radiative forcing (ERF) adds "
        "radiation and cloud interactions. Ocean heat gain is relative to the "
        "start of 1750. ECS is equilibrium climate sensitivity and TCR is transient "
        "climate response.", "",
        "The shared emissions history in v1.4.1 ends in 2021. The final year of "
        "2003–2022 depends on the SSP, so each path appears separately. "
        "Only the calibration’s own emissions are used in each run.", "",
    ]
    for pack in packs:
        lines.extend([
            f"## {pack.calibration}, {pack.model['members']} members", "",
            f"Manifest SHA-256 for `packs/{pack.path.name}` is `{sha256(pack.path / 'manifest.json')}`.",
            "",
        ])
        results = {s: history(pack, s) for s in pack.model["scenarios"]}
        if not results:
            raise ValueError(f"{pack.calibration}: missing historical run")
        lines.extend(["| Run | Quantity | p05 | p50 | p95 |", "| --- | --- | ---: | ---: | ---: |"])
        for scenario, stats in results.items():
            for name, percentiles in stats.items():
                numbers = " | ".join(f"{x:.6f}" for x in percentiles)
                lines.append(f"| {scenario} | {name} | {numbers} |")
        lines.append("")
    return "\n".join(lines)


def compare(check: bool, output: pathlib.Path = REPORT):
    configs = [load_calibration(v) for v in RELEASES]
    if fair.__version__ != "2.3.0" or not transcendentals_match_libm():
        raise ValueError("use the pinned FaIR 2.3.0 environment with C library transcendental functions")
    packs = [Pack(config) for config in configs]
    if packs[0].path == packs[1].path or packs[1].model["scenarios"] != ["historical"]:
        raise ValueError("the second pack must be separate and historical only")
    rendered = report(packs).encode()
    if check:
        if not output.is_file() or output.read_bytes() != rendered:
            raise ValueError(f"{output.name} is missing or stale")
    else:
        output.write_bytes(rendered)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="fail if the committed report differs")
    try:
        compare(parser.parse_args().check)
    except (OSError, ValueError) as exc:
        parser.error(str(exc))
