"""ERA5 monthly 2 m temperature and relative humidity on the warming map grid.

The published temperature and dew point are monthly means. RH calculated
from their ratio of saturation pressures approximates a monthly RH. It
cannot recover the mean of hourly RH, humidity at peak heat or extremes.
All input files are local. The owner starts the separate CDS acquisition.
"""

from __future__ import annotations

import calendar
import csv
import hashlib
import math
from datetime import date, timedelta
from pathlib import Path

import numpy as np
import xarray as xr

import build_pattern_pack as existing

YEARS = range(1995, 2015)
SPACING = 0.25
STEP = 0.01
TOLERANCE = 0.05  # °C for each calendar month, before and after packing
PULSE_URL = "https://sites.ecmwf.int/data/climatepulse/data/series/era5_daily_series_2t_global.csv"
# Climate Pulse, 2027-01-02. Only the dated absolute temperatures enter the
# comparison. Later years and revisions of the anomaly column are immaterial.
PULSE_PIN = "5797619445ee9c2492b220325bc14508b5689fdb7f94fd632fadbee04ca6cd61"


def _pulse(data: bytes) -> np.ndarray:
    """All FINAL absolute 2t values in date order, grouped by calendar month."""
    lines = data.decode("utf-8").splitlines()
    if "# Units: deg. C" not in lines:
        raise ValueError("expected Climate Pulse temperatures in degrees Celsius")
    rows = csv.DictReader(line for line in lines if not line.startswith("#"))
    if rows.fieldnames != ["date", "2t", "clim_91-20", "ano_91-20", "status"]:
        raise ValueError("unexpected Climate Pulse columns")
    digest = hashlib.sha256()
    months = [[] for _ in range(12)]
    expected = date(YEARS.start, 1, 1)
    for row in rows:
        day = date.fromisoformat(row["date"])
        if day.year not in YEARS:
            continue
        if day != expected or row["status"] != "FINAL":
            raise ValueError(f"expected a final Climate Pulse value for {expected}")
        expected += timedelta(days=1)
        value = float(row["2t"])
        if not math.isfinite(value):
            raise ValueError("non-finite Climate Pulse temperature")
        months[day.month - 1].append(value)
        digest.update(f"{day},{row['2t']}\n".encode())
    if expected != date(YEARS.stop, 1, 1):
        raise ValueError("incomplete Climate Pulse period")
    if digest.hexdigest() != PULSE_PIN:
        raise ValueError("Climate Pulse daily values differ from the 1995–2014 pin")
    return np.array([math.fsum(values) / len(values) for values in months])


def pulse_source(daily_path: Path, retrieved: str | None = None) -> dict:
    """Validate at acquisition, then use the saved retrieval date for the manifest."""
    data = Path(daily_path).read_bytes()
    _pulse(data)
    hashes = {"sha256": hashlib.sha256(data).hexdigest(), "subset_sha256": PULSE_PIN}
    if retrieved is None:
        return hashes
    when = date.fromisoformat(retrieved)
    return {
        "name": "Climate Pulse daily global mean 2 m air temperature",
        "url": PULSE_URL,
        "version": "ERA5, final days in 1995–2014",
        "retrieved": when.isoformat(),
        "doi": "10.24381/cds.adbb2d47",
        "licence": "CC-BY-4.0",
        "licence_url": "https://creativecommons.org/licenses/by/4.0/",
        "attribution": (
            f"Contains modified Copernicus Climate Change Service information {when.year}. "
            f"Climate Pulse, C3S/ECMWF, retrieved {when.isoformat()}. "
            "Hersbach, H. et al., ERA5 hourly data on single levels from 1940 to present, "
            "https://doi.org/10.24381/cds.adbb2d47. Neither the European Commission nor ECMWF "
            "is responsible for any use that may be made of the Copernicus information or data it contains."
        ),
        **hashes,
    }


def _log_pressure(t: np.ndarray) -> np.ndarray:
    """Log saturation vapour pressure (Pa) over liquid water given kelvins.

    Murphy and Koop (2005), equation 10, https://doi.org/10.1256/qj.04.94.
    Use the supercooled water branch at temperatures below freezing too.
    """
    if not np.isfinite(t).all() or t.min() <= 123 or t.max() >= 332:
        raise ValueError("missing temperature or outside the water vapour equation range")
    log_t = np.log(t)
    return (
        54.842763 - 6763.22 / t - 4.210 * log_t + 0.000367 * t
        + np.tanh(0.0415 * (t - 218.8))
        * (53.878 - 1331.22 / t - 9.44523 * log_t + 0.014025 * t)
    )


def _relative_humidity(temperature: np.ndarray, dewpoint: np.ndarray) -> np.ndarray:
    """100 e_sat(Td)/e_sat(T) at each native cell, before any averaging."""
    # Allow one output temperature step of disagreement near saturation.
    # A larger difference means the inputs need inspection.
    if np.max(dewpoint - temperature) > STEP:
        raise ValueError("monthly dewpoint exceeds temperature by more than 0.01 K")
    return np.minimum(100 * np.exp(_log_pressure(dewpoint) - _log_pressure(temperature)), 100)


def _check_file(ds: xr.Dataset, year: int, lat: np.ndarray, lon: np.ndarray) -> None:
    # CDS NetCDF converted from ECMWF monthly means, one UTC sample per month.
    if ds.attrs.get("GRIB_centre") != "ecmf":
        raise ValueError("expected ECMWF GRIB centre")
    times = np.arange(f"{year}-01", f"{year + 1}-01", dtype="datetime64[M]")
    if not np.array_equal(ds.valid_time.values, times):
        raise ValueError(f"{year}: expected one ERA5 monthly mean per month in calendar order")
    if not (np.array_equal(ds.latitude.values, lat[::-1]) and np.array_equal(ds.longitude.values, lon)):
        raise ValueError("expected the global ERA5 latitude and longitude centres")
    if "expver" in ds and not np.isin(ds.expver.values.astype(str), ["0001", "1"]).all():
        raise ValueError("expected the final ERA5 stream")
    for name, param in (("t2m", 167), ("d2m", 168)):
        if name not in ds or ds[name].dims != ("valid_time", "latitude", "longitude"):
            raise ValueError(f"{year}: missing or misaligned {name}")
        attrs = ds[name].attrs
        if attrs.get("units") != "K" or attrs.get("GRIB_paramId") != param:
            raise ValueError(f"{year}: unexpected {name} parameter or units")


def _climatology(paths: list[Path], years: range, spacing: float) -> tuple[np.ndarray, np.ndarray, dict]:
    """Day-weighted means on the ERA5 grid, then first-order conservative remapping."""
    if len(paths) != len(years):
        raise ValueError("expected one monthly file per year")
    lat = np.arange(-90, 90 + spacing, spacing)
    lon = np.arange(0, 360, spacing)
    shape = (12, len(lat), len(lon))
    tas, hurs = np.zeros(shape), np.zeros(shape)
    days = np.zeros(12, dtype=np.int64)
    capped, maximum_excess = 0, 0.0
    for year, path in zip(years, paths, strict=True):
        with xr.open_dataset(path, engine="h5netcdf") as ds:
            _check_file(ds, year, lat, lon)
            for i in range(12):
                t, td = (ds[v].isel(valid_time=i).values[::-1].astype(np.float64) for v in ("t2m", "d2m"))
                weight = calendar.monthrange(year, i + 1)[1]
                days[i] += weight
                tas[i] += weight * (t - 273.15)
                hurs[i] += weight * _relative_humidity(t, td)
                capped += int(np.count_nonzero(td > t))
                maximum_excess = max(maximum_excess, float((td - t).max()))

    # The poles have half-width cells. The first longitude straddles zero.
    edges = np.r_[-90, (lat[:-1] + lat[1:]) / 2, 90]
    columns = np.arange(len(lon) + 1) * spacing - spacing / 2
    remap = existing.remapper(edges, columns)
    return (remap(tas / days[:, None, None]), remap(hurs / days[:, None, None]), {
        "day_counts": days.tolist(),
        "native_month_cells_capped_at_saturation": capped,
        "maximum_dewpoint_excess_K": maximum_excess,
    })


def _compare(tas: np.ndarray, reference: np.ndarray) -> dict:
    means = np.array([existing.global_mean(layer) for layer in tas])
    errors = means - reference
    if not np.isfinite(errors).all() or np.abs(errors).max() > TOLERANCE:
        raise ValueError(f"monthly area-weighted ERA5 temperature differs from Climate Pulse by over {TOLERANCE} °C")
    return {
        "global_monthly_degC": means.tolist(),
        "error_by_month_degC": errors.tolist(),
        "max_abs_error_degC": float(np.abs(errors).max()),
    }


def verify_baseline(tas: np.ndarray, hurs: np.ndarray, daily_path: Path) -> dict:
    """Check the twelve decoded layers against the pinned reference and RH bounds."""
    shape = (12, existing.NLAT, existing.NLON)
    if any(x.shape != shape or not np.isfinite(x).all() for x in (tas, hurs)):
        raise ValueError("missing or misshaped monthly fields")
    if hurs.min() < 0 or hurs.max() > 100:
        raise ValueError("relative humidity outside 0–100%")
    reference = _pulse(Path(daily_path).read_bytes())
    return {
        "subset_sha256": PULSE_PIN,
        "reference_monthly_degC": reference.tolist(),
        "tolerance_degC": TOLERANCE,
        **_compare(tas, reference),
    }


def reduce_baseline(netcdf_paths, daily_path: Path) -> dict:
    """Pass the twenty annual files in calendar order and the Climate Pulse CSV."""
    reference = _pulse(Path(daily_path).read_bytes())
    tas, hurs, metadata = _climatology(list(netcdf_paths), YEARS, SPACING)
    raw = _compare(tas, reference)
    tas, hurs = (existing.stepped(field, STEP) * STEP for field in (tas, hurs))
    checks = verify_baseline(tas, hurs, daily_path)
    return {"tas": tas, "hurs": hurs, "check": {
        **metadata,
        **checks,
        "raw_global_monthly_degC": raw["global_monthly_degC"],
        "raw_max_abs_error_degC": raw["max_abs_error_degC"],
    }}
