<h1 align="center">world-data-models</h1>

<p align="center">
  <b>A climate lab that runs in a browser tab.</b><br>
  Change the world's emissions, run a real climate model on your own machine,
  and trace every number back to its source.
</p>

<p align="center">
  <a href="https://johnymontana.github.io/world-data-models/"><b>Open the lab</b></a> ·
  <a href="#what-you-can-do-today">What you can do</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="#status">Status</a> ·
  <a href="#run-it-yourself">Run it yourself</a>
</p>

<p align="center">
  <a href="https://github.com/johnymontana/world-data-models/actions/workflows/ci.yml"><img src="https://github.com/johnymontana/world-data-models/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI on main"></a>
  <a href="https://github.com/johnymontana/world-data-models/actions/workflows/pages.yml"><img src="https://github.com/johnymontana/world-data-models/actions/workflows/pages.yml/badge.svg?branch=main" alt="Deploy to GitHub Pages"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/code-Apache--2.0-blue" alt="Code: Apache-2.0"></a>
</p>

<p align="center">
  <a href="https://johnymontana.github.io/world-data-models/globe"><img src="docs/images/warming-map.webp" alt="The warming map: a globe coloured by warming in 2090 under SSP3-7.0, with West and Central Europe selected and its values from ten climate models" width="100%"></a>
</p>

There is no backend. The climate models are Rust compiled to WebAssembly, the
maps are computed in a shader, and what the science says, what was run and how
places relate live in several [Relate](https://relatedb.ai/) graph databases
inside the tab. The spatial graphs are built with
[spatially-relate](https://github.com/johnymontana/spatially-relate).

- **Real models.** FaIR, in a newer version than the one IPCC AR6 used beside
  MAGICC to assess scenarios, runs all 841 members of its calibrated ensemble in
  about a quarter of a second (217 to 280 ms in Chromium on an Apple Silicon Mac,
  2027-01-02).
- **Uncertainty is always visible.** Ranges, ensembles and disagreement between
  datasets are part of the charts and maps.
- **Every number has a source.** Data packs carry a licence and a SHA-256 for
  each file, and the app refuses a file that does not match.

## What you can do today

Everything here is on `main` and on the [published site](https://johnymontana.github.io/world-data-models/).

<table>
  <tr>
    <td width="50%" valign="top">
      <a href="https://johnymontana.github.io/world-data-models/fair"><img src="docs/images/fair.webp" alt="The FaIR page: warming under SSP2-4.5 with its range, AR6's assessed ranges as boxes, and an editor for emissions by decade"></a><br>
      <b>Change emissions, see the warming.</b> Pick one of eight SSP scenarios, drag emissions by decade or set a net-zero year, and compare with AR6's assessed ranges.
    </td>
    <td width="50%" valign="top">
      <a href="https://johnymontana.github.io/world-data-models/globe"><img src="docs/images/precipitation-map.webp" alt="The warming map showing the change in precipitation"></a><br>
      <b>See where it lands.</b> Temperature and precipitation by place, year and season, from ten CMIP6 models, with their agreement and 58 IPCC regions.
    </td>
  </tr>
  <tr>
    <td valign="top">
      <a href="https://johnymontana.github.io/world-data-models/observations"><img src="docs/images/observations.webp" alt="Global surface temperature since 1850 in seven records"></a><br>
      <b>Check what has been observed.</b> Temperature, greenhouse gases, sea level, ice and ocean heat, with the spread between datasets. <i>The chart includes Berkeley Earth data, CC BY-NC 4.0: non-commercial use only.</i>
    </td>
    <td valign="top">
      <a href="https://johnymontana.github.io/world-data-models/experiments/how-much-warming-do-aerosols-hide"><img src="docs/images/experiment-aerosols.webp" alt="An experiment: warming added by cutting sulphur quickly or slowly, beside the warming from CO2 still to be emitted"></a><br>
      <b>Try an open question.</b> Three experiments so far: the carbon left, the warming that aerosols hide, and how sensitive the climate is.
    </td>
  </tr>
  <tr>
    <td valign="top">
      <a href="https://johnymontana.github.io/world-data-models/energy-balance"><img src="docs/images/energy-balance.webp" alt="Hysteresis: global temperature as sunlight falls and then rises follows two different paths"></a><br>
      <b>Push the climate over, and try to pull it back.</b> Ice-albedo tipping in a latitude energy balance model, and the slow ocean in a two-layer one.
    </td>
    <td valign="top">
      <a href="https://johnymontana.github.io/world-data-models/stores"><img src="docs/images/cypher-console.webp" alt="The Cypher console: a query over the knowledge graph that counts claims and sources for each open question"></a><br>
      <b>Query the graphs.</b> A read-only Cypher console over the stores in your tab. You can also fork a store, or kill a worker and watch it recover.
    </td>
  </tr>
</table>

Other pages cover the [carbon budget](https://johnymontana.github.io/world-data-models/carbon-budget),
the [Kaya identity](https://johnymontana.github.io/world-data-models/kaya) and national emissions by gas,
[how long old cars and power plants keep emitting](https://johnymontana.github.io/world-data-models/stock-turnover),
[heating and cooling degree days](https://johnymontana.github.io/world-data-models/degree-days) for a place,
the [knowledge graph](https://johnymontana.github.io/world-data-models/knowledge)
and the [runs](https://johnymontana.github.io/world-data-models/runs) recorded in your browser.

### Where does this number come from?

Pages that run a model record the run you settle on. Opening the panel shows the
scenario, the edits, the model version, and the source, licence and checksum of
every input. The experiments and degree days do not have the panel yet.

<p align="center"><img src="docs/images/lineage.webp" alt="The panel Where does this come from, listing the run, scenario, model module, checksums, sources and licences" width="85%"></p>

## How it works

### Architecture

<p align="center"><img src="docs/images/architecture.nifdi.svg" alt="Offline builders turn published sources into data packs and graphs. A static site serves them with the app. In the browser tab a verified reader checks each file, and the page thread drives a globe, model workers and Relate workers." width="100%"></p>

Everything expensive happens before publishing or in your tab. Builders in
[`pipeline/`](pipeline/) turn published data into packs with a manifest. GitHub
Pages serves static files. In the tab, models and databases each run in Web
Workers, so the page stays responsive and a crashed engine can be replaced.

### Data sources and models

<p align="center"><img src="docs/images/data-and-models.nifdi.svg" alt="Each row leads from sources through a data pack and a model to the pages that use it" width="100%"></p>

The diagram shows the main path of each row. Some pages use more: the experiments
also run FaIR and the two-layer model, for example. Each model is checked against a reference:

| Model | Runs as | Checked against |
| --- | --- | --- |
| [FaIR](crates/wdm-fair/README.md) | Rust | Python FaIR 2.2.5 and 2.3.0, AR6's assessed warming ([how](validation/fair/README.md)) |
| [Energy balance and two-layer](docs/features/energy-balance.md) | Rust | climlab, SciPy, closed-form solutions ([how](validation/ebm/README.md)) |
| [Pattern scaling](docs/features/warming-map.md) | WebGL shader | the CMIP6 models it is built from, which is not an independent test. Only the years of crossing warming levels are checked against the IPCC Atlas, for eight of the ten ([record](validation/pattern-scaling/validation.json)) |
| [Carbon budget and Kaya](docs/features/carbon-budget.md) | TypeScript | AR6, the Global Carbon Budget |
| [Stock turnover](docs/features/stock-turnover.md) | TypeScript | SciPy, closed-form solutions ([how](validation/turnover/README.md)) |
| [Degree days](docs/features/degree-days.md) | TypeScript | xclim ([how](validation/degree-days/README.md)) |
| [Connected inundation](crates/wdm-inundation/README.md) | Rust; no page yet | scikit-image, SciPy ([how](validation/inundation/README.md)) |

### How Relate and spatially-relate are used

<p align="center"><img src="docs/images/graph-stores.nifdi.svg" alt="At build time Relate and spatially-relate extensions turn entries, regions, patterns and streets into graph packs, bundles and region means. At run time a coordinator opens a read-only reference worker, a durable workspace worker and in-memory scenario forks." width="100%"></p>

**[Relate](https://relatedb.ai/)** is an embedded openCypher graph database. Its
WebAssembly build runs in workers, and each store has one job:

- `knowledge` holds 277 entries: claims with their confidence wording, concepts,
  models, scenarios, open questions, and the sources behind them.
- `atlas` holds the 58 IPCC regions and which of them touch. The map uses it to find
  a region's neighbours.
- `workspace` holds the runs you record, each linked to the model version, scenario and
  data packs it used. It stays in your browser.
- `library` is for papers a visitor imports. The store works, but no page imports yet.

Relate has no query across databases, so a small
[coordinator](docs/architecture/app-foundation.md) joins stores on shared keys
and copies rows between them.

```cypher
// Which open questions does the evidence in the graph speak to most? (store: knowledge)
MATCH (q:OpenQuestion)-[:ABOUT]->(t)<-[:ABOUT]-(c:Claim)-[:SUPPORTED_BY]->(s:Source)
RETURN q.question AS question, count(DISTINCT c) AS claims, count(DISTINCT s) AS sources
ORDER BY claims DESC LIMIT 6
```

**[spatially-relate](https://github.com/johnymontana/spatially-relate)** does the
spatial work at build time, as native Relate extensions: it imports the region
polygons, finds shared borders, averages every climate pattern over every region,
and turns streets into a routable network for Charleston, South Carolina. No page
runs it in the browser yet. Its WebAssembly package is used only in tests, a spike and
build checks, which route over the Charleston streets; the first page to build on that network is in
review ([#264](https://github.com/johnymontana/world-data-models/pull/264)).

## Status

As of 2027-01-02. The world scale works; places, systems and spatial physics are still to come.
[The handoff](docs/HANDOFF.md) has the details and the order of work.

| | |
| --- | --- |
| **Works now** | All 14 pages, the graph runtime, recorded runs, the source watch and observation refresh (built, first runs pending) |
| **In draft pull requests** | Charleston flooding and hospital access, three more experiments, paper import in the browser, a shared year and place, data sources on every page, World3's engine, accessibility checks and [more](https://github.com/johnymontana/world-data-models/pulls) |
| **Still to build in Phase 1** | Heat stress, World3's page, CMIP7 scenarios, shareable links, saved views, a detailed world map. Alongside it: offline use |
| **Later phases** | [Any city or coast](https://github.com/johnymontana/world-data-models/milestones), economics and tipping networks, spatial physics on the GPU |

**Good to know before you try it**

- Use a desktop browser. Chromium is the tested target. In a short trial every page
  also loaded in Playwright's Firefox and WebKit builds, which is not a test of Safari itself.
- Runs are stored in your browser. A private window may not be able to keep them.
- Country outlines on the map are a placeholder, and the map is slightly too wide for small phones.
- These are teaching tools built on simple models, not an assessment or a forecast.
  Each page says what its model leaves out.
- Some data is limited to non-commercial use: see [Licences](#licences).

Something wrong or confusing? [Open an issue](https://github.com/johnymontana/world-data-models/issues/new/choose).

## Run it yourself

You need Node 22.17 or newer and Rust with the WebAssembly target.

```sh
git clone https://github.com/johnymontana/world-data-models.git
cd world-data-models
rustup target add wasm32-unknown-unknown
cd app
npm ci
npm run dev        # http://localhost:5173
```

No key, account or database server is needed. [app/README.md](app/README.md) covers
building and testing, and [AGENTS.md](AGENTS.md) has every check and the rules for changes.

## Documentation

- **Direction:** [build plan](docs/PLAN.md), [handoff and current state](docs/HANDOFF.md)
- **Building:** [the app](app/README.md), [app foundation](docs/architecture/app-foundation.md),
  [adding a model](docs/features/adding-a-model.md), [validation](validation/README.md),
  [automation](docs/architecture/automation.md), [audits](docs/audits/README.md)
- **Pages:** [observations](docs/features/observations.md), [FaIR](docs/features/fair-explorer.md),
  [warming map](docs/features/warming-map.md), [experiments](docs/features/experiments.md),
  [carbon budget, Kaya and gases](docs/features/carbon-budget.md), [energy balance](docs/features/energy-balance.md),
  [stock turnover](docs/features/stock-turnover.md), [degree days](docs/features/degree-days.md),
  [knowledge](docs/features/knowledge-page.md), [runs](docs/features/runs.md)
- **Knowledge graph:** [entries and schema](knowledge/README.md), [what it holds](docs/features/knowledge-content.md),
  [paper intake](docs/features/paper-intake.md), [source watch](docs/features/source-watch.md)
- **Measurements:** [multi-store runtime](docs/spikes/02-multi-store.md), [a field on the globe](docs/spikes/03-globe-field.md),
  [prebuilt bundles](docs/spikes/04-bundle.md), [live data](docs/spikes/05-live-data.md)
- **Research:** [climate science](docs/research/01-climate-science-briefing.md), [spatially-relate](docs/research/02-spatially-relate-audit.md),
  [the Relate engine](docs/research/03-relate-engine.md), [browser-runnable models](docs/research/04-browser-runnable-models.md),
  [data and browser stack](docs/research/05-data-and-browser-stack.md),
  [feature proposals for spatially-relate](docs/spatially-relate-feature-proposals.md)

## Licences

Code is licensed under [Apache-2.0](LICENSE). Data and text written for this
project, including the docs and the knowledge pack, are licensed under
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Screenshots keep the
terms of the data they show.

**Third-party data keeps its own licence, and not all of it is open.** Some is
share-alike (most of `packs/scenarios`, and the streets in
`app/static/bundles/coast-charleston.rl`), some is under its publisher's own terms
with no open licence (the IPCC numbers in `packs/ar6-budgets` and `packs/emissions-by-gas`), some has no licence
statement, and the project also accepts data and live services limited to **non-commercial use**.
Each pack's `manifest.json` records the licence of its files, and
[Data licences](docs/features/data-licences.md) lists every pack and live source
with its class.

If you want to reuse the packs or run the site commercially, leave out every
pack file and live source marked `non-commercial` there. That includes the free
Open-Meteo API and, wherever they are used, Berkeley Earth and PRIMAP-hist 2.7 or
later. Two committed files are marked so: the table in `packs/emissions-by-gas` and
`packs/observations/data/temperature-berkeley.csv`. Files marked `share-alike` must
stay under their licence when you share an adapted version. Files marked
`restricted` or `unresolved` need clearing with their publishers, or leaving out.
Those marked `no-statement` are US Government works with no licence statement: give
the citation asked for, and check what applies where you are.
