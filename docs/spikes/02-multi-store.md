# Spike 2: four stores in one tab

All 17 checks passed. The run measured memory per worker and tested
recovery after a crash, a trap and a hang.

The browser run on **2027-01-02 UTC** used commit `7b5204a2ea26`
and headless Chromium 153.0.8010.12 on a Linux x64 VM with an
Intel Xeon Platinum 8573C (5 logical CPUs, quota of 4 CPUs).
The harness used Node 22.24.0, `@relate/relate-wasm` 1.7.0 and
the base path `/world-data-models`.

- Harness: [`app/spikes/multi-store.mjs`](../../app/spikes/multi-store.mjs)
- Raw numbers from one full run: [`02-multi-store.results.json`](02-multi-store.results.json)
- Runtime under test: [`app/src/lib/runtime/`](../../app/src/lib/runtime/)

To repeat the run, install Playwright and Chromium, then run the following
from `app/` on an otherwise idle machine.

```sh
npm ci
BASE_PATH=/world-data-models npm run spike:multi-store
```

## Runtime under test

This run includes the fixes in #9. They changed how stores copy data and
recover from failures.

- `transfer` and `fork` carry rows as the engine's own JSON text. Whole-number
  floats stay FLOAT and 64-bit integers stay exact; before, both were changed
  without an error. NaN, infinities, temporals, UUIDs, points and vectors have no
  JSON form, so a read that returns one is refused with the property's name.
- Both hold the source store as well as the target until they finish, so a copy
  is one state of the source. Writes to the source wait for it; reads do not,
  unless they were asked for after such a write.
- A pack is loaded in one transaction, with its row counts, totals and identity
  hash checked. Its files are downloaded beside the worker's queue, and a file
  that takes more than 120 s fails its own store only.
- A restart on request does not count towards the limit of three crashes a
  minute, and a worker that was given up on can be restarted.
- The `ui` check used to read its 64-bit integer through the runtime, not
  through the console, which rounded it. It now reads the cell on the page.

The tests are `app/src/lib/runtime/constellation.test.ts` and
`app/e2e/stores.mjs`.

## What was tested

The harness builds the app, serves the static build with `vite preview`, and
drives it in headless Chromium through Playwright. It clicks the same buttons a
person would, and reads state through `__wdm.constellation`, the coordinator
the page exposes.

The page opens the first three stores on load. The fork button adds the last.

| Store | Kind | Worker | Contents in this spike |
| --- | --- | --- | --- |
| `knowledge` | read-only reference | `reference` | 277 nodes and 669 relationships from the pack |
| `atlas` | read-only reference | `reference` | IPCC AR6 WGI regions and borders from `atlas-native.rl` |
| `workspace` | OPFS, durable | `workspace` | empty until rows are copied in |
| `scenario-1` | in memory | `scenarios` | a fork of `knowledge` |

The measured values come from one run. For each
load-test query the harness takes the middle of seven round trips and reports
the engine time for that same call. Figures marked *quoted* come from
[research/03](../research/03-relate-engine.md) and
[research/02](../research/02-spatially-relate-audit.md). A dagger (†) marks
earlier probes that the harness does not repeat.

## Results

### Checks

| Id | Check | Result |
| --- | --- | --- |
| a | `knowledge`, `atlas`, `workspace` (OPFS) and one in-memory fork open at once across at least 3 workers | pass, 4 stores on 3 workers |
| a2 | Reference stores refuse writes; the read path refuses a write on any store | pass |
| b | `transfer` from `knowledge` to `workspace` moves rows and counts match | pass, 15 matching keys and still 15 rows after a second, paged copy |
| b2 | A failed transfer rolls the target back | pass: 0 partial rows, store usable |
| ui | The Cypher console renders rows and shows an engine error as a message; a 64-bit integer survives | pass |
| c | `workspace` data survives a page reload | pass, 15 rows before and after |
| d1 | An uncaught worker error is detected; the OPFS store reopens from disk; the UI says so | pass |
| d2 | `isWasmTrap` detects a WebAssembly trap and both reference stores reopen | pass |
| d3 | A hung worker is caught by the call watchdog; its in-memory fork is reported lost | pass |
| d4 | The engine ends a runaway statement itself; no worker restart | pass: `query timed out after 500ms` |
| e | A second tab sees `workspace` as owned by another tab, can take it over, and the first tab reclaims it when the second closes | pass |
| x1 | Two OPFS stores open at once in one worker, and both reopen after the worker is replaced | pass |
| x2 | The ontology preview works in a browser worker: get, set, get | pass |
| x3 | A statement that tries to build a huge value is refused without inflating the worker beyond 200 MiB | pass |
| load | 50,000 nodes and 100,000 relationships into an in-memory store, through the runtime | pass |
| s4 | `knowledge` opens from a prebuilt `.rl` bundle (see [Spike 4](04-bundle.md)) | pass |
| f | Memory per worker, open and seed timings and wasm asset sizes are recorded | pass |

### Timings

| What | Measured |
| --- | --- |
| Cold start, navigation to all stores ready | 4057.1 ms |
| Fetch and compile the engine once on the page, cold | 1270 ms |
| Same, second visit | 235 ms |
| Instantiate the compiled engine in a worker | 6.2 ms in `reference`, 15 ms in `workspace` |
| Open `knowledge` and seed it from its pack | 82.3 ms open, 769 ms fetch and verify, 1037.2 ms load |
| Open `atlas-native.rl`, including fetch and verification | 162.3 ms |
| Open an empty OPFS store | 264.6 ms |
| Reopen `workspace` (15 nodes) after a reload | 240.7 ms |
| Warm start after a reload, navigation to ready | 2764.9 ms |
| Fork `knowledge` (946 elements) into a new worker | 2717.9 ms |
| Recover `workspace` after an uncaught worker error | 1116.9 ms |
| Recover `reference` after a trap | 959.2 ms |
| Recover from a hang | 3463.1 ms including the 3,000 ms watchdog |
| Hand `workspace` over to a second tab | 1000.2 ms |
| First tab reclaims `workspace` after the second tab closes | 238.2 ms |
| Replace an idle worker (terminate, spawn, instantiate) | 50 ms |

The stores open concurrently, so the times do not add up to the full startup
time. [Spike 4](04-bundle.md) compares the two ways to open `knowledge`.

### Memory per worker

Wasm linear memory, read from `memory.buffer.byteLength` in each worker. It
excludes the worker's JavaScript heap and the compiled engine code.

| State | Measured | Quoted |
| --- | --- | --- |
| Worker with an empty engine after replacement | 18.1 MiB | about 18 MiB (Node) |
| `reference` with `knowledge` and `atlas` | 22.2 MiB | |
| `workspace` with an empty OPFS store | 18.3 MiB | |
| `scenarios` with one fork of `knowledge` | 21.4 MiB | |
| All 3 workers after the fork | 61.9 MiB | |
| Empty in-memory store in its own worker | 18.3 MiB | |
| In-memory store, 50,000 nodes | 123.1 MiB | |
| In-memory store, 50,000 nodes + 100,000 relationships | 187.3 MiB | 430 MiB for 200,000 + 400,000 (Node) and 554 MB for 157,403 + 304,059 (spatially-relate store) |
| Worker holding the copy after a fork | 173.8 MiB | |
| Source after queries, the fork and deleting every node | 227.6 MiB | "memory never shrinks" |
| After freeing the handle and opening an empty probe | 227.6 MiB | |
| OPFS worker with `workspace` and a second store of 10,000 nodes + 20,000 relationships | 44.6 MiB | |
| Same two OPFS stores after reopening in a fresh worker | 35.6 MiB | |

The load added **1.15 KiB per node or relationship** on average, using
the empty store as the baseline and 150,000 elements. Each node had four
small properties and each relationship had one. The worker held 21.5% more
memory after the queries, fork and deletion than immediately after loading.
Replacing the worker brought it back to 18.1 MiB.

### Load test

50,000 nodes then 100,000 relationships, in batches of 10,000 rows passed as
`$rows` from the page, with a uniqueness constraint on the node key.

| Measure | Measured, browser worker | Quoted, Node |
| --- | --- | --- |
| Node insert | 12,674 nodes/s in 3945 ms | about 46,000 nodes/s |
| Relationship insert by key lookup | 21,146 rels/s in 4729.1 ms | about 31,000 rels/s |
| Same into an OPFS store (10,000 + 20,000, batches of 5,000) | 8,601 nodes/s, 15,162 rels/s | |
| `avg` over 50,000 nodes, in the engine | 15.7 ms | 76 ms over 200,000 |
| Group by over 50,000 nodes, in the engine | 23 ms | 67 ms over 200,000 |
| Lookup by constrained key, round trip from the page | 0.3 ms | 1 ms |
| Three-hop expand from one node, round trip | 1.1 ms | 9 ms (different graph) |
| Return 10,000 two-column rows to the page | 96.8 ms round trip, 42.1 ms of it in the engine | |
| Fork by dump and load, 150,000 elements, worker to worker through the page | 18076.7 ms, 8,298 rows/s | 63 ms per 1,600 nodes, about 25,000/s |
| Delete everything, 10,000 nodes per statement | 3867.8 ms | |
| Reopen the OPFS store (30,000 elements) after its worker was killed | 837.8 ms | 0.3–0.4 s at 100,000 nodes |
| Restart the worker and reopen both OPFS stores | 1002.3 ms | |
| Reopen the 30,000-element store after a clean close | 371.8 ms | |

In-memory inserts ran at about 28% of the quoted Node rate for nodes
and 68% for relationships. The OPFS test used a smaller graph and smaller
batches than the in-memory test, so the rates alone cannot tell us how much
durability costs.

### Asset sizes

Sizes in bytes. The build totals cover every page and include assets that
the Stores page never requests. The spatially-relate files are measured in
the installed package and excluded from the build totals.

| Asset | Raw | gzip -9 | Brotli |
| --- | --- | --- | --- |
| `relate_bg.wasm` | 17,328,168 | 5,788,705 | 3,828,687 |
| `wdm-ebm.wasm` | 105,365 | 40,443 | 34,014 |
| `wdm-fair.wasm` | 268,106 | 107,045 | 90,388 |
| `wdm-inundation.wasm` | 67,978 | 25,155 | 21,375 |
| JavaScript under `workers/` | 50,076 |  |  |
| All JavaScript in the build | 3,448,983 |  |  |
| All files under `packs/` | 12,151,929 |  |  |
| Whole static build | 79,168,392 |  |  |
| spatially-relate `relate_geo_local_bg.wasm` (installed only) | 914,973 | 320,071 |  |
| spatially-relate `relate_geo_raster_bg.wasm` (installed only) | 571,820 | 215,795 |  |
| spatially-relate `relate_geo_web_bg.wasm` (installed only) | 11,601,776 | 4,097,448 |  |

## How the engine behaved, against the research

Research/03 was based on Node probes. The earlier probes marked † ran
separately in Chromium or, where indicated, in Node.

| Claim in research/03 | In Chromium |
| --- | --- |
| Several OPFS stores in one worker: unverified | **Works.** Two stores open at once in one worker, each written and read, and both reopen after the worker is replaced. |
| Ontology preview reachable in WASM with `set` unverified | A fresh store returns `null`. After `db.ontology.set($doc)` accepts spatially-relate's 115,751-character document, `get` returns a non-empty document. |
| A trap kills the module; replace the worker | **Recovery by replacement works**, but no genuine engine trap could be provoked, see below. |
| One opener per OPFS store | Consistent. The runtime never lets a second open happen, so the engine's `storage locked` error was not seen. (A handover during opening did allow one until 2027-01-01.) |
| Bookmarks `relate:<n>`, monotonic per store | **Confirmed, and they continue across an OPFS reopen**†: `relate:1`, `relate:2`, reopen, `relate:3`. A transaction that wrote nothing returns no bookmark (Node†). Every auto-committed statement advances the counter, constraint creation included. |
| `execute(…, {readOnly: true})` refuses writes | Confirmed: `AccessMode: Writing in read access mode not allowed`, in the envelope. |
| `setStatementTimeout` needs no cross-origin isolation | Confirmed: `query timed out after 500ms`, store usable afterwards. |
| Errors arrive in the envelope's `error`, not as throws | Confirmed for syntax, type, access-mode, timeout and memory-limit errors. A failed statement inside a transaction makes `commit()` throw `transaction failed; rollback required` (Node†), so the runtime rolls back on any statement error. |
| Empty module about 18 MiB | 18.1 MiB after recycling. |
| Memory never shrinks, even after `free()` | Confirmed. |
| `parseEnvelope` keeps 64-bit integers | Confirmed, and a `bigint` parameter survives the trip into the engine when it is written with `JSON.rawJSON`†. |

Not in the research and found here:

- **`initSync` with a module compiled on the page works.** The page compiles
  the engine once and posts the `WebAssembly.Module` to each worker.
  Instantiation took 6.2 ms in `reference` and 15 ms in `workspace`.
- **The engine guards the inputs that would trap it.**† Nesting deeper than 500
  is a parse error (Node). A single value over 256 MB is refused with an error,
  not an out-of-memory trap. The option that sets that limit,
  `expressionMemoryLimit`, takes a number of bytes; a string such as `"16MB"`
  fails the open (Node).
- **Refusing a statement still used memory.** Check `x3` raised the worker
  from 18.3 to 147.1 MiB under the runtime's 64 MiB expression limit.
  Earlier probes found 531 MiB at the engine's default 256 MB limit† and
  51 MiB at a 16 MiB limit in Node†.
- **`SKIP`/`LIMIT` paging rescans.**† One page of 10,000 relationships out of
  100,000 with `ORDER BY` took about 0.8 s, the same as reading all 100,000 at
  once (0.74 s). Reading 50,000 nodes at once took 0.39 s.

## What failed or surprised

1. **The bundler shipped the 17 MB engine twice.** The engine's glue code names
   its `.wasm` with `new URL(…, import.meta.url)`, so the worker build emitted a
   second copy that nothing fetches. Fixed with `initSync` in the worker and a
   six-line plugin in `vite.config.ts` that drops the copy; check `f` now fails
   if a second copy of the engine appears.
2. **A worker resolves relative URLs against its own script.** Pack URLs that
   were relative to the page failed inside the worker. The coordinator now makes
   them absolute before sending them.
3. **No real engine trap.** Three attempts to trap the engine (deep nesting and
   many large values in Node, one huge value in the browser) ended in ordinary
   errors. Recovery was
   therefore tested with three injected failures: an uncaught error in the
   worker, a genuine `WebAssembly.RuntimeError: unreachable` raised from a stub
   module and classified by `isWasmTrap`, and an endless loop. The path from
   "the engine itself trapped" to `isWasmTrap` is still unexercised.
4. **A hang is slow to notice.** It costs the full watchdog time, 3 s in the
   test and 60 s by default, because nothing else distinguishes a hung worker
   from a busy one.
5. **Forking by dump and load is slow.** With pages of 50,000 rows, copying
   150,000 elements took 18.08 s. The harness times the whole copy,
   including checks that the runtime can carry each value intact.
6. **Deleting did not reclaim memory.** The source worker went from
   187.3 MiB after loading to 227.6 MiB after queries, a fork and deletion.
   The test does not isolate the cost of deletion.
7. **A worker restart includes more than an open.** Reopening the larger
   OPFS store took 837.8 ms of the 1002.3 ms to replace the worker
   and bring both stores back.
8. **Tooling moved.** SvelteKit 3 reads its configuration from `vite.config.ts`,
   has removed `$lib`, and types `asset()` by the files in `static/`.
   `svelte-check` needs `@sveltejs/ts-content-mapper` under TypeScript 7 and
   calls that support experimental. `vite preview` lists the build directory
   once at start, so it must be restarted after a rebuild.

## Recommendations for the runtime

### Memory budgets per worker

Estimate a store before opening it:
**18 MiB + 1.2 KiB × (nodes + relationships), plus a quarter for headroom.**

| Worker | Measured after the first fork | Soft budget | When over budget |
| --- | --- | --- | --- |
| `reference` | 22.2 MiB | 256 MiB | Replace it when idle. Reopening both stores after a trap took 959.2 ms. |
| `workspace` | 18.3 MiB | 256 MiB | Close its stores cleanly, replace the worker, reopen from disk. |
| scenario pool, each worker | 21.4 MiB with one fork | 512 MiB | Send a new fork to the least-loaded worker. Replace a worker when its last fork closes. |
| each `place-*` store | unmeasured | 1 GiB, warn at 750 MiB | Refuse an import the estimate puts past 1.5 GiB. One million elements come to about 1.2 GiB before headroom. |

These recommendations are unchanged. The coordinator currently warns at
1 GiB per worker and displays a meter. It does not enforce the proposed
budgets. The plan's cap of about 157,000 nodes and 304,000 relationships
per study area works out to about 560 MiB before headroom by this estimate.

### Other changes the measurements support

1. **Keep the shared compiled module.** Replacing an idle worker took
   50 ms. The cold fetch and compile took 1270 ms.
2. **Set `expressionMemoryLimit` on every handle.** The runtime defaults to
   64 MiB. Consider 16 MiB for any handle a typed-in query can reach, or give
   the console its own worker. One refused query added 128.8 MiB here.
3. **Keep three failure signals.** The envelope's `error` for a failed
   statement, the engine's statement timeout (30 s) for a runaway one, and the
   call watchdog (60 s) only for a dead or hung worker. The statement timeout
   must stay below the watchdog.
4. **Ship reference stores as bundles.** Opening `knowledge` in
   [Spike 4](04-bundle.md) took 152 ms from a bundle and
   1888.5 ms from the pack.
5. **Treat dump and load as a small-graph tool.** The larger fork copied
   8,298 elements per second. Use `begin()` and `rollback()` for what-ifs
   on a large store and adopt `cloneBundleToMemory` when Relate releases it.
6. **Read in one result up to about 100,000 rows, then in large pages.** A page
   costs a full scan, so small pages are the slow choice.
7. **Keep bulk results off the page thread.** Returning 10,000 rows took
   54.70 ms beyond the time in the engine. Aggregate in the engine and
   return summaries.
8. **Version stamps need an epoch.** An in-memory store restarts its bookmarks
   when it is seeded again, so `version()` pairs the bookmark with a reopen
   counter and callers compare for equality.
9. **Checkpoint when idle.** A tab that closes does not call `free()`, so the
   next open replays the log. At 30,000 elements the open took
   837.8 ms after killing the worker and 371.8 ms after a clean close.
   Research/03 records that `CALL db.checkpoint()` works.
10. **Hold the store lock on the page.** Ownership then survives a worker being
    replaced. The handover is a request over a `BroadcastChannel` followed by a
    queued lock request, with no lock stealing.

## Not covered

- Firefox and Safari. Only Chromium was run. OPFS sync access handles, Web
  Locks and `JSON.rawJSON` all need checking there.
- Storage quota, eviction and `navigator.storage.persist()`.
- Taking a store from a tab that is hung and cannot answer the handover request.
- A store near the 4 GiB limit, and a genuine engine trap.
- Carrying points, temporals, UUIDs, vectors and non-finite numbers through `transfer`
  and `fork`. They are refused; a write has to rebuild them from text or parts.
- A store at the size of a real study area. The largest here was 150,000
  elements.
- Repeatability across machines. A single headless run on a VM cannot
  predict the times on a visitor's laptop.
