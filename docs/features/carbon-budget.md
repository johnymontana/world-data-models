# Carbon budget and Kaya calculators

Two pages, `/carbon-budget` and `/kaya`. Shared logic is in `app/src/lib/budget/`,
data in [`packs/ar6-budgets`](../../packs/ar6-budgets/README.md) and
[`packs/emissions-history`](../../packs/emissions-history/README.md).

| File in `app/src/lib/budget/` | Holds |
| --- | --- |
| `packs.ts` | reading the packs, and their types |
| `budget.ts` | budget arithmetic, pathways, the TCRE estimate, edits for FaIR, member peaks |
| `kaya.ts` | factors, LMDI-I, growth rates, projection |
| `choice.svelte.ts`, `BudgetChoice.svelte` | the limit and likelihood, shared by both pages |

## Choices

**Budget left** = the assessed budget − world CO₂ (fossil and land use) since its
start year, carried to the start of 2027, the first year without emissions in the
pack. It does not follow the clock: a new year needs a new pack. 2026 is the Global
Carbon Budget's projection. AR6 at 50 % leaves 205, 555 and 1055 GtCO₂; the Global
Carbon Budget's own figures are 210, 560 and 1060, because it takes off uptake by
cement and rounds. The AR6 method with newer data (Forster et al. 2026) leaves 87,
457 and 1007.

**Pathways** stay at the 2026 level until the cuts start. Linear falls by equal
steps. Exponential falls by equal percentages to 5 % at the net-zero year, then to
zero; the 5 % is our choice, as an exponential never ends. No net removal.

**TCRE estimate** = assessed human-induced warming in 2025 + TCRE × CO₂ still to
come, counted from the middle of 2025. Its range is that of TCRE alone.

**FaIR cross-check.** CO₂ is the record for 2022–2026 and the sketch after that;
everything else comes from the chosen SSP (SSP1-2.6 by default, since budgets
assume strong cuts in other gases). Years before 2022 are left as calibrated. The
peak is each member's highest value at the start of a year in 2027–2100, and the
percentiles are taken over those. For a linear path to net zero in 2050 (498 GtCO₂)
TCRE gives 1.63 °C (1.53–1.73) and FaIR 1.77 °C (1.51–2.13).

**Kaya.** Additive LMDI-I (Ang 2005). Period bars are decomposed separately, so one
factor's bars need not add up to its row in the table; the totals do. Default growth
rates are averages over about the last ten years with complete data. The projection
starts at the last year of CO₂ data (2025) and covers fossil and industrial CO₂ only.

## Left out

Budgets for other limits, sharing the budget among countries, net-negative CO₂,
sector or fuel detail, and regions other than the EU-27: the sources give no GDP
for them. Runs are not written to the run registry.

## Checks

`npm test` covers the arithmetic, a decomposition worked by hand, and the exact sum
for every country. `npm run e2e -- carbon-budget` compares both pages with the packs
and the cross-check with a direct run of the module under Node.
