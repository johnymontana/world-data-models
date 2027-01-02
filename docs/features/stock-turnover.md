# Stock turnover

The page `/stock-turnover` follows a stock of long-lived equipment, cars or coal
power plants, from 2026 to 2100. It shows how long the old stock keeps emitting
after sales become clean. The model is TypeScript, like the two calculators beside it.

| File in `app/src/lib/turnover/` | Holds |
| --- | --- |
| `survival.ts` | the Weibull survival curve, from a mean and a standard deviation |
| `turnover.ts` | the cohort model, committed emissions, groups for the chart |
| `packs.ts` | reading [`packs/stock-turnover`](../../packs/stock-turnover/README.md) |
| `fair.ts` | the edit for FaIR, the difference, the record for the run registry |

## Equations

- Sales: N(t) = D(t) − Σ N(t−a)·φ(a) over ages a ≥ 1, never below zero.
- Fossil stock: F(t) = Σ N(t−a)·(1 − s(t−a))·φ(a) over a ≥ 0, with φ(0) = 1.
- Emissions: E(t) = F(t) × intensity.

D is the number wanted, s the clean share of sales, and φ(a) = exp(−(a/λ)^k) the
share in use at age a. Held et al. (2021, [doi:10.1186/s12544-020-00464-0](https://doi.org/10.1186/s12544-020-00464-0))
fit this curve to cars in 31 countries. Using it for power plants is our assumption.
k and λ are solved from the mean and the standard deviation. A spread equal to the
mean is exponential survival; a spread of zero is a fixed lifetime.

## Choices

**Start.** 2026 is a steady state: constant sales, all fossil, for a whole lifetime.
Real fleets are younger or older, and a younger one is committed to more.

**Whole years.** A unit counts as in use for the whole year it is sold in, so with a
smooth curve it is in use for about half a year more than the mean lifetime.

**Early retirement** is an addition to the equations: from 2027 on, φ is zero for
fossil units of the chosen age or older. Clean units are left alone. Replacements
are as clean as that year's sales, so while sales are fossil, retiring early changes
no emissions, as long as neither stock, with or without the change, is in surplus.
If demand falls fast it can go either way. Retiring surplus units avoids emissions.
A younger stock wears out more slowly, so it can be in surplus later, which adds them.
With fossil sales up to 2100, retiring coal plants at 30 while demand falls 3 % a year
adds 34.7 GtCO₂; retiring them at 1 while it falls 10 % a year avoids 152.6. The page then
says that the change adds, or avoids, that much.

**Surplus.** If demand falls faster than units retire, nothing is sold and the stock
is above demand. The page names those years.

**Committed emissions** are what the units in use at the end of 2026 emit from 2027
until the last has gone, at normal lifetimes: 29.3 GtCO₂ for the default cars and
244.6 for coal power.

**FaIR.** The button runs a scenario twice: as it is, and with the change in yearly
emissions for 2027–2100 added to its `CO2 FFI`. Growth is the same with and without
the change. The runs are subtracted member by member. After 2100 the scenario's own
emissions return, outside what is shown. With the defaults and SSP2-4.5, warming in
2081–2100 changes by −0.044 °C for cars (5–95 %: −0.060 to −0.031) and by −0.129 °C
for coal power (−0.173 to −0.092). If the change takes more than all the fossil CO₂ a
scenario has left, the page says so. When every member gives exactly the same
warming with and without the change, the page distinguishes a comparison with
no change selected from one where the selected change leaves emissions the same.
The explanation stays with the comparison when a control moves.

**Registry.** Each finished comparison is recorded, unless the same one is already, with the settings under
`inputs.turnover`, the pack, and the difference in `summary`. Moving a control records nothing.
If another tab owns the workspace, the shared recorder follows the waiting
comparison and updates the message when the workspace stores it.

**Defaults** come from the pack; the page lists each with its source and licence, and
marks those the visitor has changed. The year of clean sales, its path, growth and the
age of early retirement are choices, and labelled so.

## Left out

Costs; charging and fuel supply; emissions from making things; changes in use with
age; efficiency gains of new fossil units; clean units already in use; countries;
and other gases and aerosols from the same fuel.

## Checks

`npm test` covers the exact solutions, SciPy's curve
([validation](../../validation/turnover/README.md)), 1,000 random settings, the pack's
arithmetic and an exactly zero FaIR difference without a change.
`npm run e2e -- stock-turnover` compares the chart tables with a separate calculation
and the FaIR difference with a direct run of the module under Node. It also
checks both explanations for zero warming difference and follows a waiting
comparison across two tabs into the workspace.
