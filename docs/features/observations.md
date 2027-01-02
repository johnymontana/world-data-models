# Observations page

`/observations` answers "where are we now" from observed data, with the spread
between datasets in view. The data are in
[`packs/observations`](../../packs/observations/README.md); the code is in
`app/src/lib/observations/` and `app/src/routes/observations/`.

## Method

**Common baseline.** Publishers use different reference periods, so their
numbers cannot be compared as they are.

1. A dataset that has every year of the common baseline period has its own mean
   over those years subtracted.
2. Any other is shifted so that its mean over an overlap period equals the
   average, over the datasets of step 1, of their re-baselined means there, or
   that of one named anchor. Its level is then not the publisher's own estimate;
   the changes within it are.

| Indicator | Common baseline | Shifted by overlap | Overlap |
| --- | --- | --- | --- |
| Temperature | 1850–1900 | ERA5, JMA and GISTEMP, to the IGCC multi-dataset mean | 1981–2010 |
| Sea level | 1995–2014 | Tide gauges (end in 2010) | 1993–2010 |
| Ocean heat | 2005–2014 | None | |
| Gases, sea ice, glaciers | As published | | |

Published ranges move with the values. They are not widened for the uncertainty
of the offset. If an anchor or the overlap it requires is missing, the page
names the series it cannot align and leaves them out of the chart and means.
Other indicators remain available. If the headline cannot be computed, the
page explains the gap without silently choosing a replacement.

**Headline.** The mean, lowest and highest over the datasets in the newest year
that at least two of them have in full. This range is disagreement between
datasets, not a confidence interval. For gases the headline is NOAA's global
mean; for sea level it is the two satellite series; for temperature the IGCC mean
is drawn but not counted, because it averages datasets like the others. An unfinished year is listed
in the dataset table and the download, and is in no mean, range or chart. The
ten-year means use the same datasets and end in the same year.

**Temperature.** The headline uses six records. Berkeley Earth, HadCRUT5
and NOAAGlobalTemp reach 1850–1900. GISTEMP, ERA5 and JMA use the IGCC
overlap. The page shows the contributors for the selected year and which
carry their own early baseline. Berkeley Earth is for non-commercial use
only. NOAAGlobalTemp and GISTEMP are US Government works with no licence
statement. The dataset table, source details and CSV give the
[licences](data-licences.md).

**Change.** Each dataset's newest value minus its own mean over the reference
period, then the mean and range. This needs no common baseline.

**Human-induced warming** is quoted from Indicators of Global Climate Change. It
is an assessment, and the page calls it one. Its range is the paper's likely range: the
smallest range, to 0.1 °C, that holds the 5–95% range of each of three attribution
methods (section 8.1). `/carbon-budget` quotes the same range under the same name.

## The model beside the observations

FaIR runs in the tab with historical emissions to 2021 and SSP2-4.5 after. The
page asks for each calendar year as a period, so each member's mean over the year
is compared with an observed annual mean, not its value at the start of the year.

For CO₂ the comparison uses the NOAA global series for the ten-year mean.
The chart also shows the IGCC series where available. The text compares the
observed decade with the model's 5–95% range and identifies complete NOAA
years after 2022 outside the corresponding annual ranges. These are
comparisons against one emissions path.

The temperature comparison uses HadCRUT5, ERA5 and JMA. Keeping the same
three records preserves the comparison across updates to the headline.
The [sensitivity experiment](experiments.md) still compares against IGCC
and uses those three records for the observed spread.

Agreement is not independent evidence. The members were selected to match
observed warming, ocean heat and CO₂ concentration up to 2022
([Smith et al. 2024](https://doi.org/10.5194/gmd-17-8569-2024)). Observed
concentrations of other gases went into the emissions too: N₂O and most others, but
not CO₂ or CH₄, are scaled to reproduce those of 2019, and the early emissions of 16
halogenated gases are worked out from them
([`packs/scenarios`](../../packs/scenarios/README.md)). The page says both beside
the charts.

## Limits

- Sea ice and glaciers have one dataset each, so no spread.
- No ice-sheet series. The [IMBIE catalogue](https://imbie.org/science/) links
  to the 2026 release under the Open Government Licence v3.0. The individual
  AVISO, NASA and University of Colorado altimetry products remain excluded.
  The manifest records the terms found and the pages that could not be read.
- NCEI ocean heat and NSIDC sea ice state no licence. The pack leaves
  them out pending owner decisions. The manifest lists the omissions.
- The datasets are not independent: temperature products share stations and
  ships, and the IGCC gas series draws on NOAA's network.

## Checks

`series.test.ts` covers re-baselining and parsing, `indicators.test.ts` that the
shipped pack fits the page, and `app/e2e/observations.mjs` recomputes the page's
numbers from the CSV files and a direct model run: every headline, change and
range, the dataset tables, and the model's temperature and CO₂.
