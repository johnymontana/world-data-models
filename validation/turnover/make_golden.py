#!/usr/bin/env python3
"""Write weibull.csv and moments.csv: SciPy's Weibull distribution, for the
survival curves in app/src/lib/turnover/survival.ts.

    uv venv .venv && uv pip install --python .venv/bin/python -r validation/turnover/requirements.txt
    .venv/bin/python validation/turnover/make_golden.py

Numbers are written with all their digits, so they read back unchanged.
"""

from pathlib import Path

from scipy.stats import weibull_min

HERE = Path(__file__).resolve().parent
SHAPES = [1.0, 1.3, 2.0, 3.4, 5.0, 12.5]
SCALES = [5.0, 15.9, 23.7, 50.1, 80.0]
AGES = [0, 1, 2, 5, 10, 15, 22, 30, 46, 60, 75, 100]

with open(HERE / "weibull.csv", "w", encoding="utf-8", newline="\n") as out:
    out.write("age,shape,scale,sf\n")
    for shape in SHAPES:
        for scale in SCALES:
            for age in AGES:
                sf = float(weibull_min.sf(age, shape, scale=scale))
                # Below this, doubles lose digits and a relative error means nothing.
                if sf > 1e-300:
                    out.write(f"{age},{shape!r},{scale!r},{sf!r}\n")

with open(HERE / "moments.csv", "w", encoding="utf-8", newline="\n") as out:
    out.write("shape,scale,mean,sd\n")
    for shape in SHAPES:
        for scale in SCALES:
            mean, sd = float(weibull_min.mean(shape, scale=scale)), float(weibull_min.std(shape, scale=scale))
            out.write(f"{shape!r},{scale!r},{mean!r},{sd!r}\n")
