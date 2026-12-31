# App

The web application: a static SvelteKit site with no backend. Today it has two
pages: **Stores**, which boots the multi-database runtime and shows its state,
and **Globe**, which draws a gridded field on a globe and scales it live.

## Run

Needs Node 22.17 or newer.

```sh
npm install
npm run dev        # http://localhost:5173
npm run build      # static site in build/
npm run preview    # serve build/ at http://localhost:4173
npm run check      # type check
```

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
  locks.ts           one owner per durable store across tabs (Web Locks)
  pack.ts            pack format 1: manifest types and load statements
  spawn.ts           the two bundler-specific lines (worker and .wasm URLs)
src/lib/globe/       the field on the globe: Zarr pack reader, grid lookup, colour ramp, map layer
src/routes/          the Stores page, and globe/ for the Globe page
static/packs/        seed packs (placeholder samples), built from seed/
static/packs/patterns/  one real gridded field as Zarr, built by ../pipeline/build_pattern_pack.py
static/basemap/      Natural Earth land and coastline, served from this origin
static/bundles/      a prebuilt read-only .rl bundle of the knowledge pack
seed/                sources of the seed packs
scripts/             build-seed-packs.mjs
spikes/              measured experiments
```

## The runtime in one paragraph

Relate has no cross-database query, so the page-thread coordinator is the
federation layer. Every store is opened in a dedicated worker, because an
engine trap kills the whole WebAssembly instance and replacing the worker is
the only recovery. `knowledge` and `atlas` (read-only reference data) share a
worker, `workspace` (durable, OPFS) has its own, and scenario forks (in memory)
go to a third. Stores share stable keys and nothing else: `transfer` reads rows
in one store and writes them into another. From the browser console,
`__wdm.constellation` is the live coordinator.

## Data packs

```sh
npm run packs      # rebuild static/packs/ from seed/
```

Both packs are small placeholder samples, marked `"placeholder": true` in their
manifests, which also record source, licence and checksums. `atlas` holds the
IPCC AR6 WGI reference regions (CC BY 4.0; attribution in the manifest).

The `knowledge` store can also open from a prebuilt bundle. Build it with the
`relate-db` Python wheel, pinned to the same engine version as the app:

```sh
uv venv .venv && uv pip install --python .venv/bin/python relate-db==1.7.0
.venv/bin/python ../pipeline/build_bundle.py static/packs/knowledge static/bundles/knowledge.rl
```

Open the app with `?knowledge=bundle` to use it.

## Spike: four stores in one tab

```sh
npm run spike:multi-store                  # builds, serves, drives Chromium, asserts
npm run spike:multi-store -- --no-build    # reuse build/
```

It needs Playwright with Chromium installed globally (it is deliberately not a
dependency here). Results go to `docs/spikes/02-multi-store.results.json`; the
write-ups are `docs/spikes/02-multi-store.md` and `docs/spikes/04-bundle.md`.

## Spike: a field on the globe

```sh
npm run spike:globe-field                  # builds, serves, drives Chromium, asserts, times frames
npm run spike:globe-field -- --no-build    # reuse build/
npm run spike:globe-field -- --headed      # in a window, to time frames on a real graphics card
```

The Globe page reads `static/packs/patterns/` (a warming pattern from one CMIP6
model, CC BY 4.0; source, citation and checksums are in its manifest), verifies
each file against the manifest, and draws `warming × pattern` in a shader.
`/globe?impl=zarr-layer` draws the same pack with `@carbonplan/zarr-layer`, kept
as a dev dependency for comparison only. Rebuild the pack with:

```sh
uv venv .venv && uv pip install --python .venv/bin/python xarray zarr numpy fsspec aiohttp cftime
.venv/bin/python ../pipeline/build_pattern_pack.py static/packs/patterns
```

Results go to `docs/spikes/03-globe-field.results.json` and two screenshots to
`docs/spikes/img/`; the write-up is `docs/spikes/03-globe-field.md`.
