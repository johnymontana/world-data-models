# Validation of annual warming trends

The [calculator](../../app/src/lib/experiments/is-warming-accelerating/trend.ts)
fits the published annual anomalies for each dataset separately. The reference
uses [statsmodels 0.14.6 OLS](https://www.statsmodels.org/stable/generated/statsmodels.regression.linear_model.OLS.html)
(BSD-3-Clause). Its code runs offline only.

## Fits and errors

For each complete year from 1970 through 2025, let `t = (year − 1970)/10`.
Fit `a + b t`, then fit `c + d t + e max(0, year − break)/10` for each of
1980, 2000 and 2015. Both segments share the fitted value at the break.
The slopes are `d` and `d + e` in °C per decade. The test checks the
uncertainty of the second slope against the statsmodels contrast
`[0, 1, 1]`, which includes covariance. The change is `e`.

Use [Newey–West (1987)](https://doi.org/10.2307/1913610) heteroskedasticity
and autocorrelation consistent standard errors with one annual lag,
Bartlett weights and the statsmodels small-sample multiplier `n/(n − k)`
on the covariance, with two or three fitted coefficients. The 95% normal
intervals apply to a break chosen in advance. Searching for a break can
give misleading intervals. Longer dependence, measurement uncertainty,
El Niño, volcanic and solar effects are outside this calculation.

The [tests](../../app/src/lib/experiments/is-warming-accelerating/trend.test.ts)
use the absolute tolerances fixed in issue #26 before implementation.
Each printed comparison allows half a unit in the last decimal place.

| Comparison | Absolute tolerance |
| --- | --- |
| All intercepts, slopes, changes, standard errors, confidence limits and annual fitted values in `expected.json`, printed to eight places | 5e-9 °C or °C per decade |
| Change and its standard error with a break in 2000, from the four-place `summary2` output recorded in #26 | 5e-5 °C per decade |
| Slopes and zero change for the exact line `1 + (year − 1970)/32` at every interior year | 1e-12 °C per decade for double-precision roundoff |

## Rebuild

Run at the repository root with Python 3.13 (originally 3.13.18) and the
app dependencies installed. The reference uses the committed
[observations pack](../../packs/observations/manifest.json) and checks the
manifest hashes. The output records both the complete file hashes and the
hashes of the exact inputs, UTF-8 `year,value` pairs with an LF after each
pair. Tests check the latter so a new year does not change this comparison.
If a publisher revises past observations, review the changed inputs before
updating the reference. Keep the tolerances fixed.

```sh
python3.13 -m venv .venv-trends
.venv-trends/bin/pip install -r validation/trends/requirements.txt
.venv-trends/bin/python validation/trends/reference.py
node validation/check.mjs
cd app && ./node_modules/.bin/vitest run src/lib/experiments/is-warming-accelerating/trend.test.ts
```

## Source acknowledgements

The fitted values and estimates derive from the following datasets,
retrieved 2027-01-01. HadCRUT5 contributes to the IGCC mean, so the two
records overlap.

- IGCC-2025a multi-dataset mean, relative to 1850–1900,
  [CC-BY-4.0](https://creativecommons.org/licenses/by/4.0/).
  Forster, P. M. et al. (2026). Indicators of Global Climate Change 2025.
  Earth System Science Data, 18, 3889. Data by Smith, C. et al.,
  [Zenodo](https://doi.org/10.5281/zenodo.7883757).
- HadCRUT5 analysis, relative to 1961–1990, OGL-UK-3.0.
  HadCRUT.5.2.0.0 data were obtained from
  [the Met Office](https://www.metoffice.gov.uk/hadobs/hadcrut5/) on
  2027-01-01 and are © British Crown Copyright, Met Office 2026, provided
  under an [Open Government Licence](https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/).
  Morice, C. P. et al. (2021). An updated assessment of near-surface
  temperature change from 1850, the HadCRUT5 dataset.
  [J. Geophys. Res. Atmospheres](https://doi.org/10.1029/2019JD032361).
