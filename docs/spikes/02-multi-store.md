# Spike 2: four stores in one tab

Status: done, 2026-12-31. Exit test from the plan (measured memory per store and
a working recovery path) is met. 17 of 17 checks pass.

- Harness: [`app/spikes/multi-store.mjs`](../../app/spikes/multi-store.mjs)
- Raw numbers from one full run: [`02-multi-store.results.json`](02-multi-store.results.json)
- Runtime under test: [`app/src/lib/runtime/`](../../app/src/lib/runtime/)

Reproduce with `cd app && npm install && npm run spike:multi-store`.

## Changed since these measurements

An audit of this runtime found defects, fixed on 2027-01-01. All 17 checks were
run again after the fixes and pass. The numbers below were not replaced; they
are from before. What now behaves differently:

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

The Stores page at `/stores` opens this constellation on load:

| Store | Kind | Worker | Contents in this spike |
| --- | --- | --- | --- |
| `knowledge` | read-only reference | `reference` | 25 nodes, 23 relationships (placeholder pack) |
| `atlas` | read-only reference | `reference` | 72 nodes, 58 relationships (IPCC AR6 WGI reference regions) |
| `workspace` | OPFS, durable | `workspace` | empty until rows are copied in |
| `scenario-1` | in memory | `scenarios` | a fork of `atlas`, made on demand |

**Environment.** Chromium 159.0.8154.112 headless, Linux x64, 4 virtual cores
(Xeon, 2.1 GHz), Node 22.24.0, `@relate/relate-wasm` 1.7.0, served from
`http://localhost`. No cross-origin isolation headers. The same run also passes
with `BASE_PATH=/world-data-models`, the GitHub Pages layout.

**Measured here or quoted.** Every number in this document was measured in this
spike unless it sits in a column or sentence marked *quoted*. Quoted figures
come from [research/03](../research/03-relate-engine.md) and
[research/02](../research/02-spatially-relate-audit.md), which measured in Node
or cite other projects. Ranges are the minimum and maximum over six full runs
on the same machine: five timed for the first version of this document, and the
run in the JSON file. An earlier version called that file the last of the five,
but seven of its values lay just outside the five-run ranges. On 2027-01-01 the
ranges were widened to take them in; nothing was measured again.

## Results

### Checks

| Id | Check | Result |
| --- | --- | --- |
| a | `knowledge`, `atlas`, `workspace` (OPFS) and one in-memory fork open at once across at least 3 workers | pass: 4 stores, 3 workers |
| a2 | Reference stores refuse writes; the read path refuses a write on any store | pass |
| b | `transfer` from `knowledge` to `workspace` moves rows and counts match | pass: 12 rows in both, same keys; a second, paged run stays at 12 |
| b2 | A failed transfer rolls the target back | pass: 0 partial rows, store usable |
| ui | The Cypher console renders rows and shows an engine error as a message; a 64-bit integer survives | pass |
| c | `workspace` data survives a page reload | pass: 12 rows before and after |
| d1 | An uncaught worker error is detected; the OPFS store reopens from disk; the UI says so | pass |
| d2 | A WebAssembly trap is detected by `isWasmTrap`; reference stores are seeded again | pass |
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
| Cold start, navigation to all stores ready | 1.40–1.62 s |
| Fetch and compile the engine once on the page, cold | 616–684 ms |
| Same, second visit (HTTP and code cache warm) | 102–247 ms |
| Instantiate the compiled engine in a worker | 1.4–2.8 ms |
| Seed `knowledge` from its pack: 48 rows in 11 parts | 204–299 ms load, 43–73 ms fetch and checksum |
| Seed `atlas` from its pack: 130 rows in 3 parts, after `knowledge` | 12–31 ms load, 10–24 ms fetch and checksum |
| Open an empty OPFS store | 54–161 ms |
| Reopen `workspace` (12 nodes) after a reload | 75–204 ms |
| Warm start after a reload, navigation to ready | 0.87–1.60 s |
| Fork `atlas` (130 elements) into a new worker | 121–361 ms |
| Recover `workspace` after an uncaught worker error | 119–330 ms |
| Recover `reference` (two stores seeded again) after a trap | 224–424 ms |
| Recover from a hang | watchdog time plus about 0.35 s |
| Hand `workspace` over to a second tab | 222–1,123 ms |
| First tab reclaims `workspace` after the second tab closes | 82–203 ms |
| Replace an idle worker (terminate, spawn, instantiate) | 21–46 ms |

`knowledge` is slow for its size because each of its 11 parts is a new statement
shape, and the first use of a shape pays for planning and for the browser
tiering up the wasm code. *Quoted:* research/03 gives 40–160 ms first-use
warm-up per statement kind. `atlas` loads right after in the same worker and
costs a tenth as much.

### Memory per worker

Wasm linear memory, read from `memory.buffer.byteLength` in each worker. It
excludes the worker's JavaScript heap and the compiled engine code.

| State | Measured | Quoted |
| --- | --- | --- |
| Worker with an empty engine | 18.1 MiB | about 18 MiB (Node) |
| `reference`: `knowledge` + `atlas`, 178 elements | 18.7 MiB | |
| `workspace`: empty OPFS store | 18.3 MiB | |
| `scenarios`: one fork of `atlas` | 18.6 MiB | |
| Four idle workers together | about 74 MiB | |
| In-memory store, 50,000 nodes | 116–123 MiB | |
| In-memory store, 50,000 nodes + 100,000 relationships | 187–192 MiB | 430 MiB for 200,000 + 400,000 (Node); 554 MB for 157,403 + 304,059 (spatially-relate store) |
| Same store after the reads of a fork and after deleting every node | 227 MiB | "memory never shrinks" |
| After `free()` on the handle | 227 MiB | |
| After replacing the worker | 18.1 MiB | |
| OPFS store, 10,000 nodes + 20,000 relationships, after loading | 44.3 MiB | |
| Same OPFS store after reopening in a fresh worker | 35.6 MiB | |

That is about **1.1 KiB of wasm memory per node or relationship** on top of the
18 MiB base, for nodes with four small properties and relationships with one.
The spatially-relate figure works out to about 1.2 KiB per element, so the two
agree. The high-water mark then rises about another 20 % from ordinary use, and
nothing short of replacing the worker brings it down.

### Load test

50,000 nodes then 100,000 relationships, in batches of 10,000 rows passed as
`$rows` from the page, with a uniqueness constraint on the node key.

| Measure | Measured, browser worker | Quoted, Node |
| --- | --- | --- |
| Node insert | 22,600–27,100 nodes/s | about 46,000 nodes/s |
| Relationship insert by key lookup | 25,300–30,400 rels/s | about 31,000 rels/s |
| Same into an OPFS store (10,000 + 20,000, batches of 5,000) | 11,900–26,000 nodes/s, 20,400–31,800 rels/s | |
| `avg` over 50,000 nodes, in the engine | 9.6–17.9 ms | 76 ms over 200,000 |
| Group by over 50,000 nodes, in the engine | 14.8–29 ms | 67 ms over 200,000 |
| Lookup by constrained key, round trip from the page | 0.1–0.4 ms | 1 ms |
| Three-hop expand from one node, round trip | 0.3–0.6 ms | 9 ms (different graph) |
| Return 10,000 two-column rows to the page | 59–92 ms round trip, 27–48 ms of it in the engine | |
| Fork by dump and load, 150,000 elements, worker to worker through the page | 9.4–11.6 s, 12,900–15,900 rows/s | 63 ms per 1,600 nodes, about 25,000/s |
| Delete everything, 10,000 nodes per statement | 2.1–2.5 s | |
| Reopen the OPFS store (30,000 elements) after its worker was killed | 323–489 ms | 0.3–0.4 s at 100,000 nodes |
| Reopen the same store after a clean close | 180–404 ms | |

Node insert through the runtime runs at roughly half the quoted Node rate,
which matches the quoted finding that loads in a worker are 1.8–2.8 times
slower than on the main thread. Relationship insert is close to the quoted
rate. Scan and lookup speeds match the quoted ones per row.

### Asset sizes

| Asset | Raw | gzip -9 | brotli |
| --- | --- | --- | --- |
| `relate_bg.wasm`, the one copy the app serves | 17.33 MB | 5.79 MB | 3.83 MB |
| Store-host worker script | 20 kB | | |
| All JavaScript in the build | 143 kB | | |
| Both seed packs | 25 kB | | |
| Whole static build | 17.6 MB | | |
| spatially-relate `relate_geo_web_bg.wasm` (installed, not loaded yet) | 11.60 MB | 4.10 MB | |
| spatially-relate `relate_geo_local_bg.wasm` (not loaded yet) | 0.91 MB | 0.32 MB | |
| spatially-relate `relate_geo_raster_bg.wasm` (not loaded yet) | 0.57 MB | 0.22 MB | |

The engine sizes match the quoted ones; the brotli figure here uses quality 11.

## How the engine behaved, against the research

Research/03 was based on Node probes. In a real browser (items marked † come
from one-off probes run beside the harness, in the same browser or, where
stated, in Node; they are not re-checked by `multi-store.mjs`):

| Claim in research/03 | In Chromium |
| --- | --- |
| Several OPFS stores in one worker: unverified | **Works.** Two stores open at once in one worker, each written and read, and both reopen after the worker is replaced. |
| Ontology preview reachable in WASM; `set` unverified | **Confirmed, and `set` works.** A fresh store returns `null`; `db.ontology.set($doc)` with spatially-relate's 116 kB document succeeds; `get` returns it. |
| A trap kills the module; replace the worker | **Recovery by replacement works**, but no genuine engine trap could be provoked, see below. |
| One opener per OPFS store | Consistent. The runtime never lets a second open happen, so the engine's `storage locked` error was not seen. (A handover during opening did allow one until 2027-01-01.) |
| Bookmarks `relate:<n>`, monotonic per store | **Confirmed, and they continue across an OPFS reopen**†: `relate:1`, `relate:2`, reopen, `relate:3`. A transaction that wrote nothing returns no bookmark (Node†). Every auto-committed statement advances the counter, constraint creation included. |
| `execute(…, {readOnly: true})` refuses writes | Confirmed: `AccessMode: Writing in read access mode not allowed`, in the envelope. |
| `setStatementTimeout` needs no cross-origin isolation | Confirmed: `query timed out after 500ms`, store usable afterwards. |
| Errors arrive in the envelope's `error`, not as throws | Confirmed for syntax, type, access-mode, timeout and memory-limit errors. A failed statement inside a transaction makes `commit()` throw `transaction failed; rollback required` (Node†), so the runtime rolls back on any statement error. |
| Empty module about 18 MiB | Confirmed: 18.1 MiB. |
| Memory never shrinks, even after `free()` | Confirmed. |
| `parseEnvelope` keeps 64-bit integers | Confirmed, and a `bigint` parameter survives the trip into the engine when it is written with `JSON.rawJSON`†. |

Not in the research and found here:

- **`initSync` with a module compiled on the page works.** The page compiles
  the 17 MB binary once and posts the `WebAssembly.Module` to each worker, which
  instantiates it in about 2 ms.
- **The engine guards the inputs that would trap it.**† Nesting deeper than 500
  is a parse error (Node). A single value over 256 MB is refused with an error,
  not an out-of-memory trap. The option that sets that limit,
  `expressionMemoryLimit`, takes a number of bytes; a string such as `"16MB"`
  fails the open (Node).
- **A refused statement still costs memory for good.** A statement refused at
  the default 256 MB limit left the worker at 531 MiB†; at 64 MiB it left it at
  147 MiB (check `x3`); at 16 MiB at 51 MiB (Node†).
- **`SKIP`/`LIMIT` paging rescans.**† One page of 10,000 relationships out of
  100,000 with `ORDER BY` took about 0.8 s, the same as reading all 100,000 at
  once (0.74 s). Reading 50,000 nodes at once took 0.39 s.
- **Durability is cheap at batch size.** Inserts into OPFS ran at the same rate
  as inserts into memory, within the run-to-run noise.

## What failed or surprised

1. **The bundler shipped the 17 MB engine twice.** The engine's glue code names
   its `.wasm` with `new URL(…, import.meta.url)`, so the worker build emitted a
   second copy that nothing fetches. Fixed with `initSync` in the worker and a
   six-line plugin in `vite.config.ts` that drops the copy; check `f` now fails
   if a second `.wasm` appears.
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
5. **Forking by dump and load is slow.** The first version paged with
   `SKIP`/`LIMIT` in pages of 10,000 and took 16.3 s for 150,000 elements, with
   about 10 s of that spent rescanning. Pages of 50,000 brought it to about
   10 s, of which 7–8 s is the write side at the engine's insert rate.
6. **Deleting made memory go up.** The store stood at 187 MiB loaded and
   227 MiB after its rows were read out for a fork and then deleted.
7. **OPFS timings are noisy.** Node insert into OPFS ranged from 11,900 to
   26,000 nodes/s across runs, and the handover between tabs from 0.22 s to
   1.12 s.
8. **Tooling moved.** SvelteKit 3 reads its configuration from `vite.config.ts`,
   has removed `$lib`, and types `asset()` by the files in `static/`.
   `svelte-check` needs `@sveltejs/ts-content-mapper` under TypeScript 7 and
   calls that support experimental. `vite preview` lists the build directory
   once at start, so it must be restarted after a rebuild.

## Recommendations for the runtime

### Memory budgets per worker

Estimate a store before opening it:
**18 MiB + 1.2 KiB × (nodes + relationships), plus a quarter for headroom.**

| Worker | Expected today | Soft budget | When over budget |
| --- | --- | --- | --- |
| `reference` | 19 MiB | 256 MiB | Replace it when idle. Costs 0.13–0.42 s and loses nothing. |
| `workspace` | 18–60 MiB | 256 MiB | Close its stores cleanly, replace the worker, reopen from disk. |
| scenario pool, each worker | 18 MiB + forks | 512 MiB | Send a new fork to the least-loaded worker; replace a worker when its last fork closes. |
| each `place-*` store | by the estimate | 1 GiB, warn at 750 MiB | Refuse an import the estimate puts past 1.5 GiB. One million elements come to about 1.2 GiB before headroom. |

The coordinator already measures memory on every reply, shows a meter, and logs
a warning when a worker crosses its budget. It does not yet act on it. The
budgets above should become per-worker settings, with the replace-when-idle
policy behind them. The plan's cap of about 157,000 nodes and 304,000
relationships per study area sits near 560 MiB by this estimate and can stay.

### Other changes the measurements support

1. **Keep the shared compiled module.** It makes a replacement worker cost
   21–46 ms instead of a 0.6 s compile, which is what makes recycling a routine
   operation and not an emergency.
2. **Set `expressionMemoryLimit` on every handle.** The runtime now defaults to
   64 MiB. Consider 16 MiB for any handle a typed-in query can reach, or give
   the console its own worker, since one refused query can cost 130 MiB.
3. **Keep three failure signals.** The envelope's `error` for a failed
   statement, the engine's statement timeout (30 s) for a runaway one, and the
   call watchdog (60 s) only for a dead or hung worker. The statement timeout
   must stay below the watchdog.
4. **Ship reference stores as bundles** once the pipeline builds them in CI.
   See [Spike 4](04-bundle.md): 38–120 ms against 266–411 ms here, and the gap
   widens with size.
5. **Treat dump and load as a small-graph tool.** Budget about 15,000 elements
   per second. Use `begin()` and `rollback()` for what-ifs on a large store, and
   adopt `cloneBundleToMemory` when Relate releases it.
6. **Read in one result up to about 100,000 rows, then in large pages.** A page
   costs a full scan, so small pages are the slow choice.
7. **Keep bulk results off the page thread.** Structured-cloning 10,000 rows
   doubled the cost of the query. Aggregate in the engine and return summaries.
8. **Version stamps need an epoch.** An in-memory store restarts its bookmarks
   when it is seeded again, so `version()` pairs the bookmark with a reopen
   counter and callers compare for equality.
9. **Checkpoint when idle.** A tab that closes does not call `free()`, so the
   next open replays the log: 323–489 ms against 180–404 ms at 30,000 elements.
   The research records that `CALL db.checkpoint()` works; calling it after
   large writes is not implemented yet.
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
- The numbers come from one shared 4-core virtual machine and headless
  Chromium. Treat them as ratios, not as what a laptop will show.
