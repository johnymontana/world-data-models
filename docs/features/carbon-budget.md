# Carbon budget and Kaya calculators

Two pages, `/carbon-budget` and `/kaya`. Shared logic is in `app/src/lib/budget/`,
the gas section of `/kaya` in `app/src/lib/gases/`. Data is in [`packs/ar6-budgets`](../../packs/ar6-budgets/README.md),
[`packs/emissions-history`](../../packs/emissions-history/README.md) and
[`packs/emissions-by-gas`](../../packs/emissions-by-gas/README.md).

| File in `app/src/lib/budget/` | Holds |
| --- | --- |
| `packs.ts` | reading the packs, and their types |
| `budget.ts` | budget arithmetic, pathways, the TCRE estimate, edits for FaIR, member peaks |
| `kaya.ts` | factors, LMDI-I, growth rates, projection, years with more CO₂ per energy than a given fuel |
| `describe.ts` | the FaIR cross-check for the run registry, with its peaks |
| `latest.ts` | running the model for the newest sketch only |
| `choice.svelte.ts`, `BudgetChoice.svelte` | the limit and likelihood, shared by both pages |

## Choices

**Budget left** = the assessed budget − world CO₂ (fossil and land use) since its
start year, carried to the start of 2027, the first year without emissions in the
pack. It does not follow the clock: a new year needs a new pack. 2026 is the Global
Carbon Budget's projection. AR6 at 50 % leaves 205, 555 and 1055 GtCO₂; the Global
Carbon Budget's own figures are 210, 560 and 1060, because it takes off uptake by
cement and rounds. The AR6 method with newer data (Forster et al. 2026) leaves 87,
457 and 1007. At 83 % the update is above AR6 for 1.7 and 2.0 °C. Its likelihood
covers the TCRE alone, AR6's also Earth system feedbacks, so the same percentage
does not mean the same in both; the page says so.

**Pathways** stay at the 2026 level until the cuts start. Linear falls by equal
steps. Exponential falls by equal percentages to 5 % at the net-zero year, then to
zero; the 5 % is our choice, as an exponential never ends. No net removal.

**TCRE estimate** = human-induced warming in 2025 + TCRE × CO₂ still to
come, counted from the middle of 2025. Its range is that of TCRE alone.

**Warming so far** is the mean of three attribution methods in each calendar year,
1.38 °C in 2025. The charts need a yearly series. The estimate needs only the value for
2025, and takes it from the same series so that it continues the record as drawn. The paper's
headline for 2025 is 1.37 °C (likely range 1.1 to 1.7) by the SR1.5 definition, the
present value of the trend. The page shows it beside the series and says why they
differ; `/observations` quotes the same value under the same definition.

**FaIR cross-check.** CO₂ is the record for 2022–2026 and the sketch after that;
everything else comes from the chosen SSP (SSP1-2.6 by default, since budgets
assume strong cuts in other gases). Years before 2022 are left as calibrated. The
peak is each member's highest value at the start of a year in 2027–2100, and the
percentiles are taken over those. For a linear path to net zero in 2050 (498 GtCO₂)
TCRE gives 1.63 °C (1.53–1.73) and FaIR 1.77 °C (1.51–2.13).

**Kaya.** Additive LMDI-I (Ang 2005). Period bars are decomposed separately, so one
factor's bars need not add up to its row in the table; the totals do. Default growth
rates are averages over about the last ten years with complete data. Typed
rates must be within ±20 % a year; otherwise a message is shown and nothing is
projected. The projection starts at the last year of CO₂ data (2025) and covers
fossil and industrial CO₂ only.

**CO₂ per energy** divides two sources: CO₂ from the Global Carbon Budget, with
flaring and cement, and energy from the EIA. In 250 of the 6727 complete rows, in 34
countries, the result is above 107.7 g/MJ, EIA's own figure for coke, the highest of
any fuel in its table of coefficients. The page flags these years: an average over all
of a country's energy is unlikely to be higher, so the two sources probably do not cover
the same things. A unit test counts the rows. Causes differ. In Equatorial
Guinea in 1995, 93 % of the CO₂ is flared gas. For Estonia in 2022 the EIA has
100 PJ and the Our World in Data table 228 PJ. Kuwait's 2171 g/MJ is for 1991 alone,
with 465 of its 493 Mt listed under oil. The split between the last two factors
depends on the energy data: for Norway 1990–2022 the effect of CO₂ per energy is
−4.4 Mt with the EIA's energy and +2.8 Mt with the other table's. These figures were
computed from the files the pack is built from.

## Where the numbers come from

Each panel "Where does this come from?" names its sources. Budgets, emissions, the sketch
and the Kaya factors are arithmetic on two packs, so theirs shows files, sources, licences
and checksums. The FaIR cross-check is a model run: it is recorded 1.5 s after the last
change, with its percentiles of peak warming, and is listed on `/runs`. Its record holds
the sketch's settings and names `emissions-history` beside the scenarios, because the edits
begin with that pack's emissions for 2022–2026. The section on emissions by gas has a panel of
its own, for its own pack.

## Emissions by gas

A section of `/kaya` shows how much of the chosen country's emissions are not CO₂,
from PRIMAP-hist 2.8 (CC BY-NC-SA 4.0: **non-commercial, share-alike**, labelled in the
section and in every row of its CSV). Its pack is fetched when the section is first
opened. The [pack's README](../../packs/emissions-by-gas/README.md) has the choices made in
building it.

- **Share that is not CO₂** = 1 − CO₂ ÷ the sum of the gases, in CO₂ equivalents by
  GWP100 of the IPCC's AR6. In 2025: New Zealand 59 %, Ethiopia 88 %, United States
  21 %, the world 26 %.
- **Places** are among the 206 countries and territories of the dataset in its latest
  year, not among the 164 of the Kaya list. Equal values share a place.
- **2025 is partly estimated.** PRIMAP-hist continues every gas but CO₂ from energy and cement along
  the line of its last five years; the page says so.
- **Two figures for CO₂.** For 2025 PRIMAP-hist is 1.8 % below the Global Carbon Budget for
  the world, which includes flights and ships between countries there, and 2.3 % below it for
  India. For small countries the gap can be larger than the figure itself: Côte d'Ivoire has 47.7
  against 18.7 Mt. The page shows the difference and does not rescale either.
- **Uncertainty** in the table is the indicative range that the dataset's own paper gives for world
  totals (Gütschow et al. 2016, Table 10, row 0EL): ±45–55 % for methane, ±35–65 % for nitrous oxide, ±8.4–14 % for
  CO₂. The text adds the narrower range for methane of a later review of other inventories, and its
  estimates for single countries (Minx et al. 2021).
- Palestine is in the Kaya list and not in PRIMAP-hist; the section says so.

## Left out

Budgets for other limits, sharing the budget among countries, net-negative CO₂,
sector or fuel detail, a Kaya decomposition of other gases, and regions other than the EU-27: the sources give no GDP
for them.

## Checks

`npm test` covers the arithmetic, a decomposition worked by hand, and the exact sum
for every country. `npm run e2e -- carbon-budget` compares both pages with the packs
and the cross-check with a direct run of the module under Node. `npm run e2e -- gases`
compares the gas section with its pack.
