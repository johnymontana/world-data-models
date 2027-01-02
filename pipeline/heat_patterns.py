"""Monthly CMIP6 temperature and relative humidity changes for heat-climatology.

The periods, native annual warming denominator, grid and conservative remapping
are those of build_pattern_pack.py. The caller supplies calendar-ordered runs
whose identity, units, dates and terms have been checked at the source.
"""

from __future__ import annotations

import gzip
import hashlib
import json
from pathlib import Path

import numpy as np

import build_pattern_pack as existing

TAS_STEP = HURS_STEP = 0.001
# The annual and monthly values can each round by half a step. Check in
# integer steps below, with no extra allowance for floating point arithmetic.
ANNUAL_TOLERANCE = (existing.STEP + TAS_STEP) / 2
PERIODS = {"historical": existing.BASELINE, "ssp585": existing.FUTURE}
FULL_RUNS = {"historical": (1850, 2014), "ssp585": (2015, 2100)}


def _annual_steps(directory: Path, index: int, warming: float) -> np.ndarray:
    """Read one annual temperature layer directly in the pack's integer steps."""
    manifest = json.loads((directory / "manifest.json").read_bytes())
    model, _, member, *_ = existing.MODELS[index]
    reference = manifest["models"][index]
    periods = {"baseline": list(existing.BASELINE), "future": list(existing.FUTURE), "scenario": "ssp585"}
    if (manifest["name"] != "patterns" or manifest["period"] != periods
            or (reference["id"], reference["member"]) != (model, member)
            or round(warming, 4) != reference["warming_between_periods_degC"]):
        raise ValueError(f"{model}: periods, member or annual warming differ from patterns")

    def read(part: str) -> bytes:
        name = f"tas-patterns.zarr/pattern/{part}"
        entries = [f for f in manifest["files"] if f["file"] == name]
        data = (directory / name).read_bytes()
        if (len(entries) != 1 or entries[0]["bytes"] != len(data)
                or hashlib.sha256(data).hexdigest() != entries[0]["sha256"]):
            raise ValueError(f"{name}: size or checksum differs from patterns manifest")
        return data

    info = json.loads(read("zarr.json"))
    shape = [existing.NLAT, existing.NLON]
    if (info["zarr_format"] != 3 or info["shape"] != [len(existing.MODELS), *shape]
            or info["chunk_grid"]["configuration"]["chunk_shape"] != [1, *shape]
            or info["dimension_names"] != ["model", "lat", "lon"]
            or info["attributes"]["models"][index] != model
            or info["attributes"]["units"] != "degC degC-1"
            or existing.STEP != TAS_STEP
            or info["codecs"] != [
                {"name": "scale_offset", "configuration": {"scale": 1 / existing.STEP}},
                {"name": "cast_value", "configuration": {"data_type": "int16"}},
                {"name": "bytes", "configuration": {"endian": "little"}},
                {"name": "gzip", "configuration": {"level": 9}},
            ]):
        raise ValueError(f"{model}: unknown annual temperature encoding")
    raw = gzip.decompress(read(f"c/{index}/0/0"))
    return np.frombuffer(raw, dtype="<i2").reshape(shape)


def _months(run: dict, experiment: str, model: str, member: str, lat: np.ndarray, lon: np.ndarray):
    """Day-weighted calendar-month climatology and days in each month of the period."""
    attrs = run["attrs"]
    if (attrs["source_id"], attrs["variant_label"]) != (model, member):
        raise ValueError(f"{model}: wrong model or member in {experiment}")
    for key, edges in (("lat", lat), ("lon", lon)):
        if np.shape(run[key]) != edges.shape or not np.allclose(run[key], edges, atol=1e-6, rtol=0):
            raise ValueError(f"{model}: different {key} grids")

    data, days = np.asarray(run["data"]), np.asarray(run["days"])
    first, last = PERIODS[experiment]
    entire = FULL_RUNS[experiment]
    default = entire if len(data) == 12 * (entire[1] - entire[0] + 1) else (first, last)
    start, end = run.get("years", default)
    n = 12 * (end - start + 1)
    if (not start <= first <= last <= end or data.shape != (n, len(lat) - 1, len(lon) - 1)
            or days.shape != (n,) or not np.isin(days, [28, 29, 30, 31]).all()):
        raise ValueError(f"{model}: incomplete {experiment} months or invalid calendar")
    selected = slice(12 * (first - start), 12 * (last - start + 1))
    days = days[selected].astype(np.int64)
    totals = days.reshape(-1, 12).sum(axis=0)
    sums = np.zeros((12, *data.shape[1:]), dtype=np.float64)
    for i, field in enumerate(data[selected]):
        sums[i % 12] += days[i] * field.astype(np.float64)
    if not np.isfinite(sums).all():
        raise ValueError(f"{model}: missing {experiment} values")
    return sums / totals[:, None, None], totals, days


def _steps(values: np.ndarray, step: float) -> np.ndarray:
    if not np.isfinite(values).all() or not np.isfinite(step) or step <= 0:
        raise ValueError("invalid pattern values or step")
    scaled = values / step
    if scaled.min() < -32768 or scaled.max() > 32767:
        raise ValueError(f"monthly pattern does not fit int16 steps of {step}")
    return existing.stepped(values, step)


def reduce_months(runs: dict, model_index: int, patterns_path: Path) -> dict:
    """Return packed-step monthly slopes and annual comparison for one model.

    Keys are (variable, experiment). Each value has read_run's data, days,
    lat and lon edges and attrs. Pass the full runs, the two 20-year windows,
    or include years=(first, last). Only hurs can be absent, as a pair.
    """
    if not 0 <= model_index < len(existing.MODELS):
        raise ValueError("unknown CMIP6 model index")
    model, _, member, *_ = existing.MODELS[model_index]
    tas = {("tas", experiment) for experiment in PERIODS}
    hurs = {("hurs", experiment) for experiment in PERIODS}
    if runs.keys() not in (tas, tas | hurs):
        raise ValueError(f"{model}: expected both tas runs and either both hurs runs or neither")
    first = runs["tas", "historical"]
    lat, lon = (np.asarray(first[key], dtype=np.float64) for key in ("lat", "lon"))
    if (lat.ndim != 1 or lon.ndim != 1 or len(lat) < 2 or len(lon) < 2
            or not np.all(np.diff(lat) > 0) or not np.all(np.diff(lon) > 0)
            or lat[0] != -90 or lat[-1] != 90 or not np.isclose(lon[-1] - lon[0], 360, rtol=0)):
        raise ValueError(f"{model}: expected global south-to-north, eastward cell edges")
    remap = existing.remapper(lat, lon)

    def climatologies(variable: str):
        return [_months(runs[variable, e], e, model, member, lat, lon) for e in PERIODS]

    (base, b, b_days), (future, f, f_days) = climatologies("tas")
    # A Gregorian 1995-2014 has five leap days, but 2081-2100 has four.
    # Put both monthly series on the future calendar, preserving the baseline
    # annual mean by a constant shift at each cell. Thus the future-day-weighted
    # mean of the twelve changes is exactly the difference of the annual means.
    correction = np.einsum("m,myx->yx", f / f.sum() - b / b.sum(), base)
    annual = np.average(future, axis=0, weights=f) - np.average(base, axis=0, weights=b)
    warming = float(existing.native_mean(annual, lat, lon))
    if not np.isfinite(warming) or warming <= 0:
        raise ValueError(f"{model}: annual global warming must be positive")
    reference = _annual_steps(Path(patterns_path), model_index, warming)
    monthly = _steps(remap((future - base + correction) / warming), TAS_STEP)
    error = np.abs(np.einsum("m,myx->yx", f, monthly) - f.sum() * reference)
    if error.max() > f.sum():
        raise ValueError(f"{model}: monthly temperature does not reproduce the annual pattern")
    humidity = None
    if runs.keys() == (tas | hurs):
        (old, _, old_days), (new, _, new_days) = climatologies("hurs")
        if not np.array_equal(old_days, b_days) or not np.array_equal(new_days, f_days):
            raise ValueError(f"{model}: tas and hurs calendars differ")
        humidity = _steps(remap((new - old) / warming), HURS_STEP) * HURS_STEP
    check = {
        "model": model, "member": member, "warming_between_periods_degC": warming,
        "baseline_month_days": b.tolist(), "future_month_days": f.tolist(),
        "max_abs_calendar_correction_degC": float(np.max(np.abs(correction))),
        "annual_max_abs_error": float(error.max() * TAS_STEP / f.sum()),
        "annual_tolerance": ANNUAL_TOLERANCE,
    }
    return {"tas": monthly * TAS_STEP, "hurs": humidity, "check": check}


def summarise(layers: np.ndarray, step: float) -> tuple[np.ndarray, np.ndarray]:
    """Equal-model mean and larger sign share. A zero votes for neither sign."""
    stack = np.asarray(layers)
    if stack.ndim != 4 or not len(stack) or stack.shape[1] != 12 or not stack.size:
        raise ValueError("expected [model, month, lat, lon] with at least one model")
    steps = _steps(stack, step)
    agree = np.maximum((steps > 0).sum(axis=0), (steps < 0).sum(axis=0))
    return steps.mean(axis=0) * step, agree / len(steps)
