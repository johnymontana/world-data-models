# Warming map

The page at `/globe` shows how much each place warms for a given global
warming, with the spread between ten climate models and averages over the 58
IPCC AR6 reference regions.

- Page: [`app/src/routes/globe/`](../../app/src/routes/globe/+page.svelte), parts in [`app/src/lib/globe/`](../../app/src/lib/globe/)
- Pack: [`app/static/packs/patterns/`](../../app/static/packs/patterns/manifest.json), built by [`pipeline/build_pattern_pack.py`](../../pipeline/build_pattern_pack.py)
- Checks: [`app/e2e/warming-map.mjs`](../../app/e2e/warming-map.mjs) (`npm run e2e -- warming-map`) and the unit tests beside the code

## The calculation

Pattern scaling ([Tebaldi and Arblaster 2014](https://doi.org/10.1007/s10584-013-1032-9)):

```
pattern = (local mean 2081–2100, SSP5-8.5 − local mean 1995–2014) / global mean of the same difference
local warming = pattern × global warming
```

Global warming is one of two things, and the page says which:

- **The current FaIR run.** The session's run, at the start of the chosen year:
  the median, 5th or 95th percentile of the ensemble, relative to the run's own
  baseline (1850–1900 by default). If the session has no run, the page starts
  the default one. It never changes the scenario.
- **A fixed level**, 0 to 5 °C, with presets at 1.5, 2, 3 and 4 °C.

The pattern is measured from 1995–2014 but applied to warming since 1850–1900.
That assumes the same pattern held before 1995; the page says so.

## What it leaves out

- All patterns come from one very high emission pathway, SSP5-8.5, used as a
  stress test. The map assumes the pattern does not depend on the level of
  warming or the pathway.
- No natural variability in the map; some of each run's own variability remains
  in its pattern, because there is one member per model.
- Aerosols and land use shift regional patterns.
- Ten models are a sample of opportunity, not a distribution. Their spread and
  the FaIR ensemble's spread are shown apart and not combined.

## The pack

Ten models, chosen as one per atmosphere code among those with both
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

*Licence reading.* Most files still carry the older share-alike text they were
written with. The CMIP6 controlled vocabulary and the DOI record both state the
licence in the table, and the builder stops if they do not agree. IPSL-CM6A-LR
and CNRM-ESM2-1 are left out because their files say non-commercial, although
their centres have relaxed that too.

*Grid.* 288 × 180 cells of 1.25° × 1°, first-order conservative remapping on the
sphere. Models on coarser grids keep their own blocks.

*Arrays.* `pattern` (one chunk per model), `mean`, `sd` (divided by 10) and
`agree`. Real numbers are int16 steps of 0.001. The whole pack is 0.76 MB, plus its
manifest. The page reads the mean, spread and agreement first and the single
models after that.

*Agreement.* Models agree in a cell if at least 80% of them (8 of 10) have a
pattern within 25% of the multi-model mean there. Elsewhere the map is hatched:
18% of the globe. The 80% echoes AR6's convention for agreement on sign; the 25%
is this project's choice, because every model agrees on the sign of warming
almost everywhere.

*Regional means.* Computed once, in the pipeline, by spatially-relate's zonal
statistics (`geo-analyze`, `weights: area`) over the outlines in
`atlas-native.rl`. A cell counts if its centre is strictly inside; 40 of the
51,840 centres lie exactly on a border and count nowhere. The regions are split
at the antimeridian and drawn to the poles, so a plain test in longitude and
latitude works; only a point exactly on a pole needs care, and it belongs to
the region drawn up to it. Cells are weighted by their area on the ellipsoid
between their two parallels and two meridians. The check recomputes all 580
means from the outlines and the layers, to within 2e-6 °C per °C.
The spread of a region is the spread of the models' regional means, not the
average spread of its cells.

*Rebuilding.* See the header of the builder. The manifest's `built_with` names
the spatially-relate commit, which the builder reads from the checkout after
checking that the installed extension was built there: two commits with the same
version number have measured cell areas differently. Two builds on the same day
gave identical bytes. On another day the files stay the same and only the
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

One row per region, with the numbers of the table and every model's value. A file
travels without the page, so each row also says what it is (emulated by pattern
scaling, not climate model output for the pathway), the id of the FaIR run or that
the level was fixed, and the pack with its checksum, licence and the address of its
manifest, which has the citations. The model columns are named
`…_pattern_scaled_degC` for the same reason. The button waits for the region names
and the run's id, and there is no table or file without a global warming.

## Behaviour worth knowing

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
