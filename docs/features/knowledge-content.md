# What the knowledge graph holds

The entries under [`knowledge/entries/`](../../knowledge/README.md), as of
2027-01-02: what they cover, how their numbers were checked, and what is
missing. The format and its rules are in
[knowledge-format.md](knowledge-format.md).

## Counts

| Kind | Entries | Covers |
| --- | --- | --- |
| Claims | 121 | 62 assessed by the IPCC, 26 from syntheses, 19 from single studies, 8 observations, 6 model results |
| Sources | 52 | 2 assessment reports, 39 journal articles, 3 preprints, 4 datasets, 4 software packages |
| Concepts | 41 | sensitivity, carbon budgets, forcing and feedback, variability, tipping, extremes, costs |
| Scenarios | 15 in 2 sets | the 8 SSP scenarios in the FaIR pack, the 7 CMIP7 scenarios |
| Open questions | 15 | the 15 of the [science briefing](../research/01-climate-science-briefing.md), section 10 |
| Models | 15 in 8 families | the models in the app, including connected inundation for Charleston and the trend fit, those planned, and MAGICC and MESMER for comparison |
| Variables | 8 | with units and definitions |
| Experiments | 6 | sensitivity against aerosol cooling, the carbon budget, the warming aerosols hide, acceleration, warming after net zero, high scenarios: see [experiments.md](experiments.md) |
| Datasets | 3 | the FaIR scenario pack, the warming pattern, the region sample |

That is 286 entries and 702 relationships. The pack is 225,662 bytes.

## How numbers were checked

Every claim was compared with its source document, not with this project's
research notes. For each claim, a script looked for the quoted passage or the
table row in the text of the source, on one page, and then for every number of
the claim in that passage. Ranges that a source states as "± x" were worked out
from it, and the meaning of the range says so.

- **96 claims with a quantity (245 numbers) are `checked`** against the primary
  source.
- **6 claims with a quantity (18 numbers) are `to-verify`**: the warming
  thresholds of tipping elements. The published article in Science could not be
  opened from here. They were read in the authors' revised manuscript, which the
  published table may differ from.
- **19 claims have no quantity.** They were compared with the source in the same
  way.
- **115 claims rest on the full text, 6 on an abstract only**: Goessling 2025,
  Portmann 2026, Bonan 2025, Sherwood and Huber 2010, Vecellio 2022, Herrington
  2021. `evidence_basis` says which.

Nothing was taken from memory. What could not be found in a source was left out.

## Assessed values and later results

An assessed value stays the one shown. Later results sit beside it as their own
claims, and the yearly updates are never linked as replacements:

- The remaining carbon budget for 1.5 °C appears three times: 500 GtCO2 from the
  start of 2020 (IPCC), 130 from the start of 2026 (Indicators of Global Climate
  Change) and 150 from the start of 2027 (Global Carbon Budget, a preprint at
  this date). They start at different dates and use different methods, so
  nothing links one to another. They meet at the concept.
- The ranges of a carbon budget are other chances of staying below the limit,
  not an error bar. `meaning` and `conditions` say so, and a chart must too.
- Results that support the same value are not always independent. The sensitivity
  of 3.3 °C from 2026 is the synthesis of 2020 (3.1 °C) with new values for clouds
  and aerosols, and the IPCC drew on the synthesis of 2020 too. Do not count them
  as separate confirmations.
- `supports` and `contrasts_with` are used only where two claims estimate the
  same thing. Four results support the assessed sensitivity, transient response
  or energy imbalance, and one (Hansen 2025) contrasts with the sensitivity.
- Studies of the Atlantic overturning disagree and are not linked to each other,
  because their baselines and scenarios differ.

## What to know when using it

- **SSP5-8.5** carries its caution in the scenario and in three claims: the CMIP7
  design calls its emissions implausible, the IPCC reports a low likelihood, and
  Working Group III says that such warming could still follow from lower
  emissions if the climate is more sensitive.
- **`takes` and `computes` are set only for models whose inputs and outputs the
  app uses**: FaIR, the two-layer model, pattern scaling, and MESMER beside it.
  The summaries of the other models say what they do in words.
  `pipeline/knowledge/check-bundle.mjs` expects exactly FaIR and the two-layer
  model as the models that compute global temperature, so that check changes
  when another is linked.
- **Calibration and checks** of a model are in its `summary`. For FaIR that is the
  app's own port against Python FaIR, described in
  [validation/fair](../../validation/fair/README.md). For connected
  inundation it is [validation/inundation](../../validation/inundation/README.md).
  For World3 (1974), WorldDynamics.jl documents the equations and tables.
  PyWorld3 1.1 supplies the [two reference runs](../../validation/world3/README.md).
  For the others it is what their papers report, not a test of any code in this
  repository.
- **Connected inundation** is the project's own implementation. The Coastal flooding
  page uses it for Charleston. Its algorithm is from a paper
  read in the authors' copy, and its family from the abstract of Poulter
  and Halpin 2008. Its sea level is a local one above the zero of the elevation
  data, not the variable Global mean sea level, so the two are not linked.
- **The CMIP7 scenarios have no forcing level.** Their design paper names them by
  emissions and shows forcing only as curves from a provisional run, so no number
  is given here. High is expected to stay below SSP5-8.5.
- **Hot extremes** are three claims, one per warming level, because each has its
  own range.
- **Planned models** are described from their papers. An entry does not mean
  that the app runs the model.
- **Region sample**: the pack is a placeholder, and its entry says so.

## Gaps

- Peer review is `unknown` for 13 articles whose journal page could not be read
  from here (Science, Science Advances, PNAS in 2010, Journal of Applied
  Physiology, Journal of Industrial Ecology, Tellus, the Journal of Advances in
  Modeling Earth Systems, Environment, Computers & Geosciences and the
  International Journal of Geographical Information Science). It is not a
  statement about the articles.
- The World3 entry leaves calibration targets unspecified. Its software sources
  identify the 1974 version. Only the abstract of the separate comparison with
  observations was read. The two-layer model also relies on an abstract.
- No check against observations is recorded for the zero-dimensional model, the
  tipping network and the Stommel model, nor one of the app's own warming pattern
  against other models. Their entries say so.
- No entries yet for heat index, sea-level, stock turnover, extreme-value,
  hydrology, climate classification, river and rain flood, shallow-water, Lorenz and radiation
  models. No primary text describing them was read.
- The paper that defines the IPCC regions (10.5194/essd-12-2959-2020) has no
  entry: its title contains "data: definition", which the text rule takes for a
  `data:` link.
- The basemap is not a dataset entry, because its manifest is not at a path the
  format allows.
- `TippingElement` is still refused by the format, so tipping elements are
  concepts.
- 12 of the 15 open questions have no experiment yet.
- The observations pack and the carbon budget pack have no `Dataset` entry, so an
  experiment that reads them cannot link to them. A dataset's manifest has to name
  the DOI or address and the version of a source entry; the observations pack is
  refreshed weekly and the budget pack is put together from three publications.
  The page lists both packs with their licences.
- Annual figures for 2026 (temperature, energy imbalance) come out in 2027.
