# Open items

What the fixes of the first audit, and the first pull requests of Phase 1, left
open: everything that the descriptions of #2 to #15 give as not done, not run, not
verified or as a limit, and a few findings of later reviews that were written down
nowhere else. Nothing is fixed here.

**This is not the whole list of known faults.** What the reviews of merged pull
requests left open is in issues of their own, and is repeated here only where a
description names it too: [#166](https://github.com/johnymontana/world-data-models/issues/166) (energy balance and
two-layer), [#167](https://github.com/johnymontana/world-data-models/issues/167) (observations), [#177](https://github.com/johnymontana/world-data-models/issues/177) (warming map), [#178](https://github.com/johnymontana/world-data-models/issues/178) (checks on
automated branches), [#179](https://github.com/johnymontana/world-data-models/issues/179) (paper intake), [#180](https://github.com/johnymontana/world-data-models/issues/180) and [#181](https://github.com/johnymontana/world-data-models/issues/181) (calculators),
[#182](https://github.com/johnymontana/world-data-models/issues/182) (local library), [#183](https://github.com/johnymontana/world-data-models/issues/183) (experiments), [#192](https://github.com/johnymontana/world-data-models/issues/192) (knowledge page),
[#193](https://github.com/johnymontana/world-data-models/issues/193) (app foundation and its checks), [#194](https://github.com/johnymontana/world-data-models/issues/194) (validation records), [#195](https://github.com/johnymontana/world-data-models/issues/195) (audit
record and this list), [#196](https://github.com/johnymontana/world-data-models/issues/196) (emissions by gas), [#197](https://github.com/johnymontana/world-data-models/issues/197) (degree days), [#198](https://github.com/johnymontana/world-data-models/issues/198) (RCMIP
comparison of the FaIR crate), [#199](https://github.com/johnymontana/world-data-models/issues/199) (Charleston coastal data), [#200](https://github.com/johnymontana/world-data-models/issues/200) (connected
inundation), [#201](https://github.com/johnymontana/world-data-models/issues/201) (recorded runs and the lineage panel) and [#203](https://github.com/johnymontana/world-data-models/issues/203) (precipitation and seasons
on the map). [#249](https://github.com/johnymontana/world-data-models/issues/249) tracks a map run whose identifier changed on reload. [#234](https://github.com/johnymontana/world-data-models/issues/234) tracks the
coastal builder’s check of the street importer. Read those of your area as well.

State of 2027-01-01, compared with main at 85c5b21. A row is **open**, with the
issue that tracks it, or **accepted**, with the reason. Accepted means that no work
is planned, and the row says so where that is only because nobody has opened an
issue; anyone may question a reason by opening one. An audit takes up the
open items of its areas. How to change the list is in the
[README](README.md#open-items).

"Later review" is a review whose finding was not written down on GitHub before #151.

## Store runtime

| Item | Stated in | State |
| --- | --- | --- |
| A durable store left half-filled by the runtime as it was before #9 is accepted as complete | [#9](https://github.com/johnymontana/world-data-models/pull/9) | Accepted: no store the app defines is both durable and filled from a pack, so no visitor can have one |
| In `write()` in `app/src/lib/runtime/host.worker.ts` the commit stands outside the `try` block, so a failing commit is not rolled back (the record's `not_covered` names it) | Record of the first audit | Open: [#153](https://github.com/johnymontana/world-data-models/issues/153), [#159](https://github.com/johnymontana/world-data-models/issues/159) |
| The retry of a failed run record is tested with a simulated failure, not with a full disk in a browser | [#2](https://github.com/johnymontana/world-data-models/pull/2) | Open: [#153](https://github.com/johnymontana/world-data-models/issues/153), [#159](https://github.com/johnymontana/world-data-models/issues/159) |
| NaN, infinities, dates, times, durations, UUIDs, points and vectors cannot cross between stores, so the atlas cannot be forked | [#9](https://github.com/johnymontana/world-data-models/pull/9), [#15](https://github.com/johnymontana/world-data-models/pull/15) | Accepted: refused on purpose, with the property's name; before #9 some of them were changed without a word |
| The check of value types makes a fork slower: 9.8 to 20.0 s against 7.5 to 15.8 s for 20,000 nodes and 40,000 relationships, in Node on a busy machine | [#9](https://github.com/johnymontana/world-data-models/pull/9) | Accepted: it is the price of not changing a type silently |
| A bundle source without a checksum passes the type check and fails only when it is opened | [#9](https://github.com/johnymontana/world-data-models/pull/9) | Accepted: it fails with a clear message before any byte is used |
| The browser check `stores-durable-mark` was not run on the code from before its fix | [#9](https://github.com/johnymontana/world-data-models/pull/9) | Accepted: it passes on main; only the proof that it would have failed is missing |
| The measurements of the globe spike (`docs/spikes/03-globe-field.md`) are from before the fixes; reruns were not committed because the machine was busy | [#2](https://github.com/johnymontana/world-data-models/pull/2), [#9](https://github.com/johnymontana/world-data-models/pull/9), [#10](https://github.com/johnymontana/world-data-models/pull/10) | Open: [#150](https://github.com/johnymontana/world-data-models/issues/150) |

## FaIR crate and its service

| Item | Stated in | State |
| --- | --- | --- |
| Small allocations in the WebAssembly module can still trap when memory runs out | [#7](https://github.com/johnymontana/world-data-models/pull/7) | Accepted: the trap is loud, and `crates/wdm-fair/src/ffi.rs` says to discard the instance |
| Only Leach et al. (2021) and one table of Meinshausen et al. (2020) were checked against their text; the crate's other papers were not opened | [#7](https://github.com/johnymontana/world-data-models/pull/7) | Open: [#152](https://github.com/johnymontana/world-data-models/issues/152) |
| The run is about 5% slower than before the fixes, and the final module was timed only on a busy machine | [#7](https://github.com/johnymontana/world-data-models/pull/7) | Open: [#150](https://github.com/johnymontana/world-data-models/issues/150) |
| The concentration of CH2Cl2 is held to 1e-10 of its own range and not of each value | [#7](https://github.com/johnymontana/world-data-models/pull/7) | Accepted: it ends at −1.6e-5 ppt, next to zero, where its relative error is 1.1e-10 |
| Stochastic runs of the WebAssembly module are not compared with Python | [#7](https://github.com/johnymontana/world-data-models/pull/7) | Accepted: the interface takes no noise from outside; the native tests do compare them, with the reference's noise |
| The comparison of the whole ensemble with Python FaIR does not run in CI, because its reference output is not committed | [#2](https://github.com/johnymontana/world-data-models/pull/2), [#5](https://github.com/johnymontana/world-data-models/pull/5), [#7](https://github.com/johnymontana/world-data-models/pull/7) | Open: [#146](https://github.com/johnymontana/world-data-models/issues/146) |
| A view kept from `emissions()`, or from a result made with `copy: false`, is emptied when the module's memory grows | [#7](https://github.com/johnymontana/world-data-models/pull/7) | Accepted: the typings and the README warn, and `editEmissions` does not have the problem |

## FaIR explorer

| Item | Stated in | State |
| --- | --- | --- |
| The AR6 values for 2021–2040 and 2041–2060 are means of annual data and not what AR6 assessed for those periods | [#8](https://github.com/johnymontana/world-data-models/pull/8) | Accepted: the page marks them "Not assessed" and `packs/ar6-warming/README.md` gives the differences. The later decision on cited numbers would allow the printed table instead |
| The time from an edit to new numbers depends on the machine: 254 to 446 ms in CI, up to 2398 ms on a loaded one | [#8](https://github.com/johnymontana/world-data-models/pull/8) | Open: [#150](https://github.com/johnymontana/world-data-models/issues/150) |
| Contrails are missing from the breakdown of forcing | [#8](https://github.com/johnymontana/world-data-models/pull/8) | Accepted: the calibration has no such species, and the page says so |
| Concentration plots do not overlay the unedited scenario | [#8](https://github.com/johnymontana/world-data-models/pull/8) | Accepted: a missing convenience; a pinned run can be compared with an edited one |
| In-memory forks of a scenario are not used | [#8](https://github.com/johnymontana/world-data-models/pull/8) | Accepted: the recorded inputs are enough to repeat a run |

## Calculators and small models

| Item | Stated in | State |
| --- | --- | --- |
| GDP ends in 2022, world GDP exists for few years before 2015, and the EU-27 is the only region | [#6](https://github.com/johnymontana/world-data-models/pull/6) | Accepted: limits of the sources, stated in `docs/features/carbon-budget.md` and on the page |
| Energy comes from the U.S. EIA and CO₂ from another source, so CO₂ per energy can be too high: above that of any fuel in the EIA's table in 250 of 6,727 rows | [#6](https://github.com/johnymontana/world-data-models/pull/6) | Accepted: the page flags those years as a mismatch of sources |
| The licence of the UN population data was read in Our World in Data's metadata, not on the UN's page | [#6](https://github.com/johnymontana/world-data-models/pull/6) | Accepted: the UN page shows no text without a browser; the manifest says where the licence was read |
| 2026 emissions are a projection that takes off uptake by cement, and earlier years do not | [#6](https://github.com/johnymontana/world-data-models/pull/6) | Accepted: about 5 GtCO₂, stated in `docs/features/carbon-budget.md` |
| Budgets count from the start of 2027 and need a new pack each year | [#6](https://github.com/johnymontana/world-data-models/pull/6) | Open: [#64](https://github.com/johnymontana/world-data-models/issues/64) |
| The budget packs were rebuilt from files already downloaded, not from a fresh download | [#6](https://github.com/johnymontana/world-data-models/pull/6) | Open: [#64](https://github.com/johnymontana/world-data-models/issues/64), [#152](https://github.com/johnymontana/world-data-models/issues/152) |
| The papers of Geoffroy et al. and North were not opened; the two-layer defaults come from a table in another paper | [#13](https://github.com/johnymontana/world-data-models/pull/13) | Open: [#166](https://github.com/johnymontana/world-data-models/issues/166) |
| The two-layer page uses 3.93 W/m² for a doubling of CO₂, its default parameters were fitted with 3.45, and the latitude model uses 3.71 | [#13](https://github.com/johnymontana/world-data-models/pull/13) | Open: [#166](https://github.com/johnymontana/world-data-models/issues/166) |

## Warming map

| Item | Stated in | State |
| --- | --- | --- |
| Two knowledge entries still say that the map comes from one model | [#15](https://github.com/johnymontana/world-data-models/pull/15) | Open: [#177](https://github.com/johnymontana/world-data-models/issues/177) |
| Coastlines and outlines can sit 4 to 5 device pixels from the field at zoom 8, measured with a software rasteriser only | [#15](https://github.com/johnymontana/world-data-models/pull/15) | Open: [#177](https://github.com/johnymontana/world-data-models/issues/177) |
| No frame rate was measured on a graphics card, and the spike's timings were not repeated | [#15](https://github.com/johnymontana/world-data-models/pull/15) | Open: [#150](https://github.com/johnymontana/world-data-models/issues/150) |
| IPSL-CM6A-LR and CNRM-ESM2-1 are left out of the pattern pack, because their files say non-commercial | [#15](https://github.com/johnymontana/world-data-models/pull/15) | Open: [#177](https://github.com/johnymontana/world-data-models/issues/177) |
| The source files of the pattern pack carry an older share-alike text, and the pack is labelled CC BY 4.0 after the CMIP6 vocabulary and the DOI records | [#15](https://github.com/johnymontana/world-data-models/pull/15) | Open: [#177](https://github.com/johnymontana/world-data-models/issues/177) |
| The threshold of 25% in the agreement rule is this project's choice | [#15](https://github.com/johnymontana/world-data-models/pull/15) | Open: [#177](https://github.com/johnymontana/world-data-models/issues/177) |
| The pattern pack was rebuilt from a local cache of the earlier download, not from a fresh one | [#15](https://github.com/johnymontana/world-data-models/pull/15) | Open: [#152](https://github.com/johnymontana/world-data-models/issues/152) |
| The basemap is still two coarse files marked as a placeholder | [#15](https://github.com/johnymontana/world-data-models/pull/15) | Open: [#47](https://github.com/johnymontana/world-data-models/issues/47) |
| There is one run per model, so some of its natural variability is in the pattern | [#15](https://github.com/johnymontana/world-data-models/pull/15) | Accepted: the page and `docs/features/warming-map.md` say so |
| The first page to open the `atlas` store decides for the tab whether it has outlines and borders | [#15](https://github.com/johnymontana/world-data-models/pull/15) | Accepted: `docs/architecture/app-foundation.md` tells every page to open it with `atlasSpec()` |
| The checks for the fifteen globe findings were not all run against the old code; ten symptoms were reproduced by a separate script | [#15](https://github.com/johnymontana/world-data-models/pull/15) | Accepted: they pass on main; only the proof that each would have failed is missing |

## Charts and pages

| Item | Stated in | State |
| --- | --- | --- |
| No page was tried with a screen reader | [#8](https://github.com/johnymontana/world-data-models/pull/8), [#13](https://github.com/johnymontana/world-data-models/pull/13) | Open: [#158](https://github.com/johnymontana/world-data-models/issues/158) |
| Only Chromium was tested | [#2](https://github.com/johnymontana/world-data-models/pull/2), [#8](https://github.com/johnymontana/world-data-models/pull/8), [#13](https://github.com/johnymontana/world-data-models/pull/13) | Open: [#162](https://github.com/johnymontana/world-data-models/issues/162), [#163](https://github.com/johnymontana/world-data-models/issues/163) |

## Observations

| Item | Stated in | State |
| --- | --- | --- |
| The refresh workflow has not run on GitHub beyond the checks of pull requests, and needs a repository setting to open one | [#14](https://github.com/johnymontana/world-data-models/pull/14) | Open: [#60](https://github.com/johnymontana/world-data-models/issues/60) |
| NCEI ocean heat states no licence, and the decision on US Government series does not name it | [#12](https://github.com/johnymontana/world-data-models/pull/12), [#14](https://github.com/johnymontana/world-data-models/pull/14) | Open: [#248](https://github.com/johnymontana/world-data-models/issues/248) |
| NSIDC sea ice states no licence | [#14](https://github.com/johnymontana/world-data-models/pull/14) | Open: [#167](https://github.com/johnymontana/world-data-models/issues/167) |
| NOAA's greenhouse gas records are marked public domain, while the decision in the plan expected no licence statement | [#14](https://github.com/johnymontana/world-data-models/pull/14) | Open: [#167](https://github.com/johnymontana/world-data-models/issues/167) |
| There is no ice-sheet series, because the IMBIE data page answered 404 | [#14](https://github.com/johnymontana/world-data-models/pull/14) | Open: [#167](https://github.com/johnymontana/world-data-models/issues/167) |
| The refresh overwrites commits added by hand to its branch | [#14](https://github.com/johnymontana/world-data-models/pull/14) | Open: [#167](https://github.com/johnymontana/world-data-models/issues/167) |
| Sea ice and glaciers have one dataset each, so no spread | [#14](https://github.com/johnymontana/world-data-models/pull/14) | Accepted: the page says so; a second sea ice series waits for the NSIDC question above |
| A source can fail on a dropped connection, as three NOAA files did once | [#14](https://github.com/johnymontana/world-data-models/pull/14) | Accepted: the previous file stays and is marked stale, and the next run tries again |

## Data and licences

| Item | Stated in | State |
| --- | --- | --- |
| Five inputs of the scenario pack have no named licence | [#5](https://github.com/johnymontana/world-data-models/pull/5) | Accepted: the owner decided on 2027-01-01 to keep the files, marked unresolved (docs/PLAN.md section 11) |
| Whether parameters fitted to a dataset carry its terms is undecided. `calibrated_constrained_parameters.csv` was fitted to data built from fifteen datasets, four of them share-alike and five with no named licence | [#5](https://github.com/johnymontana/world-data-models/pull/5) | Open: [#250](https://github.com/johnymontana/world-data-models/issues/250) tracks the owner decision from [#195](https://github.com/johnymontana/world-data-models/issues/195). Until then the file stays CC BY 4.0, as its publisher states. The manifest lists the datasets as `fitted`. See `packs/scenarios/README.md` |
| Terms of AVISO's altimetry were not read | [#5](https://github.com/johnymontana/world-data-models/pull/5) | Open: [#167](https://github.com/johnymontana/world-data-models/issues/167) |
| Terms of FIRMS, the JRC flood maps, the NSIDC policy page, the NASA Earthdata catalogue and the NOAA sea-level-rise viewer were not read | [#5](https://github.com/johnymontana/world-data-models/pull/5) | Accepted: nothing in the repository uses them; whoever adds one reads its terms first (AGENTS.md rule 2) |
| IBTrACS joins records of several countries and its terms are unsettled | [#12](https://github.com/johnymontana/world-data-models/pull/12) | Open: [#105](https://github.com/johnymontana/world-data-models/issues/105). The owner decided on 2027-01-01 that a pack may be committed, marked unresolved (docs/PLAN.md section 11) |
| `docs/research/04-browser-runnable-models.md` advises against shipping FABDEM without a licence, and its terms were not read again | [#12](https://github.com/johnymontana/world-data-models/pull/12) | Accepted: the owner chose DeltaDTM for the study area, so nothing depends on FABDEM |
| The free Open-Meteo API answered one request in three | [#12](https://github.com/johnymontana/world-data-models/pull/12) | Open: [#31](https://github.com/johnymontana/world-data-models/issues/31) |

## Knowledge graph

| Item | Stated in | State |
| --- | --- | --- |
| Six claims on tipping thresholds are `to-verify`: read in a manuscript, not in the published article | [#10](https://github.com/johnymontana/world-data-models/pull/10) | Open: [#152](https://github.com/johnymontana/world-data-models/issues/152) |
| Six claims rest on an abstract only | [#10](https://github.com/johnymontana/world-data-models/pull/10) | Open: [#152](https://github.com/johnymontana/world-data-models/issues/152) |
| Peer review is `unknown` for 11 articles whose journal page could not be read | [#3](https://github.com/johnymontana/world-data-models/pull/3), [#10](https://github.com/johnymontana/world-data-models/pull/10) | Accepted: the entries say `unknown`, which is what is known |
| The paper that defines the IPCC regions has no entry, because the text rule takes "data: definition" in its title for a link | [#10](https://github.com/johnymontana/world-data-models/pull/10) | Accepted: the atlas manifest credits the paper; the rule guards against links in imported text |
| Linking a third model to global temperature means changing `pipeline/knowledge/check-bundle.mjs`, which expects exactly two | [#10](https://github.com/johnymontana/world-data-models/pull/10) | Accepted: the check is meant to notice such a change |
| Two pull requests that add entries conflict in the generated manifest | [#3](https://github.com/johnymontana/world-data-models/pull/3) | Open: [#54](https://github.com/johnymontana/world-data-models/issues/54) |

## Source watch

| Item | Stated in | State |
| --- | --- | --- |
| The watch has never run on GitHub: not its schedule, its labels and issues, nor its start of an intake | [#4](https://github.com/johnymontana/world-data-models/pull/4) | Open: [#51](https://github.com/johnymontana/world-data-models/issues/51) |
| Whether OpenAlex's free allowance is enough on GitHub's shared addresses is not known | [#4](https://github.com/johnymontana/world-data-models/pull/4) | Open: [#51](https://github.com/johnymontana/world-data-models/issues/51) |
| One source failed in one of eight trial runs, and which one was not recorded | [#4](https://github.com/johnymontana/world-data-models/pull/4) | Accepted: it worked on the next run, and a run now names a source that fails |
| Six addresses in manifests have neither a DOI nor an entry and are not watched | [#4](https://github.com/johnymontana/world-data-models/pull/4) | Accepted: each run's summary lists them |
| Five kinds of source are not watched automatically, among them CMIP7 emissions on ESGF | [#4](https://github.com/johnymontana/world-data-models/pull/4) | Accepted: `docs/features/source-watch.md` lists them with reasons |
| "Peer-reviewed" is inferred from the journal and the number of references, and can be wrong | [#4](https://github.com/johnymontana/world-data-models/pull/4) | Accepted: it only sorts a reading list; the intake decides the status of what enters the graph |
| The WMO search finds only editions registered under the expected title; it failed for 2024 | [#4](https://github.com/johnymontana/world-data-models/pull/4) | Accepted: it fails loudly, and the summary names it |
| FaIR and Natural Earth are not watched through GitHub's release feeds, which the build machine refused | [#4](https://github.com/johnymontana/world-data-models/pull/4) | Accepted: they are watched through PyPI and through release tags |

## Paper intake

| Item | Stated in | State |
| --- | --- | --- |
| No call with a real key was made, so the quality of claims, the cost and the acceptance of the schemas are unknown | [#11](https://github.com/johnymontana/world-data-models/pull/11) | Open: [#61](https://github.com/johnymontana/world-data-models/issues/61), [#62](https://github.com/johnymontana/world-data-models/issues/62), [#63](https://github.com/johnymontana/world-data-models/issues/63) |
| The dry runs were not independent: one author wrote the answers and the verdicts | [#11](https://github.com/johnymontana/world-data-models/pull/11) | Open: [#61](https://github.com/johnymontana/world-data-models/issues/61), [#63](https://github.com/johnymontana/world-data-models/issues/63) |
| Whether a provider bills an answer that fails half way is not documented; the intake assumes so | [#11](https://github.com/johnymontana/world-data-models/pull/11) | Open: [#61](https://github.com/johnymontana/world-data-models/issues/61) |
| The workflow that opens pull requests and the import page do not exist | [#11](https://github.com/johnymontana/world-data-models/pull/11) | Open: [#55](https://github.com/johnymontana/world-data-models/issues/55), [#57](https://github.com/johnymontana/world-data-models/issues/57) |
| Figures and supplements are not read, and a PDF gives pages as places, without sections | [#11](https://github.com/johnymontana/world-data-models/pull/11) | Accepted: `docs/features/paper-intake.md` says so, and a claim is still tied to its page |
| A short letter without headings is read as an abstract | [#11](https://github.com/johnymontana/world-data-models/pull/11) | Accepted: the claim is then marked as resting on an abstract, which errs on the careful side |

## Checks and documents

| Item | Stated in | State |
| --- | --- | --- |
| `actionlint` is run by hand | [#3](https://github.com/johnymontana/world-data-models/pull/3), [#4](https://github.com/johnymontana/world-data-models/pull/4), [#11](https://github.com/johnymontana/world-data-models/pull/11) | Open: [#146](https://github.com/johnymontana/world-data-models/issues/146) |
| README.md, app/README.md and docs/PLAN.md do not describe everything that is merged | [#13](https://github.com/johnymontana/world-data-models/pull/13), [#15](https://github.com/johnymontana/world-data-models/pull/15) | Open: [#20](https://github.com/johnymontana/world-data-models/issues/20) |
| The layout in docs/PLAN.md section 12 lists `runtime/` and `gpu/` at the top level, which do not exist | [#5](https://github.com/johnymontana/world-data-models/pull/5) | Open: [#20](https://github.com/johnymontana/world-data-models/issues/20) |

## Closed

Named in the same descriptions, and settled since.

| Item | Stated in | How |
| --- | --- | --- |
| The multi-store and bundle measurements predated the fixes in #9 | [#2](https://github.com/johnymontana/world-data-models/pull/2), [#9](https://github.com/johnymontana/world-data-models/pull/9), [#10](https://github.com/johnymontana/world-data-models/pull/10) | Two runs on 2027-01-02 measured the native atlas and the sample pack separately. Both [Spike 2](../spikes/02-multi-store.md) and [Spike 4](../spikes/04-bundle.md) give the ranges and link both raw results ([#252](https://github.com/johnymontana/world-data-models/issues/252)) |
| Experiments and degree days lacked source panels | [#191](https://github.com/johnymontana/world-data-models/pull/191) | The three experiments record the runs behind their results. Degree days shows the live response without recording a model run ([#201](https://github.com/johnymontana/world-data-models/issues/201)). |
| ERA5 and JMA are shifted to a common baseline, so the headline range understates the uncertainty | [#14](https://github.com/johnymontana/world-data-models/pull/14) | Three headline datasets now reach 1850–1900. The page identifies which series use an overlap and explains the remaining uncertainty ([#22](https://github.com/johnymontana/world-data-models/issues/22)) |
| Berkeley Earth, NOAAGlobalTemp and GISTEMP are allowed and not included | [#14](https://github.com/johnymontana/world-data-models/pull/14) | All three series have licence labels, citations and weekly parsers ([#22](https://github.com/johnymontana/world-data-models/issues/22)) |
| No page reads `nonphysicalFrom`, so a run that leaves the model's range is shown without a warning | [#7](https://github.com/johnymontana/world-data-models/pull/7) | Edited runs carry counts and years to the warning at the result and to the saved summary ([#18](https://github.com/johnymontana/world-data-models/issues/18)) |
| `nonphysicalFrom` has no test for N2O (`crates/wdm-fair/tests/nonphysical.rs`) | Later review | The SSP2-4.5 test checks the first negative year and the 2100 temperature against Python FaIR 2.3.0 ([#18](https://github.com/johnymontana/world-data-models/issues/18)) |
| Loading an ensemble checks the species properties for the default CH4 method only (`crates/wdm-fair/src/ensemble.rs`); what only another method needs is checked at the run | Later review | The Rust loader accepts the intended methane method and the run checks its own requirements ([#18](https://github.com/johnymontana/world-data-models/issues/18)) |
| The loader of graph packs accepts a licence only as a plain string | [#12](https://github.com/johnymontana/world-data-models/pull/12) | The loader accepts a string or an object with an SPDX string and checks the pack and all its sources ([#21](https://github.com/johnymontana/world-data-models/issues/21)) |
| The licence label was rendered in a test and not looked at on a page; most pages do not use it yet | [#12](https://github.com/johnymontana/world-data-models/pull/12) | The layout follows verified reads. Chromium compares labels with the requested manifests on every navigation page ([#21](https://github.com/johnymontana/world-data-models/issues/21)) |
| World3 placeholder and missing source | [#3](https://github.com/johnymontana/world-data-models/pull/3) | [#37](https://github.com/johnymontana/world-data-models/issues/37) identifies the 1974 model, its half-year reference step and the [graph inventory](../../app/static/packs/systems-world3/README.md) |
| Pack file paths | [#9](https://github.com/johnymontana/world-data-models/pull/9) | Graph, array and model packs check every path against the same directory rule at open time ([#165](https://github.com/johnymontana/world-data-models/issues/165)) |
| A transfer could lose the reply to a commit | [#9](https://github.com/johnymontana/world-data-models/pull/9) | `transfer` reports `outcome-unknown` when the worker stops with the commit pending ([#165](https://github.com/johnymontana/world-data-models/issues/165)) |
| Forking failed when two nodes had the same labels in a different order | Later review | `fork` reads each ordered list of labels separately ([#165](https://github.com/johnymontana/world-data-models/issues/165)) |
| `SeriesChart` was used by no page, and its lines and areas were checked by eye | [#2](https://github.com/johnymontana/world-data-models/pull/2) | Used by the explorer, the calculators and `/observations`, whose browser checks read it |
| The change to the Pages workflow was untested | [#2](https://github.com/johnymontana/world-data-models/pull/2) | It has deployed main since; the run for 85c5b21 passed |
| The Knowledge and intake workflows had run on a pull request only | [#3](https://github.com/johnymontana/world-data-models/pull/3), [#11](https://github.com/johnymontana/world-data-models/pull/11) | Both have run on main since. Knowledge has still not been started by hand |
| The `library` store was not built | [#3](https://github.com/johnymontana/world-data-models/pull/3) | Built in [#173](https://github.com/johnymontana/world-data-models/pull/173) |
| The default run of the old globe spike did not finish, or passed 5 of 10 checks once | [#3](https://github.com/johnymontana/world-data-models/pull/3), [#4](https://github.com/johnymontana/world-data-models/pull/4), [#6](https://github.com/johnymontana/world-data-models/pull/6), [#12](https://github.com/johnymontana/world-data-models/pull/12) | [#15](https://github.com/johnymontana/world-data-models/pull/15) removed the spike and moved its picture checks to `app/e2e/warming-map.mjs` |
| `AGENTS.md` and `app/README.md` did not mention `knowledge/` | [#3](https://github.com/johnymontana/world-data-models/pull/3) | Corrected in [#10](https://github.com/johnymontana/world-data-models/pull/10) |
| Stores and basemap were not labelled as placeholders | [#5](https://github.com/johnymontana/world-data-models/pull/5) | Fixed in [#9](https://github.com/johnymontana/world-data-models/pull/9), [#15](https://github.com/johnymontana/world-data-models/pull/15) |
| The knowledge manifest had no attributions | [#5](https://github.com/johnymontana/world-data-models/pull/5) | Fixed in [#3](https://github.com/johnymontana/world-data-models/pull/3) |
| The provenance tests were not in CI | [#5](https://github.com/johnymontana/world-data-models/pull/5) | Added in [#12](https://github.com/johnymontana/world-data-models/pull/12) |
| The browser spikes were not run with the corrected licences | [#5](https://github.com/johnymontana/world-data-models/pull/5) | They were run for later pull requests, and no runtime code had changed |
| The terms of NOAA's greenhouse gas records were not read | [#5](https://github.com/johnymontana/world-data-models/pull/5) | Read for [#14](https://github.com/johnymontana/world-data-models/pull/14) |
| Owner decisions, except the one on fitted parameters above: share-alike labels, files with unresolved inputs, Berkeley Earth, numbers cited from IPCC reports | [#5](https://github.com/johnymontana/world-data-models/pull/5), [#6](https://github.com/johnymontana/world-data-models/pull/6), [#8](https://github.com/johnymontana/world-data-models/pull/8) | Made on 2027-01-01 and recorded in [#12](https://github.com/johnymontana/world-data-models/pull/12) |
| `AGENTS.md` rule 2 and the plan did not mention numbers cited from IPCC reports | [#12](https://github.com/johnymontana/world-data-models/pull/12) | Both do now |
| Some checks were not run locally on the final commit: under a base path, for Rust, for the app, or for the knowledge pack | [#6](https://github.com/johnymontana/world-data-models/pull/6), [#11](https://github.com/johnymontana/world-data-models/pull/11), [#12](https://github.com/johnymontana/world-data-models/pull/12) | CI runs them on main, and passed on 85c5b21 |
| The label's tests had not been tried on the final form of the observations and energy balance branches | [#12](https://github.com/johnymontana/world-data-models/pull/12) | Both are merged, and the tests pass |
| The browser check `explorer-base-missing` failed at times | [#14](https://github.com/johnymontana/world-data-models/pull/14) | The page read twice; fixed in [#9](https://github.com/johnymontana/world-data-models/pull/9) |
| An earlier FaIR explorer test was unreliable: `fair-chart` read a table too early | [#11](https://github.com/johnymontana/world-data-models/pull/11) | It waits since [#8](https://github.com/johnymontana/world-data-models/pull/8) |
| FaIR runs from `/carbon-budget` and runs from `/energy-balance` and `/two-layer` were not in the run registry | [#6](https://github.com/johnymontana/world-data-models/pull/6), [#13](https://github.com/johnymontana/world-data-models/pull/13) | Recorded since [#191](https://github.com/johnymontana/world-data-models/pull/191) |
| uPlot was installed and nothing imported it | [#2](https://github.com/johnymontana/world-data-models/pull/2) | Removed in [#175](https://github.com/johnymontana/world-data-models/pull/175) |
| Unit tests exceeded their 5 s limit on a loaded machine | [#4](https://github.com/johnymontana/world-data-models/pull/4), [#7](https://github.com/johnymontana/world-data-models/pull/7), [#9](https://github.com/johnymontana/world-data-models/pull/9), [#12](https://github.com/johnymontana/world-data-models/pull/12), [#13](https://github.com/johnymontana/world-data-models/pull/13), [#14](https://github.com/johnymontana/world-data-models/pull/14) | [#175](https://github.com/johnymontana/world-data-models/pull/175) gave the slow tests limits of at least three times their longest measured time under load, and made three tab tests wait for a state before they assert. Vitest's global limit is unchanged |
| The browser check `shell-focus` failed again after #4 had changed it, and the cause was not known | [#3](https://github.com/johnymontana/world-data-models/pull/3), [#9](https://github.com/johnymontana/world-data-models/pull/9) | [#175](https://github.com/johnymontana/world-data-models/pull/175) found the cause: the check pressed Tab before the page had finished navigating. The failures in the CI logs all ran the version from before #4; the assertion is unchanged |
| Per-species outputs are accepted for species that do not have that quantity, for example the concentration of an aerosol (`app/src/lib/models/fair/engine.ts`) | Later review | The engine checks the species table before running and names the unavailable quantity and species. Tests cover all four quantities for sulphur and compare supported concentrations against FaIR. |
| A chart's reference series with two points at the same x keeps only the last in the table and the readout (`app/src/lib/charts/data.ts`) | Later review | The shared readout and table code refuses a second point at the same x within one reference series. The error names the series and x. |
| Text hidden through a style sheet class is not noticed | [#11](https://github.com/johnymontana/world-data-models/pull/11) | The reader now handles simple class rules in the page’s own style elements. Limits on selectors, the cascade and external style sheets are in `docs/features/paper-intake.md`. |
