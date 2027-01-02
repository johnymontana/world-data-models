# Spike 4: a prebuilt read-only bundle

The browser run on **2027-01-02 UTC** used commit `7b5204a2ea26`
and headless Chromium 153.0.8010.12 on a Linux x64 VM with an
Intel Xeon Platinum 8573C (5 logical CPUs, quota of 4 CPUs).
The harness used Node 22.24.0, `@relate/relate-wasm` 1.7.0 and
the base path `/world-data-models`.

Both reference stores opened from `.rl` files in the tab. The
[original native atlas checks](#native-atlas-build) ran separately in Node.
The app has used the native bundle since the
[warming map](../features/warming-map.md).

- Builder: [`pipeline/build_bundle.py`](../../pipeline/build_bundle.py)
- Bundles: `app/static/bundles/knowledge.rl`, `app/static/bundles/atlas.rl`, each with a `.json` build report
- Check: `s4` in [`app/spikes/multi-store.mjs`](../../app/spikes/multi-store.mjs); numbers in [`02-multi-store.results.json`](02-multi-store.results.json) under `bundle`
- Native atlas: [`pipeline/build_atlas.sh`](../../pipeline/build_atlas.sh) builds `app/static/bundles/atlas-native.rl`; [`pipeline/check_atlas_bundle.mjs`](../../pipeline/check_atlas_bundle.mjs) checks it; numbers in [`04-bundle.native-atlas.results.json`](04-bundle.native-atlas.results.json)

## The question

The plan ships reference stores as `.rl` files opened with
`RelateDb.openBundle(bytes)`. The browser build of the engine reads a JSON or
Markdown checkpoint and has no Parquet codec, and a native store writes Parquet
by default, so a bundle has to be republished before a browser can open it. The
documented way is the CLI: `relate clone --to-snapshot-format json`.

The CLI could not be downloaded in this environment (release downloads from
github.com return 403), and no attempt was made to get around that. The first
part of this spike therefore went without the CLI. Later the CLI was built
from source, which is what the native atlas build below uses.

## What was tried

The `relate-db` wheel from PyPI, version 1.7.0, the same engine version the app
pins. It installed with `uv pip install relate-db==1.7.0` into a virtual
environment (a 14.9 MiB download; the native library is 44 MB).

Its `relate.Database` class has what the CLI route needs:

| Step | Call |
| --- | --- |
| Create a single-file store | `relate.Database("native.rl", create="must_not_exist")` |
| Load it | `db.execute("UNWIND $rows AS row …", {"rows": [...]})` |
| Checkpoint and close | `db.close()` |
| Republish with a JSON checkpoint | `relate.Database.clone_from_bytes(bytes, "out.rl", to_snapshot_format="json")` |
| Verify | `relate.Database.open_bytes(bytes)` then compare counts |

`build_bundle.py` does exactly that from a format-1 pack, using the same load
statements as the in-browser pack loader, and writes a small report (bytes,
sha256, counts, the pack's licence and sources) next to the bundle.

```sh
uv venv .venv && uv pip install --python .venv/bin/python relate-db==1.7.0
.venv/bin/python pipeline/build_bundle.py app/static/packs/knowledge app/static/bundles/knowledge.rl
```

## Result

Check `s4` ran in a fresh browser context with `?knowledge=bundle`.
The two Node checks below are earlier probes. The original build test also
found that building the same pack twice gave the same SHA-256.

| Finding | Evidence |
| --- | --- |
| `knowledge` opens with `openBundle` | Counts match the pack (277 nodes and 669 relationships). The 7 CMIP7 marker codes came back in order. |
| A region query returns from a bundle (the plan's exit test) | In `atlas.rl`, the query for region `MED` and its group returned Mediterranean, Europe-Africa, Land-Ocean. |
| Schema travels with the bundle | 11 constraints present after opening `knowledge`, none created in the tab |
| The handle is read-only by construction | `CREATE` is refused: `WriteOnReadOnlyAccessDatabase` (Node) |
| The codec matters | A bundle written by a default native open is refused: `parquet snapshot codec is not compiled into this build` (Node) |
| Recovery works | After an injected trap the reference worker recovered in 435.5 ms. Reopening `knowledge` from its bundle took 108.7 ms. |

### Size and open time against the JSON-seed route

Each route had one cold start in Chromium. The pack size is the sum of
its data files, as recorded in the manifest.

| `knowledge` | Bundle | Pack (JSONL, seeded by `UNWIND`) |
| --- | --- | --- |
| Bytes | 274,432 | 218,453 |
| Bytes with gzip -9 | 45,145 | unmeasured |
| Time to open, including fetch and verification | 152 ms | 1888.5 ms |
| Navigation to all stores ready | 2120.9 ms | 4057.1 ms |

The pack time includes 82.3 ms to open the empty store,
769 ms to fetch and verify the files and 1037.2 ms to load
them. The bundle time includes downloading and checking the `.rl` file.
The page fetches its build report separately. The navigation times include
the other stores and the engine startup.

The Stores page opened `atlas-native.rl` in 162.3 ms on the first visit.
Check `s4` opened `atlas.rl` separately in a worker that was already running.
That 53,248-byte bundle comes from the placeholder pack and took
28.1 ms to fetch, verify and open. This run did not time seeding
the atlas pack.

### Earlier comparison in Node

The larger graph had 50,000 nodes and 100,000 relationships.

| | Bundle | Pack |
| --- | --- | --- |
| Bytes | 13.49 MB | 6.28 MB |
| gzip -9 | 1.43 MB | 1.01 MB |
| Until queryable | 1.6–1.8 s | 10.3 s |
| Wasm memory afterwards | 141 MiB | 189 MiB |
| Native build time | 11 s | |

In that Node test, opening the bundle took about a sixth of the time and
used about a quarter less memory, for about 40 % more compressed bytes.

## What this means for the plan

1. **Reference stores should ship as bundles**, built by `pipeline/` in CI with
   the pinned `relate-db` wheel. The CLI is not needed for this. A store that
   needs spatially-relate (geometry, spatial joins) needs the CLI and the
   extensions in CI as well.
2. **Keep the pack as the source of truth.** A pack is reviewable text; the
   bundle is derived from it and records the pack's sha256 in its report. The
   runtime keeps both routes: `defaultStores` takes an optional bundle, and the
   Stores page uses it with `?knowledge=bundle`. By default the page opens
   `knowledge` from the pack and `atlas` from its native bundle.
3. **Pin the wheel to the engine version.** The bundle format moves with the
   engine; the report records the version that wrote it.
4. **Verify the download.** The runtime checks the bundle's sha256 against the
   report before handing the bytes to the engine.

## Native atlas build

> **Update, 2027-01-01.** The bundle in the repository is newer than the one
> measured below. spatially-relate f7724ad joins regions that circle the globe, so
> all 58 take part. The build also links nine pairs whose published outlines overlap
> by a sliver, for which `touches` is false. The bundle now has 174 `TOUCHES`, 232
> relationships in all, and the same size (430,080 bytes; 112,984 with gzip -9). Two
> builds gave the same sha256, and all ten checks pass. Item 2 under "What did
> not work" is resolved. The report records the spatially-relate commit and no
> longer calls the bundle a placeholder: it holds the published regions.

Added 2026-12-31, once a Relate CLI was available. The plan's wording for this
spike is to build `atlas` natively with spatially-relate and then convert it.
This section does that for the 58 IPCC AR6 WGI reference regions, with their
real outlines (21,590 vertices) in place of the seed pack's corner polygons.

### Tools

| Tool | How it was obtained |
| --- | --- |
| Relate CLI 1.7.0 | Built from source at the `v1.7.0` tag of `relatedb/relate` with the toolchain the repository pins (Rust 1.99.1): `cargo build --release --locked -p relate-cli --bin relate`, default features, which is the release binary's set. 12 min 25 s on 4 cores beside another build; 51.8 MB |
| spatially-relate 0.4.0 extensions | Built from a checkout (`cargo build --release --locked`, the ten packages, Rust 1.100.1) and installed with `relate extension install <name> --from dist/<name>` |

The CLI looks for extensions under `$XDG_CONFIG_HOME/relate/extensions`, so
setting `XDG_CONFIG_HOME` keeps an install out of `~/.config`. The build script
takes that directory as `SPATIAL_CONFIG_HOME`.

### What the build does

```sh
RELATE_BIN=/path/to/relate SPATIAL_CONFIG_HOME=/path/to/config pipeline/build_atlas.sh
node pipeline/check_atlas_bundle.mjs
```

| Step | Command | Result |
| --- | --- | --- |
| Import | `relate run geo-import IPCC-WGI-reference-regions-v4.geojson --label Region --key Acronym --strict` | 58 `:Region` nodes, none skipped. Each has `key`, `loc` (a WGS 84 point), `geom` (WKT), `geomType`, `bbox`, `srid`, `areaM2`, `perimeterM` and the source columns. A range index on `key` and a point index on `loc` |
| Adjacency | `relate run geo-enrich --from Region --predicate touches --props sharedBoundaryM` with a filter on both sides (below) | 149 `TOUCHES` relationships among 54 regions (55 took part in the join) |
| Pack names | Plain Cypher through `relate query` | `name`, `acronym`, `surface`, `scheme`; 14 `:RegionGroup` nodes and 58 `IN_GROUP`, so the seed pack's region query works unchanged |
| Republish | `relate clone --to-snapshot-format json store atlas-native.rl` | One file with a JSON checkpoint |
| Report | `atlas-native.json` | Size, sha256, counts, source revision and checksum, licence and attribution, the two run summaries |

The whole build takes about 0.5 s.

### Result

**It works.** A store written by spatially-relate's native import republishes
to a JSON checkpoint and opens with `RelateDb.openBundle`. Point values and
the point index come through. Measured in Node 22 with the packages the app
installs (`@relate/relate-wasm` 1.7.0, `@johnymontana/spatially-relate` 0.6.0),
five runs:

| Finding | Evidence |
| --- | --- |
| The bundle opens in the browser engine | 72 nodes, 207 relationships, as the report says. A `CREATE` is refused: `WriteOnReadOnlyAccessDatabase` |
| Region lookup | `MATCH (r:Region {key: "MED"})-[:IN_GROUP]->(g)` returns Mediterranean, Europe-Africa, Land-Ocean; `areaM2` gives 7.339 million km² |
| Indexes travel | `Region_key` (RANGE) and `Region_loc` (POINT) are present after opening |
| Adjacency | MED touches SAH, WCE, NAO, WCA, ARP and EEU, with shared boundary lengths (4,155 km with SAH; a corner only with EEU) |
| Spatial Cypher on the stored point | `point.distance(r.loc, point({longitude: 12.5, latitude: 41.9}))` ranks MED, WCE, SAH |
| Which region contains a point | 12 test points resolve to the expected region, among them points either side of the antimeridian and in the three circumpolar regions. A Cypher filter on the stored `bbox` picks 1 or 2 candidates; an exact test on the stored WKT decides |
| The regions tile the globe | 5,000 random points each fall in exactly one region. The stored areas sum to 510.10 million km² |
| spatially-relate's browser build reads the bundle | `openSpatial({ db, ontology: false })` over the read-only handle: `geo-describe` reports `:Region` as following the convention; a `geo-enrich` `touches` dry run recomputes 149 pairs from the stored WKT, the number the native build stored |
| The build is reproducible | Three builds, one from a fresh clone of the source, gave the same sha256 |

| | Native atlas | Seed-pack atlas (`atlas.rl`) |
| --- | --- | --- |
| Elements | 72 nodes, 207 relationships | 72 nodes, 58 relationships |
| Geometry | 21,590 vertices, 349 kB of WKT | corner points only |
| Bytes | 430,080 | 53,248 |
| gzip -9, command line | 112,738 | 3,738 |
| `openBundle`, first open | 44–99 ms | |
| First query after it | 39–66 ms | |
| Open plus a lookup, engine warm (median of 20) | 3.5–13.7 ms | |
| Engine memory, before and after opening | 18.13 → 20.38 MiB | |
| Point in region, 5,000 random points after the 12 below, average per point | 0.4–0.7 ms | |
| Point in region, first 12 named points, average per point | 8.3 ms (one run) | |

The two point-in-region rows are `randomPointMs` and `pointInRegionMsPerProbe`
in the results file. The second covers the first calls of the test, so it
includes planning the query and reading the outlines. That file holds one run,
and its `gzip9` (111,464) is smaller than the figure above because Node's zlib
made it, not the `gzip` command.

For scale, the source GeoJSON is 695,765 bytes, 126,161 with gzip -9, so the
bundle costs less on the wire than the file it was made from.

### What did not work, or needs care

1. **`--validate` rejects seven regions.** RAR, EAN, ARO, NPO, EPO, SPO and
   SOO, the ones that reach the antimeridian or go round a pole, fail the 2D
   topology check (`invalid_geometry`). The build imports without
   `--validate`; the tiling check above is the evidence that the stored shapes
   are right.
2. **Pair joins refuse a feature at least 180° wide.** `geo-enrich` stops at
   EAN (`ambiguous WGS 84 extent`). The build leaves EAN, ARO and SOO out of
   the `touches` join with `--from-where` and `--to-where`, so those three
   have no `TOUCHES`, and neither does WAN, whose only neighbours they are.
   The report lists them. Complete adjacency needs those three split into
   narrower features before import.
3. **The stored `bbox` of a circumpolar region misses a sliver.** For EAN it
   is `[0.068, -90, -0.220, -64]`: it wraps, and leaves out 0.29° of longitude
   around 0. A point at longitude 0 in Antarctica fails a plain bbox test. The
   check treats a wrapping bbox at least 180° wide as covering every
   longitude. This is worth raising with spatially-relate.
4. **No "what is here" call in the browser package.** Its containment test is
   the `within` join, which needs the query points stored as features, so it
   needs a writable store. On a writable in-memory copy of the regions (45–78 ms
   to make) the join answers 12 points in 12–48 ms, correctly, for the 55
   narrower regions only. The package's store-free `join` with a radius of 0
   was refused for most regions (`outside local distance domain`). So the
   check does the exact test itself: `fromWkt` from the package, then an
   even-odd ring test in longitude and latitude, about 15 lines. That plane
   is where the regions are defined, so the test is exact for them. It would
   not be for outlines whose edges are meant as great circles.
5. **H3 cells were not added.** `geo-enrich --predicate h3` puts each feature
   in the one cell of its representative point, which says nothing about a
   region of millions of km². Cells that cover a polygon are not something
   spatially-relate writes yet.
6. **Run records make a bundle differ on every build.** spatially-relate
   stores a `:GeoImportRun` node per run with an id and timestamps. The build
   removes them and puts the run summaries in the report; `KEEP_RUN_RECORDS=1`
   keeps them.
7. **No uniqueness constraint on `Region.key`.** `geo-import` merges on `key`
   and creates a range index, not a constraint. The seed-pack bundle has one.

## Not done, and why

- **Points and temporal values in a pack.** `build_bundle.py` loads property
  maps as JSON, so a pack that needs `point()` or `date()` values needs a
  rebuild step in the loader, the same gap the in-browser loader has. The
  native route does not have this gap: `loc` is a stored point.
- **A bundle in a browser at a realistic size.** The large comparison above ran
  in Node.
- **`cloneBundle` into OPFS** (a writable copy of a bundle) was not tried. It
  is the browser's way to the writable store that item 4 above needs; Node has
  no OPFS.
