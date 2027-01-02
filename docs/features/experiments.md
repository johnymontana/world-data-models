# Experiments

An experiment turns one open question into something to try: a few controls, a
model that runs in the tab, the assessed values beside it, and a list of what
the model leaves out. `/experiments` lists them and `/experiments/<id>` is one.
Each is a teaching comparison with simple models, not an assessment.

| Experiment | Runs | Compares with |
| --- | --- | --- |
| How sensitive is the climate? | the two-layer model under FaIR's median forcing, for 399 pairs of sensitivity and aerosol strength | the temperature datasets of `packs/observations` |
| How much carbon is left? | FaIR for five scenarios | the budgets of `packs/ar6-budgets` |
| How much warming do aerosols hide? | FaIR with sulphur cut on two schedules, and with CO2 stopped | the same scenario unchanged |
| Is warming accelerating? | a straight line and a continuous line with a break | annual IGCC and HadCRUT5 temperatures |
| What happens after net zero? | FaIR for SSP1-1.9 and SSP5-3.4-OS | peak warming, years above a level and the change after net zero |
| How plausible are high scenarios? | FaIR for all eight SSPs in the pack | recorded emissions from 2022 and 2081–2100 warming |

## Adding one

1. An entry of type `Experiment` in `knowledge/entries/experiments/`, with the id
   `experiment-<id>`. It names the question, the models, scenarios and datasets, the
   claims to show and what is left out ([types](../../knowledge/README.md#types)).
2. A directory `app/src/lib/experiments/<id>/` with an `Experiment.svelte`. It gets
   the claims as a property, so that an assessed value in the text comes from the
   graph. Put `<Kind>` beside every chart to say what in it is observed, assessed,
   emulated or illustrative, and `<PackSources>` at the end for data and licences.
   `fairFiles(scenarios)` names the files every FaIR run reads.
3. Checks in `app/e2e/experiments.mjs`. Evidence, labels, keyboard and charts are
   checked for every entry without more work.

No list has to be edited. A test fails if an entry has no directory or the other
way round. The page around the component shows the title, what is left out, and
the claims with their sources, dates and the Cypher that found them.

For FaIR runs, use the experiment's own `supersede` keys, with the same key for
runs that replace each other. Pass an `AbortSignal` and abort it when the visitor
leaves the page. Runs kept for reuse, such as the two runs in the aerosol
experiment's `getUnedited`, can omit both. Never change the session's scenario.

## Following a result to its inputs

Keep `PackSources` for attribution. Mount `ExperimentRun` for each model result
only when the calculation has finished and the settings match the result.
It shows “Where does this come from?” and links to [Runs](runs.md). Pass
`slider` to wait for 1.5 seconds of rest. A new selection or leaving the page
cancels the pending recording. The registry reuses a matching record.

- Carbon has five FaIR records. With other emissions held fixed, each one
  uses SSP2-4.5 and stores the two CO₂ replacement series from its pathway.
  The budget panel also identifies the files used for cumulative emissions.
- Aerosols has four FaIR results. Compare the original scenario with a stop
  in CO₂ emissions and with the two sulphur schedules. The unchanged runs
  can be reused across settings.
- Sensitivity saves the whole grid as one run. FaIR supplies median total
  and aerosol forcing separately. The two-layer model solves each forcing
  at nineteen sensitivities. Combining the responses for each of 21 aerosol
  factors gives the 399 pairs. The record names both modules and lists the
  scenario files and the four temperature series it read. Moving a slider
  only selects a pair from the grid.

The replay tests in `app/src/lib/lineage/recorded-runs.test.ts` compare each
stored summary with the result of running the models again, bit for bit.

## Sensitivity: the measure of fit

Written down before the first run, and not changed since to make a result look
better or worse.

**Model.** The two-layer model with the CMIP5 mean for everything but λ, driven
by FaIR's median forcing for SSP2-4.5: total forcing + (factor − 1) × aerosol
forcing. λ = 3.93 / ECS (W m⁻², IPCC AR6, for a doubling of CO₂).

**Record.** The IGCC multi-dataset mean. Both are taken relative to their own
mean over 1850–1900. A model year is the mean of its two ends.

**Error of a pair, E.** The root-mean-square difference between model and record
over ten-year means: the ten years that end in the record's last complete year,
the ten before those, and so on, as far as full decades reach back to 1850. Ten
years, because the model has no El Niño and no weather, and a single year's
scatter would hide the difference between pairs.

**Spread between datasets, S.** HadCRUT5, ERA5 and JMA, on the common baseline of
the observations page. In each of those decades that at least two of them cover:
the highest minus the lowest ten-year mean. S is the root mean square of these.

**Close.** A pair is close if E ≤ E(best) + S, with E(best) the smallest error
among all pairs the two sliders can make: sensitivity 1.5 to 6 °C in steps of
0.25, aerosol factor 0 to 2 in steps of 0.1. In words: the datasets differ from
each other by more than this pair differs in fit from the best one, so the record
cannot tell them apart.

It is a teaching comparison and not an assessment.

### What it gives

As of 2027-01-01, with the observations pack of that date: S is 0.09 °C over 13
decades and the smallest error is 0.06 °C, for 2.5 °C and a factor of 0.9. 112 of
the 399 pairs are close. They reach both ends of the sensitivity slider, so this
record, judged this way, rules out no value from 1.5 to 6 °C. By 2081-2100 the
close pairs warm by 1.5 to 3.9 °C under the same emissions.

The rule is generous. It weighs 1856-1865 like 2016-2025, so close pairs have
0.87 to 1.70 °C in the last ten years where the record has 1.26. S is also a lower
bound of the datasets' disagreement: ERA5 and JMA do not reach back to 1850 and are
set level with the multi-dataset mean over 1981-2010. The page says the first; the
observations page says the second.

## Carbon: slope and bend

The median warming at the start of a year against all CO2 emitted from 1850 to the
end of the year before. From the start of 2020 until cumulative CO2 is highest, at
the latest 2100, the **slope** joins the two ends and the **bend** is the largest
distance from that line, with its sign. With the box ticked, each pathway's CO2
from 2022 on runs with the other emissions of SSP2-4.5.

AR6's budgets are placed at the scenarios' CO2 up to 2020 plus the budget, so a
bar starts where the budget for an 83% chance is used up, not at the CO2 emitted
before it. The
update counts from 2026, so the emissions recorded for 2020 to 2025 in
`packs/emissions-history` are added first. The ranges are chances of staying below
the limit, not error bars.

## Aerosols: the differences

Sulphur is multiplied by a factor phased in from 2026 in a straight line, and
applies in full from the schedule's year. "CO2 still emitted" is the scenario less
the same scenario with no CO2 from 2027. Every difference is taken member by member
and then summarised. At a factor of 1 the model is still run with edited emissions,
and the difference is exactly zero in every year.

## Changes in the warming rate

Use complete years from 1970 in the verified observations pack. HadCRUT5
contributes to the IGCC mean. Each keeps its own baseline. Fit a straight line
by ordinary least squares, then allow one change of slope, keeping both
segments joined at the chosen year. Leave at least ten years on each side.
The last coefficient in the [fit](../../validation/trends/README.md) measures
the change in °C per decade.

The interval around this difference uses lag-one Newey–West standard errors.
It is an approximate 95% interval for a year chosen in advance. The calculation
ignores longer dependence, observational uncertainty and the effect of trying
many breaks. The raw records include El Niño, volcanic and solar effects. The
linked study removes them. This comparison cannot attribute a change to a cause.

## Warming after net zero

Compare `ssp119` and `ssp534-over` over 2022–2100. Average the two ends of each
year relative to the member's own 1850–1900 mean. For each member find the
maximum, count all years strictly above 1.5 or 2 °C and subtract warming in the
first sustained net-zero year from warming in 2100. Report the 5th, 50th and
95th percentiles of each result. A year qualifies as sustained net zero if the
sum of fossil and industrial CO₂ and net land-use CO₂ is zero or negative then
and through 2100.

Single-year counts differ from long-term warming thresholds. Other emissions
keep changing and both paths go on to net removals. The difference includes
those effects. Neither sea-level commitment nor ice loss is modelled.

## High-emission scenarios

Compare annual totals of the same two CO₂ components in all eight SSPs with
the estimates in `packs/emissions-history/global.csv`. Start in 2022 because
the scenarios share a re-harmonised history through 2021. Exclude projections
from the record. For each path average FaIR warming over 2081–2100 within
each member, then take the 5th, 50th and 95th percentiles.

SSP5-8.5 serves as a stress test. Judging plausibility involves future policy
and technology costs. Neither a few matching years nor the spread of warming
within a scenario gives its probability. The CMIP7 design claim explains the
designers' judgement.
