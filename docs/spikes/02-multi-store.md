# Spike 2: four stores in one tab

All 19 checks passed in each run. The default profile opened the native
atlas and forked knowledge. A separate profile verified the fallback pack
and its fork. The harness measured memory per worker and exercised recovery
after a crash, a trap and a hang.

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

The [harness](../../app/spikes/multi-store.mjs) drives the
[runtime](../../app/src/lib/runtime/) through Playwright. To repeat the
measurements, install Playwright and Chromium and run these commands from
`app/` on an otherwise idle machine. The harness overwrites the second
file above, so save the first run before starting the next.

```sh
npm ci
BASE_PATH=/world-data-models npm run spike:multi-store
cp ../docs/spikes/02-multi-store.results.json ../docs/spikes/02-multi-store.first.results.json
BASE_PATH=/world-data-models npm run spike:multi-store
```

## Runtime under test

The 2026-12-31 measurements predated the fixes in #9. Both runs here
include those fixes.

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

The default profile opens the first three stores on load. The fork button
adds the fourth.

| Store | Kind | Worker | Contents |
| --- | --- | --- | --- |
| `knowledge` | read-only reference | `reference` | 277 nodes and 669 relationships from the pack |
| `atlas` | read-only reference | `reference` | 72 nodes and 232 relationships from the native IPCC AR6 WGI atlas |
| `workspace` | OPFS, durable | `workspace` | empty until rows are copied in |
| `scenario-1` | in memory | `scenarios` | a fork of `knowledge` |

The fallback sample has 72 nodes and 58 relationships. Both it and its
fork retain the placeholder label. The two JSON files identify the native
store as `timings.coldBoot.stores.atlasNative` and the fallback sample as
`timings.coldBoot.stores.atlas`. The latter keeps the original sample key.

Figures marked *quoted* come from [research/03](../research/03-relate-engine.md)
and [research/02](../research/02-spatially-relate-audit.md). A dagger (†)
marks separate earlier probes.

## Results

### Checks

| Id | Check | Result |
| --- | --- | --- |
| native-atlas | Default atlas matches its native build report and knowledge matches its pack | pass |
| a | Four stores open together, with a matching fork of knowledge | pass, 4 stores on 3 workers |
| a2 | The coordinator protects reference stores and the engine refuses a write through the read path | pass |
| b | Transfer from `knowledge` to `workspace` preserves keys and a second paged copy adds no duplicates | pass, 15 rows |
| b2 | A failed transfer rolls the target back and leaves it usable | pass, no partial rows |
| ui | The Cypher console renders rows, an error message and an exact 64-bit integer | pass |
| c | `workspace` data survives a reload | pass, 15 rows before and after |
| d1 | The OPFS store reopens from disk after a crash and the UI reports recovery | pass |
| d2 | `isWasmTrap` detects a WebAssembly trap and both reference stores reopen | pass |
| d3 | The watchdog detects a hung worker and the UI reports the lost fork | pass |
| d4 | The engine ends a runaway statement after a 500 ms timeout without restarting the worker | pass |
| e | A second tab can take over `workspace` and the first reclaims it when the second closes | pass |
| x1 | Two OPFS stores share a worker and reopen after the worker is replaced | pass |
| x2 | The ontology preview accepts a document in a browser worker and returns a non-empty result | pass |
| x3 | The engine refuses a huge value and the worker stays below 200 MiB | pass |
| load | Load and fork 50,000 nodes and 100,000 relationships, then recycle the source worker | pass |
| s4 | [Spike 4](04-bundle.md) opens and recovers the knowledge bundle and queries the sample atlas bundle | pass |
| fallback-atlas | Sample pack identity and counts match. Both the seeded store and its fork place MED in Europe-Africa. | pass |
| f | Record worker memory, timings and asset sizes and check there is one engine binary | pass |

### Timings

Each navigation ends when the page says “Runtime ready.” Store opens
overlap. The worker adds download and verification time to the bundle
open time. Pack timings separate those steps from opening an empty store
and loading the rows.

| What | Measured | Profile |
| --- | --- | --- |
| Cold start, navigation to ready | 3.6343–3.8268 s | Default |
| Fetch and compile the engine on the page, cold | 1,201.0–1,259.4 ms | Default |
| Same, second visit | 240.6–260.4 ms | Default |
| Instantiate the compiled engine | 3.6–9.1 ms in `reference`, 2.9–4.6 ms in `workspace` | Default |
| Seed `knowledge` from its pack (946 rows, 45 parts) | 754.6–1,014.8 ms load, 699.9–838.7 ms fetch and verify, 30.8–81.7 ms open | Default |
| Open `atlas-native.rl`, including fetch and verification | 187.1–188.3 ms | Default |
| Open an empty OPFS store | 103.8–288.0 ms | Default |
| Reopen `workspace` (15 nodes) after a reload | 217.3–293.6 ms | Default |
| Warm start after a reload, navigation to ready | 2.5948–2.7548 s | Default |
| Fork `knowledge` (946 elements) from the button to the ready row | 1,636.8–2,104.3 ms | Default |
| Recover `workspace` after an uncaught worker error | 504.9–1,037.2 ms | Default |
| Recover `reference` after a trap | 884.0–1,403.3 ms | Default |
| Recover from a hang | 3,375.3–3,439.4 ms including the 3,000 ms watchdog | Default |
| Hand `workspace` over to a second tab | 932.1–1,017.1 ms | Default |
| First tab reclaims `workspace` after the second tab closes | 207.8–215.1 ms | Default |
| Replace an idle worker (terminate, spawn, instantiate) | 66.8–88.9 ms | Default |
| Navigate to ready with `knowledge.rl` | 2,324.4–2,618.1 ms | Bundle |
| Open `knowledge.rl`, including fetch and verification | 215.0–246.9 ms | Bundle |
| Add `atlas.rl` to the running worker | 14.5–17.7 ms | Bundle |
| Navigate to ready without the native atlas report | 3,724.3–3,893.7 ms | Fallback |
| Seed `atlas` from the sample pack (130 rows, 3 parts) | 462.4–531.9 ms load, 80.6–95.8 ms fetch and verify, 0.6–0.8 ms open | Fallback |
| Fork `atlas` (130 elements) through the coordinator | 848.6–889.4 ms | Fallback |

### Memory per worker

Wasm linear memory, read from `memory.buffer.byteLength` in each worker. It
excludes the worker's JavaScript heap and the compiled engine code.

| After boot and the first fork | Default, knowledge fork | Fallback, atlas fork |
| --- | --- | --- |
| `reference` with `knowledge` and `atlas` | 22.2 MiB | 21.9 MiB |
| `workspace` with an empty OPFS store | 18.3 MiB | 18.3 MiB |
| `scenarios` with one fork | 21.4 MiB | 18.6 MiB |
| Sum of the three worker readings | 61.9 MiB | 58.8 MiB |

The remaining memory and load measurements use the default profile.
The bundle profile has no separate memory snapshot.

| State | Measured | Quoted |
| --- | --- | --- |
| Empty in-memory store in its own worker | 18.3 MiB | about 18 MiB (Node) |
| In-memory store, 50,000 nodes | 123.1 MiB | |
| In-memory store, 50,000 nodes + 100,000 relationships | 187.3 MiB | 430 MiB for 200,000 + 400,000 (Node) and 554 MB for 157,403 + 304,059 (spatially-relate store) |
| Worker holding the copy after a fork | 173.8–176.4 MiB | |
| Source after queries, the fork and deleting every node | 227.4–227.6 MiB | “memory never shrinks” |
| After freeing the handle and opening an empty probe | 227.4–227.6 MiB | |
| After replacing the source worker | 18.1 MiB | |
| OPFS worker with `workspace` and a second store of 10,000 nodes + 20,000 relationships | 44.6 MiB | |
| Same two OPFS stores after reopening in a fresh worker | 35.6 MiB | |

The 150,000 elements added **1.15 KiB per node or relationship**
above the empty store on average. Each node had four small properties and
each relationship had one. After the queries, fork and deletion, the source
worker held 21.4–21.5% more memory than immediately after loading.

### Load test

The page passes 50,000 nodes then 100,000 relationships to the worker in
batches of 10,000 rows with a uniqueness constraint on the node key.
For each query the harness takes the median of seven round trips and
reports the engine time for that same call.

| Measure | Measured, browser worker | Quoted, Node |
| --- | --- | --- |
| Node insert | 13,180–16,368 nodes/s in 3,054.8–3,793.5 ms | about 46,000 nodes/s |
| Relationship insert by key lookup | 19,301–19,746 rels/s in 5,064.2–5,181.2 ms | about 31,000 rels/s |
| Same into an OPFS store (10,000 + 20,000, batches of 5,000) | 9,834–12,621 nodes/s, 17,564–18,404 rels/s | |
| `avg` over 50,000 nodes, in the engine | 14.20–15.50 ms | 76 ms over 200,000 |
| Group by over 50,000 nodes, in the engine | 19.90–21.00 ms | 67 ms over 200,000 |
| Lookup by constrained key, round trip from the page | 0.20–0.30 ms | 1 ms |
| Three-hop expand from one node, round trip | 0.40–0.80 ms | 9 ms (different graph) |
| Return 10,000 two-column rows to the page | 78.10–79.00 ms round trip, 36.10–37.30 ms in the engine | |
| Fork by dump and load, 150,000 elements, worker to worker through the page | 16.0817–18.1592 s, 8,260–9,327 rows/s | 63 ms per 1,600 nodes, about 25,000/s |
| Delete everything, 10,000 nodes per statement | 3.4745–4.1126 s | |
| Reopen the OPFS store (30,000 elements) after its worker was killed | 664.9–686.0 ms | 0.3–0.4 s at 100,000 nodes |
| Restart the worker and reopen both OPFS stores | 821.0–842.6 ms | |
| Reopen the same store after a clean close | 422.4–444.3 ms | |

The OPFS test used a smaller graph and smaller batches than the in-memory
test, so these rates alone cannot tell us how much durability costs.

### Asset sizes

Sizes in bytes. The build totals cover every page and include assets that
the Stores page never requests. The spatially-relate files come from the
installed package and sit outside the build totals.

| Asset | Raw | gzip -9 | Brotli |
| --- | --- | --- | --- |
| `relate_bg.wasm` | 17,328,168 | 5,788,705 | 3,828,687 |
| `wdm-ebm.wasm` | 105,365 | 40,443 | 34,014 |
| `wdm-fair.wasm` | 268,106 | 107,045 | 90,388 |
| `wdm-inundation.wasm` | 67,978 | 25,155 | 21,375 |
| JavaScript under `workers/` | 49,310 |  |  |
| All JavaScript in the build | 3,458,739 |  |  |
| All files under `packs/` | 12,151,929 |  |  |
| Whole static build | 79,185,283–79,185,317 |  |  |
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
  Instantiation took 3.6–9.1 ms in `reference` and 2.9–4.6 ms in `workspace`.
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
   150,000 elements took 16.0817–18.1592 s. The harness times the whole copy,
   including checks that the runtime can carry each value intact.
6. **Deleting did not reclaim memory.** The source worker went from
   187.3 MiB after loading to 227.4–227.6 MiB after queries, a fork and deletion.
   The test does not isolate the cost of deletion.
7. **A worker restart includes more than an open.** Reopening the larger
   OPFS store took 664.9–686.0 ms. Replacing the worker and bringing both
   stores back took 821.0–842.6 ms in total.
8. **Tooling moved.** SvelteKit 3 reads its configuration from `vite.config.ts`,
   has removed `$lib`, and types `asset()` by the files in `static/`.
   `svelte-check` needs `@sveltejs/ts-content-mapper` under TypeScript 7 and
   calls that support experimental. `vite preview` lists the build directory
   once at start, so it must be restarted after a rebuild.

## Recommendations for the runtime

### Memory budgets per worker

Estimate a store before opening it:
**18 MiB + 1.2 KiB × (nodes + relationships), plus a quarter for headroom.**

| Worker | Largest recorded reading per run | Soft budget | When over budget |
| --- | --- | --- | --- |
| `reference` | 22.2 MiB | 256 MiB | Replace it when idle. |
| `workspace` | 60.3 MiB | 256 MiB | Close its stores cleanly, replace the worker, reopen from disk. |
| scenario pool, each worker | 173.8–176.4 MiB | 512 MiB | Send a new fork to the least-loaded worker. Replace a worker when its last fork closes. |
| each `place-*` store | unmeasured | 1 GiB, warn at 750 MiB | Refuse an import the estimate puts past 1.5 GiB. One million elements come to about 1.2 GiB before headroom. |

All three workers stayed below their proposed budgets at every reading.
The snapshots include both first forks, the OPFS load and reopen, the
large fork target and the end of the default profile. They cannot rule out
higher use between readings. The separate 150,000-element source worker
used 187.3 MiB after loading and 227.4–227.6 MiB after freeing the handle.
The estimate for this graph gives 193.8 MiB before headroom and
242.2 MiB with it.

The first two budgets are implemented in #149. The pool and place limits
remain proposals for #127 and #65. Other workers warn only, at 1 GiB by
default. The plan's study area of about 157,000 nodes and 304,000
relationships works out to about 560 MiB before headroom.

Each worker uses the smallest explicit budget on its stores. Crossing the
budget reserves every store queue together. Earlier reads, writes and
transfers finish before replacement. Later ones wait, including the first
operation on a newly added store. The coordinator holds the Web Locks
while it closes durable stores and reopens them in the new worker. The
new epoch invalidates earlier version stamps. A memory restart does not
count toward the crash limit. A writable memory store, including a fork,
prevents automatic replacement. If a worker is over budget again after
reopening, the coordinator warns and leaves it alone while it stays over.

### Other changes the measurements support

1. **Keep the shared compiled module.** Replacing an idle worker took
   66.8–88.9 ms. The cold fetch and compile took 1,201.0–1,259.4 ms.
2. **Set `expressionMemoryLimit` on every handle.** The runtime defaults to
   64 MiB. The shared app coordinator now uses 16 MiB for all handles, including
   the console and [explainer](../features/explainer.md). On 2027-01-02, x3
   took a worker from 18.3 to 50.9 MiB before refusal, with the next read
   successful (Chromium 153 headless, Relate Wasm 1.7.0, Linux x64, Xeon
   Platinum 8573C with a four-CPU quota, concurrent browser work).
   The original spike measured a 128.8 MiB increase at the higher limit.
   At 16 MiB, the 150,000-element fork hit the cap both at the old page size
   and at 10,000 rows with `SKIP`. A sorted page can retain earlier rows.
   Forks now resume after the last internal id on a held source. Each page
   orders at most 10,000 results. Source ids serve only for this read.
   The target still links records by their shared keys.
3. **Keep three failure signals.** The envelope's `error` for a failed
   statement, the engine's statement timeout (30 s) for a runaway one, and the
   call watchdog (60 s) only for a dead or hung worker. The statement timeout
   must stay below the watchdog.
4. **Ship reference stores as bundles.** Opening `knowledge` in
   [Spike 4](04-bundle.md) took 215.0–246.9 ms against 1,624.1–1,796.4 ms
   for the pack.
5. **Treat dump and load as a small-graph tool.** The larger fork copied
   8,260–9,327 elements per second. Use `begin()` and `rollback()` for what-ifs
   on a large store and adopt `cloneBundleToMemory` when Relate releases it.
6. **Read in one result up to about 100,000 rows, then in large pages.** A page
   costs a full scan, so small pages are the slow choice.
7. **Keep bulk results off the page thread.** Returning 10,000 rows took
   40.80–42.90 ms beyond the time in the engine. Aggregate in the engine and
   return summaries.
8. **Version stamps need an epoch.** An in-memory store restarts its bookmarks
   when it is seeded again, so `version()` pairs the bookmark with a reopen
   counter and callers compare for equality.
9. **Checkpoint after large writes.** A tab that closes does not call `free()`, so the
   next open replays the log. At 30,000 elements the open took
   664.9–686.0 ms after killing the worker and 422.4–444.3 ms after a clean close.
   The worker now issues `CALL db.checkpoint()` after a durable commit
   that creates or deletes at least 10,000 nodes and relationships in
   total. Changes only to properties do not count. The call has its own
   transaction. A checkpoint failure warns without failing the write.
10. **Hold the store lock on the page.** Ownership then survives a worker being
    replaced. The handover is a request over a `BroadcastChannel` followed by a
    queued lock request, with no lock stealing.

## Worker replacement measurements for #149

The issue quotes 0.13–0.42 s from the earlier spike. The timing table
in this revision records 0.884–1.403 s for recovery of the reference
worker after a trap. The automatic memory test also includes reopening
a second copy of knowledge. These workloads and machine loads differ.

On 2 January 2027 the Stores browser check opened both reference stores,
then a second copy of knowledge in the same worker. The copy set a test
budget 12 MiB above the initial worker size. The test ran the x3 query,
which the engine refused, and compared the restored counts and the meter.
The measured interval starts once earlier work finishes and ends when the
worker has been replaced and its stores have reopened.

| Expression limit | Peak to recovered memory | Replacement and reopen |
| --- | --- | ---: |
| 64 MiB, before #160 | 151.2 to 23.6 MiB | 1.9201 s |
| 16 MiB, with #160 | 55.3 to 23.6 MiB | 2.9739 s |

Both ran with other browser checks on the Linux container described below.
These are single measurements under load. The check asserts the memory drop
and the time and reason shown in the interface. It sets no timing threshold.

### Durable writes and store estimates

On 2027-01-02 I ran a separate local probe on the runtime of `976db0c8b661` in
headless Chromium 153.0.8010.12, Node 22.24.0 and `@relate/relate-wasm` 1.7.0.
The Linux x64 container reported an Intel Xeon Platinum 8573C, 5 logical CPUs,
a 4-CPU quota and 16 GiB. Two other browser suites were running. Vite served
the runtime modules locally. These timings include contention. They do not
predict an idle machine.

To repeat the comparison, use a fresh coordinator and a single OPFS store in
a fresh worker for each sample. Set the expression limit to 16 MiB. Use the
`x1` rows above, including the uniqueness constraint, in one transaction
after creating the constraint. Split the transaction into statements of at
most 5,000 rows each. Read Wasm linear memory just after commit. In one of
each pair, send `CALL db.checkpoint()` in its own worker call after commit.
Terminate the worker without closing the store in both cases
(`restartWorker` at that revision). Record the handle's `openMs` after
recovery, excluding worker startup. Check counts and the last cell's name
and value. Run three pairs per size, reversing order in the middle pair.

The public `execute` method at that revision wraps even one statement in an
explicit transaction. A pilot found that the engine refuses the checkpoint
inside it. The probe added only a worker operation in the Vite transform
calling `run(writable(store), 'CALL db.checkpoint()', null)` outside a
transaction.

All eighteen stores reopened with the right counts and sampled values.
All nine checkpoint responses reported success. The estimate includes
25% headroom. Differences use unrounded measurements and estimates.
All six readings after commit were identical at each size.

| Nodes + relationships | Measured after commit, MiB | Estimate, MiB | Estimate minus measured, MiB | Reopened without / with checkpoint, MiB |
| --- | ---: | ---: | ---: | ---: |
| 1,000 + 2,000 | 24.13 | 26.89 | +2.77 | 21.00 / 19.69 |
| 3,334 + 6,666 | 34.81 | 37.15 | +2.34 | 29.06 / 22.81 |
| 10,000 + 20,000 | 72.75 | 66.45 | −6.30 | 58.56 / 34.56 |

The estimate can be low while loading a large transaction, even with headroom.
After a restart it exceeded the measured memory at all three sizes.
Checkpointing did not shrink the existing worker.

| Elements | Median checkpoint round trip, ms | Median open after a kill without / with checkpoint, ms |
| ---: | ---: | ---: |
| 3,000 | 197.7 | 419.1 / 127.4 |
| 10,000 | 253.0 | 535.2 / 349.0 |
| 30,000 | 375.1 | 697.4 / 649.0 |

The runtime checkpoints a durable commit at 10,000 nodes and relationships
created or deleted. On reopen, the saving grew from 1.31 MiB at 3,000
elements to 6.25 MiB at 10,000 and 24 MiB at 30,000. Even the smallest
checkpoint cost about 0.2 s at the median. The threshold keeps that work
off small writes. The measurements do not establish a fastest threshold.
One 30,000-element pair took 145 ms longer to open after checkpointing.

In a separate empty OPFS store in the same probe the `x3` statement was
refused with the engine's 16 MB single-value error at a limit of
16,777,216 bytes. Wasm memory grew from 18.25 to 50.94 MiB. The next
`RETURN 1 AS n` succeeded.

A second probe ran the changed runtime itself through Vite with no probe transform in
a separate Chromium context. The probe inspected OPFS before terminating the worker
after each commit. The checkpoint files were absent at 9,999 elements and
present at 10,000 and 30,000. All three stores reopened with their counts
and sampled values unchanged.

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
- Repeatability across machines. Two headless runs on one machine cannot
  predict the times on a visitor's laptop.
