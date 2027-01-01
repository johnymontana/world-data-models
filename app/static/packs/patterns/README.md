# The `patterns` pack

Written by `pipeline/build_pattern_pack.py` with the pack; do not edit it by hand.
`manifest.json` has the sources, licences and checksums, and
`docs/features/warming-map.md` in the repository explains the calculation.

## Crossing years under SSP5-8.5

The central year n of the first 20-year window [n-9, n+10] at least this far above
1850-1900, computed here / in the table of the IPCC AR6 WGI Atlas
(`warming-levels/CMIP6_Atlas_WarmingLevels.csv` of IPCC-WG1/Atlas, CC BY 4.0).

| Model | Member | 1.5 °C | 2 °C | 3 °C | 4 °C |
| --- | --- | --- | --- | --- | --- |
| CanESM5 | r1i1p1f1 | 2012 / 2011 | 2022 / 2022 | 2040 / 2040 | 2054 / 2054 |
| EC-Earth3-Veg-LR | r1i1p1f1 | 2028 / – | 2041 / – | 2061 / – | 2075 / – |
| GFDL-ESM4 | r1i1p1f1 | 2039 / 2039 | 2052 / 2052 | 2075 / 2075 | not by 2100 / not by 2100 |
| GISS-E2-1-G | r1i1p3f1 | 2031 / – | 2042 / – | 2066 / – | 2088 / – |
| INM-CM5-0 | r1i1p1f1 | 2030 / 2030 | 2045 / 2045 | 2074 / 2074 | not by 2100 / not by 2100 |
| MIROC6 | r1i1p1f1 | 2040 / 2040 | 2053 / 2053 | 2076 / 2076 | not by 2100 / not by 2100 |
| MPI-ESM1-2-LR | r1i1p1f1 | 2034 / 2034 | 2048 / 2048 | 2071 / 2071 | not by 2100 / not by 2100 |
| MRI-ESM2-0 | r1i1p1f1 | 2026 / 2026 | 2038 / 2038 | 2064 / 2064 | 2083 / 2083 |
| NorESM2-LM | r1i1p1f1 | 2042 / 2042 | 2056 / 2056 | 2077 / 2077 | not by 2100 / not by 2100 |
| UKESM1-0-LL | r1i1p1f2 | 2023 / 2023 | 2031 / 2031 | 2046 / 2046 | 2060 / 2060 |

The tolerance is 1 year, fixed before the comparison was run: a window of 20 years has no
middle year, its centre lies between n and n+1. Of 32 entries compared, 31 are equal. The rest:

- CanESM5 at 1.5 °C: 2012 here, 2011 there

Not compared:

- EC-Earth3-Veg-LR: the table reads 9999: no data for SSP5-8.5
- GISS-E2-1-G: no row for this member in the table

## Pattern scaling against the models at 2 °C

Root mean squares over the reference regions, as the manifest's `scaling_check` defines them.

| Field | Regions | Error, mean of models | Change, mean of models | Error, one model | Change, one model |
| --- | --- | --- | --- | --- | --- |
| tas, annual mean | 58 | 0.17 °C | 2.53 °C | 0.35 °C | 2.56 °C |
| tas, December-February | 58 | 0.23 °C | 2.91 °C | 0.56 °C | 2.96 °C |
| tas, March-May | 58 | 0.19 °C | 2.33 °C | 0.40 °C | 2.37 °C |
| tas, June-August | 58 | 0.19 °C | 2.27 °C | 0.38 °C | 2.30 °C |
| tas, September-November | 58 | 0.34 °C | 2.80 °C | 0.49 °C | 2.84 °C |
| pr, annual mean | 56 | 2.6% | 8.2% | 5.4% | 9.5% |
| pr, December-February | 53 | 4.5% | 10.6% | 9.0% | 13.1% |
| pr, March-May | 55 | 2.9% | 9.0% | 7.5% | 11.3% |
| pr, June-August | 53 | 3.9% | 9.3% | 7.6% | 11.6% |
| pr, September-November | 55 | 4.4% | 12.5% | 8.7% | 15.0% |

Each model's window at 2 °C, and its own global warming in it:

- CanESM5: 2013-2032, 2.01 °C
- EC-Earth3-Veg-LR: 2032-2051, 2.01 °C
- GFDL-ESM4: 2043-2062, 2.00 °C
- GISS-E2-1-G: 2033-2052, 2.03 °C
- INM-CM5-0: 2036-2055, 2.00 °C
- MIROC6: 2044-2063, 2.05 °C
- MPI-ESM1-2-LR: 2039-2058, 2.01 °C
- MRI-ESM2-0: 2029-2048, 2.03 °C
- NorESM2-LM: 2047-2066, 2.01 °C
- UKESM1-0-LL: 2022-2041, 2.02 °C
