# Validation of the stock-turnover model

The model is TypeScript, in `app/src/lib/turnover/`. `make_golden.py` writes two
tables from SciPy; `requirements.txt` has the versions they were made with.

| File | Holds | Tolerance | Largest difference |
| --- | --- | --- | --- |
| `weibull.csv` | `weibull_min.sf` for 30 curves at up to 12 ages | 1e-10, relative | 4.4e-16 |
| `moments.csv` | mean and standard deviation of those curves; the test finds the curve back from them | 1e-10, relative | 4.7e-14 |

`validation.json` records these and the two exact solutions below; `node validation/check.mjs`
checks it ([format](../README.md)).

Rows where the share is below 1e-300 are left out. Measured with Node on x86-64 Linux.

```sh
uv venv .venv && uv pip install --python .venv/bin/python -r validation/turnover/requirements.txt
.venv/bin/python validation/turnover/make_golden.py
cd app && npx vitest run src/lib/turnover
```

The same tests check the stock against two exact solutions: geometric decline for
exponential survival, and a straight line to zero for a fixed lifetime.
