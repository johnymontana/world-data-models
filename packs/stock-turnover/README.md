# Lifetimes of cars and coal power plants

The starting numbers of the [stock-turnover page](../../docs/features/stock-turnover.md),
built by `pipeline/build_turnover_pack.py`. Everything here is CC BY 4.0;
`manifest.json` has the sources, citations and checksums.

| File | Holds |
| --- | --- |
| `cases.json` | for each case: mean lifetime, its spread, number in use and emissions, each with its source and how it was worked out. `starting_choices` are positions of the page's controls, not data |
| `car-lifetimes.csv` | Weibull fits for 31 European countries, Held et al. (2021), Table 1 |
| `coal-retirements.csv` | 910 coal units retired in the United States in 2002–2025, from Form EIA-860M as published by PUDL |

| Case | Mean lifetime | Spread | In use | Emissions |
| --- | --- | --- | --- | --- |
| Cars | 21.8 years, mean of 31 European countries (Held et al. 2021) | 5.3 years, calculated from the same table | 1150 million, world, 2020 (Yan et al. 2024) | 2.26 t CO₂ a year per car, from 2.6 Gt (Yan et al. 2024) |
| Coal power | 46 years, world (Cui et al. 2019) | 10.4 years, calculated, United States only | 2050 GW, world (Cui et al. 2019) | 4.99 Mt a year per GW, from 10.2 Gt CO₂-equivalent in 2017 (Cui et al. 2019) |

The car spread averages the standard deviations of the 31 national Weibull
fits in Table 1. The shape parameter could range from 2 to 6. Two fits reached
the lower limit and 17 reached the upper one. The limits therefore affect
19 of the 31 estimates behind the average.

The places and years do not match within a case, because no single open source
has all four numbers. Lifetimes of units that have retired leave out those still
running, so they can be too short. The WRI Global Power Plant Database was not
used: this page needs ages at retirement, not the ages of plants still open.
