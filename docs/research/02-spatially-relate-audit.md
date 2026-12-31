# spatially-relate audit for a browser climate-modelling app

Audited commit `8745318` (2026-12-30) of `johnymontana/spatially-relate`. This was a read-only source audit: nothing was built or run, so every "VERIFIED" item is from source and docs, not from execution. The "natural home" placements in the final section are inferences.

Workspace crates are 0.4.0, the npm package is 0.6.0, and Relate is pinned at 1.7.0. Paths below are relative to the spatially-relate checkout.

**Headline:** spatially-relate today is a vector-feature and street-network toolkit with a small, single-band, in-memory raster sampling kernel. It has no multi-dimensional array, time, or cross-store capability. Stores are independent Relate instances that can coexist in one worker.

---

## 1. Raster (`crates/relate-geo-raster`)

VERIFIED
- **Model:** one `Band` is a single 2-D affine grid (`lib.rs:35-54`). It carries `source, layer, kind (ground|surface|height|continuous|class), frame, datum, units, affine[6], pixel (center|corner), width, height, scale, offset, noData`. There is no band index, time or level axis.
- **Input:** either a row-major array (`Raster::from_array`, `lib.rs:350`) or a caller-supplied window reader (`trait Reader`, `lib.rs:222`). In JS that is `{data, valid?}` or `{readWindow({x,y,width,height,signal})}` (`browser/raster.js:32-64`). Any typed array is accepted, but every tile is copied to `Float64Array` (`raster.js:12-22`, `web.rs:30-34`).
- **No decoder in the crate.** Its dependencies are `relate-geo`, `geo` and `serde` only (`Cargo.toml`). The "COG reader" is `examples/terrain/ramp-reader.mjs`, an example that handles only "little-endian classic TIFF with one uncompressed 8-bit tile" (lines 1-3). `terrariumReader` (`browser/grid.js:132`) decodes Terrarium RGB terrain bytes supplied by the caller. `examples/terrain/tiles.mjs` stitches a custom int16 tile manifest.
- **CRS:** the frame is a string. `"WGS84"` is geographic; anything else is planar metres (`lib.rs:73`). There is no reprojection: cross-frame calls are refused (`lib.rs:80`), and "the kernel neither guesses a CRS nor applies a datum shift" (`docs/terrain.md`).
- **Global grids:** a WGS84 grid whose corners exceed |lon| 180 or |lat| 90 is rejected with "WGS84 grid crosses longitude wrap or pole" (`lib.rs:119-127`). A 0–360° longitude grid is therefore refused.
- **Operations:** `points`, `profile`, `zones`, `visibility` (`web.rs:76-95`), plus `surfaceFromHeight`. JS helpers are `cropGrid`, `registration`, `planWindows` and `terrariumReader` (`browser/grid.js`).
- **Resampling:** nearest or bilinear only (`sample.rs:13-17`). Class grids must use nearest. There is no warp, regrid or aggregate.
- **Zonal statistics** (`stats.rs`):
  - Pixel-centre-in-polygon, with optional `exclude` polygons.
  - Outputs: `included/valid/outside/coverage/validAreaM2`, then `min/max/mean/median/percentiles`, or a histogram for class grids.
  - Statistics weight each centre equally (`docs/terrain.md`, "Statistics weight each centre equally"). `validAreaM2` is ellipsoidal, but the mean is not area-weighted.
  - There is no sum, standard deviation or fractional-coverage weighting.
- **Limits** (`lib.rs:184-200`, enforced at `:245`, `:264`, `:291`):

| Limit | Default | Range |
| --- | --- | --- |
| `tileSize` | 128 | 1–2048 |
| `cacheTiles` | 8 | 1–256 |
| `maxBytes` | 64 MiB | cumulative decoded bytes at 8 B per sample, rereads included |
| `maxCells` | 1,000,000 | `u32` |

- **Result transport:** results cross the WASM boundary as one JSON string and are rebuilt into typed arrays in JS (`web.rs:55-73`, `raster.js:24-30`).
- **Measured:** 1,000 zones over 256,000 centres peaked at 65,564 KiB RSS on a debug build (`docs/terrain.md`).
- **Native:** `geo-analyze` takes the grid inline as a JSON `data` array (`docs/native-terrain.md`), with a 32 MiB request limit and a 768 KiB result limit (`extensions/geo-analyze/README.md`).
- **Raster→graph writing: ABSENT.** ADR 0042 says "No raster data is written to a spatial graph by default". `docs/terrain.md` shows the application writing its own `MERGE (m:Measurement…)` Cypher.

ABSENT (case-insensitive grep over the repo, excluding node_modules, target, generated and lockfiles)
- `netcdf`, `zarr`, `hdf5`, `grib`, `xarray`, `healpix`, `CMIP|ERA5|climate`: zero hits.
- `COG` and `geotiff` appear only in docs, the example reader, one fixture and Python notebook 17, which uses `rasterio`.
- There is no HTTP range reader for rasters and no time or level dimension anywhere.

## 2. Grids / DGGS

VERIFIED
- `crates/relate-geo/src/grid.rs` is 86 lines over `h3o 0.11`. It offers `resolution` (0–15), `cell_of(point,res)`, `parse_cell`, `parent` and `grid_disk`, and nothing else.
- **Storage path 1:** `geo-import --h3 <res>` writes an `h3r<res>` STRING property holding the cell of `loc` (`docs/conventions.md:36`).
- **Storage path 2:** `geo-enrich --predicate h3 --res N` (`extensions/geo-enrich/src/lib.rs:951-1036`) writes:
  - `(:H3Cell {key, res})` nodes;
  - `(feature)-[:IN_CELL {res}]->(cell)`;
  - `ADJACENT` in both directions, only between cells present in the data (1-ring).
- H3Cell nodes carry no `loc`, `geom` or area (`crates/relate-geo-child/src/statements.rs:205-216`), so they are not convention features and cannot take part in predicate joins.
- A feature goes to the cell of its representative point only; a large polygon lands in one cell (`docs/recipes/h3-fusion.md`, Notes).
- The h3 mode is not windowable, and it is refused in local frames.
- **`PARENT` edges are not written.** The docstring at `statements.rs:204` promises them, but the statement and `run_h3` contain none.
- **No aggregation onto cells:** aggregation is user Cypher (recipe step 2; `web/src/hexagons.ts` counts per cell and draws with deck.gl `H3HexagonLayer`).
- **Mesh:** `mesh.rs` runs Delaunay/Voronoi via `spade` in a local metric frame, unwrapping the antimeridian, and writes `ADJACENT {distanceM}`.
- `browser/grid.js` is raster-grid helpers, not a DGGS.

ABSENT: polygon→cells (polyfill), cell boundary/area/children/compaction, S2 (the historical research doc only lists it as an idea), HEALPix, and any lat-lon regular-grid-as-nodes generator.

## 3. Global-scale geometry

VERIFIED
- **Seam** (`crates/relate-geo/src/seam.rs`): a feature wider than 180° is tried shifted by +360°. If it is still ≥180° wide the join fails with "ambiguous WGS 84 extent… Split into smaller features" (`seam.rs:35-37`). RFC 7946 antimeridian cuts are dissolved by a union. See ADR 0048.
- **Measures** (`measure.rs`): Karney geodesic length, area and perimeter via `geographiclib-rs`. A ring enclosing more than a hemisphere is measured as its complement (`:120-126`).
- **Point distance, kNN and dwithin** use a unit-sphere R-tree and are "right at any latitude and across the antimeridian" (`index.rs:1-11`).
- **Full-geometry distance** (`dwithin --geometry`) uses a local equirectangular projection. The combined box must be ≤2° per axis, within ±85° latitude, with ≤0.9% scale change; otherwise only intersection (distance 0) is answered (`measure.rs:52-64`).
- **DE-9IM predicates** run on straight segments in lon/lat degrees (`predicate.rs`, `geo::Relate`). Overlay intersections "use straight segments in source coordinates" (`docs/terrain.md`).
- **Other limits:** corridors refuse the antimeridian or a pole (`linear.rs:282`); buffers are capped at 1,000 m (`docs/derivatives.md`).
- **CRS** (`crs.rs`): import-only reprojection to WGS 84 through `proj4rs` and `crs-definitions`. EPSG codes must fit `u16`. `.prj` WKT goes through the vendored `proj4wkt` 0.2.0. There are no datum grid shifts and no export reprojection.
- **Globe story:** `web/src/tours/borders.ts` with the pack `web/public/stores/borders` (0.3 MB). It holds 177 Natural Earth 1:110m countries and 314 `TOUCHES {sharedBoundaryM}` relationships. Antarctica was excluded from the join "because it wraps the pole" (`borders.ts`, step 2). The globe is MapLibre `setProjection({type:"globe"})` (`web/src/main.ts:2606-2610`), and a tour step can set `globe: true`.

## 4. Temporal

VERIFIED
- The convention has no time, validity or version property on features (`docs/conventions.md`, node-property table).
- Time exists only in three places:
  - GTFS timetables (`StopTime`, `RIDE`/`WAIT`; `web/src/time.ts` has the service-day clock scrubber, the deck.gl `TripsLayer` and the space-time cube).
  - GPX timestamps, kept out of implicit input (ADR 0057).
  - A source-history ledger with half-open validity intervals, held outside the graph in a Python SQLite file (ADR 0052, `docs/recipes/source-history.md`).
- Packs can round-trip engine temporals: `datetime|localdatetime|date|time|localtime` (`examples/tools/dump_pack.py:79`, `web/src/store/pack.ts:33-35`).
- `geo-import --attach` sets table columns on existing nodes by key. It handles wide tables only ("does not aggregate, pivot or join many rows to one feature"), reads local CSV only, and "the browser bridge refuses the flag" (ADR 0074).

ABSENT: time series, time-windowed queries, as-of reads, change-over-time primitives.

## 5. Remote data

VERIFIED
- **Native** (`crates/relate-geo-io/src/remote.rs`): only GeoParquet is read remotely, by synchronous `ureq` range requests against `https://` objects or anonymous public `s3://` objects and prefixes. It fetches the footer, then bbox-pruned row groups, with merged ranges. A read without a clip is refused unless `allow_full_remote` is set. `az://` and `gs://` are refused.
- **Native cache:** an opt-in disk range cache via `RELATE_GEO_RANGE_CACHE`, 64 MiB by default (`remote/disk.rs`).
- **"STAC" is not a STAC client.** `remote/stac.rs` reads only Overture's `stac.overturemaps.org/<release>/collections.parquet` as a pruning index, capped at 8 MiB, and follows no URL outside the release prefix. There is no STAC search and no raster assets.
- **Browser** (`crates/relate-geo-web/src/remote.rs`, `urls.rs`): GeoParquet by `fetch` range requests, 8 in parallel with 3 attempts. GeoJSON, CSV, FlatGeobuf, GeoPackage and GPX are fetched whole. A remote shapefile is refused.
- **Browser budgets:** `maxTransferBytes`, `maxDecodedBytes`, `maxFeatures`; a `RangeCache` (16 MiB default, needs a strong ETag); a 192 MiB compressed-range cap for Overture transportation and divisions (`docs/browser-imports.md`, ADR 0032).
- **CORS** must expose Range and Content-Range, plus ETag and If-Range for cache reuse. Access is anonymous only.
- **Formats:** reads are listed in `docs/source-matrix.md`. Writes are GeoJSON, GeoJSONL, CSV and GeoParquet natively; the browser exports text only and refuses GeoParquet (`extensions/geo-export/README.md:104`). FlatGeobuf is read-only.

## 6. Multi-store / runtime

VERIFIED
- **`openSpatial()`** (`browser/index.js:38-141`): each call makes a new in-memory `RelateDb`, opens `opfs://name` (`[A-Za-z0-9_-]{1,64}`), or borrows `{db}`. One engine and one bridge WASM instance are initialised at module level (`:24-35`). Operations are serialised per handle.
- OPFS needs a dedicated worker and one writable owner. `readOnly` opens are supported (`browser/README.md:226-252`).
- The "two database" example (`browser/example/example.js:24`) runs the same import and join in two independent stores.
- **Web app:** a `Map<string, RelateDb>` in one worker with a single `current` store (`web/src/store/worker.ts:77-78, 251-272`). OPFS names are `showcase-<id>` and `spatial-web-import`. Tab ownership uses one Web Lock plus a BroadcastChannel handover (ADR 0030, `web/src/store/lock.ts`).
- **Packs (ADR 0016):** `manifest.json` plus one JSONL part (optionally gzip) per label set and per (start label, type, end label).
  - Loaded through `execute` with `UNWIND $rows … CREATE` in batches of 2,000.
  - Parts load on demand, by the labels and types a statement names.
  - The loader lives in `web/src/store/pack.ts` and the dumper in `examples/tools/dump_pack.py`. Neither is part of the npm package.
- **Cross-store query, copy, attach, federation: ABSENT.** ADR 0016 says "Cypher cannot join across them" and that a snapshot-from-bytes engine API was "not available". Grep finds no snapshot, export or import engine call in `browser/` or `web/src`.
- **Capacity:** `status: "capacity"` exists in the types (`browser/index.d.ts:49`), but the browser session has no capacity guard (`crates/relate-geo-web/src/session.rs:5-9`, "no wire caps on this surface"). The native guard is ADR 0003 (`--logical-graph-size-limit`).
- **Measured, browser:**
  - pdx store: 157,403 nodes and 304,059 relationships took 42 s and 554 MB of WASM memory in Node (relate-wasm 1.2.0).
  - The pack is 23 MB in 26 parts; first open took about 9 s (39,000 nodes) and reopen about 4 s (ADR 0016).
  - WASM assets: engine 17.3 MB (5.8 MB gzip), bridge 11.1 MB (3.9 MB gzip), raster 0.53 MB (`examples/performance/pages-results.md`).
  - The field viewer marks the full Portland store "Unsupported" (`examples/field/QUALIFICATION.md`).
- **Measured, native** (`docs/benchmarks.md`):
  - 957,033 relationships from a `dwithin` join in 52 s at 412 MB.
  - 360,000 junctions and 1.44 M arcs in 146 s.
  - 2.6 M StopTime nodes and 7.9 M relationships in 341 s, with a 6.4 GB host peak.

INFERENCE: all stores opened in one worker share one wasm32 linear memory, so the 4 GiB ceiling is shared. One worker per store would isolate memory, but OPFS still needs one owner per database.

## 7. Rendering transfer

VERIFIED
- `store.featurePage()` (`crates/relate-geo-web/src/columns.rs`, `crates/relate-geo-child/src/columns.rs`) returns owned typed arrays: `coordinates` (interleaved xy, Float64Array); `ringOffsets`, `partOffsets`, `featureOffsets` (Uint32Array); `types` (Uint8Array); `keys`; and per-attribute `{valid, values}`. All-numeric columns become Float64Array.
- With `join` it also returns `sources`, `targets` and `distanceM`. `transferList(page)` supplies the buffers for `postMessage`.
- Page limits: 256 targets by default, 2,048 maximum; 64 scalar properties; 1 M positions; 65,536 associations. Attributes must be scalar ("columns accept only scalar properties", `columns.rs:18`). The cursor is by key.
- The layout resembles GeoArrow offsets but is not Arrow IPC. Grep finds no Arrow output in the browser API.
- Benchmark: pages were 215 KB against 462 KB of GeoJSON for 1,024 polygons, and were not faster (`docs/column-benchmark.md`).
- The web app itself sends GeoJSON features from the worker, capped at 60,000 rows per layer (`web/src/store/layers.ts:15`, ADR 0030).

## 8. Operations available

VERIFIED
- **`geo-enrich` predicates:** `intersects, touches, within, contains, overlaps, crosses, covers, coveredBy, equals, dwithin, knn, h3, delaunay, voronoi, match, facts`. Measured properties are `overlapAreaM2, overlapFraction, sharedBoundaryM, distanceM`.
- **`geo-route` modes:** `pairs, waypoints, alternatives, match-track, isochrone, snap, matrix, nearest-facility, transit, access`.
- **`geo-analyze` operations:** `buffer, union, clip, difference, simplify, corridor, substring, project, overlay, overlay-windows, interior-metres, assess-crossing, points, profile, zones, visibility, surface-from-height, feature-page`.
- **In the browser:** nine commands run through `store.run`/`plan`. The analyze operations are typed methods instead: `deriveGeometry`, `corridor/substring/project`, `overlay/overlayWindows/assessCrossing`, `featurePage`, and the `/raster` entry point. There are also `/local` (graph-free join, proximity, partition) and `/analysis` entry points.

## 9. Web app (`web/`)

VERIFIED
- **Stack** (`web/package.json`): maplibre-gl ^6.19, deck.gl ~9.4 (core, layers, geo-layers, and the maplibre interleaved overlay), `@neo4j-nvl/base` 2.1 for the graph view, d3-force, pmtiles 4.5 with `@protomaps/basemaps`, `@mlc-ai/web-llm`, Vite 6.
- **Reusable pieces:**
  - `scale.ts`: five quantile classes or seven categories, one scale driving both paint and legend (choropleth).
  - `map.ts:594`: fill-extrusion `heightBy`.
  - `deck.ts`: interleaved overlay that works on the globe.
  - `tours.ts`: declarative steps with prose, query, highlight, view, globe, show/hide, style and tool.
  - `share.ts`: view, layers and query in the URL hash.
  - `time.ts`: clock scrubber and play.
  - `schema.ts`: schema-as-layer-control and run lineage.
  - `morph.ts`, `hexagons.ts`.
  - `agent.ts`: in-tab WebLLM with schema-constrained JSON actions `cypher|show_layer|fly_to|reach|answer`, read-only (ADR 0018).
  - `store/lock.ts`, `store/pack.ts`.
- ABSENT in `map.ts`: raster, heatmap or image layers. Only fill, line, circle, symbol and fill-extrusion are used.

## 10. Limits, deferrals, rules

VERIFIED
- **README "Limits":** no OSM multipolygon or boundary relations; no datum shifts; remote reads are anonymous only; FlatGeobuf is read-only; the browser exports text only.
- **Deferred:** contraction hierarchies and `geo-enrich-py`.
- **Experience plan "Not built"** (`relate-spatial-experience-plan.md:83+`): store picker with capacity meter, bivariate legend, query workspace, a store export loadable as a story.
- **ADR status:** most ADRs are "proposed · maintainer review pending" yet implemented (`docs/adr/README.md`).
- **Rules that constrain new features:**
  - An ADR is required for a convention change, a non-pure-Rust dependency, or a new network or filesystem capability.
  - Dependencies must be pure Rust. Existing exceptions are bundled SQLite, `ring` and `zstd-sys`.
  - Cypher lives only in `crates/relate-geo-child/src/statements.rs`.
  - Writes `MERGE` on `key` and go through `Session::write`.
  - Each label holds one coordinate space.
  - Every manifest flag must be documented.

## 11. Relate engine facts visible here

VERIFIED
- **Pins:** `relate-wire` tag `v1.7.0` (`Cargo.toml`); `@relate/relate-wasm` 1.7.0 (`browser/package.json`, `web/package.json`).
- **API as used:**
  - `init({module_or_path})`
  - `new RelateDb(readOnly, "ontology", engineOptions)`
  - `await RelateDb.open("opfs://name", readOnly, "ontology", engineOptions)`
  - synchronous `db.execute(cypher, paramsJson|null, {readOnly})`, returning a JSON-string envelope `{columns, rows, stats, error}`
  - `db.free()`
  - `engineOptions` is passed through opaquely; its keys are not documented in this repo.
- **Features relied on:** `CREATE INDEX` (range) and `CREATE POINT INDEX`; `point()`, `point.distance`, `point.withinBBox`; `id(n)` paging; `UNWIND $rows`; `MERGE`; `properties()`.
- **Property types:** POINT (SRID 4326 and Cartesian 7203), STRING (WKT), `LIST<FLOAT>` (bbox), and temporals.
- **Ontology preview:** `CALL db.ontology.get('json')` and `db.ontology.set($doc)`, one document per database (`browser/metadata.js`).
- **Markdown snapshot format:** used natively for the ADR vault (`relate query --database docs/adr --snapshot-format markdown --read-only`).
- **Engine limits recorded:**
  - "has no spatial join" (`docs/concepts.md:6`).
  - Native per-call caps of 1,000 rows and 8 MiB (`docs/conventions.md:182`).
  - The host re-scans per page on `id(n)` paging (`docs/benchmarks.md:72`).
  - Host memory "follows the size of the store".
  - Relationships have no key to merge on (ADR 0016).
- **Not used here:** vector and full-text indexes are mentioned only in the historical research doc (relate v0.16.1). The web app's name search is "a scan, not a full-text or vector index".
- No maximum property size or store size is stated anywhere in this repo.

---

## Gaps for a climate-modelling app

Placement and the dependency assessments below are inferences from the repo layout and rules. Whether any named crate actually satisfies the pure-Rust rule was not checked.

| Gap | What is missing or weak today | Natural home |
| --- | --- | --- |
| **Gridded time-series data (NetCDF/Zarr/COG)** | No decoder; one 2-D band; no time or level axis; f64-only tiles; 0–360° grids rejected; no raster range reads. | A new reader crate beside `relate-geo-raster` implementing `Reader`, so the kernel stays dependency-light (ADR 0042 deliberately excludes transport). Range transport would reuse `relate-geo-io/src/remote.rs` and `relate-geo-web/src/remote.rs`. Extend `Band` with dimension selectors. Zarr and COG look feasible in pure Rust; blosc and NetCDF4/HDF5 are C libraries and need ADR exceptions. A JS `TileReader` in `browser/grid.js`, like `terrariumReader`, is the lowest-friction first step. |
| **Zonal statistics onto admin/H3 polygons** | Zones are passed as WKT lists and results come back as JSON. Nothing is written. The mean is unweighted, there is no sum or standard deviation, and coverage is pixel-centre only. | Area- or fraction-weighted statistics in `relate-geo-raster/src/stats.rs`. A writing path as a new extension (or `geo-enrich` mode) with statements in `statements.rs`, merging keyed `Measurement` nodes. Needs an ADR, since it reverses ADR 0042's "nothing written". |
| **Global equal-area grids** | H3 point-to-cell only. No polyfill, cell geometry or area, or `PARENT` edges. Cells lack `loc`/`geom`. No lat-lon cell generator, S2 or HEALPix. | `crates/relate-geo/src/grid.rs` plus `geo-enrich` h3 mode. Giving H3Cell a `loc`/`geom` is a convention change (ADR). `h3o` already offers the needed primitives. |
| **Temporal properties** | No time on features; `--attach` is wide-table, CSV and native only. | `docs/conventions.md` plus a new ADR (major version). Writers in `statements.rs`. A long-format attach in `extensions/geo-import`, enabled in `relate-geo-web`. |
| **Multi-store coordination** | Independent handles only. No cross-store query, copy or snapshot. The pack loader is app code. Browser has no capacity guard or meter. | `browser/index.js` for a store registry, copy-label-between-stores and a capacity probe. Promote `web/src/store/pack.ts` into the npm package. A federated or streamed join belongs in `crates/relate-geo-web`. |
| **Large-array numerics** | Tile copies to f64; JSON result strings; `maxCells` and 64 MiB defaults; no map algebra, regrid or reduce-over-time. | `relate-geo-raster` (generic sample types, typed-array results in `web.rs`) or a separate numerics WASM module. Keep arrays out of the graph: the engine stores strings and lists, and memory follows store size. |
| **Global-extent correctness** | Features ≥180° wide fail joins. Polar caps were excluded even in the project's own demo. Full-geometry distance is limited to ≤2° and ±85°. Predicates are planar in degrees. Buffers are capped at 1 km. Area is taken as the complement beyond a hemisphere. | `relate-geo/src/seam.rs`, `measure.rs`, `predicate.rs` (spherical or geodesic predicate mode, automatic splitting). Export CRS and equal-area projections in `crs.rs`. |
| **Rendering transfer** | `featurePage` is vector-only, scalar attributes, at most 2,048 features per page, not Arrow. No raster-to-texture path. The web app caps layers at 60,000 GeoJSON rows. | `relate-geo-child/src/columns.rs` and `relate-geo-web/src/columns.rs` for Arrow or GeoArrow IPC and larger pages (`arrow-array` is already a dependency). A grid-to-`ImageBitmap` or deck.gl BitmapLayer helper in `browser/raster.js`. |
