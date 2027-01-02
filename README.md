# world-data-models

An in-browser lab for understanding climate change by running the models
yourself: world-scale and local-scale simulations, maps and charts, with no
backend. It uses several [Relate](https://relatedb.ai/) graph databases and
[spatially-relate](https://github.com/johnymontana/spatially-relate) compiled to
WebAssembly.

Status: Phase 0 is done and Phase 1 is starting. There is an app shell that runs
four Relate stores across three workers, a FaIR climate model in WebAssembly
validated against the Python reference and running in the app, and a warming
pattern drawn on a globe.

**Start** at `/` (navigation order 0) opens with questions, observed indicators
and a guide to the pages. It reads the observations pack without starting
Relate. **Stores** at `/stores` (order 90) opens the databases and query
console. These routes are relative to the site's base path.

- [Build plan](docs/PLAN.md)
- [Handoff](docs/HANDOFF.md): where the work stands, how it is organised and what comes next
- [The app](app/README.md): how to run, build and test it
- [App foundation](docs/architecture/app-foundation.md): the contracts feature branches follow
- [The FaIR model crate](crates/wdm-fair/README.md) and [how it is validated](validation/fair/README.md)
- [The connected-inundation crate](crates/wdm-inundation/README.md): which land a still sea reaches, and [how it is validated](validation/inundation/README.md)
- [Coastal flooding](docs/features/coast.md) at `/coast` shows how changing sea level affects road access to hospitals in Charleston.
- [Validation](validation/README.md): the record each model has, and [how to add a model](docs/features/adding-a-model.md)
- Spikes: [multi-store runtime](docs/spikes/02-multi-store.md), [a field on the globe](docs/spikes/03-globe-field.md), [prebuilt bundles](docs/spikes/04-bundle.md), [live data](docs/spikes/05-live-data.md)
- [The knowledge graph](knowledge/README.md): entries, their schema and the shared core, and [what it holds](docs/features/knowledge-content.md)
- [The knowledge page](docs/features/knowledge-page.md), at `/knowledge`: search and read that graph, with the source of every claim
- [Experiments](docs/features/experiments.md): open questions to try in the app, on the page `/experiments`
- [Degree days](docs/features/degree-days.md): the page `/degree-days` and the reader for the Open-Meteo climate API
- [Working in this repository](AGENTS.md)
- [Feature proposals for spatially-relate](docs/spatially-relate-feature-proposals.md)
- Research
  - [Climate science briefing](docs/research/01-climate-science-briefing.md)
  - [spatially-relate audit](docs/research/02-spatially-relate-audit.md)
  - [The Relate engine](docs/research/03-relate-engine.md)
  - [Models that can run in a browser](docs/research/04-browser-runnable-models.md)
  - [Data sources and browser stack](docs/research/05-data-and-browser-stack.md)

## Licences

Code is licensed under [Apache-2.0](LICENSE). Data and text written for this
project, including the docs and the knowledge pack, are licensed under
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).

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
later. One committed file is marked so: the table in `packs/emissions-by-gas`. Files marked `share-alike` must
stay under their licence when you share an adapted version. Files marked
`restricted` or `unresolved` need clearing with their publishers, or leaving out.
Those marked `no-statement` are US Government works with no licence statement: give
the citation asked for, and check what applies where you are.
