# Warming map

The page at `/globe` shows how much temperature and precipitation change at each
place for a given global warming, over the year and in each season, with the
spread between ten climate models and averages over the 58 IPCC AR6 reference
regions.

- Page: [`app/src/routes/globe/`](../../app/src/routes/globe/+page.svelte), parts in [`app/src/lib/globe/`](../../app/src/lib/globe/)
- Pack: [`app/static/packs/patterns/`](../../app/static/packs/patterns/manifest.json), built by [`pipeline/build_pattern_pack.py`](../../pipeline/build_pattern_pack.py)
- Checks: [`app/e2e/warming-map.mjs`](../../app/e2e/warming-map.mjs) (`npm run e2e -- warming-map`) and the unit tests beside the code

## The calculation

Pattern scaling ([Tebaldi and Arblaster 2014](https://doi.org/10.1007/s10584-013-1032-9)):

```
pattern = (local mean 2081–2100, SSP5-8.5 − local mean 1995–2014) / global mean of the annual temperature difference
local change = pattern × global warming
```

For precipitation the pattern is also divided by the local mean of 1995–2014, so
it is in percent of that mean per °C. Every model is divided by its own mean.

A season's pattern uses the season's local means and the *annual* global warming,
because that is what the page multiplies by. So a seasonal temperature pattern
averages over the globe to that season's warming per degree of annual warming,
and not to 1. A season takes the months of the calendar years of its period:
December counts with the January and February of the same year, so the four
seasons add up to the year exactly.

Global warming is one of two things, and the page says which:

- **The current FaIR run.** The session's run, at the start of the chosen year:
  the median, 5th or 95th percentile of the ensemble, relative to the run's own
  baseline (1850–1900 by default). If the session has no run, the page starts
  the default one. It never changes the scenario.
- **A fixed level**, 0 to 5 °C, with presets at 1.5, 2, 3 and 4 °C.

The pattern is measured from 1995–2014 but applied to warming since 1850–1900.
That assumes the same pattern held before 1995; the page says so.

## How far it is from the models

Precipitation scales less well than temperature. The builder measures it: for
each model it finds the first 20-year window whose global mean is 2 °C above
1850–1900 in that model, takes the change since 1850–1900 that the model
simulates in each region, and sets it against the region's pattern times the
model's global warming in that window. These are root mean squares over the
regions, each counting once; the share is the error over the change.

| Variable | Season | Regions | Error, mean of models | Change, mean of models | Share | Error, one model | Change, one model |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Temperature | Whole year | 58 | 0.17 °C | 2.53 °C | 7% | 0.35 °C | 2.56 °C |
| Temperature | December–February | 58 | 0.23 °C | 2.91 °C | 8% | 0.56 °C | 2.96 °C |
| Temperature | March–May | 58 | 0.19 °C | 2.33 °C | 8% | 0.40 °C | 2.37 °C |
| Temperature | June–August | 58 | 0.19 °C | 2.27 °C | 8% | 0.38 °C | 2.30 °C |
| Temperature | September–November | 58 | 0.34 °C | 2.80 °C | 12% | 0.49 °C | 2.84 °C |
| Precipitation | Whole year | 56 | 2.6% | 8.2% | 32% | 5.4% | 9.5% |
| Precipitation | December–February | 53 | 4.5% | 10.6% | 42% | 9.0% | 13.1% |
| Precipitation | March–May | 55 | 2.9% | 9.0% | 32% | 7.5% | 11.3% |
| Precipitation | June–August | 53 | 3.9% | 9.3% | 42% | 7.6% | 11.6% |
| Precipitation | September–November | 55 | 4.4% | 12.5% | 35% | 8.7% | 15.0% |

The error includes natural variability, since there is one run per model. It is
not an independent test either: the patterns come from the same runs, later in the
century. Precipitation is in percent of 1995–2014 here too. The page shows this
table, and the error of the field on the map under its legend. The simulated
changes are in `scaling-check.json`, and a unit test recomputes the table from
them and the patterns.

The crossing years are checked against the table of the IPCC AR6 WGI Atlas, which
covers eight of the ten models. The tolerance of one year was fixed first: a
20-year window has no middle year. Of the 32 entries (1.5, 2, 3 and 4 °C), 31 are
equal, and CanESM5 passes 1.5 °C a year later here. The
[pack's README](../../app/static/packs/patterns/README.md) lists them all.

## What it leaves out

- All patterns come from one very high emission pathway, SSP5-8.5, used as a
  stress test. The map assumes the pattern does not depend on the level of
  warming or the pathway.
- Real precipitation need not change in proportion to warming. Where scaling would
  take away more than all of it, the page shows −100%. Both the mean and the
  standard deviation use the unlimited values. The −100% floor applies to the
  mean only after averaging, to the lowest and highest model, and to each
  model when shown separately.
- No natural variability in the map; some of each run's own variability remains
  in its pattern, because there is one member per model.
- Aerosols and land use shift regional patterns.
- Ten models are a sample of opportunity, not a distribution. Their spread and
  the FaIR ensemble's spread are shown apart and not combined.

## The pack

Monthly `tas` and `pr` of ten models, chosen as one per atmosphere code among those with both
experiments in the public Pangeo CMIP6 stores. Versions, DOIs, the licence text
found in each file and the current licence are in the manifest.

| Model | Member | Warming between the periods, °C | Licence |
| --- | --- | --- | --- |
| CanESM5 | r1i1p1f1 | 5.74 | CC BY 4.0 |
| EC-Earth3-Veg-LR | r1i1p1f1 | 4.24 | CC BY 4.0 |
| GFDL-ESM4 | r1i1p1f1 | 3.11 | CC BY 4.0 |
| GISS-E2-1-G | r1i1p3f1 | 3.40 | CC0 1.0 |
| INM-CM5-0 | r1i1p1f1 | 2.81 | CC BY 4.0 |
| MIROC6 | r1i1p1f1 | 3.19 | CC BY 4.0 |
| MPI-ESM1-2-LR | r1i1p1f1 | 3.07 | CC BY 4.0 |
| MRI-ESM2-0 | r1i1p1f1 | 3.69 | CC BY 4.0 |
| NorESM2-LM | r1i1p1f1 | 3.12 | CC BY 4.0 |
| UKESM1-0-LL | r1i1p1f2 | 5.83 | CC BY 4.0 |

*Licence reading.* All 40 CMIP6 inputs (20 temperature and 20 precipitation)
carry the older share-alike text. The CMIP6 controlled vocabulary and the DOI record both state the
licence in the table, and the builder stops if they do not agree. IPSL-CM6A-LR
and CNRM-ESM2-1 are left out because their files say non-commercial, although
their centres have relaxed that too.

*Grid.* 288 × 180 cells of 1.25° × 1°, first-order conservative remapping on the
sphere. Models on coarser grids keep their own blocks.

*One source apart.* The Zarr copy of NorESM2-LM's historical `pr` starts in 1950, so
that run is read from the modelling centre's own data node: same version, and
equal to the Zarr copy in every value from 1950 to 2014.

*Checksums.* Each CMIP6 source has the SHA-256 of the values read from it, in the
order that the manifest's `input_checksums` states.

*Arrays.* One Zarr store per variable and season. Temperature has `pattern` (one
chunk per model); precipitation has `change` in mm/day per °C and `baseline` in
mm/day, from which the percentage follows. Each has `mean`, `sd` (divided by 10) and
`agree`. Real numbers are integer steps: 0.001, but 0.0002 for `change`, 0.002 for
`baseline` and 0.01 for percentages. The files of the annual temperature are
byte for byte those of the pack before it had seasons.

*Size.* 11.7 MB in 286 files. The first view reads the annual temperature, 0.76 MB, and the manifest, which grew from
70 to 189 kB (15 to 37 kB with gzip). Any other field is fetched when it is chosen: 0.8 MB
for a season of temperature and 1.5 to 1.6 MB for one of precipitation. The mean,
spread and agreement come first and the single models after that.

*Dry places.* A percentage of hardly any rain means nothing. A cell has none, in any
layer, where the 1995–2014 mean of any of the ten models is under 0.25 mm/day in
the chosen season or over the year for the annual map. [IPCC AR6 WGI Figure
Atlas.20](https://www.ipcc.ch/report/ar6/wg1/downloads/report/IPCC_AR6_WGI_Atlas.pdf)
(page 1988) masks seasonally dry regions below this threshold for observed
summer and winter rainfall trends in Australia and New Zealand in 1960–2019.
Before drawing this map we chose to apply that limit worldwide to simulated
rainfall, for the year and all four seasons. We check each model separately
because each percentage uses that model's own rainfall as its denominator.
These cells show the grey background, and the probe says why.

*Agreement.* For temperature, models agree in a cell if at least 80% of them (8 of 10) have a
pattern within 25% of the multi-model mean there. Elsewhere the map is hatched:
18% of the globe. The 80% echoes AR6's convention for agreement on sign; the 25%
is this project's choice, because every model agrees on the sign of warming
almost everywhere. For precipitation, models agree if at least 80% of them change in
the same direction. This is approach B of the
[IPCC AR6 WGI Atlas](https://www.ipcc.ch/report/ar6/wg1/downloads/report/IPCC_AR6_WGI_Atlas.pdf#page=21),
Cross-Chapter Box Atlas.1, pages 1947–1948, Table 1 (read 1 January 2027).
It gives each model one vote. The 80% threshold applies to agreement on sign.

| Season | Temperature hatched, of the globe | Precipitation hatched, of the area with a value | Too dry, of the globe | Regions too dry |
| --- | --- | --- | --- | --- |
| Whole year | 18% | 37% | 9% | 2 |
| December–February | 26% | 41% | 16% | 5 |
| March–May | 25% | 43% | 12% | 3 |
| June–August | 24% | 35% | 18% | 5 |
| September–November | 22% | 34% | 15% | 3 |

*Regional means.* Computed once, in the pipeline, by spatially-relate's zonal
statistics (`geo-analyze`, `weights: area`) over the outlines in
`atlas-native.rl`. A cell counts in a region if its centre is strictly inside.
Of 51,840 centres, 42 lie on a border and count nowhere. Two others lie
outside every region, at 80.5° N 108.125° W and 83.5° N 90.625° W.
Four count twice, one in each overlap (ESAF and SIO, SES and SWS, CAR and
NAO, ENA and NAO). This gives 51,800 regional cell memberships.
The regions are split
at the antimeridian and drawn to the poles, so a plain test in longitude and
latitude works; only a point exactly on a pole needs care, and it belongs to
the region drawn up to it. Cells are weighted by their area on the ellipsoid
between their two parallels and two meridians. The check recomputes all 580
annual temperature means from the outlines and the layers, and those of every other field, to within 2e-6 per °C.
A region's precipitation change is the change of its total as a percentage of its
total, dry cells included. It is not the average of the map's percentages, and wet
places count for more. The dry limit applies to the region's mean as to a cell.
The spread of a region is the spread of the models' regional means, not the
average spread of its cells.

*Rebuilding.* See the header of the builder. The manifest's `built_with` names
the spatially-relate commit, which the builder reads from the checkout after
checking that the installed extension was built there: two commits with the same
version number have measured cell areas differently. Three builds on the same day
gave identical data files. On another day the files stay the same and only the
manifest's dates change. The builder replaces an earlier build of this pack and
refuses a directory that holds anything else.

## The atlas

The page opens `app/static/bundles/atlas-native.rl` as the read-only `atlas`
store, and so does the Stores page, because the first page to open a store
decides for the tab. Neighbours are a graph query over `TOUCHES`, shown with
its Cypher. All 58 regions have them: 174 pairs, the same as a check finds from
the outlines alone. Nine of the pairs, such as Madagascar and E. Southern Africa,
carry `overlapAreaM2`: the published outlines overlap there by a sliver (under 1%
of either region) instead of meeting. Another 21 pairs, such as the Mediterranean
and E. Europe, meet only at a corner. They count as neighbours, and the page says so.

The bundle is not a placeholder. It holds the published regions (version 4) with
their own names and outlines. Its report said otherwise until this page used it.

The engine cannot fork this store yet: a fork carries rows as JSON, and points
do not survive that. The Stores page forks `knowledge` instead.

## The CSV file

One row per region for the variable and season on the map, with the numbers of the table and every model's value. A file
travels without the page, so each row also says what it is (emulated by pattern
scaling, not climate model output for the pathway), the id of the FaIR run or that
the level was fixed, and the pack with its checksum, licence and the address of its
manifest, which has the citations. The model columns are named
`…_pattern_scaled_degC` or `…_pattern_scaled_percent` for the same reason. A region too dry
for a percentage has empty cells. The button waits for the region names
and the run's id, and there is no table or file without a global warming.

For precipitation the CSV mean uses the unlimited changes and is limited
to −100% after averaging. Each model column is limited separately. If a
model would lose more than all its rainfall, averaging the displayed model
columns can therefore give a different answer from the mean column.

## Behaviour worth knowing

- Variable and season change what is shown only when the new field has arrived; until
  then, every label still describes the old one. If it does not arrive, the page says
  so and the controls go back to what is on the map.
- Precipitation has ColorBrewer's BrBG ramp, brown for drier and green for wetter,
  which shares no colour with the temperature ramp. Both are on ColorBrewer's list of
  colour-blind safe schemes. The ends are fixed at −60% and +60%.
- The table of regions is the map in words, for every variable and season.
- With one model on the map, the region panel's headline and its neighbours are that
  model's; the mean of the models and their spread stand beside the headline.
- The probe reads the value of the grid cell, not the smoothed colour. "Grid
  cells without smoothing" makes the two the same.
- The closest zoom is 8. Cell edges were measured within one device pixel of
  the map's projection from zoom 5 to 11 (at two pixels per CSS pixel, software
  rasteriser). In that rasteriser MapLibre's own lines were 4 to 5 device pixels
  off in latitude at zoom 8, so coastlines and region outlines can sit that far
  from the field there; no graphics card was tried.
- After a lost WebGL context the page builds a new field layer and puts back
  the basemap, outlines and selection.
- Without WebGL2 the globe is replaced by the reason; the probe, the regions and
  the table still work.
- The basemap is a placeholder (Natural Earth 1:110m, no tiles) and is labelled
  as one in the map's attribution and the legend, as its manifest says.
- No frame rate is claimed: every check ran on a software rasteriser.

The harness of [spike 3](../spikes/03-globe-field.md) moved into
`app/e2e/warming-map.mjs`; `npm run spike:globe-field` runs it there. The route
through `@carbonplan/zarr-layer` that the spike compared is gone.
