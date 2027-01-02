# App

The lab is a static SvelteKit site. **Start** at `/` (order 0) lists the
experiment questions and every page, with temperature, carbon dioxide and
sea level from the observations pack. It opens no store. The `start-size`
browser check reports the transferred bytes on a fresh visit, requires
less than 5 MB and checks that no Relate engine is requested.

**Stores** at `/stores` (order 90) starts the multi-store runtime and opens
the query console. All addresses here are relative to the site's base
path. For example, the deployed address is `/world-data-models/stores`.

**Experiments** covers sensitivity, carbon budgets, aerosol cooling, changes in
warming rate, net zero and scenario plausibility. Each page
(`/experiments/<id>`) runs its models, shows the claims of the knowledge
graph behind it and says what is left out. See
[how they work and how to add one](../docs/features/experiments.md).

**Runs** at `/runs` lists the model runs saved in this browser, including
the inputs behind each experiment. Open “Where does this come from?” beside
a result to follow it to [the saved run](../docs/features/runs.md).
On [Degree days](../docs/features/degree-days.md) that panel identifies
the live response and the calculation performed in the tab.

**Knowledge**, at `/knowledge`, searches and shows the entries of the knowledge
graph with their sources, experiments among them, and those of a visitor's own
library beside them. An open page notices the first import in another tab and
shows the entries when that tab releases the library. See
[docs/features/knowledge-page.md](../docs/features/knowledge-page.md).

**Coastal flooding** at `/coast` uses [Charleston's elevation and street
network](../packs/coast-charleston/README.md) to show how changing sea level
affects hospital access in both directions. See [the method and limits](../docs/features/coast.md).
Run its browser check with `npm run e2e -- coast`.

**Import a paper** at `/import` looks up a DOI on request and shows the source
before contacting a model provider. Supply your own key for one import. Choose
claims and keep them in this browser. See
[how the checks work](../docs/features/paper-intake.md#browser-import).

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
npm run perf       # manual measurements in a visible Chromium window
```

Both browser commands use Playwright installed globally. Install it and its
browser once with `npm install --global playwright@1.63.0` and
`playwright install chromium`. On a minimal Linux system use
`playwright install --with-deps chromium` for system libraries too.
For the [hardware measurements](../docs/performance.md) start from a clean
checkout with `npm ci`, leave the window visible and untouched and keep the
printed report file in this directory. On a phone use `/globe?perf`.
For the reporting tests run `node --test scripts/perf-samples.test.mjs`.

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
  host.worker.ts     one engine instance, its Relate handles and any spatial routers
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
  sd/                World3 graph reader, compiler, worker and run description
  inundation/        connected inundation service and worker
src/lib/coast/       Charleston's grid, map and hospital access by road
src/lib/live/        readers of live sources; one so far, the Open-Meteo climate API
src/lib/degree-days/ yearly heating and cooling degree days, and the list of cities
src/lib/session/     the current scenario and its run; the registry of runs
src/lib/lineage/     where a number comes from: recorder, trace and the panel beside each result
src/lib/library/     what the user imported in this browser: the `library` store
src/lib/import/      worker for ../intake/core, preview and messages
src/lib/charts/      PlumeChart and SeriesChart, over Observable Plot
src/lib/experiments/ one directory per experiment, found by its entry in ../knowledge/; their shared parts
src/lib/explainer/   read-only question loop, evidence checks and scripted question set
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
                     study area (../packs/coast-charleston/README.md)
seed/                sources of the seed packs
scripts/             build-seed-packs.mjs
spikes/              measured experiments
```

## How the pieces fit

The layout shows **Data and licences** for packs opened on each page.
See [the guide for new pages](../docs/architecture/app-foundation.md#licences-srclibpackslicence)
for file tracking, worker results and downloads. The browser check is
`npm run e2e -- licences`.

A page asks `session()` or `fairService()` for a run. The service posts the
request to a worker, which holds the FaIR module and the scenario pack, runs the
members in slices and returns percentile bands. Pages showing edited runs
use `DomainWarning` at the result. The bands include members that have left
the model's physical range. See [the service](../docs/architecture/app-foundation.md)
for the count and the years. `session()` publishes the run to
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

Browser checks and spikes use global tools. Install them once with
`npm install --global playwright@1.63.0 axe-core@4.14.1` followed by
`playwright install chromium`. On a minimal Linux system the browser can
also need system libraries from `playwright install --with-deps chromium`.
Run `npm run e2e -- accessibility` for the [page checks](../docs/architecture/app-foundation.md#accessibility)
in both themes. Run `node --test e2e/lib/access-*.test.mjs` for their
keyboard and chart fixtures.

## The runtime in one paragraph

The [explainer](../docs/features/explainer.md) reads through the same coordinator.
The app sets a 16 MiB single-expression limit on its handles, including those
available to the Stores console. Its scripted evaluation runs in `npm test`.
The Ask page is still to come.

Relate has no cross-database query, so the page-thread coordinator is the
federation layer. Every store is opened in a dedicated worker, because an
engine trap kills the whole WebAssembly instance and replacing the worker is
the only recovery. `knowledge` and `atlas` (read-only reference data) share a
worker, `workspace` (durable, OPFS) has its own, which `library` (durable, only
there once something was imported) shares, and scenario forks (in memory) go to
a third. Each local study gets its own worker. It [runs the router](../docs/architecture/app-foundation.md#routing-in-a-place-worker)
and terminates when the page closes. Stores share stable keys. The coordinator's
`transfer` reads rows in one store and writes them into another. From the browser console on Stores,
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
npm run spike:globe-field                  # builds, serves, drives Chromium, asserts
npm run spike:globe-field -- --no-build    # reuse build/
npm run spike:globe-field -- --headed      # watch the same checks in a window
```

The Globe page reads `static/packs/patterns/` (temperature and precipitation patterns from ten CMIP6
models, CC BY 4.0 and CC0; source, citation and checksums are in its manifest), verifies
each file against the manifest, and draws `warming × pattern` in a shader.
Rebuild the pack with:

```sh
uv venv .venv && uv pip install --python .venv/bin/python xarray zarr numpy fsspec aiohttp cftime cast-value-rs h5netcdf h5py
.venv/bin/python ../pipeline/build_pattern_pack.py static/packs/patterns
```

The command now runs `e2e/warming-map.mjs`. It checks the picture and
data in memory. The [earlier measurements](../docs/spikes/03-globe-field.md)
and screenshots are from the original spike.

## Where checks run

Run commands from the repository root, except npm and Vitest commands in
`app/`. The [workflows](../.github/workflows/) use the same checks.
`ci.yml` runs on every pull request and push to main. Knowledge, intake
and watch tests use their own path filters. A command for one crate,
test directory or browser feature is also covered when CI runs the suite.

| Command | Workflow | Coverage or reason to run by hand |
| --- | --- | --- |
| `cargo fmt --all -- --check` | `ci.yml` | Rust models |
| `cargo clippy --locked --workspace --all-targets -- -D warnings` | `ci.yml` | Rust models |
| `cargo test --locked --workspace` | `ci.yml` | Native tests including `cargo test -p wdm-ebm -- --nocapture`, `cargo test -p wdm-inundation -- --nocapture` and the regular FaIR tests. The workspace run uses the test profile. |
| `cargo build --locked --workspace --release --target wasm32-unknown-unknown` | `ci.yml` | Includes the individual FaIR and inundation module builds. |
| `node validation/check.mjs` | `ci.yml` | Includes all records and pack files. Also runs `node --test validation/check.test.mjs`. |
| `node pipeline/knowledge/validate.mjs` | `knowledge.yml` | On branches, `--against origin/main` and `node pipeline/knowledge/impact.mjs --from origin/main` also report changes for review. |
| `node --test knowledge/test/*.test.mjs pipeline/knowledge/test/*.test.mjs` | `knowledge.yml` | Includes rebuilds on temporary branches. |
| `node pipeline/knowledge/build.mjs --check --python .venv/bin/python` | `knowledge.yml` | Compares the pack, schema, bundle and report. CI uses its own pinned wheel environment and calls `pipeline/build_bundle.py` for knowledge. |
| `node pipeline/knowledge/check-browser.mjs` | `knowledge.yml` | Shared core in Chromium |
| `node pipeline/knowledge/check-bundle.mjs` | `knowledge.yml` | Read-only store with the app's engine |
| `node docs/audits/check.mjs` | `ci.yml` | Rust models |
| `node --test docs/audits/*.test.mjs` | `ci.yml` | Rust models |
| `node --test pipeline/github/test/*.test.mjs` | `ci.yml` | Checks which workflows run on branches pushed by automation. |
| `cd app` | `ci.yml` | Working directory for Web app and Browser checks |
| `npm ci` | `ci.yml` | Installs from the lock file. |
| `npm run check` | `ci.yml` | Web app |
| `npm test` | `ci.yml` | Includes the degree-day comparisons and `npx vitest run src/lib/turnover`. |
| `npm run build` | `ci.yml` | Uses `BASE_PATH=/world-data-models`. Also runs `npm run assets`, which calls `npm run wasm`, `npm run model-packs` and `npm run knowledge-entries`. |
| `npm run e2e` | `ci.yml` | All browser files, including `npm run e2e -- inundation`, `npm run e2e -- sizes` and the replay of recorded climate data. |
| `npm run spike:multi-store` | `ci.yml` | All checks in Chromium. The runner discards its timings. |
| `npm run spike:globe-field` | `ci.yml` | Browser checks include `e2e/warming-map.mjs` as part of `npm run e2e`. |
| `npm run spike:inundation` | Manual | The 16-million-cell benchmark measures renderer peak memory through Linux `/proc`. Use a machine with recorded specifications. CI checks inundation against the reference grids. |
| `npm run packs` | `ci.yml` | Compares the atlas and knowledge packs and entry schema with a fresh build. |
| `python pipeline/build_bundle.py app/static/packs/atlas app/static/bundles/atlas.rl` | `ci.yml` | Compares the sample atlas bundle and report byte for byte. |
| `node pipeline/check_atlas_bundle.mjs` | `ci.yml` | Native atlas bundle with the app's engine |
| `actionlint` | `ci.yml` | All workflows with a pinned version |
| `node pipeline/check_engine_version.mjs`, `node --test pipeline/check_engine_version.test.mjs` | `ci.yml` | Relate pins and mismatch cases |
| `python3 validation/fair/verify_checksums.py`, `python3 validation/fair/test_verify_checksums.py`, `python3 validation/fair/test_rcmip_inputs.py`, `python3 validation/fair/test_provenance.py` | `ci.yml` | Scenario inputs, golden files, attribution and spike reports |
| `node crates/wdm-fair/js/bench.mjs --check`, `node --test crates/wdm-fair/js/wdm-fair.test.mjs`, `node --test crates/wdm-inundation/js/wdm-inundation.test.mjs` | `ci.yml` | WebAssembly against committed references and wrapper tests |
| `python3 pipeline/test_pack_dir.py`, `python3 pipeline/test_coast_extract.py` | `ci.yml` | Pack replacement and coast extract |
| `node --test intake/test/*.test.mjs pipeline/intake/test/*.test.mjs`, `node pipeline/intake/check-browser.mjs` | `intake-checks.yml` | Offline intake in Node and Chromium |
| `node --test pipeline/watch/test/*.test.mjs` | `watch-tests.yml` | Offline tests, independent of the scheduled watch |
| `python3 -m unittest discover -s pipeline/observations`, `python3 pipeline/observations/mirror.py --check` | `observations.yml` | Offline self-test on matching pull requests when enabled. Run these locally while the workflow is disabled. |
| `validation/fair/fetch_sources.py`, `validation/fair/build_pack.py` | `validation.yml` | Weekly and on demand. Verify the pinned upstream inputs and rebuild the scenario pack with FaIR 2.2.5. Compare the bytes with the checkout. |
| `validation/fair/make_golden.py --full DIR`, also with `--rcmip` | `validation.yml` | Python FaIR 2.2.5 and 2.3.0, separately for the eight scenarios and five RCMIP experiments. |
| `WDM_FAIR_FULL_REFERENCE=DIR cargo test -p wdm-fair --release --test ensemble -- --ignored --nocapture` | `validation.yml` | Native release build against each full dump. Use an absolute directory. |
| `node crates/wdm-fair/js/bench.mjs --check --full DIR` | `validation.yml` | The [FaIR limits](../validation/fair/README.md#other-platforms-and-webassembly) apply unchanged. The full 2.2 comparison reports errors without a verdict. The committed members are checked in both modes. |
| `cargo test -p wdm-fair --release` | Manual | Run the ordinary tests with optimisations to investigate build differences. CI runs them in the test profile and checks the full ensemble separately in release mode. |
| `validation/fair/rcmip_inputs.py` and `--cross-check` | Manual | Rebuild and compare input tables with FaIR's reader when updating the RCMIP source or conversion. |
| `validation/fair/make_golden.py` with or without `--rcmip`, without `--full` | Manual | These commands replace committed references. Review the platform, package versions and differences when updating them. |
| `validation/degree-days/make_golden.py --check`, `validation/ebm/make_golden.py`, `validation/turnover/make_golden.py`, `validation/inundation/make_golden.py`, `UPDATE_NATIVE=1 cargo test -p wdm-inundation --test golden` | Manual | Reference rebuilds need separate scientific Python environments. Inundation's `--fetch` also contacts the elevation provider. CI compares against committed files. |
| `npm run spike:store-upgrade -- OLD_BUILD NEW_BUILD`, `node pipeline/check_coast_bundle.mjs charleston` | Manual | The [upgrade rehearsal](../docs/architecture/relate-upgrade.md) uses two chosen builds and checks the study area’s routing and memory with the machine specifications recorded. |
| `pipeline/build_pattern_pack.py` | Manual | Rebuilding patterns requires large upstream model datasets. CI checks the committed pack and map. |
| `node pipeline/knowledge/query.mjs doi DOI`, `node pipeline/knowledge/validate.mjs --fix`, `node pipeline/knowledge/build.mjs --python .venv/bin/python` | Manual | Look up a particular source or edit the checkout. The knowledge workflow validates and compares generated files without changing the branch. |

Use `npm run dev` and `npm run preview` for local inspection. For an
existing build, `--no-build` reuses the same browser checks. Use
`--headed` to watch Chromium locally. The warming-map tests check the
picture and data. Measuring the graphics hardware is a separate task.
