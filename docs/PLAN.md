# Build plan: an in-browser climate modelling lab

Status, 2027-01-02: Phase 0 is merged and Phase 1 is being built. The app is published, and
[HANDOFF.md](HANDOFF.md) says what works and what comes next. This plan rests on five
research reports in [research/](research/) and on a companion list of
[feature proposals for spatially-relate](spatially-relate-feature-proposals.md).

## 1. What we are building

A static web application for understanding current climate science by running
the models yourself. It has no backend. Every model, query and map runs in the
browser tab, and the data comes from static files or public buckets.

It works at two scales:

- **World:** emissions to temperature, carbon budgets, scenarios, feedbacks,
  tipping elements, and the economics that sit on top.
- **Place:** what a given level of warming means for a region, a city or a
  street, down to which roads flood.

Three commitments shape the design:

1. **Real models, not animations.** The global core is the same class of model
   IPCC AR6 used to assess scenarios, validated against its reference
   implementation.
2. **Uncertainty is always visible.** Ensembles, ranges and model agreement are
   part of every chart and map, because a single line or a single map invites
   false precision.
3. **The graph is the connective tissue.** Several Relate databases hold what
   the models are, what was run, what the science says and how places relate.
   Numbers in bulk stay outside the graph.

## 2. What the research settled

| Finding | Consequence | Report |
| --- | --- | --- |
| Reduced-complexity models (FaIR, MAGICC) run in milliseconds and were AR6's scenario-assessment engine. | A FaIR ensemble is the core of the app and every other module consumes its temperature. | [01](research/01-climate-science-briefing.md), [04](research/04-browser-runnable-models.md) |
| Simple pattern scaling matches or beats large machine-learning emulators for temperature maps. | Maps come from global temperature times a precomputed pattern, computed in a shader. No ML inference in the tab. | [04](research/04-browser-runnable-models.md) |
| Relate has no cross-database query, and results cross as JSON text. Vectors cap at 4,096 elements. | The app is the federation layer. Grids and long series live in typed arrays, Zarr and GPU textures. | [03](research/03-relate-engine.md) |
| All Relate stores in one WebAssembly module share a 4 GiB memory that never shrinks. | Heavy stores get their own worker, which can be recycled to return memory. | [03](research/03-relate-engine.md) |
| spatially-relate is a vector and street-network toolkit with a single-band raster kernel. It has no time axis and rejects 0–360° grids. | The app works around the gaps first; each workaround is a candidate feature to move upstream. | [02](research/02-spatially-relate-audit.md) |
| Cloud-hosted CMIP6 model output is browser-readable but chunked so that one map costs about 100 MB. Many agency data files send no cross-origin headers. | Model output is baked offline into small map-friendly packs. A scheduled job mirrors the rest. | [05](research/05-data-and-browser-stack.md) |
| The science is moving: a new CMIP7 scenario set, a contested acceleration signal, an unsettled AR7 timeline. | Scientific content ships as dated, versioned packs, never hard-coded. | [01](research/01-climate-science-briefing.md) |

## 3. Architecture

Three planes, each in its own workers, with a coordinator on the page thread.

```mermaid
flowchart LR
  UI["Page thread: UI, map, charts, coordinator"]
  subgraph Graph["Graph plane: Relate stores"]
    K["knowledge (read-only)"]
    A["atlas (read-only)"]
    W["workspace (OPFS)"]
    S["scenario forks (memory)"]
    P["place stores (OPFS)"]
  end
  subgraph Compute["Compute plane"]
    F["Model workers: Rust to WebAssembly"]
    G["GPU kernels: WebGPU"]
  end
  subgraph Arrays["Array plane"]
    Z["Zarr and GeoTIFF readers"]
    T["Typed arrays and textures"]
  end
  UI <--> Graph
  UI <--> Compute
  Compute <--> Arrays
  Graph -. "summaries and links only" .- Arrays
```

### 3.1 The graph plane: a constellation of stores

Each store has one job and one lifecycle. That is the reason to have several:
read-only reference data, durable user state, throwaway forks and heavy local
studies have different owners, sizes and failure modes.

| Store | Kind | Holds | Built by |
| --- | --- | --- | --- |
| `knowledge` | read-only bundle | Concepts, claims with their confidence language, sources, models and their structure, variables, units, scenarios, datasets, open questions, tipping elements and their interactions | Native build, shipped as a `.rl` file |
| `atlas` | read-only bundle | Countries, IPCC reference regions, cities, river basins, coarse H3 cells, and the relationships between them; baseline observations per region | Native build with spatially-relate, shipped as `.rl` |
| `library` | writable, OPFS | What a user imports in their own browser: sources and claims with full provenance, kept apart from `knowledge` and labelled as not reviewed by the project | Created on first import |
| `workspace` | writable, OPFS | The user's scenarios, parameter sets, runs, result summaries, lineage, notes and saved views | Created when a page first opens the workspace |
| `scenario-<id>` | writable, in memory | One fork of world state for graph-native simulation: regions, sectors, assets, policy levers, a model-structure instance | Forked per experiment |
| `place-<id>` | writable, OPFS | One local study: buildings, roads and places, hazard polygons, exposure links, routes | Imported on demand in the tab |

How they cooperate, using only what Relate 1.7.0 offers today:

- **Shared stable keys.** Every store uses the same keys for the same thing:
  `iso3`, IPCC region codes, H3 cell ids, city ids, variable names, scenario
  ids and run ids. A key is the only join there is.
- **Read here, write there.** The coordinator runs a read in one store and
  passes the rows as parameters to a write in another. This is the pattern the
  `relate-game-experiments` repo already uses across 3–15 stores.
- **Read-only bundles plus one writer.** Reference stores open from fetched
  bytes. Only `workspace` and `place-*` stores write to OPFS, and each has
  exactly one owner, held by a Web Lock.
- **Forks.** A what-if is a transaction that rolls back, or a copy by dump and
  load into a scratch store. Native store export is on Relate's main branch and
  not yet released; the plan does not depend on it.
- **Version stamps.** Each commit returns a monotonic bookmark, which the
  coordinator uses to invalidate cached results in other stores.

Worker layout:

- One worker for `knowledge` and `atlas`. They are read-only and modest.
- One worker for `workspace`, the OPFS owner.
- One worker per open `place-*` store. These are the heavy ones. A measured
  store of 157,000 nodes and 304,000 relationships took 554 MB, so a study area
  is capped at about that size, with a visible memory meter.
- A small pool for scenario forks.

All Relate work runs in workers because an engine trap kills the whole module,
and replacing the worker is the only recovery.

### 3.2 The compute plane

- **Rust to WebAssembly, 64-bit floats,** for anything that must match a
  reference: FaIR, energy balance models, system dynamics, integrated
  assessment, extreme-value fits, hydrology on elevation tiles. Ensembles run
  across a worker pool, one single-threaded instance per worker. This needs no
  cross-origin isolation headers, so it works on any static host.
- **WebGPU, 32-bit floats,** for per-pixel and stencil work: pattern scaling,
  heat-stress indices, climate classification, flood solvers, a spatial energy
  balance model. Results are labelled as not bit-reproducible across hardware.
  There is a CPU fallback for the per-pixel kernels.

### 3.3 The array plane

Gridded data is read on demand over HTTP range requests and kept as typed
arrays or textures. The graph stores what a grid *produces*: a regional mean, a
count of exposed buildings, a link from a road to a flood polygon, and a pointer
to the dataset it came from.

### 3.4 What lives where

| In Relate | Outside Relate |
| --- | --- |
| Model catalogue and structure: stocks, flows, feedback loops | Grids, rasters, elevation tiles |
| Scenario, run and parameter lineage | Time series longer than 4,096 samples |
| Claims, sources, open questions | Ensemble member arrays |
| Gazetteer: regions, cities, basins, cells | Numerical integration loops |
| Spatial relationships and exposure links | Per-frame rendering data |
| Regional summaries with their uncertainty ranges | Map tiles |

## 4. Models

Ordered by understanding gained per unit of effort. Sizes: S is days, M is one
to three weeks, L is a month or more. Licences and sources are in
[the models survey](research/04-browser-runnable-models.md).

| Phase | Model | What it teaches | Engine | Size |
| --- | --- | --- | --- | --- |
| 1 | FaIR v2.2 with its constrained ensemble | Emissions to concentrations to forcing to temperature, with assessed uncertainty | Rust | M |
| 1 | Two-layer and zero-dimensional energy balance | Sensitivity, transient response, ocean lag | Rust | S |
| 1 | Carbon budget, Kaya identity, stock turnover | How policy levers reach temperature; inertia | TypeScript | S |
| 1 | Pattern scaling and warming-level maps | Global to regional, with model agreement | GPU | S, plus an offline pipeline |
| 1 | Heat stress and degree days | Human-scale impact from temperature and humidity | GPU | S |
| 2 | Sea-level rise with connected inundation | The most tangible local impact | Rust | M |
| 2 | Hazard-aware access and exposure | Which people, buildings and roads are affected | Relate and spatially-relate | M |
| 2 | Extreme-value fits and return-period shifts | How attribution studies work | Rust | S–M |
| 2 | Climate classification shift and climate analogues | "Which city today has your 2070 climate" | GPU and Relate vector search | S–M |
| 2 | Water balance, drought and fire-weather indices | Hydrology, drought and fire from daily series | Rust | S–M |
| 3 | System dynamics run from a graph: World3, Earth4All | Feedback structure and limits | Rust and Relate | M |
| 3 | Tipping-element interaction network | Cascades and why thresholds are uncertain | Relate and Rust | S–M |
| 3 | Latitude-band energy balance, two-box ocean, Lorenz | Ice-albedo hysteresis, bistability, chaos | Rust | S |
| 3 | DICE and a simple social cost of carbon | Damage functions and discounting | Rust | M |
| 4 | Global spatial energy balance model with process switches | Live spatial climate physics | GPU | M |
| 4 | Flood solver and height above drainage | Rain and river flooding | GPU | M–L |
| 4 | Variability emulator | Natural variability and ensemble spread on maps | Rust | M–L |
| stretch | Shallow water on the sphere; radiation column | Atmospheric dynamics; why CO₂ forcing is logarithmic | GPU and Rust | M–L |

Not planned: porting MAGICC or a full general circulation model, and running
large machine-learning weather models in the tab. The survey explains why.

### 4.1 Where the graph does modelling work

Four models use Relate for more than bookkeeping.

- **System dynamics from a graph.** Stocks, flows and auxiliaries are nodes;
  dependencies are relationships. The engine reads the structure, sorts it and
  integrates it in WebAssembly. Cypher then answers structural questions no
  equation list can: which feedback loops pass through a variable, and what
  path links a policy lever to an outcome. Editing a model is editing a graph.
- **Tipping cascades.** Tipping elements are nodes with uncertain thresholds;
  relationships say whether one stabilises or destabilises another. A Monte
  Carlo run over the network shows cascade risk by warming level. The method
  follows published network studies of interacting tipping elements; the
  interaction strengths must be taken from that literature and cited.
- **Access under hazard.** In a place store, a flood polygon closes road
  segments, and the router answers which hospitals lose access. This uses
  spatially-relate's joins and routing as they exist today.
- **Lineage.** Every result links to the run, parameters, model version and
  data that produced it, so any chart can answer "where did this number come
  from".

### 4.2 The FaIR decision

FaIR is the first thing to build and the main technical bet. There are two
routes.

- **Adapt RSCM**, an Apache-2.0 Rust framework with a FaIR v2.2.5 port. Reading
  its source (v0.11.0) shows the FaIR physics is about 2,800 lines, but the
  Python bindings are a required dependency of its core, used across some 80
  files, with no feature gate and no WebAssembly target. Compiling it for the
  browser was not attempted in this research.
- **Write a clean port** of FaIR's eight steps into our own crate, laid out so
  one loop advances every ensemble member, and validated against golden files
  from the Python reference.

Recommendation: the clean port, with RSCM and Python FaIR both as references.
It avoids depending on a framework that releases often, and the ensemble layout
is what makes a full ensemble finish in a fraction of a second. Revisit if RSCM
gains a WebAssembly target.

## 5. The learning layer

The goal is understanding, so the app is organised around questions, not
around models. The science briefing lists
[15 open questions](research/01-climate-science-briefing.md), each paired with
something to simulate. Each becomes an **experiment**: a short text, a live
model with its controls, a chart or map, and the query behind it.

Examples from that list:

- How sensitive is the climate? Sliders for sensitivity and aerosol forcing;
  see which pairs fit the record since 1850 and how they diverge by 2100.
- What caused the 2023–24 spike? A stacked attribution chart with adjustable
  shipping-aerosol and low-cloud terms, showing the residual.
- Net zero and overshoot. Compare the new Very Low and Low-to-Negative
  scenarios; see what reverses and what does not.
- Local signal against noise. Pick a place; see 50 ensemble members beside the
  forced response and the year the signal emerges.

The `knowledge` store links each question to its claims, sources, models and
experiments. Claims carry the assessed confidence language and an "as of" date.
The pack is rebuilt when the science updates; the briefing already lists
figures due in early 2027.

spatially-relate's web app has a declarative tour system, shareable URL state
and a time scrubber that fit this layer and are worth reusing.

### 5.1 How new knowledge gets in

There are two routes, and one pipeline behind both: dependency-free ES modules
that run unchanged in Node and in a browser. In either host a model reads the
paper and returns JSON. It has no tools, and ordinary code checks each statement
against the source text before anything is kept.

- **Into the project.** A weekly watch looks for new versions of the sources the
  app uses, for annual flagship updates, and for new literature, and opens
  issues. Paper intake runs unattended in GitHub Actions for a DOI and opens a
  pull request with new entries under `knowledge/entries/` and a report of what
  they change. The owner reviews every one. Merging it brings in the rebuilt
  pack, and the site redeploys. Automation merges nothing.
- **Into one browser.** A user enters their own key for a model provider and
  runs the same import in the tab. The result goes into the `library` store in
  that browser, and never into the repository or the shared `knowledge` store.

Anything with a DOI may enter, labelled by kind and peer-review status. A
single study is recorded beside an assessed value and never replaces it.

Built so far: the entry format, its rules, the shared core, the pack and bundle
builder, the impact report, the `library` store with its contract
([knowledge/README.md](../knowledge/README.md),
[features/knowledge-format.md](features/knowledge-format.md)), the first full set of
entries ([features/knowledge-content.md](features/knowledge-content.md)), the page that
shows them, the weekly watch ([features/source-watch.md](features/source-watch.md)), paper
intake as a command ([features/paper-intake.md](features/paper-intake.md)) and the
workflow that rebuilds the pack on a branch. The watch has not had its first supervised
run (#51). Still to come: the import page (#57, in draft pull request #270), the intake
workflow (#55), and offering entries back to the project (#59).

## 6. Maps and visualisation

- **Globe and map:** MapLibre GL JS 6 with its globe projection, and deck.gl
  for hexagons, arcs and extrusions. This is the stack spatially-relate's web
  app already uses, so its modules carry over. Pin deck.gl 9.4 at first:
  version 10 came out on 2026-12-25 and makes WebGPU the default.
- **Basemap and terrain:** a self-hosted PMTiles basemap and open terrain
  tiles, so the app depends on no tile service.
- **Field layer:** a custom layer that holds pattern textures and computes
  baseline plus pattern times warming in the shader. Dragging a scenario slider
  redraws the globe without touching the CPU. `@carbonplan/zarr-layer` already
  draws Zarr pyramids on the MapLibre globe and is the starting point.
- **Cartography for climate:** equal-area projections for global views;
  diverging colour ramps centred on zero for anomalies and sequential ramps for
  totals, using perceptually uniform, colour-blind-safe palettes; hatching
  where models disagree, following IPCC practice; a legend on every map.
- **Charts:** ensemble plumes with quantile bands, attribution stacks,
  return-period curves, and small multiples by scenario.
- **Linked views:** one selection drives the map, the charts, a graph view of
  the stores and the query console.

## 7. Data

Two kinds of asset, both static files. The data research tested each source
for anonymous access, cross-origin headers and range requests; those tests
were header checks, not runs in a real browser.

**Read live**, where the tests passed:

- Overture buildings, roads and places for a study area, through
  spatially-relate's import.
- Open terrain tiles for inundation.
- ERA5 reanalysis fields from the public Zarr archive. Its plain URLs send no
  cross-origin headers, but the storage API route does, so this needs a small
  custom reader.
- Small series: several observed-temperature and ocean datasets, boundaries,
  an emissions API, and per-location climate series. Two of them, Berkeley Earth
  and the free Open-Meteo API, are for non-commercial use only and labelled so.

**Baked offline** into packs, because the source is unreadable from a browser
or badly chunked for maps:

| Pack | Holds | Estimated size |
| --- | --- | --- |
| `indicators` | Observed temperature from five datasets, greenhouse gases, ocean heat, sea level, sea ice; refreshed weekly | under 3 MB |
| `scenarios` | Scenario emissions and forcing, the FaIR calibration | 20–40 MB |
| `emissions-energy` | National emissions and energy series | 10–25 MB |
| `warming-levels` | Model-ensemble median, range and sign agreement by warming level and season, about six variables at 1° | 30–60 MB |
| `climatology` | Observed monthly fields and 30-year normals | 80–120 MB |
| `local-indices` | Downscaled heat, rainfall and drought indices by warming level, land only | 50–100 MB |
| `basemap` | World basemap to a modest zoom, country and region outlines | 60–100 MB |
| `exposure` | Population on H3 cells, cities, power plants, basins | 30–120 MB |
| `hazards` | Flood depths, storm tracks, sea-level quantiles, climate classes | 100–200 MB |
| `knowledge`, `atlas` | The two Relate bundles | to be measured |

The explorer links to the [AR6 Scenarios Database](https://doi.org/10.5281/zenodo.7197970).
Its terms restrict redistribution of substantial parts of the data. The owner
dropped the planned subset on 1 January 2027 (#49). No pathway from that
database goes into the pack.

The sizes are estimates. Packs load lazily. The first screen at `/` stays
under 5 MB. It loads indicators and the questions. The basemap and
warming layers wait for the map, and the graph engine for a store.

The only server-like piece is a scheduled GitHub Action: weekly for
indicators, arriving as a pull request, and quarterly for gridded packs, which
it uploads. It builds each pack from primary sources. The pipeline should not
assume CMIP6, because CMIP7 output has started to appear.

**Hosting.** The recommendation is a static host that allows custom headers
for the app and an object store with free egress for the packs, with
cross-origin and range headers exposed and versioned, immutable paths. GitHub
Pages works for the app and small packs, but it has a 1 GB site limit and
cannot set headers.

Rules:

- Every pack has a manifest with its sources, licences, build date and a hash.
  The `knowledge` store holds the same facts as `Dataset` nodes.
- No paid data, and nothing committed whose licence forbids redistribution.
  Non-commercial and share-alike data is allowed and labelled in the manifest,
  the interface and the docs
  ([features/data-licences.md](features/data-licences.md)).
- A preprocessing pipeline in `pipeline/` builds every pack from primary
  sources, so a pack can be rebuilt and audited.

Every source, its licence, its test result and the toolchain are in
[research/05](research/05-data-and-browser-stack.md).

## 8. Phases

Each phase ends with something usable. Sizes assume one developer and are
estimates, not commitments.

Because all four threads matter, Phase 1 also carries one thin slice of each of
the other three, so every thread is exercised end to end early:

- **Local:** one coastal study area with sea-level inundation and road access.
  Its data is built, for [Charleston, South Carolina](../packs/coast-charleston/README.md).
- **Systems:** World3 run from a graph, with a loop explorer.
- **Physics:** a latitude-band energy balance model with ice-albedo hysteresis.

Phases 2 to 4 then deepen each thread as written below.

**Where Phase 1 stands** (2027-01-02, main at `992eacf`). "In review" means a draft pull
request that is not merged.

| Item of Phase 1 | State |
| --- | --- |
| Scenario builder | SSPs and editable emissions are on main. CMIP7 presets are not started (#40, #41) |
| FaIR ensemble; energy balance, carbon budget, Kaya | On main |
| Dashboard of observed indicators | On main |
| Warming-level and pattern-scaled maps | On main, with model agreement. The base map is a placeholder (#47) |
| Heat-stress layer | Waits for the owner's Climate Data Store key (#29, #30). The builder is in review (#267) |
| `knowledge` and `workspace` stores, run lineage | On main. Lineage for experiments and degree days is in review (#268) |
| First six experiments | Three on main, three in review (#269) |
| Thin slice, local: coast and road access | Model and data on main. The page is in review (#264) |
| Thin slice, systems: World3 from a graph | The engine is in review (#247). The page with the loop explorer is not started (#38) |
| Thin slice, physics: ice-albedo hysteresis | On main |

**What comes next** (decided 2027-01-01). When the current wave of Phase 1 work
has landed, the next wave is Phase 2 (place), a second audit round, and Phase 3
(systems). Firefox and Safari stay for later.

### Phase 0: foundations and five spikes (2–3 weeks)

The spikes retire the main risks before any feature work.

1. **FaIR in WebAssembly.** Port the model, run the constrained ensemble, and
   match Python FaIR golden files. Exit: relative error under 1e-10 per member,
   and a full ensemble in under half a second.
2. **Four stores in one tab.** Open two read-only bundles, one OPFS store and
   one in-memory fork across workers; pass rows between them; kill and replace a
   worker. Exit: measured memory per store and a working recovery path.
3. **A field on the globe.** Read one Zarr pattern pack, draw it on the globe,
   and scale it in the shader. Exit: 60 frames per second while dragging.
4. **A bundle built with spatially-relate.** Build a small `atlas` natively,
   convert it to a browser-openable bundle, and open it read-only in the tab.
   Exit: a region query returns in the browser.
5. **Live data in a real browser.** Read one field from the reanalysis
   archive, one Overture extract and one terrain tile from the deployed app.
   The research checked response headers only. Exit: each source either works
   or moves to the baked list.

Also in this phase: repository scaffold, continuous integration, the coordinator
and its store registry, and the pack manifest format.

### Phase 1: the world (6–8 weeks)

- Scenario builder with SSP and CMIP7 presets and editable emissions.
- FaIR ensemble with plumes for concentrations, forcing and temperature.
- Energy balance explorer, carbon budget and Kaya calculators.
- "Where are we now" dashboard of observed indicators with dataset spread.
- Warming-level and pattern-scaled maps on the globe, with model agreement.
- Heat-stress layer.
- `knowledge` and `workspace` stores; run lineage; the first six experiments.

Exit: a user can change an emissions path and see global temperature, its
uncertainty and a regional map respond, and can trace any number to its source.

### Phase 2: from the world to a place (6–8 weeks)

- `atlas` store with regional summaries by country, IPCC region and H3 cell.
- Place stores: import a study area in the tab, with a memory meter.
- Sea-level rise with connected inundation, and exposure of buildings and
  people.
- Access under hazard: road closures from flood polygons, service areas.
- Extremes: return-period shifts for a chosen site.
- Climate classification shift and climate analogues.

Exit: for a chosen coastal city, the app shows what floods at a given sea
level, who is exposed and which facilities lose road access, with ranges.

### Phase 3: systems, economics and tipping (5–7 weeks)

- System-dynamics engine reading model structure from the graph; World3 and
  Earth4All; a loop explorer.
- Tipping-element network and cascade runs.
- Conceptual models: ice-albedo hysteresis, ocean overturning, chaos.
- DICE and a simple social cost of carbon coupled to FaIR.
- Scenario forks as stores, with side-by-side comparison.

### Phase 4: spatial physics (open-ended)

- A global spatial energy balance model on the GPU with process switches.
- Flood solver; variability emulator; stretch models.

### Throughout

- Validation suites and golden files for every model.
- Offline use through a service worker and cached packs.
- Accessibility: keyboard paths, text alternatives for maps, colour-blind-safe
  palettes.
- An optional in-tab explainer agent with read-only access to the stores. The
  spatially-relate web app already has one to adapt.

## 9. Validation and honesty

- **Against references.** FaIR against Python FaIR 2.2.5 and 2.3.0, on the
  eight re-harmonised SSPs of the scenario pack and on the published emissions
  of five RCMIP v5.1.0 experiments. RCP8.5 and SSP3-7.0-lowNTCF, with all gases
  from emissions, follow the protocol's setup, apart from the inputs the
  validation README lists. The bell curve of 1000 PgC, the CO2 pulse and the
  CO2 removal use RCMIP's emission rows only. The model cannot hold the other
  greenhouse gases at pre-industrial concentrations. The template specifies
  this for both pulses. For the bell curve we infer it from CMIP6 and RCMIP's
  zero emissions. These three runs test the port only. In the native build on
  x86-64 Linux all 841 members agree to a relative error below 1e-10.
  The WebAssembly build that the app ships is less exact for values next to
  zero; the [validation
  README](../validation/fair/README.md#the-rcmip-experiments) has its measured
  errors and lists the experiments that cannot be run. No comparison is made
  with other models' RCMIP results. Ensemble percentiles against published
  assessed ranges; indices against established reference libraries; flood
  solvers against analytic cases. Each model's reference, tolerances, golden
  files and tests are recorded in `validation/<family>/validation.json`, which CI checks
  ([validation/README.md](../validation/README.md)).
- **Determinism.** Seeded random number generators per ensemble member and our
  own math functions in WebAssembly, so runs repeat across browsers. GPU results
  are labelled approximate.
- **Labels.** Every output says what kind of thing it is: observed, assessed,
  emulated or illustrative. A teaching model never shares a chart with an
  assessed projection without that label.
- **Scenario framing.** The old top-end scenario, SSP5-8.5, is presented as a
  stress test and not as business as usual, in line with the CMIP7 design.
- **Dates.** Every scientific claim shows its source and its "as of" date.
- **Audits.** Independent audits try to break what the code and documents claim. The
  method, the records and the list of open items are in [audits/](audits/README.md).

## 10. Risks

| Risk | Mitigation |
| --- | --- |
| Memory: shared 4 GiB per module, never returned | One worker per heavy store; recycle workers; cap study-area size; a meter in the UI |
| An engine trap takes down a worker | All stores in workers; the coordinator restarts and reopens; OPFS stores survive |
| Relate releases weekly and its API moves | Pin the version; wrap it behind the coordinator; upgrade deliberately |
| A public bucket lacks the headers a browser needs | Test each source in Phase 0; prebuild a pack for any that fails |
| WebGPU is missing in Firefox on Linux and Android | CPU fallback for per-pixel kernels; GPU-only models are marked as such |
| Threads in WebAssembly need headers some hosts cannot set, and Safari lacks the lenient mode | Start single-threaded with a worker pool; add a threaded build later behind detection |
| Data licences: per-model terms in CMIP6, non-commercial elevation data | A licence field on every pack, checked by a test; a label wherever the data is shown; a warning to commercial reusers in the README |
| False precision on local maps | Ensemble spread, agreement hatching and plain-language caveats by default |
| Scope: 18 models is a lot | Phases end usable; Phase 1 alone meets the core goal |
| Scientific content goes stale | Dated, versioned packs with a rebuild pipeline |

## 11. Decisions

Made on 2026-12-31, in four rounds.

| Decision | Choice |
| --- | --- |
| Next step | Start Phase 0 |
| Audience | Public and open source. No paid data. ("No non-commercial data" was part of this choice until it was replaced on 2027-01-01: see "Non-commercial data" below.) |
| Emphasis | All four threads matter: global science, local impacts, systems and economics, spatial physics. See the note under section 8. |
| Front end | SvelteKit with its static adapter, Vite and TypeScript |
| FaIR route | Clean port in our own Rust crate, validated against Python FaIR |
| spatially-relate gaps | Built in parallel: features land in spatially-relate on a branch while this app uses them |
| Proposals | All 23 filed as issues on spatially-relate |
| Hosting | GitHub Pages first; move packs to an object store when they outgrow it. (The second half was replaced on 2027-01-01: see "Large packs" below.) |
| Relate version | Pin 1.7.0 and adopt store export when it is released |
| Pull requests | Opened for the working branch here (#1) and on spatially-relate for global grids (#283), area-weighted zones (#286) and typed results (#287), stacked. Later features are pushed as branches until a pull request is asked for. (The last sentence was replaced: see "How the next phases are built" below.) |
| Relate CLI | Built from source in the build container, since release downloads are refused there |
| spatially-relate order | Global grids (SR-01), then area-weighted zonal statistics (SR-05), then typed results (SR-06), stacked |
| Licences | Code Apache-2.0. Data and text written for the project CC BY 4.0. Third-party data keeps its own licence. |
| After Phase 0 | Continue into Phase 1 without a check-in, FaIR explorer first |
| Deployment | A workflow publishes to GitHub Pages on every push to main |
| Browsers | Chromium first. Firefox and Safari testing and fallbacks in Phase 2. (The timing was replaced on 2027-01-01: see "Next wave" below.) |
| FaIR calibration | fair-calibrate v1.4.1, the full 841 members. The explorer draws the AR6 assessed ranges beside each scenario and explains why they differ. |
| FaIR explorer, first version | Editable emissions, forcing breakdown, sensitivity view and scenario comparison |
| FaIR test bar | Strict on Linux and in CI. A documented allowance on platforms whose math library rounds differently. |
| Area-weighted coverage | With area weights, coverage is the share of area with valid data |
| Decision records | Keep ADR 0077 and ADR 0078 as proposed, for review in their pull requests |
| How the next phases are built | Parallel workflows: one branch and pull request per topic, each with an implement agent, an independent review agent on a different model, and a fix agent. ("On a different model" was replaced on 2027-01-01: see "Independent review" below.) |
| Merge gate | CI green, a clean independent review after fixes, and a spot-check of the diff. Then squash-merge, in both repositories. (Who merges and what the review is were settled on 2027-01-01: see "Who merges" and "Independent review" below.) |
| macOS CI on spatially-relate | Queued macOS jobs do not block a merge when the Linux, browser and end-to-end jobs pass |
| First app batch | FaIR explorer, warming map with regions, energy balance and carbon budget, observations dashboard, knowledge store and experiments |
| First spatially-relate batch | Bounding-box and validation fixes (#284, #285), splitting wide and polar features (#271), a Zarr reader in the browser (#263), time and level axes (#262) |

Made on 2027-01-01, about how new knowledge gets in (section 5.1).

| Decision | Choice |
| --- | --- |
| Route into the project (2027-01-01) | Only through a reviewed pull request: a weekly watch opens issues, paper intake runs unattended in GitHub Actions for a DOI and opens a pull request, the owner reviews it, and merging rebuilds the knowledge pack and redeploys the site. Automation changes nothing on main and merges nothing. |
| Sign-off (2027-01-01) | The owner personally reviews every intake pull request |
| Evidence (2027-01-01) | Anything with a DOI, labelled by kind and peer-review status. A single study never replaces an assessed value; it is recorded beside it. Datasets and software the app is built from may have an address and a version where there is no DOI. |
| Watch scope (2027-01-01) | New versions of sources the app uses, annual flagship updates, and a literature radar as one weekly digest issue |
| Import in the browser (2027-01-01) | A user can run the same import with their own OpenAI or Anthropic API key. It updates only the `library` store in that browser. It ships alongside the intake in GitHub Actions. |
| One pipeline, two hosts (2027-01-01) | Intake logic is written once, as dependency-free ES modules for Node and the browser, calling either provider's HTTP API with fetch. The model gets no tools; code checks every statement against the source text. |
| Observations refresh (2027-01-01) | Weekly, arriving as a pull request (the plan said nightly) |

Made on 2027-01-01, about data licences, the next wave and spatially-relate.

| Decision | Choice |
| --- | --- |
| Non-commercial data (2027-01-01) | Allowed everywhere, labelled. Replaces "no non-commercial data". It may be committed where its licence allows redistribution, and services limited to non-commercial use may be read live. The manifest, the interface and the docs label it, and the README warns commercial reusers. Paid data stays out, and data that may not be redistributed is never committed. |
| Sources this brings back (2027-01-01) | Berkeley Earth (CC BY-NC 4.0) may join the observations pack, PRIMAP-hist may use its current version (CC BY-NC-SA 4.0), and Open-Meteo's free API (data CC BY 4.0, service non-commercial) is an allowed live source |
| US Government series with no licence statement (2027-01-01) | NOAAGlobalTemp, NASA GISTEMP and the NOAA greenhouse gas records are included, labelled "US Government work, no licence statement", with the citation the provider asks for<br>**Source check, 2027-01-01 (#167).** The [NOAA GML disclaimer](https://gml.noaa.gov/about/disclaimer.html) does state terms. The existing greenhouse gas files carry the public-domain label and the Mauna Loa series also carries CC BY 4.0 for the Scripps values. This records the pack as it stands pending the label decision in #164. |
| Scenario pack licences (2027-01-01) | Keep the CC BY-SA 4.0 labels, the conservative reading of the conflict between fair-calibrate's CC BY 4.0 and its share-alike inputs. Keep the files built on inputs with no named licence, marked unresolved. |
| Cited numbers from assessment reports (2027-01-01) | Small tables of numbers transcribed from IPCC assessment reports may be committed: the numbers only, each cited to its report and table, marked in the manifest as cited numbers (`LicenseRef-IPCC`). The report stays copyright IPCC with no open licence; no text, table layout or figure is copied. |
| Built knowledge pack (2027-01-01) | The built pack and bundle stay committed. A workflow the owner can start on a conflicted branch merges main and rebuilds them; it is built with the intake workflows. |
| Model providers for paper intake (2027-01-01) | An Anthropic key or an OpenAI key alone is enough. With both, one provider extracts and the other checks. |
| Next wave (2027-01-01) | Phase 2 (place), a second audit round, and Phase 3 (systems). Firefox and Safari stay for later. (Extended on 2027-01-01 to all phases: see "How far the maintainer runs" below.) |
| spatially-relate joins (2027-01-01) | Keep refusing a single edge from 180° to −180° away from a pole |
| spatially-relate decision records (2027-01-01) | ADR 0080, 0081 and 0082 stay proposed until the owner accepts them |
| spatially-relate follow-ups (2027-01-01) | zstd and blosc decoding for the Zarr reader, the count of steps above a threshold, belts closed on a meridian other than ±180°, and rebuilding the borders demo store |

Made on 2027-01-01, about the start page, the coastal study area, World3 and the cell limit in
spatially-relate.

| Decision | Choice |
| --- | --- |
| Start page (2027-01-01) | The start page opens at the site's root and is held to the 5 MB first screen. The Stores page moves to `/stores` (#27, #147). |
| First coastal study area (2027-01-01) | Charleston, South Carolina. The build checks it against the criteria in #34 before any pack is committed (#34, #68, #84, #110). |
| Elevation data for it (2027-01-01) | DeltaDTM, once the licence on its download page is confirmed (#34, #68) |
| World3 (2027-01-01) | The version of the 1974 book is built first, with PyWorld3 1.1 as the reference (#37) |
| spatially-relate cell ceiling (2027-01-01) | The native limit on cells in geo-analyze (`maxCells`) stays as it is and is documented (johnymontana/spatially-relate#322) |

Made on 2027-01-01, at the handover. "The maintainer" is whoever runs the work from day to day, which may
be a coding agent. Where a row says "Reading:", an answer left something open and the maintainer read it
that way: that part is not the owner's words.

| Decision | Choice |
| --- | --- |
| Who merges (2027-01-01) | The maintainer squash-merges its own pull requests, here and in spatially-relate, when all CI jobs are green, an independent review finds nothing blocking after fixes, and it has read the final diff. Pull requests on `intake/...` and `automation/...` branches stay the owner's. Reading: the older rule on queued macOS jobs in spatially-relate still holds, see "macOS CI on spatially-relate" above. |
| Independent review (2027-01-01) | Two reviewers that did not write the change and get only the issue, the diff and AGENTS.md. One tries to break it, one checks it against the criteria and the science. They may run on the same model family as the author; the pull request says which was used. |
| Open questions for the owner (2027-01-01) | The maintainer builds on the assumption stated in the issue, names it in the pull request, and redoes the part if the owner later answers differently. Where the assumption is to stop (no data committed, no upload, no key), it skips that and goes on (#164, johnymontana/spatially-relate#343). Reading: it does everything up to the owner's step, writes on the issue what the owner has to do, and takes the next issue. |
| How far the maintainer runs (2027-01-01) | Through Phase 1, knowledge intake, Phase 2, the second audit, Phase 3 and Phase 4, in that order, with the spatially-relate work each phase needs. It writes a status report at the end of each phase and goes on without waiting. |
| Street extract of the Charleston bundle (2027-01-01) | To be published as a release asset of this repository, without the contact columns, with licences, attribution and checksums. The pack's README is then to name the address (#199). |
| First scheduled runs (2027-01-01) | `observations.yml` and `watch.yml` are to be disabled until the owner wants to supervise their first runs. The owner disables them; the maintainer neither enables nor starts them (#60, #51). |
| CMIP7 marker emissions (2027-01-01) | May be committed, marked unresolved: `NOASSERTION` with the wording found in the manifest, `licence_status` unresolved in the files, and shown in the interface (#40) |
| AR6 scenario database (2027-01-01) | Dropped. None of its data is committed. The terms are to be recorded, and the explorer is to link to the database (#49). |
| Large packs (2027-01-01) | They go to Cloudflare R2 behind a custom domain. The owner creates the bucket, the domain and the credential, which is kept as a secret (the answer says a repository secret; #96 also allows an environment's). Rule 4 in AGENTS.md then names that one address. Manifests, and the fonts and icons of the basemap, stay in the repository (#96, #66). Reading: once the owner's set-up exists, the maintainer starts the upload workflow and never reads the credential. |
| Climate Data Store key (2027-01-01) | The owner adds it as a repository secret and starts the workflow that builds the packs. The maintainer prepares the builder and the workflow and never handles the key (#29, #97). |
| Spatial energy balance model (2027-01-01) | Our own Rust model from the papers, with our own inputs from open sources. The published GREB code is run as a reference and read only for the numerics the papers leave out. None of it is copied or committed, and the authors are not asked for a licence first (#130 to #133). |
| spatially-relate npm releases (2027-01-01) | The maintainer makes them. The next one is major, 1.0.0, because decision record 0080 changes the convention. It is requested once the criteria of its issue are met, including the macOS result on that commit (johnymontana/spatially-relate#316, then johnymontana/spatially-relate#340). Reading: the release pull request is merged, which requests publication, when the criteria that can be met before publication are met; publication itself waits for CI on that commit, the macOS jobs included. |
| Storm tracks (2027-01-01) | IBTrACS tracks since a stated year may be committed in a pack. The manifest is to say `NOASSERTION` with the wording found, and the interface to show it (#105). |
| River basins (2027-01-01) | HydroSHEDS is used, and nobody writes to its publisher. The owner's reason: it is integrated into the app and not distributed as a stand-alone product. It keeps its own licence, which is read before anything is committed, stated with its conditions in the manifest, and labelled in the interface and the docs (#106). |
| Exit criteria of Phases 3 and 4 (2027-01-01) | Both proposed sentences stand, and the closing checks may be written. Phase 4 closes only when the stretch models are done as well (#128, #144; #141, #142, #143). |
| spatially-relate rings round a pole (2027-01-01) | The disagreement is measured first. The stored box and location may then change, only for the extreme rings where they disagree with the area, and for no feature in the committed fixtures or the IPCC regions (johnymontana/spatially-relate#317). |

## 12. Repository layout

```
app/            the web app: UI, map, charts, experiments; the store runtime is in
                app/src/lib/runtime/
crates/         Rust models compiled to WebAssembly, one crate per family
knowledge/      entries of the knowledge graph, their schema and the shared core
intake/         paper intake: modules that run in Node and in a browser
packs/          pack manifests and small packs; large packs are to live in a bucket (#96)
pipeline/       offline builders for packs and the Relate bundles, scripts of workflows
validation/     golden files and reference comparisons
docs/           this plan, the research, decisions, audits, images
.github/        workflows and the form for a new model
```

Code for the GPU (Phase 4) has no directory yet.
