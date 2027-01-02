# Upgrading Relate

Use the exact `@relate/relate-wasm` version in [app/package.json](../../app/package.json)
for the browser, the `relate-db` wheel, the Relate CLI and every shipped bundle.
The [weekly watch](../features/source-watch.md) flags releases. Adopt one in a
reviewed change that includes the rebuilt stores and the results below.

## 1. Check the release and save the old build

Read the [Relate release notes](https://github.com/relatedb/relate/releases)
since the current pin. Check the published WASM types, error and transaction
semantics, OPFS storage format, checkpoint codecs and extension compatibility.
Confirm the matching wheel and CLI are available. Check spatially-relate's
changelog and its declared engine dependency. For example, its npm release
0.6.0 requires exactly Relate 1.7.0. If the versions conflict, find a compatible
release or defer the upgrade. Keep engine API changes behind the
[runtime](../../app/src/lib/runtime/). Keep dump-and-load forks for this change.
Evaluate `exportBundle` and `cloneBundleToMemory` separately once released
(see [the research](../research/03-relate-engine.md)).

Start with the current version in a clean checkout. Run the commands from the
repository root in one shell. Use Node 22.17 or newer, Rust with the
`wasm32-unknown-unknown` target, and global Playwright with Chromium as in
[CI](../../.github/workflows/ci.yml). Keep the same `BASE_PATH` for both builds
and all browser checks. Stop if a command fails. Each multi-store spike run
overwrites the tracked results file, so save the original first.

```sh
export BASE_PATH=/world-data-models
run=$(mktemp -d)
results=docs/spikes/02-multi-store.results.json
cp "$results" "$run/spike2.json"
node pipeline/check_engine_version.mjs
(cd app && npm ci && npm run spike:multi-store)
cp -R app/build "$run/old"
cp "$results" "$run/old.json"
```

For a rehearsal keep the pin unchanged and build again. Save two separate
build directories even when both use the same engine.

## 2. Change the pins together

- Set the exact dependency in `app/package.json`. Update the spatially-relate
  dependency there if needed. Regenerate the lock file and verify that the
  spatial package uses the same engine.
- Update `relate-db==…` in `.github/workflows/knowledge.yml`, any other workflow
  installing it, `app/README.md`, `knowledge/README.md`, `pipeline/build_bundle.py`
  and `pipeline/knowledge/build.mjs`.
- Update `engine_wanted` in `pipeline/build_atlas.sh`, `ENGINE` in
  `pipeline/build_coast_bundle.py` and the CLI prerequisites in both files and
  `pipeline/build_pattern_pack.py`.
- In [watchlist.json](../../pipeline/watch/watchlist.json) set the version, date
  and release URL of each adopted package. The `relate-wasm` and `relate-db`
  baselines track the engine. `spatially-relate` tracks its own npm release.

```sh
(cd app && npm install --package-lock-only && npm ci && npm ls @relate/relate-wasm --all)
version=$(node -p "require('./app/package.json').dependencies['@relate/relate-wasm']")
```

## 3. Rebuild all four bundles

Use Python 3.12 as in the knowledge workflow. Rebuild `knowledge` and the sample
`atlas` from the entries and the existing sample pack.

```sh
python3.12 -m venv "$run/wheel"
python="$run/wheel/bin/python"
"$python" -m pip install --only-binary :all: "relate-db==$version"
node pipeline/knowledge/build.mjs --python "$python"
"$python" pipeline/build_bundle.py app/static/packs/atlas app/static/bundles/atlas.rl
node pipeline/knowledge/build.mjs --check --python "$python"
```

For `atlas-native` and `coast-charleston`, set `RELATE_BIN` to the candidate CLI
and `SPATIAL_CONFIG_HOME` to the directory used as `XDG_CONFIG_HOME` when
installing the extensions. Follow the headers of [the atlas builder](../../pipeline/build_atlas.sh)
and [the coast builder](../../pipeline/build_coast_bundle.py). Install
`geo-import` and `geo-enrich` for the atlas and `overture-to-graph` for the coast.
Use absolute paths. Set `SPATIAL_ATLAS` and `SPATIAL_COAST` to the clean
spatially-relate checkouts used to build those binaries. Their commits are
recorded separately in the two reports under `build.tools`.

Set `ATLAS_REPO` to the IPCC Atlas checkout at the revision in the atlas report
and `COAST_CACHE` to the cache holding the [Charleston extract](../../packs/coast-charleston/README.md#rebuild).
Use the committed elevation pack. Overture retires old releases. If the pinned
rows are unavailable or fail verification, stop the upgrade and recover the
extract. Keep the input hashes unchanged.

```sh
export RELATE_BIN SPATIAL_CONFIG_HOME ATLAS_REPO
"$RELATE_BIN" --version
SPATIAL_REPO="$SPATIAL_ATLAS" pipeline/build_atlas.sh
python3.12 -m venv "$run/coast"
duckdb=$(node -p "require('./app/static/bundles/coast-charleston.json').build.tools.duckdb")
"$run/coast/bin/python" -m pip install numpy "duckdb==$duckdb"
SPATIAL_REPO="$SPATIAL_COAST" "$run/coast/bin/python" pipeline/build_coast_bundle.py charleston --cache "$COAST_CACHE"
```

Review each `.rl` and its generated `.json` together in `app/static/bundles/`.
Check the source revisions, counts, SHA-256, engine and JSON checkpoint format.
The [bundle spike](../spikes/04-bundle.md) explains the conversion from native
Parquet checkpoints. Never edit a report by hand to make its version agree.

## 4. Check the candidate

CI checks the pins and tests the diagnostics for mismatches. The bundle checks
also exercise the installed browser engine in Node, including spatial joins
on the atlas and routing between hospitals on the coast.

```sh
node pipeline/check_engine_version.mjs
node --test pipeline/check_engine_version.test.mjs pipeline/watch/test/*.test.mjs
node pipeline/knowledge/validate.mjs
RELATE_PYTHON="$python" node --test knowledge/test/*.test.mjs pipeline/knowledge/test/*.test.mjs
node pipeline/knowledge/check-browser.mjs
node pipeline/knowledge/check-bundle.mjs
node pipeline/check_atlas_bundle.mjs
node pipeline/check_coast_bundle.mjs charleston
(cd app && npm run check && npm test && npm run build)
(cd app && npm run e2e -- --no-build stores)
(cd app && npm run spike:multi-store -- --no-build)
cp "$results" "$run/new.json"
cp "$run/spike2.json" "$results"
(cd app && npm run spike:store-upgrade -- "$run/old" build)
```

The [store upgrade check](../../app/spikes/store-upgrade.mjs) writes a fresh
`workspace` in Chromium's origin private file system (OPFS), checkpoints it,
then closes Chromium and the server. It serves the second build at the same
scheme, host and port and restarts Chromium with the same temporary profile.
It blocks service workers and disables the HTTP cache. Before writing, the
new build must find the same two nodes, one relationship, unique marker,
target and weight. Its next commit must advance the numeric `relate:<n>`
bookmark. The script removes the profile afterwards.

This checks a clean forward reopen of a small graph. A same-version run tests
the procedure only. It cannot establish cross-version crash recovery, support
for arbitrary user graphs or safe downgrades. If the read or commit fails,
hold the release and investigate the storage change before migrating any user data.

### Behaviours to verify

The IDs below refer to the [multi-store spike](../../app/spikes/multi-store.mjs).
The [runtime tests](../../app/src/lib/runtime/constellation.test.ts) use the
real engine with a simulated browser. The [Stores checks](../../app/e2e/stores.mjs)
and both spikes use real Chromium workers.

| Behaviour | Check |
| --- | --- |
| Workers receive one shared compiled module for `initSync`. The build serves one engine binary. | `a`, `f` |
| Reference stores and the read-only query path refuse writes. | `a2`, runtime `calls`, `check-bundle.mjs` |
| Syntax, type and access failures arrive in the envelope's `error` field and reach callers as engine errors. | `a3`, `ui` |
| A 500 ms statement timeout leaves the worker and store usable. | `d4` |
| The 64 MiB `expressionMemoryLimit` rejects a huge value, the worker stays below 200 MiB and the next query succeeds. | `x3` |
| Transfers and transactions commit atomically, roll back after an error and report a bookmark on commit. Bookmarks advance across a reopen. | `b`, `b2`, runtime `transaction`, `spike:store-upgrade` |
| The console preserves 64-bit integers. Transfers and forks preserve numeric types and refuse unsupported values. | `ui`, `stores-console-integers`, `stores-types` |
| OPFS survives reload and worker replacement. Two stores can share a worker and tabs hand over ownership. | `c`, `d1`, `x1`, `e` |
| `isWasmTrap` triggers worker replacement and reference recovery. A hang trips the watchdog and loses the memory fork. | `d2`, `d3`, `s4`. A stub WASM module raises `unreachable`. Relate itself is never forced to trap. |
| A large fork preserves counts. Freeing a handle retains linear memory and recycling the worker releases it. | `load` |
| The ontology preview starts empty, accepts the spatial document and then returns a nonempty document. | `x2` |
| Read-only bundles open with their data and constraints, answer queries and reopen after a trap. | `s4`, the three Node bundle checks above |

## 5. Compare measurements and check the watch

Compare `$run/old.json` and `$run/new.json` on the same machine. Repeat noisy
timings with the same data. The two historical measurements below both used
Relate 1.7.0, Node 22.24 and headless Chromium on Linux x64. [Spike 2](../spikes/02-multi-store.md)
used Chromium 159 on four virtual cores and forked the sample atlas. The
2027-01-01 rehearsal for #148 used Chromium 153 on five logical CPUs (Xeon
Platinum 8573C) and forked the larger knowledge store. The timing difference
shows why a fresh baseline matters even when the engine stays the same.

| Metric in the results | Published spike 2 values | One rehearsal for #148 |
| --- | --- | --- |
| Empty OPFS `timings.coldBoot.stores.workspace.openMs` | 54–161 ms | 1,047 ms |
| `timings.warmBoot.workspaceReopenMs` | 75–204 ms for 12 nodes | 348.4 ms for 15 nodes |
| Empty workspace in `memory.afterBootAndForkMiB` | 18.3 MiB | 18.3 MiB |
| `load.memory.wasmMiB` after 50,000 nodes and 100,000 relationships, then after recycling | 187–192 MiB, then 18.1 MiB | 187.3 MiB, then 18.1 MiB |
| `sizes.servedWasm` for `relate_bg*.wasm` in decimal MB, raw / gzip / Brotli | 17.33 / 5.79 / 3.83 | 17.33 / 5.79 / 3.83 |

The [offline watch tests](../../pipeline/watch/test/relate.test.mjs) above
use synthetic registry replies. Expect zero items when the pins are the newest
final releases, one with only the browser baseline lowered, three with all
three lowered. To check live registries locally without opening issues, run

```sh
node pipeline/watch/watch.mjs --dry-run --no-github --only watch
```

Check for source failures before interpreting an empty result. Other sources
may also report updates. Leave the scheduled workflow under owner control.
Record both versions, release notes, spatially-relate compatibility, commands,
results, counts and bookmarks, the measurement environment and any regressions
or skipped steps in the pull request.
