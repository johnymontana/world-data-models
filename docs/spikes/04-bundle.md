# Spike 4: a prebuilt read-only bundle

Status: done in part, 2026-12-31. A browser-openable `.rl` bundle can be built
without the Relate CLI, and both reference stores open from one in the tab. The
part of the plan's wording that is **not** done is building `atlas` *with
spatially-relate*: its native tools were not available here.

- Builder: [`pipeline/build_bundle.py`](../../pipeline/build_bundle.py)
- Bundles: `app/static/bundles/knowledge.rl`, `app/static/bundles/atlas.rl`, each with a `.json` build report
- Check: `s4` in [`app/spikes/multi-store.mjs`](../../app/spikes/multi-store.mjs); numbers in [`02-multi-store.results.json`](02-multi-store.results.json) under `bundle`

## The question

The plan ships reference stores as `.rl` files opened with
`RelateDb.openBundle(bytes)`. The browser build of the engine reads a JSON or
Markdown checkpoint and has no Parquet codec, and a native store writes Parquet
by default, so a bundle has to be republished before a browser can open it. The
documented way is the CLI: `relate clone --to-snapshot-format json`.

The CLI could not be downloaded in this environment (release downloads from
github.com return 403), and no attempt was made to get around that.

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

**It works.** Measured in Chromium by check `s4` unless marked Node:

| Finding | Evidence |
| --- | --- |
| The bundle opens in the browser with `openBundle` | `knowledge` ready with 25 nodes and 23 relationships; the seven CMIP7 marker codes come back in order |
| A region query returns from a bundle (the plan's exit test) | `atlas.rl`: `MATCH (r:Region {key: "MED"})-[:IN_GROUP]->(g)` returns Mediterranean, Europe-Africa, Land-Ocean |
| Schema travels with the bundle | 5 uniqueness constraints present after opening, none created in the tab |
| The handle is read-only by construction | `CREATE` is refused: `WriteOnReadOnlyAccessDatabase` (Node) |
| The codec matters | A bundle written by a default native open is refused: `parquet snapshot codec is not compiled into this build` (Node) |
| The build is reproducible | Two builds of the same pack gave the same sha256 |
| Recovery works | After the worker is killed, `knowledge` is back in 130–319 ms, "reopened from its bundle"; the reopen itself takes 4–26 ms from the HTTP cache |

### Size and open time against the JSON-seed route

Tiny graphs, in the browser, cold start in a fresh profile:

| | Bundle | Pack (JSONL, seeded by `UNWIND`) |
| --- | --- | --- |
| `knowledge` (48 elements), bytes | 40,960 | 4,908 |
| `knowledge`, gzip -9 | 2,946 | 1,701 |
| `knowledge`, from fetch to queryable | 39–120 ms | 266–411 ms |
| `atlas` (130 elements), bytes | 53,248 | 13,753 |
| `atlas`, gzip -9 | 3,738 | 2,383 |
| `atlas`, from fetch to queryable | 6–8 ms (second store in the worker) | 22–56 ms (second store in the worker) |

A bundle is larger on disk at this size because the file has a fixed layout of
4 KiB pages; over HTTP with compression the difference is about 1 kB.

A larger graph, 50,000 nodes and 100,000 relationships, **measured in Node, not
in a browser**:

| | Bundle | Pack |
| --- | --- | --- |
| Bytes | 13.49 MB | 6.28 MB |
| gzip -9 | 1.43 MB | 1.01 MB |
| Until queryable | 1.6–1.8 s | 10.3 s |
| Wasm memory afterwards | 141 MiB | 189 MiB |
| Native build time | 11 s | |

So at a realistic size a bundle opens about six times faster and settles a
quarter lower in memory, for about 40 % more compressed bytes on the wire.

## What this means for the plan

1. **Reference stores should ship as bundles**, built by `pipeline/` in CI with
   the pinned `relate-db` wheel. The CLI is not needed for this.
2. **Keep the pack as the source of truth.** A pack is reviewable text; the
   bundle is derived from it and records the pack's sha256 in its report. The
   runtime keeps both routes: `defaultStores` takes an optional bundle, and the
   app uses it with `?knowledge=bundle`. The default is still the pack until
   the bundles are built in CI and not by hand.
3. **Pin the wheel to the engine version.** The bundle format moves with the
   engine; the report records the version that wrote it.
4. **Verify the download.** The runtime checks the bundle's sha256 against the
   report before handing the bytes to the engine.

## Not done, and why

- **`atlas` built with spatially-relate.** The plan's Spike 4 builds `atlas`
  natively with spatially-relate and then converts it. spatially-relate's
  native tools run on the Relate CLI, which was not available, so `atlas.rl`
  here is built from the seed pack by the same script. Whether a store written
  by spatially-relate's native import republishes cleanly to a JSON checkpoint
  is still open; nothing seen here suggests a problem, since the conversion is
  an engine feature and independent of who wrote the store.
- **Points and temporal values in a pack.** `build_bundle.py` loads property
  maps as JSON, so a pack that needs `point()` or `date()` values needs a
  rebuild step in the loader, the same gap the in-browser loader has.
- **A bundle in a browser at a realistic size.** The large comparison above ran
  in Node.
- **`cloneBundle` into OPFS** (a writable copy of a bundle) was not tried.
