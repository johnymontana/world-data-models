# Coastal study area: Charleston, South Carolina

Ground height, sea cells and sea-level projections for the first coastal study
area ([plan, Phase 1](../../docs/PLAN.md)). The street network that goes with it is
`app/static/bundles/coast-charleston.rl`. The place and its box are an entry of
[`pipeline/places.json`](../../pipeline/places.json). [Coastal flooding](../../docs/features/coast.md)
at `/coast` uses this pack and bundle to calculate flooded land and road access.

| File | Contents |
| --- | --- |
| `grid.zarr/elevation` | Ground height in centimetres above the EGM2008 geoid, 792 × 1080 cells of one arcsecond (about 31 m north–south, 26 m east–west), first row north. −32768 where the source has no ground: water |
| `grid.zarr/sea` | 1 where the water can come from, 0 elsewhere |
| `grid.zarr/water_class` | The source's own classes: 0 land, 1 ocean, 2 lake, 3 river |
| `grid.zarr/lat`, `grid.zarr/lon` | Cell centres, degrees |
| `sea-level.csv` | AR6 relative sea-level change in millimetres, 2020–2150 by decade, five scenarios, quantiles 5, 17, 50, 83 and 95% |
| `tide-gauge-monthly.csv` | The 240 monthly means of 1995–2014 behind the height of mean sea level |
| `manifest.json` | Sources, versions, DOIs, licences, attribution, the datum and its offset, SHA-256 per file |

The files take 994,630 bytes, 949,751 of them the elevation.

## The elevation error is as large as the signal

| | |
| --- | --- |
| Error of the elevation, against airborne lidar | mean absolute 0.43 m, root mean square 0.72 m, bias −0.01 m (DeltaDTM v1.1, all its validation areas together; not measured for Charleston) |
| Sea-level rise here by 2050, median of each scenario | 0.32 to 0.36 m |
| Sea-level rise here by 2100, median of each scenario | 0.61 to 0.99 m |
| The same, 5 to 95% over all scenarios | 0.31 to 1.56 m |
| Uncertainty of the datum conversion, for every cell alike | 0.167 m |

The rise by 2050 is smaller than the typical error of one cell, and the rise by
2100 is 1.4 to 2.3 times that error. Whether one street or building floods at a
given rise is therefore not something this data can say. Its authors say that it can
model a rise in steps of **1.48 m or more at 68% confidence**, and that in steps of 1 m
the confidence is **50%** ([Pronk et al. 2024](https://doi.org/10.1038/s41597-024-03091-9),
Usage Notes and Fig. 12, for the version of the paper, with a root mean square error of
0.74 m). Up to 2100 only one value in this pack reaches 1.48 m: SSP5-8.5, 2100, 95%. A
page that shows the data has to give both steps with their confidence next to the map.

**Raised roads tend to read too low.** The same Usage Notes say that DeltaDTM has removed
the embankments of major highways and so will tend to underestimate the height there; their
example is in the Netherlands. The bias of −0.01 m above is an average over all land and
does not show this. It was not measured for Charleston.

## Heights and the sea: one rule

Ground heights are in EGM2008 and are copied from the source without an offset. Sea
level is not zero in that datum, so the **offset applies to the sea level**, never to
the ground:

```
water height (EGM2008) = mean sea level at the gauge (EGM2008) + rise
```

Mean sea level is that of 1995–2014, the period the projections are relative to, so
no correction between periods is left to make:

| Step | Metres | Source |
| --- | --- | --- |
| Mean of the 240 monthly means, above the gauge's zero | 1.7657 | NOAA CO-OPS, station 8665530 |
| Height of NAVD88 above the gauge's zero | −1.800 | its datum sheet |
| Height of the NAVD88 zero in EGM2008 | −0.253 | NOAA VDatum, GEOID18 to EGM2008, ± 0.167 |
| **Mean sea level 1995–2014 in EGM2008** | **−0.287** | `mean_sea_level` in the manifest |

Example: SSP5-8.5 in 2100, median, is a rise of 0.986 m, so the water stands at
−0.287 + 0.986 = **0.699 m**. A unit test repeats this. Without the offset the water
would stand 0.29 m too high, more than the median rise projected for 2040.

The gauge's official "mean sea level" stands for 1983–2001 and is 0.033 m lower. It is
in the manifest for comparison and is not used. A place elsewhere needs the same
chain: a gauge with monthly means for 1995–2014, its national datum, and a published
conversion to EGM2008.

## Which cells are sea

The source's class "ocean" ends at the harbour mouth: it calls the harbour and the
tidal rivers "river". So a cell is sea if it is ocean, or river joined to the ocean by
edges through water, followed over the whole source tiles. Lakes (7,238 cells) and
3,772 river cells that do not join are water without a height, but not sea. A road on a
causeway narrower than a cell can be missing from the mask in either direction.

## Sea level

The quantiles of the published file at its nearest location, the Charleston gauge
itself (0.35 km away), unchanged; nothing was computed from samples. They are
"medium confidence" totals of relative sea level, so they include the sinking of the
land. AR6 also gives "low confidence" projections with faster loss of the ice sheets; they
are higher, and not in the pack.

## The streets bundle

`coast-charleston.rl` is one Relate database, to open read-only. Its build report,
`coast-charleston.json`, has sources, licences, counts and the checksum.

- `(:Junction)-[:SEGMENT]->(:Junction)`: 48,645 one-way pieces of street between 19,735
  junctions, from Overture Maps 2026-12-16.0. The selection excludes
  service roads, driveways and paths. The importer leaves out 601 private streets. The builder
  removes two directed pieces under construction. No junction is left isolated.
- Every `SEGMENT` has `sampleCells` (the cells of this pack's grid it runs through, in
  order of travel, as `row * 1080 + column`) and `sampleCm` (their heights). Where
  there is no height, `unsampled` says why: `bridge` or `tunnel` (the ground below says
  nothing about the road), `water`, or `outside` the grid. 48,517 have heights, 915 of
  them in part. 128 have none: 78 bridge, 34 outside, 16 water.
  `sampleCm` is the height of the ground in the source, not of the road surface. Where the
  source has removed an embankment, a raised road or causeway has the height of the land
  around it, and a model that closes roads by these heights closes it too early. Nothing
  in the bundle marks such roads.
- `(:Hospital)`: the five acute-care hospitals with an emergency department in the box,
  by the Hospital General Information list of the US Centers for Medicare & Medicaid
  Services, matched by address to the Overture place. Names and
  addresses only.

The bundle takes 36.3 MB, 6.6 MB compressed. In the Node check the engine used
274.6 MB with the store open. Opening it added 374.1 MB to the process, within
the plan's limit of about 554 MB.

On 1 January 2027 the app runtime reported 13.82 s to open the store in headless
Chromium 153.0.8010.12 and 17.12 s in Node 22.24.0. Each was one opening with
relate-wasm 1.7.0 over local HTTP, including transfer and checksum verification,
excluding engine startup. The shared Linux x86-64 machine (Xeon Platinum 8573C,
four CPUs of quota, 16 GiB) was busy with other builds. The one-minute load
average went from 6.82 to 7.70 during the Chromium run and from 7.97 to 7.59
during the Node run.

## Does access change?

`pipeline/check_coast_bundle.mjs` uses a rough rule to check the choice of place.
It follows car traffic in each direction between the edge of the box and one
junction per hospital. A cell floods if its ground is at or below mean sea level
and it connects to the sea through such cells, counting all eight neighbours.
One flooded sample closes a directed piece of street. The closure totals count
all such pieces. The two access checks follow only directions open to cars,
excluding those marked `car: false`.

Bridges, tunnels, water cells and stretches outside the grid contribute no
samples. A piece without samples never closes. That includes the 16 marked
only as water and the 34 marked only as outside. On another 180 pieces the
rule ignores the water cells and uses the remaining samples.

| Case | Rise | One-way pieces closed | Hospitals cut off driving in | Hospitals cut off driving out |
| --- | --- | --- | --- | --- |
| Lowest in the pack, SSP3-7.0, 2020, 5% | 0.043 m | 6 | none | none |
| SSP5-8.5, 2100, median | 0.986 m | 1,418 | none | none |
| Highest to 2100, SSP5-8.5, 2100, 95% | 1.563 m | 4,756 | none | one |
| Highest in the pack, SSP5-8.5, 2150, 95% | 2.799 m | 15,346 | four of five | four of five |

With one junction standing for each hospital, the smallest rise in the pack
that cuts off the **drive in** is 1.589 m. For the **drive out** it is 1.401 m.
The highest rise through 2100 is only 0.026 m below the first inward cut.
The datum conversion alone has an uncertainty of 0.167 m, and the elevation
has a mean absolute error of 0.43 m. Adding 0.167 m to that 2100 high cuts
off two hospitals in both directions.

The first outward cut (SSP3-7.0, 2100, 95%) is at the VA hospital. Its chosen
junction is 134 m from the hospital point. At the next junction, 140 m away,
traffic can still pass both ways at the same level. Raised roads that read
too low can also close too early under this rule. These figures describe the
check and cannot establish when a real route becomes impassable.

## Left out

- Tides, storm surge, waves, rain and groundwater. The mean higher high water of the
  gauge is 0.87 m above its mean sea level (1983–2001), so parts of Charleston flood
  at high tide long before they are below mean sea level.
- Sea walls, drains, tide gates and pumps. Culverts are not in the elevation either.
- Embankments of major highways, which the source removes (see the first section).
- Errors of the elevation under bridges and trees and beside water. The lowest cells,
  down to −10.1 m, are pits in the source and were left as they are.
- Changes of the land surface other than the sinking in the projections.

## Licence and attribution

The elevation, sea cells and projections are CC BY 4.0, the gauge record is public
domain; the manifest has the full attributions. Show at least:

- DeltaDTM v1.1.1, Pronk et al., <https://doi.org/10.4121/21997565.v4>, produced using
  Copernicus WorldDEM-30 © DLR e.V. 2010–2014 and © Airbus Defence and Space GmbH
  2014–2018 provided under COPERNICUS by the European Union and ESA; all rights reserved.
- IPCC AR6 Sea Level Projections, Garner et al. 2021, <https://doi.org/10.5281/zenodo.5914709>,
  with Fox-Kemper et al. 2021 and the acknowledgement in the manifest.
- NOAA National Ocean Service, station 8665530, and NOAA National Geodetic Survey, VDatum.
- For the bundle: © OpenStreetMap contributors, Overture Maps Foundation. **The streets
  are share-alike (ODbL 1.0)**: an adapted version you share must stay under it. The
  hospitals are CDLA Permissive 2.0.

## Rebuild

```sh
uv venv .venv && uv pip install --python .venv/bin/python numpy rasterio scipy netCDF4 duckdb
.venv/bin/python pipeline/build_coast_pack.py charleston --cache /path/to/cache
.venv/bin/python pipeline/check_coast_pack.py charleston --cache /path/to/cache
.venv/bin/python pipeline/build_coast_bundle.py charleston --cache /path/to/cache   # see its header
node pipeline/check_coast_bundle.mjs charleston     # after npm ci in app/
```

The pack is rebuilt in place, and this README stays as it is. Every input is checked
against `pipeline/coast_inputs.json`. The cached streets are named by box, street classes
and hospitals, so a changed box in `places.json` cuts them anew and needs `--pin`.
The owner holds a private copy of the original extract.
The reviewed extract for this build has no hospital contact columns and is
not yet public (see [#199](https://github.com/johnymontana/world-data-models/issues/199)).
An older places file with contact columns will fail the new row checksum.
Overture keeps only its two latest releases. Once 2026-12-16.0 is gone, use
the reviewed cache to reproduce these streets. A newer release gives a
different network and needs new pins.

To use the reviewed ZIP, check its SHA-256 before unpacking it into a new
directory, then use that directory as `--cache` for the bundle builder. The
committed pack supplies the heights. Rebuilding the pack itself requires
separate source files.

```sh
echo 'dc2ebcd20ee5feb50466f42efa2ae9ad320a923cabcd76249a39173346cf44cf  charleston-overture-2026-12-16.0.zip' | sha256sum -c -
unzip charleston-overture-2026-12-16.0.zip -d coast-cache
(cd coast-cache && sha256sum -c SHA256SUMS)
```
