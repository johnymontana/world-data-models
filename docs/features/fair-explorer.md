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
  a straight line to zero, and stays there. Land use keeps its path.
- CH₄, N₂O and SO₂ factors are phased in from 2026 to 2050 and then held.

## Beside AR6

`packs/ar6-warming` holds CC BY 4.0 data behind Figures SPM.4b and SPM.8a. The
2081–2100 values equal Table SPM.1. The two earlier periods are 20-year means
of annual data and differ from the table's rounded values by less than 0.1 °C;
the pack's README says why the table itself is not copied.

Medians for 2081–2100, °C above 1850–1900:

| Scenario | This model (5–95%) | AR6 best (very likely) |
| --- | --- | --- |
| SSP1-1.9 | 1.54 (1.11–2.23) | 1.4 (1.0–1.8) |
| SSP1-2.6 | 1.83 (1.33–2.60) | 1.8 (1.3–2.4) |
| SSP2-4.5 | 2.53 (1.89–3.46) | 2.7 (2.1–3.5) |
| SSP3-7.0 | 3.14 (2.43–3.98) | 3.6 (2.8–4.6) |
| SSP5-8.5 | 3.91 (2.93–5.19) | 4.4 (3.3–5.7) |

The reasons on the page follow Smith et al. (2024), section 4,
<https://doi.org/10.5194/gmd-17-8569-2024>: scenarios re-harmonised to start
in 2022, emissions-driven runs with carbon-cycle uncertainty where AR6 used
prescribed concentrations, and AR6's several lines of evidence.

## How a run flows

An edit changes the controls at once. `coalesce.ts` then runs the newest
pathway and never more than one at a time: while a point is dragged, the run
under way finishes and is shown, and edits in between are skipped. Until the
numbers match the controls they are faded, and the status line says so.

The run goes through `session().select()`, so other pages see it. It is
recorded at once for a scenario, and 1.5 s after the last change for an edit.
Views other than Warming ask for their own outputs, only while they are open
and only when the current run is done.

Pinning marks a recorded run in the `workspace` store (`setPin` in the run
registry) and keeps the controls' state with it. Time series are not stored:
the model runs pinned inputs again, and the page says so if a recorded median
no longer matches. At most six are compared, at 3.7 MB each.

## Measured

Chromium 159 headless with software rendering, Linux x64, 4 virtual cores
**under heavy load from other builds (load average 20 to 25)**, SSP2-4.5, 841
members, Warming view, 20 edits of the CH₄ factor. From the input event to the
frame after the new numbers:

| | Time |
| --- | --- |
| Edit to new numbers on screen, median of 20 | 831 ms (575 to 1512) |
| Long tasks on the page's own thread, 12 edits | 58 to 128 ms each |

In a separate series of 12 edits, 580 to 1020 ms of each was the run in the
worker, which takes 309 ms on a less loaded machine (see
[app-foundation](../architecture/app-foundation.md#measured)). The page has
not been timed on an idle machine. `npm run e2e -- fair-explorer` prints the
number for yours.

## Left out

- Contrails: the calibration's species table has none.
- Editing gases other than CO₂, CH₄, N₂O and SO₂, and editing years before 2027.
- Concentrations and forcing of the unedited scenario beside an edited one.
  Pin both and compare their warming.
- In-memory scenario forks. Inputs in the run registry are enough to repeat a
  run exactly.
