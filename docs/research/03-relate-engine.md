# Relate engine research (as of 2026-12-31)

**Source keys**
- **R** = `https://github.com/relatedb/relate` at commit `6bd5036` (2026-12-31). This is `main`, version **1.7.1-dev**, so some docs describe unreleased features. Paths after `R:` are relative to that repository.
- **NPM** = the published npm package `@relate/relate-wasm@1.7.0` (its `relate.d.ts`, `relate_bg.wasm`, README).
- **PROBE** = my own probe runs in Node 22 against the published 1.7.0 package. Node only, not a browser.
- **EX** = `https://github.com/johnymontana/relate-examples` at commit `6ddfc0d` (2026-12-16). Paths after `EX:` are relative to that repository.
- **GAMES** = `https://github.com/johnymontana/relate-game-experiments` at `2ca8860` (2026-12-23).
- **RALLY** = `https://github.com/johnymontana/relate-rally` at `7e65950` (2026-12-30).
- **BOOK** = `https://github.com/johnymontana/relate-book` at `9b67f8b` (2026-11-17).
- **PULLPUSH** = `https://github.com/johnymontana/relate-companies-pull-push-example` at `c28edc4` (2026-12-01).
- **CONTRIB** = `https://github.com/relatedb/relate-contrib` at `87be2c5` (2026-12-18).

## 0. Version status
- **1.7.0 (2026-12-15) is the latest release** on npm, PyPI and git tags; nothing newer is published (npm registry, PyPI JSON, `git ls-remote --tags`).
- Cadence is roughly weekly: 1.0.0 on 2026-11-11, then 1.1 through 1.7 in five weeks (R:`CHANGELOG.md`).
- `main` carries 313 unreleased change fragments (R:`.changes/`). Those that matter here:
  - WASM `exportBundle()` and `cloneBundleToMemory()`.
  - A WASM memory backstop (512 MiB per statement, 1.5 GiB linear).
  - Byte-array properties.
  - R-tree k-nearest walk for Cartesian point indexes; `relate import` point columns.
- **Do not design against `exportBundle` or `cloneBundleToMemory` yet.** NPM `relate.d.ts` has neither; R:`docs/api/wasm/spec.md` documents them for main only.

## 1. What Relate is
- **Model and storage:** an embedded, in-memory labelled property graph in Rust. One graph per store. Durable through a WAL plus a checkpoint in Parquet, JSON or a Markdown folder. A store is a directory, a single `.rl` file, or `:memory:` (R:`README.md`).
- **Scope it sets for itself:** "the working set fits in memory, one graph per store… not a larger-than-memory warehouse, an analytics engine, or a multi-tenant server" (R:`README.md`, R:`docs/limitations.md`).
- **Maintainer and licence:** Apache-2.0, "Copyright 2026 Neo4j, Inc." (R:`LICENSE`). Neo4j announced it as "Relate by Neo4j" (https://neo4j.com/blog/agentic-ai/meet-relate-by-neo4j-an-embedded-database-for-ai-agents/). Outside pull requests are not merged (R:`CONTRIBUTING.md`).
- **Neo4j compatibility:** it reports as "Neo4j Kernel 2026.10-relate", Cypher 5/25, community edition (PROBE `dbms.components()`). It speaks Bolt and HTTP Query API v2 natively.
- **Query language:** the openCypher TCK is the floor and Cypher 25 the target. Includes quantified path patterns, `SHORTEST k`, `CALL {}` / `IN TRANSACTIONS`, the `SEARCH` clause, graph types, and `LOAD CSV`. A stretch suite of Neo4j Cypher features passes 4942 of 5917 scenarios (R:`docs/limitations.md`, R:`docs/reference/cypher-syntax.md`).
- **Not supported:**
  - RBAC, auth, composite/remote databases (R:`docs/limitations.md`).
  - `BEGIN`/`COMMIT` as Cypher; transactions are API methods.
  - APOC and GDS beyond four `apoc.*` procedures (PROBE `SHOW PROCEDURES`).
  - `OPTIONS {indexProvider}` (EX:`AGENTS.md` R9).
- **Recent releases** (R:`CHANGELOG.md`):
  - 1.7: `.rl` bundle-bytes open/clone on every surface including WASM; `apoc.meta.schema`; error positions; default FLOAT16 vectors.
  - 1.6: WASM transactions, `parseEnvelope`, per-call `readOnly`, UUID type, full-text phrases.
  - 1.5: `relate import` (CSV/Parquet), extension install from URL, `relate.yaml` preview config.
  - 1.3: graph-type variants, vault `ontology.yaml`.

## 2. `@relate/relate-wasm` 1.7.0
**API** (NPM:`relate.d.ts`, R:`docs/api/wasm/spec.md`)
- Open:
  - `await init(wasmUrl?)`.
  - `new RelateDb(readOnly?, preview?, options?)` for in-memory.
  - `await RelateDb.open("opfs://name", readOnly?, preview?, options?)`.
  - `RelateDb.openBundle(bytes)`: read-only view of a `.rl` file.
  - `await RelateDb.cloneBundle(bytes, "opfs://name")`: writable OPFS copy.
- Run:
  - `execute(query, paramsJson|null, {readOnly?})` returns a **JSON string** envelope: `{columns, columnTypes, rows:[{col:val}], stats, plan, notifications, elapsed_ms, error}`. Errors come back in `error`, not as throws.
  - `executeScript(script, paramsJson)` returns `string[]`.
  - `classify(query, params)` returns the query type (`r|w|rw|s`) without executing.
- Transactions: `begin()`, `commit()` (returns a bookmark `relate:<n>`), `rollback()`. Single-level.
- Lifecycle and control: `reset()`, `free()`, `setStatementTimeout(ms)`, `setCancelSignal(Int32Array over SAB)`.
- Helpers: `renderResult`, `parseEnvelope` (BigInt-safe), `isWasmTrap`.
- `options` keys: `maxTraversalDepth`, `expressionMemoryLimit`, `logicalGraphSizeLimit`, `concurrentLogicalWorkspaceLimit`, `safeMode`.
- **Absent:**
  - Prepared statements (there is a plan cache; the envelope reports `plan_cache`).
  - A bulk-import API; use batched `UNWIND $rows`. `relate import` is CLI-only.
  - Remote `LOAD CSV` (PROBE: "LOAD CSV remote sources are not enabled").
  - Arrow output.
  - A typed-array or byte parameter path; parameters are JSON text.

**Threading**
- Single-threaded, no background threads. `:memory:` handles may run on the page thread; OPFS requires a dedicated worker (R: spec).
- SharedArrayBuffer and cross-origin isolation are needed only for `setCancelSignal`. `setStatementTimeout` needs neither.
- **Run everything in workers.** A trap kills the whole module, and replacing the worker is the only recovery (EX:`AGENTS.md` R14, CONTRIB:`design/adr/ADR-001`).

**Persistence**
- OPFS sync-access-handle slot pool: 64 slot files plus a catalog under `relate/<name>/`, JSON snapshot codec, full durability per commit (R: spec; EX:`examples/01-wasm-extract/NOTES.md` R10).
- **One opener per store across tabs and workers**, read-only included; a second gets `storage locked` (EX R11).
- `free()` checkpoints; `CALL db.checkpoint()` also works (PROBE).
- A browser-openable `.rl` must carry a JSON or Markdown checkpoint, not Parquet: `relate clone --to-snapshot-format json` (R:`docs/api/wasm/description.md`).

**Size and memory**
- Binary: 17.33 MB raw, 5.79 MB gzip, 4.38 MB brotli (measured on NPM). A size-tuned source build is about 9.5 MB raw (R: spec).
- wasm32 with a 4 GiB cap and no memory64. Memory never shrinks, even after `free()` (R: spec; EX R13).
- All handles in one module share one linear memory (EX:`examples/02-wasm-text2cypher/NOTES.md` P32).
- The empty module is about 18 MiB (PROBE).

**Performance**
- Nothing is published on relatedb.ai (page fetched).
- GAMES:`README.md` bench (Node, Xeon, 1.7.0):
  - Statements 0.1–0.6 ms; a write about 0.3 ms.
  - Shortest path across 1,600 rooms 0.25 ms, versus 9–45 ms in SQLite.
  - SQLite is 2–20× faster on small lookups.
  - 100 stores add 7.3 MB.
  - Engine start 39 ms; first-use JIT warm-up 40–160 ms per statement kind.
- PROBE (Node, 10k-row `UNWIND` batches):

  | Operation | Result |
  |---|---|
  | Node insert, with unique constraint | ~46k nodes/s |
  | Relationship insert, via key lookups | ~31k rels/s |
  | `avg` over 200k nodes | 76 ms |
  | Group-by over 200k nodes | 67 ms |
  | Indexed lookup | 1 ms |
  | 3-hop expand | 9 ms |
  | Radius / bbox on 100k indexed points | 5 ms / 2 ms |
  | Linear memory after 200k nodes + 400k rels | 430 MiB (peak, never returned) |

- CONTRIB:`design/adr/ADR-001`, `ADR-009`: worker loads are 1.8–2.8× slower than main thread. An OPFS store reopens in 0.3–0.4 s at 100k nodes and was exercised to 2M nodes / 424 MB.

**Browsers**
- CONTRIB tests Chromium, Firefox and WebKit (`specs/001-core-package/spec.md`).
- Minimum browser versions: UNVERIFIED.

## 3. Multiple databases
- **Coexistence works.** Several `RelateDb` handles in one module are isolated stores (PROBE; EX P32). GAMES runs 3–15 at once per game.
- **No cross-database queries.** There is no ATTACH, no composite or federated database, and `USE` accepts only `neo4j` or `system` (R:`docs/limitations.md`; PROBE: `USE other` gives `Graph not found`). GAMES: "the application is the federation layer… read here, write there".
- **`pull` / `push` are CLI-only and target Neo4j/Aura**, not other Relate stores and not the browser.
  - `pull` mirrors a Cypher-defined subgraph from a Neo4j HTTP Query API v2 endpoint into a local store.
  - `push` is the reverse: batched `UNWIND … MERGE` keyed on uniqueness constraints, with `add|replace|skip` policies, `--updated-at` newer-wins, `--dry-run`, and no deletes.
  - Sources: R:`docs/api/cli/spec.md` "`push` command"; PULLPUSH:`README.md` (companies2 → `nvidia.rl` → Docker Neo4j).
- **Replication and change feeds:** CDC slots were withdrawn (R:`docs/adr/0574-*`). WAL follow (`--read-only=live`) is native-only; the WASM spec says "this client has no live (follow) mode".
- **Branching, diff/merge, CRDT:** none found in the ADR index or docs.
- **Snapshots:** in 1.7.0 WASM you can import (`openBundle`, `cloneBundle`) but not export. Export today means reading OPFS files after `free()` (EX:`examples/01-wasm-extract/web/export.js`, R12) or an app-level dump (EX:`lib/replay.mjs`).
- **Markdown vault** (`--snapshot-format markdown`): a store whose checkpoint is a folder of `<Label>/<name>.md` notes. Frontmatter holds properties, `[[wikilinks]]` hold relationships, and a body property holds the text. It works with Obsidian and git (R:`README.md` "Markdown mode"). EX example 04 opens one in the browser through a **custom Rust→WASM build** of the `relate` crate over `MemoryVfs` (EX:`examples/04-markdown/browser/wasm/`).

## 4. Types and indexes
All verified on 1.7.0 WASM by PROBE unless noted.
- **Scalars and temporals:** `date`, `datetime`, `localdatetime`, `time`, `duration`; UUID.
- **Lists:** `LIST<FLOAT>` properties work; a 100k-float list stored in 94 ms. About 32–48 bytes per element resident (R:`docs/guides/vector-similarity.md`, `docs/limitations.md`).
- **Typed vectors:** `vector(list, dim, INT8|INT16|INT32|INT|FLOAT32|FLOAT)`, default FLOAT16. **Dimensions 1–4096** (PROBE error text).
- **Byte arrays:** unreleased, main only (R:`.changes/2083-*`).
- **Spatial:** `point` in WGS-84 or Cartesian, 2D/3D; `point.distance`, `point.withinBBox`; `CREATE POINT INDEX` (R-tree). **Points only**: no geometry types, no WKT/GeoJSON; "richer geometry is host-language work" (R:`docs/guides/geospatial-queries.md`).
- **Indexes:**
  - RANGE and LOOKUP.
  - FULLTEXT: BM25, Lucene-style syntax, 4 real analyzers.
  - VECTOR: exact top-k with pre-filter, cosine or euclidean.
  - POINT.
- **Constraints:** UNIQUE, NOT NULL, NODE KEY, property type, plus graph types.
- **Limits:**
  - Query text 4 MiB; 256 MiB per built value; value nesting 500.
  - No fixed property or string size (R:`docs/reference/limits.md`).
  - Store size is whatever fits in RAM.

## 5. Analytics, UDFs, extensions
- **Built-ins:** `shortestPath`, `allShortestPaths`, `SHORTEST k`, quantified paths, `apoc.algo.dijkstra`. That is all (PROBE procedure list: 41 procedures, 200 functions). There is no PageRank, community detection or centrality.
- **UDFs:** only query-local `DEFINE FUNCTION/PROCEDURE`, behind preview `local-callables`. It works in WASM via `new RelateDb(false, "local-callables")` (PROBE). Rust `Database::register_procedure` registers a fixed row table, not code (R:`relate/relate-executor/src/graph/mod.rs`).
- **Extensions** (R:`docs/api/extensions/`): "T3" out-of-process packages. An `extension.json` manifest plus an executable, mounted as `relate run <name>`, speaking MCP stdio (`protocol: "2025-06-18"` is the MCP revision) to the host CLI. **CLI-only**; "The WASM build resolves no codec extension."
- T0 (in-tree), T1 (C ABI) and T2 (WASM guest) tiers exist only as design docs (R:`docs/design/extension-system-summary.md`).
- The realistic in-browser extension routes are (a) host JavaScript beside the engine, as RALLY does with `@johnymontana/spatially-relate` 0.5.0 in a worker, or (b) a custom Rust cdylib linking the `relate` crate, as EX example 04 does.

## 6. Ontology
- One Ontology Graph Spec document per store, managed with `db.ontology.get/set/drop/apply`, behind preview `ontology` (R:`docs/reference/ontology-procedures.md`).
- **Reachable in WASM 1.7.0:** `new RelateDb(false, "ontology")` then `CALL db.ontology.get('json')` returned `{ontology: null}` (PROBE). This contradicts EX:`AGENTS.md` / NOTES R17 and a stale sentence in the reference, both of which say it is unreachable from WASM.
- `set` and `apply` behaviour in WASM: UNVERIFIED.
- Enforcement is through graph types (`CREATE GRAPH TYPE`, `ALTER CURRENT GRAPH TYPE SET {…}`) plus constraints. Caveats: `SET` drops other constraints, and a relationship type gets only one source and target label pair (R:`docs/reference/cypher-syntax.md`; EX R16).
- EX examples 01–03 store the document as data or in a second store and derive the graph type themselves (EX:`docs/adr/0013`, `0021`).

## 7. Agent features
- `relate skill install` writes SKILL.md with CLI, Cypher, vector and spatial references (R:`README.md`).
- `relate serve --mcp PORT|stdio` exposes `get_schema`, `read_cypher`, `write_cypher`, `get_info`, `get_ontology`, `search_tools`, `run_read_tool`, `run_write_tool`, `submit_feedback` (R:`docs/api/mcp/spec.md`).
- Nothing MCP-like runs in the browser. The browser guard primitives are `classify()`, `execute(…, {readOnly: true})`, `safeMode` and transaction rollback. EX examples 02 and 03 build Text2Cypher write guards from them.

## 8. Numeric and time-series fit
**Poor fit for bulk arrays.**
- The engine disclaims analytics (R:`README.md`).
- Results and parameters cross as JSON text.
- No Arrow in WASM; `execute_arrow` is Python-only (R:`README.md`).
- Vectors cap at 4096 dimensions.
- Scan aggregation runs at about 3M rows/s (PROBE), and SQLite beats it on tabular work (GAMES).

Keep grids and series in typed arrays, Arrow or Zarr outside the graph. Short series (≤4096 samples) can live as FLOAT32 vectors. An experimental columnar "Vortex" store exists natively (R:`docs/api/cli/spec.md`); whether it is available in WASM is UNVERIFIED.

## 9. Existing examples
- **GAMES:** 12 browser games, each on 3–15 Relate stores. Catalogues ten multi-store patterns, benchmarks and a wish list. It is the closest precedent for this app.
- **RALLY:** two in-memory graphs (a planner graph in a worker and a race graph) plus spatially-relate geometry in a worker, with Three.js.
- **BOOK:** an extension-built graph shipped to WASM and iOS, with charts, maps and hybrid search.
- **R:`examples/ios-snotel`:** snowpack stations, readings and basins with a POINT index. The only scientific-data example, and it is native Swift.
- **EX examples 01–04:** an OPFS store with a lent read-only handle; a data store beside an ontology store; a scratch-copy store for checked writes; a Markdown vault.
- **CONTRIB `@relate/contrib-web`** (supports relate-wasm ≥1.3 <1.8): the official worker-hosted client. It handles trap recovery, OPFS application stores with migrations, and a Web-Locks catalog.
- No system-dynamics or climate examples found.

## (a) Division of labour
**Good for Relate-in-WASM**
- Catalog and provenance graph: models, scenarios, runs, parameters, datasets, variables, units, citations, lineage.
- Causal and system-dynamics structure: stocks, flows and feedback loops as nodes and relationships. Loop and path queries, shortest and weighted paths.
- Region, place and station gazetteer with point indexes: radius, bbox, nearest.
- Scenario forking and what-if runs, via rollback previews or copied stores.
- Full-text and vector search over docs and variables.
- Ontology and graph-type validation.
- A user-visible Cypher console.

**Keep outside Relate**
- Gridded fields, rasters and long time series.
- Numerical integration loops and anything per-frame.
- Polygon, line and raster geometry: do it in JS/WASM geometry libraries or spatially-relate, and store only ids, bboxes, centroids and derived relationships.
- Columnar analytics: DuckDB-WASM or Arrow.
- Map tiles.
- PageRank or community-style algorithms: export the edges to JavaScript.

## (b) Multi-store patterns available today
1. **App-level federation with shared stable ids.** Read from store A, pass the rows as `$params` into store B. GAMES "Why several databases" and design rules 1–6; EX example 02 (P32).
2. **One worker per heavy store; small stores can share a worker.** Workers isolate traps and let you reclaim memory by recycling them. EX R13/R14; CONTRIB ADR-001.
3. **Read-only packs plus one writable store.** `openBundle(bytes)` for fetched `.rl` reference graphs (prebuilt natively with a JSON codec), beside a writable in-memory or OPFS store. GAMES "Content packs and a save"; R: wasm spec.
4. **Durable per-scenario OPFS stores.** `open("opfs://<name>")` or `cloneBundle`; one opener per name; retry `storage locked`; keep a catalog file under a Web Lock. EX R11; CONTRIB ADR-009/010. Opening several OPFS stores in one worker at once: UNVERIFIED.
5. **Fork, copy and preview.** Use `begin()`…`rollback()` for exact what-ifs. Copy by dump and load (63 ms per 1,600 nodes; GAMES) or by replaying a statement log into a scratch store (EX example 03). A native `cloneBundleToMemory`/`exportBundle` is on main only.
6. **Snapshot shipping.** In 1.7.0: read OPFS files after `free()` (EX `web/export.js`), or author `.rl` files natively. `exportBundle()` arrives in the next release.
7. **Version stamps.** `commit()` bookmarks (`relate:<n>`) are monotonic per store and usable for cache invalidation between stores (R: wasm spec).
8. **`pull` / `push`.** Only as an offline, native pipeline to and from a Neo4j server when preparing or publishing data. Not an in-tab mechanism.
