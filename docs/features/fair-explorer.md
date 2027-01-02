# FaIR explorer

The page `/fair`: pick an emissions scenario or edit one, run the whole FaIR
ensemble in the tab, and see warming, concentrations, forcing, sensitivity and
comparisons. Status: built, 2027-01-01. Code is in
`app/src/lib/fair-explorer/`, the page in `app/src/routes/fair/`, the browser
check in `app/e2e/fair-explorer.mjs`.

## What it computes

The model is `crates/wdm-fair` with the 841 members of fair-calibrate v1.4.1,
reached through `fairService()`. The page adds:

| Quantity | Definition |
| --- | --- |
| Warming in a period | Each member's mean over the calendar years, minus its 1850–1900 mean; then percentiles over members |
| Year a level is crossed | AR6's definition (WG1 SPM, footnote 26): the first 20-year period whose mean exceeds the level. The year shown is the middle of the period, 2031 for 2021–2040. "Earliest" and "latest" are where the 95th and 5th percentile of the 20-year means cross |
| Members that cross | Share of members with any 20-year mean above the level within the horizon |
| Effect of edits, differences between runs | Subtracted member by member, year by year; then percentiles |
| Forcing by cause | Median of each part, and its 5–95% range in one year. Species within a part are added member by member |
| Present-day aerosol forcing | Mean of 2012–2021, the last ten years of observed emissions, relative to 1750 |

Medians of the parts of forcing do not add up to the median of the total. The
page shows both sums. Within each member the twelve parts do add up to the
model's total: the tolerance is 1e-9 W m⁻², asserted in `forcing.test.ts` and
in the browser check. The largest difference measured is 8e-15 W m⁻².

## Rules for an edited pathway

They are in `pathway.ts` and stated on the page.

- Years to 2026 never change. Choosing a scenario clears the edits.
- A decade value moves the pathway by the amount it differs from the scenario,
  interpolated linearly between decades and from zero in 2026.
- After 2100 a change shrinks in proportion to the scenario's own emissions of
  that kind, which the scenarios' extensions take to zero by 2250.
- Peak and net zero: total CO₂ follows the scenario to the peak year, falls in
  a straight line to zero, and stays there. Land use keeps its path. Refused
  with a message if total CO₂ is already at or below zero in the peak year.
- CH₄, N₂O and SO₂ factors are phased in from 2026 to 2050 and then held. A
  changed gas is drawn against the scenario.
- Limits: a decade value is −25 to 150 Gt CO₂ per year for fossil and −10 to 15
  for land use, and a pathway may take at most 1000 Gt out of the air on
  balance after 2026. The pack's scenarios span −19.5 to 131, −4.4 to 7.7, and
  661 Gt (SSP1-1.9). Within the limits every member keeps more CO₂ than it had
  in 1850, which `pathway.test.ts` checks for strong removals. Far outside them
  the model gives negative concentrations.

## Beside AR6

The explorer links to the [AR6 Scenarios Database](https://doi.org/10.5281/zenodo.7197970)
for the mitigation pathways assessed by Working Group III. Its
[redistribution terms](data-licences.md#ar6-scenario-pathways) are why
those pathways are outside this pack.

`packs/ar6-warming` holds CC BY 4.0 data behind Figures SPM.4b and SPM.8a. The
2081–2100 values equal Table SPM.1. The two earlier periods are **not** AR6's
assessed values: they are 20-year means of annual data, and the page marks them
so in the table and the charts. They differ from Table SPM.1 by less than
0.1 °C, and the range is narrower at both ends in all ten cases. The pack's
README says why the table itself is not shipped.

Medians for 2081–2100, °C above 1850–1900:

| Scenario | This model (5–95%) | AR6 best (very likely) |
| --- | --- | --- |
| SSP1-1.9 | 1.54 (1.11–2.23) | 1.4 (1.0–1.8) |
| SSP1-2.6 | 1.83 (1.33–2.60) | 1.8 (1.3–2.4) |
| SSP2-4.5 | 2.53 (1.89–3.46) | 2.7 (2.1–3.5) |
| SSP3-7.0 | 3.14 (2.43–3.98) | 3.6 (2.8–4.6) |
| SSP5-8.5 | 3.91 (2.93–5.19) | 4.4 (3.3–5.7) |

The page gives the reasons of Smith et al. (2024), section 4,
<https://doi.org/10.5194/gmd-17-8569-2024>. SSP1-1.9 and SSP1-2.6 are above
AR6, most at the 95th percentile, because the future starts in 2023 and not
2015 (the most important), AR6 used concentration-driven runs, and the spread
in aerosol forcing is larger in this calibration. SSP3-7.0 and SSP5-8.5 are
below it because of the same newer start and FaIR's lower CO₂ concentrations.
That AR6 combines several lines of evidence is our remark, not the paper's, and
the page keeps it apart.

## How a run flows

An edit changes the controls at once. `coalesce.ts` then runs the newest
pathway and never more than one at a time: while a point is dragged, the run
under way finishes and is shown, and edits in between are skipped. Until the
numbers match the controls they are faded, and the status line says so.

The run goes through `session().select()`, so other pages see it. It is
recorded at once for a scenario, and 1.5 s after the last change for an edit, unless
the registry has the same run already.
Views other than Warming ask for their own outputs, only while they are open
and only when the current run is done.

Pinning marks a recorded run in the `workspace` store (`setPin` in the run
registry) and keeps the controls' state with it. Time series are not stored:
the model runs pinned inputs again, and the page says so if a recorded median
no longer matches. At most six are compared, at 3.7 MB each. A pinned run that
cannot be made again says why in its row and can be tried again; the others go
on.

If a scenario's emissions cannot be read, the editor shows none and offers a
retry. It never shows another scenario's.

## Measured

SSP2-4.5, 841 members, Warming view, 20 edits of the CH₄ factor in the browser
check. From the input event to the frame after the new numbers:

| Machine | Median | Range |
| --- | --- | --- |
| GitHub Actions `ubuntu-latest`, Chromium 153 headless | 254 ms | 246 to 268 ms |
| Linux x64, 4 virtual cores under heavy load from other builds (load average about 20), Chromium 159 headless | 733 to 1040 ms in five runs | 442 to 1512 ms |
| The same machine at a load average of about 45 | 2398 ms | 2019 to 2733 ms |

On the loaded machine most of the time was the run in the worker (580 to
1020 ms in a separate series of 12 edits), and the longest tasks on the page's
own thread were 58 to 128 ms. `npm run e2e -- fair-explorer` prints the number
for yours.

The laptop row in [the performance table](../performance.md) is awaiting
the owner's measurement. `npm run perf` uses the same 20 CH₄ edits.

## Left out

- Contrails: the calibration's species table has none.
- Editing gases other than CO₂, CH₄, N₂O and SO₂, and editing years before 2027.
- Concentrations and forcing of the unedited scenario beside an edited one.
  Pin both and compare their warming.
- In-memory scenario forks. Inputs in the run registry are enough to repeat a
  run exactly.
