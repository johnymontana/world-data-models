# App

The lab is a static SvelteKit site. **Start** at `/` (order 0) lists the
experiment questions and every page, with temperature, carbon dioxide and
sea level from the observations pack. It opens no store. The `start-size`
browser check reports the transferred bytes on a fresh visit, requires
less than 5 MB and checks that no Relate engine is requested.

**Stores** at `/stores` (order 90) starts the multi-store runtime and opens
the query console. All addresses here are relative to the site's base
path. For example, the deployed address is `/world-data-models/stores`.

**Experiments** lists open questions of climate
science, each with a page of its own (`/experiments/<id>`) that runs the models,
shows the claims of the knowledge graph behind it and says what is left out: see
[how they work and how to add one](../docs/features/experiments.md).

**Knowledge**, at `/knowledge`, searches and shows the entries of the knowledge
graph with their sources, experiments among them, and those of a visitor's own
library beside them. An open page notices the first import in another tab and
shows the entries when that tab releases the library. See
[docs/features/knowledge-page.md](../docs/features/knowledge-page.md).

Building a feature? Read
[the contracts](../docs/architecture/app-foundation.md) first: what to import
and what to leave alone.

## Page and site sizes

Run `npm run e2e -- sizes` to see the byte counts that CI prints on each
pull request. The check adds the sizes of every file in `app/build/`,
including hidden files. The [GitHub Pages limit](https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits)
for a published site is 1 GB, checked on 2027-01-02. We allow up to
1,000,000,000 bytes on disk.

The browser check reads the **Pages** navigation and visits each link in
its own fresh Chromium profile. It starts listening before navigation,
including the initial HTML and requests from workers. After the heading
and the page’s initial results appear, it waits for all requests to finish
and for half a second without another request. A new page is included
automatically. If it loads data after rendering its heading, add a check
for that first result in `ready` in [sizes.mjs](e2e/sizes.mjs).

For each HTTP response Playwright reports the response headers and
encoded body in bytes. Repeat transfers count separately. These totals
describe the production build served by Vite preview. Compression on
GitHub Pages can differ. Downloads after a click are outside this check.

[Plan sections 7 and 11](../docs/PLAN.md) set the first-screen budget.
Start at `/` must transfer less than 5,000,000 bytes and must never
request the graph engine. There are no exceptions. Other pages report
sizes for comparison. The Stores measurement also checks that a file
fetched by its worker contributes to the total.

## Run

Needs Node 22.17 or newer, and Rust with the WebAssembly target
(`rustup target add wasm32-unknown-unknown`) to build the models.

```sh
npm install
npm run dev        # http://localhost:5173
npm run build      # static site in build/
npm run preview    # serve build/ at http://localhost:4173
npm run check      # type check
npm test           # unit tests (Vitest, under Node)
npm run e2e        # browser checks in Chromium: builds, serves, asserts
```

`dev`, `build` and `test` first run `npm run assets`, which builds the model
crates (`npm run wasm`, into `src/lib/models/wasm/`), copies the model input
packs from `../packs/` (`npm run model-packs`, into `static/model-packs/`) and
writes the entries of `../knowledge/` into one file that imports are checked
against (`npm run knowledge-entries`, into `static/knowledge-entries/`).
None of the output is committed. Without Rust, modules built earlier are reused; if
there are none, the command says what to install.

OPFS needs a secure context; `http://localhost` counts as one.

For GitHub Pages the site lives under a sub-path:

```sh
BASE_PATH=/world-data-models npm run build
```

Everything the page loads comes from its own origin, including the engine's
`.wasm`. There are no CDNs and no analytics.

## Layout

```
src/lib/runtime/     the runtime: framework-independent TypeScript
  constellation.ts   coordinator on the page thread: store registry, transfer, fork, recovery
  types.ts           store, worker and state types the coordinator exposes
  host.worker.ts     a store host: one engine instance and its Relate handles
  rpc.ts             typed calls to a host, with a watchdog
  protocol.ts        the message contract between the two
  carry.ts           rows from one store to another without changing a value
  locks.ts           one owner per durable store across tabs (Web Locks)
  durable-files.ts   whether a durable store has files, and removing them
  pack.ts            pack format 1: manifest types and load statements
  spawn.ts           the two bundler-specific lines (worker and .wasm URLs)
  shared.ts          the app's one coordinator; pages open stores through it
  testing/           a faked browser around the real engine, for the unit tests
src/lib/packs/       fetching pack files with their checksums verified
src/lib/models/      climate models: module lookup, ensemble percentiles
  fair/              the FaIR service: typed page API, worker, engine
  inundation/        connected inundation: service and worker; no page uses it yet
src/lib/live/        readers of live sources; one so far, the Open-Meteo climate API
src/lib/degree-days/ yearly heating and cooling degree days, and the list of cities
src/lib/session/     the current scenario and its run; the registry of runs
src/lib/lineage/     where a number comes from: recorder, trace and the panel beside each result
src/lib/library/     what the user imported in this browser: the `library` store
src/lib/charts/      PlumeChart and SeriesChart, over Observable Plot
src/lib/experiments/ one directory per experiment, found by its entry in ../knowledge/; their shared parts
src/lib/shell/       page metadata for the navigation
src/lib/styles/      the one global stylesheet, with the design tokens
src/lib/knowledge/   the knowledge page: all its Cypher, its addresses, what it says about an entry
src/lib/globe/       the field on the globe: Zarr pack reader, grid lookup, colour ramp, map layer
src/routes/          one directory per page, each with a page.meta.ts; Start is at the root
e2e/                 browser checks, one file per feature; lib/ has the shared harness and the library
                     bundled for a check, fixtures/ what the checks bundle or import
scripts/             asset builds and the e2e runner
static/packs/        atlas (a placeholder sample, built from seed/) and knowledge (built from ../knowledge/entries/)
static/packs/patterns/  temperature and precipitation patterns as Zarr, built by ../pipeline/build_pattern_pack.py
static/packs/cities/ a few cities with coordinates, built by ../pipeline/build_cities_pack.py
static/basemap/      Natural Earth land and coastline, served from this origin
static/bundles/      prebuilt read-only .rl bundles: the knowledge pack, and the streets of the coastal
                     study area (../packs/coast-charleston/README.md; no page opens it yet)
seed/                sources of the seed packs
scripts/             build-seed-packs.mjs
spikes/              measured experiments
```

## How the pieces fit

A page asks `session()` or `fairService()` for a run. The service posts the
request to a worker, which holds the FaIR module and the scenario pack, runs the
members in slices and returns percentile bands. `session()` publishes the run to
every page; `runRegistry()` writes it, with checksums of the model and the data,
to the `workspace` store through the runtime below. Charts take plain arrays.

- **Add a page:** create `src/routes/<page>/+page.svelte` and, beside it,
  `page.meta.ts` exporting `meta` (title, order, description). Nothing else.
- **Add a model crate:** create `../crates/wdm-<model>/` with a `cdylib`
  target, add it to the Cargo workspace, and look it up with
  `modelModule('wdm-<model>')`. The build script finds it by itself.
- **Add a browser check:** create `e2e/<feature>.mjs` with a default export
  `async ({ check, expect, open }) => {}`, and run `npm run e2e -- <feature>`.
  `scripts/e2e.mjs` documents the rest.

Browser checks and spikes need Playwright and Chromium installed globally; they
are deliberately not dependencies here.

## The runtime in one paragraph

Relate has no cross-database query, so the page-thread coordinator is the
federation layer. Every store is opened in a dedicated worker, because an
engine trap kills the whole WebAssembly instance and replacing the worker is
the only recovery. `knowledge` and `atlas` (read-only reference data) share a
worker, `workspace` (durable, OPFS) has its own, which `library` (durable, only
there once something was imported) shares, and scenario forks (in memory) go to
a third. Stores share stable keys and nothing else: `transfer` reads rows
in one store and writes them into another. From the browser console on Stores,
`__wdm.constellation` is the live coordinator.

The Workers table shows each budget, current memory and the last restart
for memory. The app gives reference and workspace 256 MiB each. Other
workers warn when they exceed their budget (1 GiB by default). A store
can set `memoryBudgetBytes`. The smallest explicit budget on a worker
applies to all its stores. `estimateStoreBytes(nodes, relationships)` includes
25% headroom. A large transaction can use more than the estimate.

When either managed worker goes over budget, work already queued finishes.
The coordinator closes durable stores while keeping their locks, replaces
the worker and opens the stores again. New requests queue behind the
restart, including requests for a store added while the worker restarts.
If reopening alone exceeds the budget, the runtime warns once and stops
replacing while memory stays above it. It also warns and keeps a worker
that holds a writable memory store or a fork.

A durable commit creating or deleting at least 10,000 nodes and relationships
in total triggers a separate checkpoint. A failed checkpoint gives a warning
and leaves the write confirmed. Property-only changes do not count toward
the threshold. [Spike 2](../docs/spikes/02-multi-store.md) records the measurements.

What to rely on, and what to watch for:

- `transfer` writes every row or none, and reads one state of its source: both
  stores are held until it ends. `fork` does the same for a whole store and
  preserves each node's label order. The source can be read meanwhile. A write
  to it waits for the copy, and a read asked for after that write waits for the write.
- If the target worker dies before `transfer` sends the commit, no rows land.
  If it dies, traps or times out after the commit is sent and before it replies,
  `transfer` rejects with a `RuntimeError` whose `kind` is `'outcome-unknown'`.
  The target may already hold all the rows. Check it after recovery before
  trying again, or use a repeatable write such as `MERGE` on a unique key.
- Numbers, strings, booleans, and lists and maps of them cross unchanged, and a
  node or relationship crosses as the map a query returns for it. NaN,
  infinities, dates, times, durations, UUIDs, points and vectors are refused:
  return them as text or parts, and rebuild them in the write. To check types,
  the read may be run a second time as a subquery, `CALL () { … }`.
- As a parameter, a whole JavaScript number becomes INTEGER, because 2.0 and 2
  are the same number there. Write `toFloat($x)` where FLOAT matters. NaN and
  infinite parameters are refused.
- `query` and `execute` round integers beyond 2^53 unless called with
  `{ bigint: true }`.
- `StoreInfo.placeholder` is true if the pack's manifest says so; a page that
  shows the store's contents must label them. A durable store keeps the mark of
  the pack it was filled from, in `localStorage`. If that record is gone the mark
  is `'unknown'`, which needs a label too.

## Data packs

```sh
npm run packs      # rebuild atlas from seed/ and knowledge from ../knowledge/entries/
```

`atlas` is a small placeholder sample, marked `"placeholder": true` in its
manifest. It holds the IPCC AR6 WGI reference regions (CC BY 4.0; attribution in
the manifest). `knowledge` holds the project's sourced entries; see
[../knowledge/README.md](../knowledge/README.md). Both manifests record source,
licence and checksums.

The `knowledge` store can also open from a prebuilt bundle. Build it with the
`relate-db` Python wheel, pinned to the same engine version as the app:

```sh
uv venv .venv && uv pip install --python .venv/bin/python relate-db==1.7.0
.venv/bin/python ../pipeline/build_bundle.py static/packs/knowledge static/bundles/knowledge.rl
```

Open `/stores?knowledge=bundle` in a fresh tab to use it.

Before changing the Relate version, follow the
[engine upgrade checks](../docs/architecture/relate-upgrade.md). They include
reopening an old workspace with the new build.

## Spike: four stores in one tab

```sh
npm run spike:multi-store                  # builds, serves, drives Chromium, asserts
npm run spike:multi-store -- --no-build    # reuse build/
```

The default profile measures the native atlas bundle and forks knowledge.
A separate profile returns HTTP 404 for the native build report, opens
the sample atlas pack and forks that store. The harness writes
`docs/spikes/02-multi-store.results.json` on each run. Save the first
file before running again, as in [Spike 2](../docs/spikes/02-multi-store.md).
The [bundle comparison](../docs/spikes/04-bundle.md) uses the same two runs.

## Spike: a field on the globe

```sh
npm run spike:globe-field                  # builds, serves, drives Chromium, asserts, times frames
npm run spike:globe-field -- --no-build    # reuse build/
npm run spike:globe-field -- --headed      # in a window, to time frames on a real graphics card
```

The Globe page reads `static/packs/patterns/` (temperature and precipitation patterns from ten CMIP6
models, CC BY 4.0 and CC0; source, citation and checksums are in its manifest), verifies
each file against the manifest, and draws `warming × pattern` in a shader.
`/globe?impl=zarr-layer` draws the same pack with `@carbonplan/zarr-layer`, kept
as a dev dependency for comparison only. Rebuild the pack with:

```sh
uv venv .venv && uv pip install --python .venv/bin/python xarray zarr numpy fsspec aiohttp cftime cast-value-rs h5netcdf h5py
.venv/bin/python ../pipeline/build_pattern_pack.py static/packs/patterns
```

Results go to `docs/spikes/03-globe-field.results.json` and two screenshots to
`docs/spikes/img/`; the write-up is `docs/spikes/03-globe-field.md`.
