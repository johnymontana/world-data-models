# Feature proposals for spatially-relate

These proposals come out of the research for this project. They are based on a
read-only source audit of spatially-relate at commit `8745318` (2026-12-30,
extensions 0.4.0, npm 0.6.0, Relate 1.7.0). The audit is in
[research/02-spatially-relate-audit.md](research/02-spatially-relate-audit.md).
Nothing was built or run, so every "today" statement is from source and docs.

All 23 are filed as issues on spatially-relate, #260 to #282, linked from the
summary table.

## The idea behind them

spatially-relate's thesis is "compute a spatial relationship once, store it as a
graph relationship, then answer with ordinary Cypher". Today that covers
vector-against-vector: a building within a zone, a place inside a walk-shed.

Climate work needs the same thesis for two more pairings:

- **Grid against vector.** A country's mean warming, the population of a city
  exposed to a heat threshold, the road segments under water at +1 m.
- **Anything against time.** The same join repeated per year, per scenario or
  per warming level.

The proposals keep one rule from the engine research: **arrays stay outside the
graph.** Relate stores strings, lists and vectors of at most 4,096 elements, and
its memory follows store size. The graph should hold the summaries and
relationships that a grid produces, never the grid.

## Summary

Size is a rough guess: S is days, M is one to three weeks, L is a month or more.
"ADR" marks proposals that spatially-relate's own rules say need a decision
record (a convention change, a new network capability, or a dependency that is
not pure Rust).

| ID | Proposal | Gap today | Natural home | Size | ADR |
| --- | --- | --- | --- | --- | --- |
| [SR-01](https://github.com/johnymontana/spatially-relate/issues/260) | Accept global grids: 0–360° longitude, pole-touching rows, wrap-aware sampling | A WGS 84 grid past ±180° or ±90° is rejected | `relate-geo-raster/src/lib.rs` | S | no |
| [SR-02](https://github.com/johnymontana/spatially-relate/issues/261) | Rectilinear and Gaussian grids (coordinate arrays, not only an affine) | `Band` carries one six-number affine | `relate-geo-raster` | M | no |
| [SR-03](https://github.com/johnymontana/spatially-relate/issues/262) | Bands with time and level axes; reduce over time | One 2-D band, no axis selectors | `relate-geo-raster`, `browser/raster.js` | M | yes |
| [SR-04](https://github.com/johnymontana/spatially-relate/issues/263) | Zarr and cloud-optimised GeoTIFF readers over range requests | No decoder in the repo; the caller supplies pixels | JS readers in `browser/` first, then a reader crate | M–L | yes |
| [SR-05](https://github.com/johnymontana/spatially-relate/issues/264) | Area-weighted zonal statistics with fractional coverage, sum, standard deviation and a weights band | Pixel-centre test, every centre weighted equally | `relate-geo-raster/src/stats.rs` | M | no |
| [SR-06](https://github.com/johnymontana/spatially-relate/issues/265) | Typed-array results from the raster module | Results cross as one JSON string; tiles are copied to f64 | `relate-geo-raster/src/web.rs` | S–M | no |
| [SR-07](https://github.com/johnymontana/spatially-relate/issues/266) | Write grid-derived values to the graph as keyed observations with a run record | "No raster data is written to a spatial graph by default" (ADR 0042) | new command or `geo-enrich` mode; `statements.rs` | M | yes |
| [SR-08](https://github.com/johnymontana/spatially-relate/issues/267) | A temporal convention: validity, period, short series | No time on features outside transit and GPX | `docs/conventions.md`, `statements.rs` | M | yes |
| [SR-09](https://github.com/johnymontana/spatially-relate/issues/268) | Long-format attach, enabled in the browser | `--attach` is wide-table, local CSV, native only | `extensions/geo-import`, `relate-geo-web` | S–M | no |
| [SR-10](https://github.com/johnymontana/spatially-relate/issues/269) | H3 polygon fill, cell geometry and area, parent links, aggregation | Point-to-cell only; cells have no `loc` or `geom` | `relate-geo/src/grid.rs`, `geo-enrich` | M | yes |
| [SR-11](https://github.com/johnymontana/spatially-relate/issues/270) | Grid cells as nodes, for a latitude–longitude grid or an equal-area grid | No cell generator | `relate-geo/src/grid.rs`, `geo-enrich` | M | yes |
| [SR-12](https://github.com/johnymontana/spatially-relate/issues/271) | Split features that are 180° wide or wrap a pole, so joins accept them | Such features fail the join | `relate-geo/src/seam.rs` | M | no |
| [SR-13](https://github.com/johnymontana/spatially-relate/issues/272) | Shape-to-shape distance and buffers at any extent | Distance needs a box under 2° within ±85°; buffers stop at 1 km | `relate-geo/src/measure.rs`, derivatives | M | no |
| [SR-14](https://github.com/johnymontana/spatially-relate/issues/273) | Equal-area export and reprojection | Reprojection is import-only | `relate-geo/src/crs.rs` | S–M | no |
| [SR-15](https://github.com/johnymontana/spatially-relate/issues/274) | Raster to polygons: threshold bands, and flood fill from seed cells | No raster-to-vector operation | `relate-geo-raster` | M | no |
| [SR-16](https://github.com/johnymontana/spatially-relate/issues/275) | Hazard-aware routing: closures and penalties from polygons or sampled values | Closures are app-written Cypher | `extensions/geo-route` | M | no |
| [SR-17](https://github.com/johnymontana/spatially-relate/issues/276) | Multi-store helpers in the npm package: registry, copy between stores, pack loader, capacity meter | Independent handles only; the pack loader is app code; the browser has no capacity guard | `browser/index.js` | M | no |
| [SR-18](https://github.com/johnymontana/spatially-relate/issues/277) | Cross-store join that writes relationships by foreign key | "Cypher cannot join across them" (ADR 0016) | `crates/relate-geo-web` | L | yes |
| [SR-19](https://github.com/johnymontana/spatially-relate/issues/278) | Arrow output and larger feature pages | Pages hold at most 2,048 features and are not Arrow | `relate-geo-child/src/columns.rs` | M | no |
| [SR-20](https://github.com/johnymontana/spatially-relate/issues/279) | Grid to texture, and cell-value columns for hexagon layers | No raster rendering path | `browser/raster.js` | S | no |
| [SR-21](https://github.com/johnymontana/spatially-relate/issues/280) | River and basin importer with flow direction as relationships | None | new extension | M | no |
| [SR-22](https://github.com/johnymontana/spatially-relate/issues/281) | Dataset catalogue importer: collections, items and assets as nodes | The STAC code reads only Overture's index | new extension | M | yes |
| [SR-23](https://github.com/johnymontana/spatially-relate/issues/282) | A URL resolver hook for remote reads, and licence and provenance in pack manifests | Remote reads take a plain URL; `az://` and `gs://` are refused | `relate-geo-web/src/remote.rs`, `browser/` | S | no |

## A. Getting gridded data in

**SR-01, global grids.** The raster kernel rejects any WGS 84 grid whose corners
pass ±180° longitude or ±90° latitude
(`crates/relate-geo-raster/src/lib.rs:119`). Most climate model output is on a
0–360° grid, and a global grid with cell-centre registration has edges exactly
at the poles. Accept both, and make sampling wrap in longitude so a point at
179.9° interpolates across the seam. This is the smallest change with the
largest effect: without it no global field can be sampled at all.

**SR-02, rectilinear grids.** Climate models often use Gaussian latitudes, which
are not evenly spaced, so one affine cannot describe them. Allow a band to carry
a latitude array and a longitude array in place of the affine. Curvilinear ocean
grids are out of scope; regrid those offline.

**SR-03, time and level axes.** Give `Band` named extra axes and let a read name
an index along each. Add a reduce step, so one call can return a zone's value
for every time step, or a count of steps above a threshold. That turns "mean
temperature of each country for each year" from a loop of calls into a single
pass over each chunk.

**SR-04, readers.** The kernel deliberately has no transport, and `TileReader`
is the seam it left for one. Use it in two steps:

1. Ship JavaScript readers in the browser package, beside `terrariumReader`:
   one over a Zarr store and one over a cloud-optimised GeoTIFF. They need no
   Rust dependency and no new decision record beyond the network capability.
2. Later, add a Rust reader crate so the native commands get the same formats.
   Check each codec against the pure-Rust rule first. Zstandard already has an
   exception; Blosc and NetCDF4/HDF5 are C libraries and would need one.

## B. From grid to graph

**SR-05, zonal statistics that are right for climate.** The current mean weights
every pixel centre equally (`docs/terrain.md`: "Statistics weight each centre
equally"). On a latitude–longitude grid that over-weights high latitudes: a
plain mean over Russia or Canada leans toward its far north. Climate practice
needs:

- weights by true cell area, which the kernel already computes for `validAreaM2`;
- fractional coverage of cells cut by the zone boundary, which matters when a
  1° cell is larger than the zone;
- sum, standard deviation and weighted percentiles;
- an optional second band of weights, so a population grid can give
  population-weighted temperature, the standard exposure measure.

**SR-06, typed results.** Results are serialised to one JSON string and rebuilt
in JavaScript, and every tile is copied to 64-bit floats. Return typed arrays
directly and keep 32-bit input as 32-bit. This halves memory for the common case
and removes the largest per-call overhead for time series.

**SR-07, writing observations.** This is the proposal that extends the project's
thesis. Add a command, or a `geo-enrich` mode, that runs a zonal or point sample
and merges the result into the graph with a run record, the same way a join
does. A possible shape:

```cypher
(:Country {key: "KEN"})-[:HAS_OBSERVATION]->(:Observation {
  key: "KEN|tas|ssp245|2041-2060|mean",
  variable: "tas", units: "K", stat: "mean",
  scenario: "ssp245", period: "2041-2060",
  value: 1.9, p05: 1.3, p95: 2.7,
  coverage: 0.98, source: "<dataset id>", run: "<run id>"
})
```

Then exposure questions become ordinary Cypher: which cities over a million
people sit in cells that pass a threshold, and which of those share a river
basin. It reverses ADR 0042's default, so it needs its own record.

**SR-08, a temporal convention.** The convention has no time on features.
Climate facts are always for a period, a scenario and often a warming level.
Settle three things in the convention:

- validity on a feature (`validFrom`, `validTo`) for things that change, such as
  a glacier outline or a coastline;
- period on an observation, as above;
- a short series as a 32-bit float vector with a stated start and step, capped
  at the engine's 4,096-element limit. Longer series stay outside the graph and
  the node holds a pointer.

**SR-09, long-format attach.** `geo-import --attach` sets columns on existing
nodes from a wide local CSV, and the browser bridge refuses the flag (ADR 0074).
Indicator data arrives long: country, year, variable, value. Accept that shape,
write observations as in SR-07, and enable it in the browser, where most of this
app's data arrives.

## C. Discrete global grids

**SR-10, finish H3.** The H3 mode assigns each feature to the cell of its
representative point. Missing pieces, all available in the `h3o` crate already
in use:

- fill a polygon with cells, so a country maps to all its cells and not one;
- give `H3Cell` nodes a `loc`, a `geom` and an area, so they are convention
  features that can take part in joins and be drawn;
- write `PARENT` links between resolutions. The doc comment on `merge_in_cell`
  promises them, and the statement does not write them
  (`crates/relate-geo-child/src/statements.rs:203`);
- an aggregate step that rolls feature properties or observations up to cells.

Combined with SR-05, this gives "resample a grid onto cells and store the
values", which makes cells a common key between stores.

**SR-11, grid cells as nodes.** Generate `GridCell` nodes with `ADJACENT`
relationships for a regular latitude–longitude grid, and consider an equal-area
grid such as HEALPix, which recent km-scale climate models use for output. Cells
as nodes make graph-native spatial models possible: cellular automata for fire
spread, diffusion between neighbours, or a tipping cascade over regions. Check
any HEALPix crate against the pure-Rust rule.

## D. Global geometry

**SR-12, wide and polar features.** A feature 180° wide or more fails joins, and
the project's own globe story left Antarctica out of its join for that reason.
Split such features automatically at the antimeridian and at a polar cap, tag
the parts with the parent key, and merge results. Russia, Fiji, Antarctica and
any ocean basin need this.

**SR-13, distance and buffers at scale.** Shape-to-shape distance requires both
shapes in a box under 2° per axis within ±85° latitude, and buffers stop at
1 km. Coastal work needs "within 100 km of the coast" and "within 10 km of a
river". Use a projection centred on each pair, or geodesic distance to segments,
and lift the buffer cap with a geodesic buffer.

**SR-14, equal-area output.** Add export reprojection, with an equal-area
projection among the targets. Climate maps should be equal-area so that large
polar cells do not dominate the picture.

## E. Hazards on networks

**SR-15, raster to polygons.** Add two operations to the raster kernel:

- threshold bands, which turn "cells above 35 °C" or "depth between 0.5 and
  1 m" into polygons;
- flood fill from seed cells, which returns only the low-lying cells that
  connect to the sea. A plain threshold on elevation floods inland basins that
  the sea cannot reach.

The polygons are then ordinary features, and every existing join works on them.

**SR-16, hazard-aware routing.** The README already shows a road closure
changing a route. Make the closure come from a hazard: close or penalise the
`SEGMENT`s that intersect a polygon set, or whose sampled value passes a
threshold, for the life of one request. That gives "which hospitals lose road
access at +1 m" and "how far is the nearest cooling centre on foot" as one
command each. It combines three things spatially-relate already has, which few
other in-browser tools can combine.

## F. Several stores at once

**SR-17, helpers in the package.** Stores are independent today, and the app is
the federation layer. Four helpers would remove code every multi-store app
otherwise rewrites:

- a registry that opens stores by name, tracks which worker owns each, and
  holds the Web Lock (the web app has this in `web/src/store/lock.ts`);
- copy a label, or a query result, from one store to another by key;
- the pack loader and dumper, now in `web/src/store/pack.ts` and
  `examples/tools/dump_pack.py`, promoted into the npm package;
- a capacity meter. `status: "capacity"` exists in the types, but the browser
  session has no guard (`crates/relate-geo-web/src/session.rs`), and all stores
  in one module share one 4 GiB memory that never shrinks.

Also document opening a read-only `.rl` bundle through `openSpatial({ db })`,
since Relate 1.7.0 can open one from bytes.

**SR-18, cross-store join.** Let `geo-enrich` read the `to` side from a second
store and write relationships in the first, pointing at a foreign key. The
reference geography could then stay in one read-only store while each scenario
store holds only its own links. This is the largest proposal here and should
wait until SR-17 shows what apps need.

## G. Rendering

**SR-19, Arrow and larger pages.** `featurePage` returns typed arrays in a
layout close to GeoArrow, capped at 2,048 features, and the benchmark found it
no faster than GeoJSON. Emit real Arrow, raise the cap, and let deck.gl read the
buffers without a copy. The web app's 60,000-row GeoJSON cap per layer is the
limit this removes.

**SR-20, grids on the map.** Add a helper that turns a band window and a colour
ramp into an image or a texture, and one that returns cell keys with values as
columns for a hexagon layer. The web app has no raster layer today.

## H. Importers

**SR-21, rivers and basins.** Import a basin hierarchy with its downstream
pointer as a `FLOWS_TO` relationship. Upstream and downstream questions are then
path queries: everything upstream of a city, or every dam between a glacier and
the sea. Check the licence of the source data before shipping fixtures.

**SR-22, dataset catalogue.** Import a STAC catalogue, or the metadata of a Zarr
store, as `Collection`, `Item`, `Asset`, `Variable` and `Dimension` nodes with
extents and time ranges. The graph then answers "which datasets cover this
place, period and variable", and an observation written by SR-07 can link to
the asset it came from. `geo-inspect` should also read Zarr and GeoTIFF
metadata, including units and calendar.

**SR-23, a resolver hook and pack provenance.** Some public buckets send no
cross-origin headers on their plain URLs but do on an API route. The data
research found that Google Cloud Storage objects are readable from a browser
through its JSON API path with range requests, which needs the URL rewritten
per request. Let a caller supply a function that maps a logical URL to a fetch
request. Separately, give pack manifests fields for source, version, licence,
attribution and hash, so an imported store can say where its data came from.

## Suggested order

What this project needs first, mapped to the phases in [the plan](PLAN.md):

1. **Before the first map:** SR-01, SR-05, SR-06, and the JavaScript half of
   SR-04. These make a global field readable and a regional mean correct.
2. **For regional summaries:** SR-07, SR-08, SR-09, SR-10, SR-12.
3. **For local studies:** SR-15, SR-16, SR-13, SR-20.
4. **As the store count grows:** SR-17, then SR-19.
5. **Later:** SR-02, SR-03, SR-11, SR-14, SR-18, SR-21, SR-22, SR-23.

This project can work around every gap in app code at first: weight zonal means
itself, read Zarr in JavaScript, and write observations with its own Cypher.
Each workaround that proves useful is then a tested design to move upstream.

## Wishes for Relate itself

These are engine matters, outside spatially-relate. Details are in
[research/03-relate-engine.md](research/03-relate-engine.md).

- Release `exportBundle()` and `cloneBundleToMemory()` in the WebAssembly build.
  They are on the main branch and not in 1.7.0. Forking a scenario store and
  saving one both depend on them.
- A binary path for parameters and results. Both cross as JSON text today.
- Byte-array properties, also on main only.
- Read-only attach of a second store for queries, even without writes.
- A way to return memory, or 64-bit memory, for long sessions.
