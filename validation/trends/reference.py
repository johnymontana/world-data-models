"""Rebuild the offline OLS and lag-one HAC reference for issue #26."""

import csv
from hashlib import sha256
from importlib.metadata import version
import json
from pathlib import Path

import numpy as np
import statsmodels.api as sm


HERE = Path(__file__).resolve().parent
PACK = HERE.parents[1] / "packs" / "observations"
YEARS = np.arange(1970, 2026)
BREAKS = (1980, 2000, 2015)


def rounded(x):
    # Retain the eight decimal places fixed in #26, including trailing zeros.
    return f"{x:.8f}"


def estimate(value, se, limits):
    return dict(value=rounded(value), se=rounded(se),
                low=rounded(limits[0]), high=rounded(limits[1]))


def fit(values, year=None):
    columns = [np.ones(len(YEARS)), (YEARS - YEARS[0]) / 10]
    if year is not None:
        columns.append(np.maximum(0, YEARS - year) / 10)
    result = sm.OLS(values, np.column_stack(columns)).fit(
        cov_type="HAC", use_t=False,
        cov_kwds={"maxlags": 1, "kernel": "bartlett", "use_correction": True},
    )
    estimates = [estimate(b, se, limits) for b, se, limits in
                 zip(result.params, result.bse, result.conf_int(alpha=0.05), strict=True)]
    output = dict(intercept=estimates[0], slope=estimates[1],
                  fitted=[rounded(v) for v in result.fittedvalues])
    if year is not None:
        # A contrast uses the covariance of the first slope and slope change.
        after = result.t_test([0, 1, 1], use_t=False)
        output.update(year=year, change=estimates[2],
                      after=estimate(after.effect.item(), after.sd.item(),
                                     after.conf_int(alpha=0.05)[0]))
    return output


def reference(source):
    path = PACK / source["path"]
    if sha256(path.read_bytes()).hexdigest() != source["sha256"]:
        raise ValueError(f"{path} differs from the observations manifest")
    with path.open(encoding="utf-8", newline="") as stream:
        rows = [row for row in csv.DictReader(stream)
                if int(row["year"]) in YEARS and row["status"] == "complete"]
    if [int(row["year"]) for row in rows] != YEARS.tolist():
        raise ValueError(f"{path} needs every complete year from 1970 through 2025")
    inputs = "".join(f"{row['year']},{row['value']}\n" for row in rows)
    values = np.array([float(row["value"]) for row in rows])
    return {
        "id": source["id"],
        "version": source["version"],
        "baseline": source["baseline"],
        "file_sha256": source["sha256"],
        "inputs_sha256": sha256(inputs.encode()).hexdigest(),
        "single": fit(values),
        "splits": [fit(values, year) for year in BREAKS],
    }


def main():
    versions = {}
    for pin in (HERE / "requirements.txt").read_text().splitlines():
        package, expected = pin.split("==")
        versions[package] = version(package)
        if versions[package] != expected:
            raise ValueError(f"Install {pin} before rebuilding")
    manifest = json.loads((PACK / "manifest.json").read_text())
    files = {source["id"]: source for source in manifest["files"]}
    output = {
        "versions": versions,
        "years": YEARS.tolist(),
        "series": [reference(files[key]) for key in ("temperature-igcc", "temperature-hadcrut5")],
    }
    (HERE / "expected.json").write_text(json.dumps(output, indent=2, ensure_ascii=False) + "\n")


if __name__ == "__main__":
    main()
