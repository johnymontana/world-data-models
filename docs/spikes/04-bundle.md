# Spike 4: a prebuilt read-only bundle

Both reference stores opened from `.rl` files in the browser. The Stores
page normally uses the native atlas and seeds knowledge from its pack.
The bundle profile opens knowledge from `knowledge.rl` as well.

Both runs used local commit `abc2e5f26681`. Its Git tree
`f8df43d1fdaa6289f28451e61bbf4c4b23b07cf0` is the tree of
[the published revision](https://github.com/johnymontana/world-data-models/commit/e72222cb8c4d8b65eb5e7cfb2fa46d7cf65eae0c).
Both measurements ran on the same otherwise idle
Linux x64 machine with an Intel Xeon Platinum 8573C. Node saw 5 logical
CPUs. The container limits were 4 CPUs and 16 GiB of memory.
The harness ran headless Chromium 153.0.8010.12 with Node 22.24.0 and
`@relate/relate-wasm` 1.7.0. Vite served the production build locally
at base path `/world-data-models`. Routes below are relative to that base.

| Run | Started (UTC) | Raw results |
| --- | --- | --- |
| First | 2027-01-02T01:55:34.446Z | [`02-multi-store.first.results.json`](02-multi-store.first.results.json) |
| Second | 2027-01-02T01:58:17.957Z | [`02-multi-store.results.json`](02-multi-store.results.json) |

Browser ranges give the minimum and maximum of these two runs. Equal
timings at the recorded precision have the same value at both ends.

All 19 checks of the [multi-store harness](../../app/spikes/multi-store.mjs)
passed in each run. [Spike 2](02-multi-store.md) gives the commands and
compares memory with the existing budgets. The [native atlas build](#native-atlas-build)
and earlier Node measurements below date from the original spike.

- [`pipeline/build_bundle.py`](../../pipeline/build_bundle.py) builds
  `knowledge.rl` and `atlas.rl` with their JSON reports under `app/static/bundles/`.
- [`pipeline/build_atlas.sh`](../../pipeline/build_atlas.sh) builds
  `atlas-native.rl`. The [Node checks](../../pipeline/check_atlas_bundle.mjs)
  have their own [raw results](04-bundle.native-atlas.results.json).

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

Each run used three fresh browser contexts, called profiles in the results.

| Profile | Route | What it measured |
| --- | --- | --- |
| Default | `/stores` | Open `atlas-native.rl`, seed `knowledge` from its pack and fork `knowledge` with the button. This profile also ran the reload, failure, handover and load tests. |
| Bundle | `/stores?knowledge=bundle` | Open `knowledge.rl` and the native atlas. Check `s4` then opened the sample `atlas.rl` in the running worker and tested recovery. |
| Fallback | `/stores` | Playwright returned HTTP 404 for `bundles/atlas-native.json`. The page seeded the placeholder atlas pack. The harness called `fork('atlas')` on the coordinator in the page. |

Playwright routing disables the HTTP cache in the fallback profile.
The knowledge fork includes the button click and the wait for the ready
row. The atlas fork times the coordinator call alone. The native atlas
contains points that a JSON fork cannot carry.

### Knowledge in Chromium

Check `s4` returned all 7 CMIP7 marker codes in order and found 11
constraints in the bundle. The counts matched the pack with
277 nodes and 669 relationships. After an injected trap the reference
worker recovered in 335.5–349.1 ms. Reopening `knowledge.rl` itself
took 69.4–80.9 ms.

The JSON section `bundle` records the two ways to open `knowledge`.
`bundleRoute` comes from the bundle profile. `packRoute` reuses the
knowledge timings from the default profile's first visit.

| Measurement | Bundle profile | Default profile (JSONL pack) |
| --- | --- | --- |
| Bytes | 274,432 | 218,453 |
| Bytes with gzip -9 | 45,145 | unmeasured |
| `knowledge`, from fetch to queryable | 215.0–246.9 ms | 1,624.1–1,796.4 ms |
| Navigation to ready | 2,324.4–2,618.1 ms | 3,634.3–3,826.8 ms |

The pack size comes from the manifest's total for its data files. The
pack time combines 30.8–81.7 ms to open an empty store, 699.9–838.7 ms to
fetch and verify the pack and 754.6–1,014.8 ms to load its rows. The range
uses the sum of those phases within each run. For the bundle, the
worker adds the time to download and verify the file to the open time.
The page fetches the build report separately. Navigation includes engine
startup and all three stores. In the default profile the subsequent
knowledge fork took 1,636.8–2,104.3 ms from the click to the ready row.

### The three atlas measurements in Chromium

| Profile and source | Graph | Fetch, verify and open or seed | Raw field |
| --- | --- | --- | --- |
| Default, `atlas-native.rl` | 72 nodes and 232 relationships | 187.1–188.3 ms | `timings.coldBoot.stores.atlasNative.openMs` |
| Bundle, `atlas.rl` | 72 nodes and 58 relationships | 14.5–17.7 ms | `bundle.atlasBundle.fetchVerifyAndOpenMs` |
| Fallback, sample pack | 72 nodes and 58 relationships | 559.0–613.1 ms | sum of `openMs`, `seedFetchMs` and `seedLoadMs` in `timings.coldBoot.stores.atlas` |

The [native build report](../../app/static/bundles/atlas-native.json)
lists 430,080 bytes for the atlas with outlines and borders. In the
bundle profile, check `s4` added the 53,248-byte `atlas.rl` derived
from the placeholder pack to an already running worker. Its region query
for `MED` returned Mediterranean, Europe-Africa, Land-Ocean.

The [sample manifest](../../app/static/packs/atlas/manifest.json) lists
13,753 bytes of data. In the fallback profile, opening the empty store took
0.6–0.8 ms, fetching and verifying the sample took 80.6–95.8 ms and loading
its rows took 462.4–531.9 ms. The sum above uses each run's own
three phases. The page reached ready in 3,724.3–3,893.7 ms.
Forking that store took 848.6–889.4 ms. Both copies identified
Europe-Africa as the group for `MED`. The graph contents, worker state
and cache settings differ across profiles, which limits direct comparisons.

### Earlier checks in Node

The original probe found that `CREATE` on a read-only bundle failed with
`WriteOnReadOnlyAccessDatabase`. A default native snapshot failed with
`parquet snapshot codec is not compiled into this build`. The original
build check also found matching SHA-256 values for two builds of one pack.

The larger Node comparison used 50,000 nodes and 100,000 relationships.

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
2. **Keep the pack as the source of truth.** A pack is reviewable text.
   The derived bundle records the pack's SHA-256 in its report. By default
   `/stores` uses the knowledge pack and the native atlas bundle. The
   `/stores?knowledge=bundle` route uses the knowledge bundle.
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
