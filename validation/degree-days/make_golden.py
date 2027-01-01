#!/usr/bin/env python3
"""Write golden/xclim.json: yearly heating and cooling degree days from xclim.

    python validation/degree-days/make_golden.py            # write golden/ and made/
    python validation/degree-days/make_golden.py --check    # compare with the committed files

Two daily series go in, both as an answer of the Open-Meteo climate API:

- recorded/london-2040.json is a real answer, one model and one year.
- made/four-years.json is made here, and is not climate data. It has what the
  real one lacks: several years, two models, and a day without a value in each
  of two different years.

The indicators are xclim.atmos.heating_degree_days and cooling_degree_days with
their defaults: sums over calendar years, and no value for a year with a missing
day. Needs the packages in requirements.txt.
"""

import json
import math
import sys
import warnings
from pathlib import Path

warnings.filterwarnings("ignore")

import numpy as np  # noqa: E402
import pandas as pd  # noqa: E402
import xarray as xr  # noqa: E402
import xclim  # noqa: E402

HERE = Path(__file__).parent
VARIABLE = "temperature_2m_mean"
# 18 is what the page starts with; the others cover common choices and a base no day reaches.
BASES = [-50.0, 10.0, 15.5, 18.0, 22.0]
INPUTS = ["recorded/london-2040.json", "made/four-years.json"]


def make_series() -> dict:
    """A seasonal cycle with irregular weather, in tenths of a degree as the service gives them."""
    days = pd.date_range("2039-01-01", "2042-12-31")
    daily = {"time": [d.strftime("%Y-%m-%d") for d in days]}
    for m, (model, mean, swing) in enumerate([("MRI_AGCM3_2_S", 16.0, 11.0), ("CMCC_CM2_VHR4", 14.5, 13.0)]):
        values = [
            round(mean - swing * math.cos(2 * math.pi * (i - 15) / 365.25) + 4 * math.sin(i * 0.7 + m) + 3 * math.sin(i * 0.137 * (m + 1)), 1)
            for i in range(len(days))
        ]
        daily[f"{VARIABLE}_{model}"] = values
    daily[f"{VARIABLE}_MRI_AGCM3_2_S"][days.get_loc("2040-02-29")] = None
    daily[f"{VARIABLE}_CMCC_CM2_VHR4"][days.get_loc("2042-12-31")] = None
    return {
        "note": "Made by validation/degree-days/make_golden.py to test the arithmetic. Not climate data.",
        "latitude": 0.0,
        "longitude": 0.0,
        "elevation": 0.0,
        "utc_offset_seconds": 0,
        "timezone": "GMT",
        "daily_units": {"time": "iso8601", **{key: "°C" for key in daily if key != "time"}},
        "daily": daily,
    }


def yearly(time: list[str], values: list[float | None], base: float) -> dict:
    tas = xr.DataArray(
        np.array([np.nan if v is None else v for v in values], dtype="float64"),
        dims="time",
        coords={"time": pd.to_datetime(time)},
        attrs={"units": "degC", "standard_name": "air_temperature", "cell_methods": "time: mean"},
        name="tas",
    )
    out = {}
    for key, indicator in (("hdd", xclim.atmos.heating_degree_days), ("cdd", xclim.atmos.cooling_degree_days)):
        # xclim 1.0 returns a Dataset with one variable.
        (result,) = indicator(tas=tas, thresh=f"{base} degC", freq="YS").data_vars.values()
        out["years"] = [int(y) for y in result.time.dt.year.values]
        out[key] = [None if np.isnan(v) else float(v) for v in result.values]
    return out


def main() -> None:
    made = json.dumps(make_series(), ensure_ascii=False, separators=(",", ":")) + "\n"
    inputs = {"made/four-years.json": json.loads(made)}
    runs = []
    for name in INPUTS:
        answer = inputs.get(name) or json.loads((HERE / name).read_text(encoding="utf-8"))
        for column, values in answer["daily"].items():
            if column == "time":
                continue
            for base in BASES:
                runs.append({"input": name, "column": column, "base": base, **yearly(answer["daily"]["time"], values, base)})
    golden = json.dumps({"library": "xclim", "version": xclim.__version__, "unit": "K d", "runs": runs}, indent="\t") + "\n"

    for path, text in ((HERE / "made/four-years.json", made), (HERE / "golden/xclim.json", golden)):
        if "--check" in sys.argv:
            if path.read_text(encoding="utf-8") != text:
                raise SystemExit(f"{path} differs from a fresh build")
        else:
            path.parent.mkdir(exist_ok=True)
            path.write_text(text, encoding="utf-8")
    print(f"xclim {xclim.__version__}: {len(runs)} runs")


if __name__ == "__main__":
    main()
