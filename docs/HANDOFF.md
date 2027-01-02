# Handoff

Written on 2027-01-01 for the next maintainer, who may be a coding agent, and for the owner who directs
the work. The block "State" is a snapshot of that day; the rest describes how the project works and what
comes next. It was checked against main at `871c2e1`; the one commit since, `d10906b`, changes one browser
check (#204). The dated facts outside State are of the same day: the follow-up issues in "How a change
lands", the counts and record numbers in "spatially-relate", the dates of the scheduled runs and the retry
time for #31. At the end of each phase, and at the next handover, the State block and its date are replaced
and those facts checked again.

**The owner answered sixteen questions at the handover,** after this document was first merged. The answers
are the last table of [PLAN.md](PLAN.md), section 11, and those about an issue's question are also on the
issue, as "Answered by the owner on 2027-01-01". Where the rest of an issue still reads otherwise, the
answer holds. This document has been brought in line with them.

"The owner" is the owner of the repository on GitHub. "The maintainer" is whoever runs the work from day
to day, which may be a coding agent. "#N" is an issue or pull request here;
`johnymontana/spatially-relate#N` is one in the library this app uses. The published site is
<https://johnymontana.github.io/world-data-models/>.

## Start here

1. Read [AGENTS.md](../AGENTS.md): layout, checks and rules.
2. Read [PLAN.md](PLAN.md), sections 1 to 3, 8, 9 and 11. It is the specification, and section 11
   records decisions that are already made.
3. Read "State" below, then the open pull requests: `gh pr list`. "Access to GitHub" says what you need
   for that and for pushing.
4. Look whether the two scheduled workflows are disabled, and remind the owner if they are not: the first
   runs are due on 4 and 5 January. Remind the owner too of the two set-ups that work waits for, the object
   store and the Climate Data Store key. All three are in "What only the owner does".
5. Set up the machine ("Set up a machine") and run its short test.
6. Read [app-foundation.md](architecture/app-foundation.md) before building a page or a model, and
   [automation.md](architecture/automation.md) before touching a workflow.
7. Read #164, the owner's open questions with the assumption used for each. Build on the assumption; do
   not wait for the answer.
8. Read "How a change lands". You merge your own pull requests, under the gate in its step 5.
9. On GitHub, list this project's open pull requests and its branches that never had one, and finish
   those first. Here that is every branch of this repository except `intake/...` and `automation/...`, which are the
   owner's. A pull request from a fork is not yours either: leave it, and tell the owner.
   In spatially-relate it is only work on an issue of the three "Climate lab" milestones: other people's
   pull requests and branches there (`parcel/...`, `claude/parcels-...`, `feature/...` and the like) are
   not yours to finish, merge or close, see "Not ours" under "spatially-relate". On 2027-01-01 this project
   had none in either repository: every change of its own was on main. #31 is open, but it holds up only
   #50, which waits for it, and the issues that name it in the last column of the table in "What to do
   next".
10. Take the first free issue from that table. #180 is a good first change. #199 comes right after it,
    because part of it has a date.

**In every later session,** read AGENTS.md and this document again, look at CI on main in both
repositories, and do steps 3, 4 and 9 before you take a new issue. GitHub holds the state; "State" is only
a snapshot.

## State on 2027-01-01

<!-- state:begin -->

Read from GitHub on 2027-01-01, about 17:39 UTC.

- **Main** here was at `d10906b` ("Make the degree-days memory check wait for each page it opens (#204)"), CI: all jobs green. The site is published from main by `pages.yml`.
- **Main of spatially-relate** was at `97f647f` ("Keep verified county stores across approved batches of one release (#369)"), CI without the macOS jobs: still running: browser-e2e.

### Milestones

Counted from the issues, not from GitHub's counters.

| Milestone | Open | Closed |
| --- | ---: | ---: |
| Phase 1: the world | 37 | 11 |
| Knowledge intake | 15 | 3 |
| Phase 2: from the world to a place | 46 | 0 |
| Phase 3: systems, economics and tipping | 18 | 0 |
| Phase 4: spatial physics | 16 | 0 |
| Throughout: validation, offline, accessibility, browsers | 20 | 2 |
| spatially-relate: Climate lab: world (Phase 1 support) | 8 | 5 |
| spatially-relate: Climate lab: place (Phase 2 support) | 31 | 0 |
| spatially-relate: Climate lab: systems and physics (Phase 3-4 support) | 7 | 0 |

### The issues that were being worked on

| Issue | How it ended |
| --- | --- |
| #17 | Closed by #175, merged as `e727440`. What the reviews left open: #193 |
| #24 | Closed by #170, merged as `db81eb6`. Left open: #192 |
| #145 | Closed by #176, merged as `32ce8ab`. Left open: #194 |
| #151 | Closed by #186, merged as `c23a3cb`. Left open: #195 |
| #33 | Closed by #188, merged as `12a1f36`. Left open: #196 |
| #31 | **Still open.** #185 merged as `fc460b1` and built the page; one criterion is left, see "What to do next". Left open by the reviews: #197 |
| #42 | Closed by #184, merged as `8f242be`. Left open: #198 |
| #34 | Closed by #189, merged as `762fdab`. Left open: #199 |
| #35 | Closed by #187, merged as `d1a87b0`. Left open: #200 |
| #23 | Closed by #191, merged as `23364a3`. Left open: #201 |
| #28 | Closed by #190, merged as `871c2e1`. Left open: #203 |
| johnymontana/spatially-relate#319 | Closed by johnymontana/spatially-relate#363, merged as `c2cb406`. Nothing left that needed an issue |
| johnymontana/spatially-relate#322 | Closed by johnymontana/spatially-relate#359, merged as `1713033`. Left open: johnymontana/spatially-relate#364 |
| johnymontana/spatially-relate#345 | Closed by johnymontana/spatially-relate#360, merged as `f8a1731`. Nothing left that needed an issue |

### Open pull requests

None of this project's pull requests was open in either repository, apart from the one that adds this document.

#204, merged as `d10906b`, belongs to no issue: it made one browser check wait for each page it opens, after that check had failed once on CI (see "Traps").

The branches of the merged pull requests are still on GitHub, each squashed into main; they hold nothing that main lacks, and the owner can delete them.

Main of spatially-relate has moved past this project's last merge there (`c2cb406`) through other people's work on parcels, which is not ours: see "spatially-relate".

Main is green. What is known to be wrong or unfinished is in the follow-up issues named in the table above and in [the list of open items](audits/open-items.md); "Traps" lists what bites while working.

The scheduled runs have not happened yet: see "What only the owner does".

<!-- state:end -->

## What exists on main

#31 is still open, but its page is on main and in these tables: "What to do next" says what is missing.

### Pages

Each page is a directory in `app/src/routes/`, and its check is in `app/e2e/`. FaIR always reads
`packs/scenarios`, which the table does not repeat.

| Address | Shows | Models and packs | Check | Document |
| --- | --- | --- | --- | --- |
| `/` | Start with questions, climate indicators and links to all pages | `packs/observations`, experiment entries | `start.mjs` | [pages](architecture/app-foundation.md#pages) |
| `/stores` | Stores: the databases in the tab, with a query console | knowledge and atlas packs | `stores.mjs` | none |
| `/observations` | Observed indicators and dataset spread | `packs/observations` | `observations.mjs` | [observations](features/observations.md) |
| `/fair` | Ensemble warming for an emissions scenario | FaIR, `packs/ar6-warming` | `fair.mjs`, `fair-explorer.mjs` | [fair-explorer](features/fair-explorer.md) |
| `/globe` | Change in temperature or precipitation by place, for the year or a season, with model spread and the error of the scaling | FaIR run, `app/static/packs/patterns`, `atlas-native.rl`, `app/static/basemap` | `warming-map.mjs` | [warming-map](features/warming-map.md) |
| `/experiments` | Sensitivity, carbon budget and aerosols as open questions | FaIR, two-layer, `packs/observations`, `packs/ar6-budgets`, `packs/emissions-history` | `experiments.mjs` | [experiments](features/experiments.md) |
| `/carbon-budget` | CO2 left for a limit | TypeScript, FaIR, `packs/ar6-budgets`, `packs/emissions-history` | `carbon-budget.mjs` | [carbon-budget](features/carbon-budget.md) |
| `/kaya` | Drivers of emissions, and the other greenhouse gases | TypeScript, the same two packs; `packs/emissions-by-gas` (non-commercial) for the section on gases only | `carbon-budget.mjs`, `gases.mjs` | [carbon-budget](features/carbon-budget.md) |
| `/energy-balance`, `/two-layer` | Ice-albedo tipping; fast and slow warming | `wdm-ebm` | `energy-balance.mjs` | [energy-balance](features/energy-balance.md) |
| `/stock-turnover` | How long old cars and power plants keep emitting | TypeScript, FaIR, `packs/stock-turnover` | `stock-turnover.mjs` | [stock-turnover](features/stock-turnover.md) |
| `/degree-days` | Heating and cooling degree days for a place, 1995–2014 against 2030–2049 | TypeScript, live Open-Meteo data, `app/static/packs/cities` | `degree-days.mjs` | [degree-days](features/degree-days.md) |
| `/knowledge` | Search and read the reference graph, beside the visitor's own imported entries | knowledge store, local library | `knowledge.mjs` | [knowledge-page](features/knowledge-page.md) |
| `/runs` | The model runs recorded in this browser: inputs, results, sources, export | run registry in the `workspace` store | `lineage.mjs` | [runs](features/runs.md) |

`shell.mjs` checks every page in the navigation, `charts.mjs` the shared charts, `library.mjs` the local
library and `inundation.mjs` the inundation model in its worker. `/knowledge` reads the local library,
but no page imports into it yet (#57). No page uses the inundation model or the coastal data yet (#36).

Pages that run a model record the run the visitor settles on. The panel "Where does this come from?"
(`app/src/lib/lineage/`) shows its inputs, its module and its data. `/experiments` and `/degree-days`
have neither yet (#201). `lineage.mjs` checks the panel and the recording as well as `/runs`.

### Models and their references

| Model | Code | Reference |
| --- | --- | --- |
| FaIR | `crates/wdm-fair` | Python FaIR 2.2.5 and 2.3.0, on the SSPs and five RCMIP experiments; AR6's assessed warming: [validation/fair](../validation/fair/README.md) |
| Latitude energy balance, two-layer | `crates/wdm-ebm` | climlab, SciPy, closed-form solutions, FaIR: [validation/ebm](../validation/ebm/README.md) |
| Connected inundation | `crates/wdm-inundation`, `app/src/lib/models/inundation/` | scikit-image, SciPy, PROJ, GeographicLib, cases worked by hand: [validation/inundation](../validation/inundation/README.md) |
| Stock turnover | `app/src/lib/turnover/` | SciPy, two closed-form solutions: [validation/turnover](../validation/turnover/README.md) |
| Carbon budget, Kaya | `app/src/lib/budget/` | AR6, the Global Carbon Budget, cases worked by hand: [record](../validation/budget/validation.json) |
| Degree days | `app/src/lib/degree-days/` | xclim 1.0.2, cases worked by hand, recorded answers of the service: [validation/degree-days](../validation/degree-days/README.md) |
| Pattern scaling (warming map) | `app/src/lib/globe/warming.ts` | The ten CMIP6 models at 2 °C of warming, which is not an independent test, and the IPCC Atlas table of warming levels: [record](../validation/pattern-scaling/validation.json) |

Each family has a record, `validation/<family>/validation.json`. `node validation/check.mjs` checks the
records, and every pack and bundle against its files. [Adding a model](features/adding-a-model.md) has
the steps for a new one.

### Data

| Pack | Holds | Builder |
| --- | --- | --- |
| `packs/scenarios` | FaIR calibration and eight SSP scenarios | `validation/fair/build_pack.py` |
| `packs/ar6-budgets`, `packs/emissions-history` | Carbon budgets; past emissions and Kaya inputs | `pipeline/build_budget_packs.py` |
| `packs/ar6-warming` | Assessed warming for five SSPs | `pipeline/build_ar6_warming_pack.py` |
| `packs/emissions-by-gas` (CC BY-NC-SA 4.0: **non-commercial**, share-alike) | National emissions by gas, from PRIMAP-hist 2.8 | `pipeline/build_gases_pack.py` |
| `packs/observations` | Observed indicators | `pipeline/observations/mirror.py` |
| `packs/stock-turnover` | Lifetimes, numbers in use, emissions | `pipeline/build_turnover_pack.py` |
| `packs/coast-charleston` | Ground heights, sea cells, sea-level projections, tide gauge record | `pipeline/build_coast_pack.py` |
| `app/static/packs/patterns` | Change in temperature and precipitation per degree of warming, from ten models, for the year and four seasons; 11.7 MB | `pipeline/build_pattern_pack.py` |
| `app/static/packs/cities` | 11 cities with their coordinates | `pipeline/build_cities_pack.py` |
| `app/static/packs/atlas` (placeholder) | 58 IPCC regions | `app/scripts/build-seed-packs.mjs` |
| `app/static/packs/knowledge` | The knowledge graph | `pipeline/knowledge/build.mjs` |
| `app/static/basemap` (placeholder) | Natural Earth land and coast | none found; the manifest says unmodified copies |

`app/static/bundles/` holds four files:

- `knowledge.rl`, built with its pack. `pipeline/knowledge/build.mjs` calls `pipeline/build_bundle.py`.
- `atlas.rl` (placeholder), built from `app/static/packs/atlas` by `pipeline/build_bundle.py`. Only the
  spike `app/spikes/multi-store.mjs` opens it.
- `atlas-native.rl`, the one the map uses (`pipeline/build_atlas.sh`).
- `coast-charleston.rl`, streets and hospitals, 36.3 MB and share-alike (`pipeline/build_coast_bundle.py`).

**The rules for a new data pack** are in several places: AGENTS.md, rule 2;
[app-foundation.md](architecture/app-foundation.md), "Packs" and "Licences";
[data-licences.md](features/data-licences.md), "Writing it in a manifest";
[validation/README.md](../validation/README.md), "Packs and bundles"; and
[adding-a-model.md](features/adding-a-model.md), step 3, if a model reads it.

Not all data is under an open licence, and the free Open-Meteo service is for non-commercial use only:
[data-licences.md](features/data-licences.md).

### Knowledge, intake and workflows

- **Knowledge graph:** 277 entries in `knowledge/entries/`. [Its README](../knowledge/README.md) says
  how to add one and rebuild the pack.
- **Paper intake:** `intake/core/` and `pipeline/intake/` run from the command line only. The workflow
  (#55) and the page (#57) are not built: [paper-intake.md](features/paper-intake.md).
- **Audits:** [audits/README.md](audits/README.md) has the method. All 80 confirmed findings of the
  first audit are fixed. [open-items.md](audits/open-items.md) lists what the first pull requests left
  open and names the issues that hold the rest.
- **Workflows** (`.github/workflows/`). None refers to a repository secret. `ci.yml` runs on every pull
  request and push to main. `knowledge.yml` and `intake-checks.yml` run on pull requests and on pushes to
  main that touch their paths. `watch-tests.yml` and `observations.yml` do not run on pushes to main. They
  run their offline tests on pull requests that touch their paths. The observations self-test also runs
  before every refresh. `pages.yml` publishes the site on every push to main. `observations.yml` refreshes
  its pack on Mondays at 05:23 UTC and opens a pull request. `watch.yml` looks for new sources on Tuesdays
  at 04:41 UTC and opens issues: [source-watch.md](features/source-watch.md). All can be started by hand,
  but these two are to be disabled for now and are not the maintainer's to start: see "What only the owner
  does". `automation.md` covers only workflows that push a branch and how checks start. No general rule
  for permissions or for pinning actions is written down, and the files differ. `knowledge.yml`,
  `intake-checks.yml`, `watch.yml` and `watch-tests.yml` give permissions job by job and pin actions by
  commit; the other three pin by version tag. Model a new workflow on the first four, the stricter ones.

Other documents: [knowledge-format.md](features/knowledge-format.md) and
[knowledge-content.md](features/knowledge-content.md) for the graph, `docs/spikes/` for measurements and
`docs/research/` for the background. `README.md`, `app/README.md` and the layout in PLAN section 12 are
stale in places. #20 corrects them.

## Set up a machine

CI runs on `ubuntu-latest`. The last column is from its logs on 2027-01-01.

| Tool | Pinned | CI used |
| --- | --- | --- |
| Node | 22; the app asks for 22.17 or newer | 22.24.0 |
| Rust with `rustfmt`, `clippy` and `wasm32-unknown-unknown` | `stable`, **not pinned** | 1.101.0 |
| Python | 3.12 for the knowledge bundle | 3.12.16 |
| `relate-db` wheel | 1.7.0, the same as the app's engine | 1.7.0 |
| Playwright, installed **globally** | 1.63.0 | 1.63.0 with its own Chromium |

This block combines the CI steps. **It has not been run as one script.** Install git, Node,
[rustup](https://rustup.rs), a C linker (on Debian and Ubuntu the package `build-essential`) and
Python 3 with `venv` first, and the GitHub command-line tool [`gh`](https://cli.github.com) for the work
on issues and pull requests. The short test builds only WebAssembly, so a missing linker shows first in
`cargo test`.

```sh
set -euo pipefail
git clone https://github.com/johnymontana/world-data-models.git   # full history: some checks compare with main
cd world-data-models
rustup toolchain install stable --profile minimal --component rustfmt,clippy
rustup default stable                       # not in CI
rustup target add wasm32-unknown-unknown
python3 -m venv .venv                       # ignored by git
.venv/bin/pip install --only-binary :all: relate-db==1.7.0
npm install --global playwright@1.63.0      # needs a writable global npm directory
playwright install --with-deps chromium     # needs root rights for system packages
(cd app && npm ci)
# A short test. No network is needed from here.
node validation/check.mjs
node docs/audits/check.mjs
node pipeline/knowledge/validate.mjs
node pipeline/knowledge/build.mjs --check --python .venv/bin/python
node pipeline/knowledge/check-bundle.mjs
node pipeline/knowledge/check-browser.mjs
(cd app && BASE_PATH=/world-data-models npm run build)
```

- Playwright is not in `app/package.json`, so `npm ci` does not install it. Keep the version: it decides
  the Chromium. The harness's own error message names none.
- A sandbox must allow github.com, the npm registry, PyPI, the Rust download hosts, the apt mirrors and
  `cdn.playwright.dev`. Cutting the street extract of #199 also needs DuckDB's extension host
  (`extensions.duckdb.org` by default) and the Overture bucket, at the address given under "What to do
  next". That list was not tried in a sandbox that allows nothing else.
- Checks need no secret or key. That they need no network was read from the code, not tried.

### Access to GitHub

Both repositories can be read without signing in. To work on them the owner has to give you access: an
account that may write to the repository, or a token.

- **What it must allow,** here and in spatially-relate: push branches, open, edit and merge pull requests,
  edit issues and labels, and read and re-run workflow runs. #199 also needs a release here, and the npm
  releases need workflows started by hand in spatially-relate. Changing a file in `.github/workflows/`
  needs the separate permission for workflows. This list was not tried with a token that has nothing else.
- **Sign in** with `gh auth login`, or set `GH_TOKEN` in the environment, then run `gh auth setup-git`
  so that `git push` uses it. Never write the token into a file here.
- **Without `gh`,** push with git and do the rest on the website or through GitHub's REST API. If you
  cannot open pull requests or edit issues, push the branch and give the owner the text.

### Checks

[AGENTS.md](../AGENTS.md) lists the checks. This table says what each group needs.

| Checks | Need | CI job |
| --- | --- | --- |
| `cargo ...` | Rust, the WebAssembly target, a C linker | CI / Rust models |
| `validation/check.mjs`; the checks of `docs/audits/` and `pipeline/github/` | Node; the first also git and cargo | CI / Rust models |
| `pipeline/knowledge/validate.mjs`, `build.mjs --check`, the knowledge tests | Node, git, `.venv` | Knowledge / Entries, pack and core |
| `check-browser.mjs`, `check-bundle.mjs` in `pipeline/knowledge/` | Playwright; `npm ci` in `app/` | Knowledge / Core in a browser, bundle in the engine |
| `npm run check`, `npm test`, `npm run build` | `npm ci`; Rust for the last two | CI / Web app |
| `npm run e2e` | as the build, and Playwright; 12 to 19 minutes on GitHub's runner | CI / Browser checks |

The CI job Seed packs and stores runs `npm run spike:multi-store` in a separate checkout.
Run `npm run spike:inundation` by hand. [The checks table](../app/README.md#where-checks-run)
lists the workflows and the manual checks. Workflows also run
the checks below, which AGENTS.md does not list. Run them from the root:

```sh
# CI / Rust models. The lines under crates/ need the WebAssembly build first
python3 validation/fair/verify_checksums.py
python3 validation/fair/test_verify_checksums.py
python3 validation/fair/test_rcmip_inputs.py
python3 validation/fair/test_provenance.py
python3 pipeline/test_pack_dir.py
python3 pipeline/test_coast_extract.py
node --test validation/check.test.mjs
node crates/wdm-fair/js/bench.mjs --check
node --test crates/wdm-fair/js/wdm-fair.test.mjs
node --test crates/wdm-inundation/js/wdm-inundation.test.mjs
# Knowledge / Entries: what the branch changes, for the reviewer. Needs full history.
# Exit codes 10 and 11 of the first line are not failures: they say that a reviewer should look
node pipeline/knowledge/validate.mjs --against origin/main
node pipeline/knowledge/impact.mjs --from origin/main
# Intake: intake-checks.yml. The second line needs Playwright
node --test intake/test/*.test.mjs pipeline/intake/test/*.test.mjs
node pipeline/intake/check-browser.mjs
# Source watch: watch-tests.yml
node --test pipeline/watch/test/*.test.mjs
# Observations: observations.yml. Python 3.11 or newer
python3 -m unittest discover -s pipeline/observations
python3 pipeline/observations/mirror.py --check
```

### Only to rebuild data

None of this is needed for the checks. Follow the header of each script, but use one virtual environment
per builder. Several headers write `uv venv .venv`, and that is the environment the setup above made for
`relate-db`: give the builder's another name, such as `.venv-coast`, and do not commit it.
[`uv`](https://docs.astral.sh/uv/) is a separate tool. `python3 -m venv` and `pip install` do the same.

| To rebuild | Command or document | Needs |
| --- | --- | --- |
| Knowledge pack and bundle | `node pipeline/knowledge/build.mjs --python .venv/bin/python` | the wheel |
| Licence table | `UPDATE_LICENCES=1 npm test` in `app/` | as `npm test` |
| `atlas-native.rl` | `pipeline/build_atlas.sh`, then `node pipeline/check_atlas_bundle.mjs` | Relate CLI, extensions, network |
| Warming patterns | `pipeline/build_pattern_pack.py` | the same, CMIP6 downloads. The whole pack has not been rebuilt since the install command in the header was last corrected (#190) |
| Emissions by gas | `python3 -I pipeline/build_gases_pack.py --cache DIR` (`--check` only compares) | `pdftotext`, about 90 MB of downloads. The download itself has not been seen to work (#196) |
| Coast pack and bundle | "Rebuild" in [the pack's README](../packs/coast-charleston/README.md): pack first, then bundle | Python packages, network; for the bundle also the Relate CLI, an extension, and an Overture release that will be withdrawn (#199) |
| Other packs | the builders in the table "Data" | network; `pdftotext` for budgets and turnover, `pyarrow` 27.0.0 for turnover. A source that its publisher has replaced stops the build at its pinned checksum: check the new data, then update the pin |
| Golden files, RCMIP inputs | the READMEs under `validation/` | Python 3.13 where a README names it; pinned packages, one environment for each requirements file |

- **Relate command-line tool, exactly 1.7.0.** [04-bundle.md](spikes/04-bundle.md) builds it from the
  `v1.7.0` tag of `relatedb/relate`. CI of spatially-relate downloads the release instead
  (`.github/actions/install-relate/action.yml` there). Whether the download works from a new machine was
  not confirmed.
- **Extensions** `geo-import`, `geo-enrich`, `geo-analyze` and `overture-to-graph`, built from a clean
  spatially-relate checkout. The header of `pipeline/build_atlas.sh` says how to build and install the
  first two. The headers of the pattern and coast bundle builders have the build commands of the others,
  which are installed the same way. The atlas and the patterns were built at commit `f7724ad`, the coast
  bundle at `69dc6a3`; their manifests and build reports have the full hashes.

## How the work is organised

- **Issues.** Everything still to build is an issue in a milestone: one per phase, plus "Knowledge
  intake" and "Throughout". PLAN gives the reasons; the issue is the brief. Give a new issue the
  headings that the open ones have, from Summary to References.
- **How far.** The maintainer works through Phase 1, knowledge intake, Phase 2, the second audit, Phase 3
  and Phase 4, in that order, with the issues of "Throughout" and of spatially-relate that each phase
  needs. At the end of a phase it writes a status report in the pull request that closes the phase (#50,
  #110, #128 and #144), replaces the State block here, and goes on without waiting.
- **When only the owner's steps are left in a phase,** do not wait for them. A phase is not finished while
  something in it can still be built; after that, write the report in a pull request that replaces the
  State block, and start the next phase. Knowledge intake and the second audit have no closing issue, so
  their reports always go that way. For Phase 1, step 4 of #50 says what to do with an issue that is still
  open, such as #30: move it to a later milestone (by judgement "Throughout")
  and name it in the plan as not done. By judgement the plan names the measurements still missing from
  #150 in the same way. The other closing issues have no such step: they stay open until the owner's part
  is done.
- **Decisions.** "Decision needed" ends with "Until decided, this issue assumes: ...". Work does not wait
  for an answer: build on the assumption, name it in the pull request, and redo that part if the owner
  later answers differently. The exceptions are under "Where the work still stops" in "What to do next".
- **Decision indexes.** #164 here and johnymontana/spatially-relate#343 there have one row per question.
  A new question gets a row and an assumption. When the owner answers, mark the row "Answered by the
  owner on <date>", write the answer under "Decision needed" in the issue, and remove `needs-decision`
  once all of that issue's questions are answered.
- **Labels that steer work:** `needs-decision`, `owner-action`, and `blocked` (waits for another issue
  or an answer). The others name the area. Only a few of the issues that wait carry `blocked`, so do not
  filter on it: "Depends on" in each issue decides.

## How a change lands

1. **One issue, one branch, one pull request.** Branch from main. Write "Closes #N" only if every
   success criterion that an agent can meet is met. A criterion that only the owner can meet does not
   block, but the merge closes the issue, and the criterion would be lost with it. Name it in the pull
   request and put it into a follow-up issue labelled `owner-action`. #178 holds one that was left
   behind by #52, and #194 one that was left behind by #145.
   Two exceptions. If the result itself cannot exist without the owner's step, such as a pack that needs
   the owner's key or an upload that needs the owner's store, merge what can be built without "Closes" and
   leave the issue open, with a note of what the owner has to do. And an issue that says itself that it
   stays open for the owner's step does: #133 and #136 say so, until their numbers are recorded. By
   judgement, an issue that is open only for such a step does not hold up work that needs only its code:
   once that code is on main, that work may start.
2. **Say what was run.** The pull request lists each criterion with its evidence, the checks that ran,
   and what was not verified. A model needs a validation record that `node validation/check.mjs`
   accepts: [validation/README.md](../validation/README.md) and
   [adding-a-model.md](features/adding-a-model.md). What the change leaves undone that nobody
   would find otherwise goes into [open-items.md](audits/open-items.md) with an issue or a reason, as
   [audits/README.md](audits/README.md) describes.
3. **Independent review** (PLAN section 11). Two reviewers that did not write the change, working
   independently. They get the issue, the diff and AGENTS.md, but not your reasoning: use sub-agents or
   separate sessions. One tries to break it: inputs, timing, failure paths. The other checks it against
   the success criteria, the science and AGENTS.md. They may run on your own model family; say in the pull
   request which was used. Findings are fixed on the branch. Reading your own diff again is not a review.
4. **Last check.** Merge main into the branch, run the checks of AGENTS.md that apply to the files you
   touched, push, and read every CI job.
5. **Merge gate** (PLAN section 11): all CI jobs green, an independent review with nothing blocking left
   after fixes, and the final diff read by the maintainer. Then the maintainer merges its own pull
   request, here and in spatially-relate. The one exception to "all" is there: queued macOS jobs do not
   hold up a merge (see "spatially-relate"). Pull requests on `intake/...` and `automation/...` branches
   are the owner's. Main is not protected and every merge publishes the site, so nothing but this gate
   stops a bad merge.
6. **Squash merge.** The message says what changed, what was not verified and the known limits.
   `git log` has examples.
7. **Follow-up.** What a review leaves open that is a defect or a promise not kept becomes one issue per
   pull request, checked against main before it is filed, with the milestone of the work it belongs to (in
   spatially-relate, a "Climate lab" milestone). What would only be nicer is named in the pull request and
   dropped: otherwise the work never ends. Its questions for the owner become rows of the index issue.
   These are open: #165, #166, #167, #177 to #183, #192 to #201, #203, johnymontana/spatially-relate#344,
   johnymontana/spatially-relate#349, johnymontana/spatially-relate#350 and
   johnymontana/spatially-relate#364.

The next three paragraphs are the maintainer's wording. They are not decisions of the owner.

**What is blocking.** A wrong number or result, a success criterion that is not met and is not the owner's,
a broken rule of AGENTS.md, a user's data lost, a check that fails or was weakened, or a defect that could
be exploited: a secret that can leak, or text from outside that reaches a shell in a workflow. Anything else
may go into the follow-up issue of step 7. A defect that could be exploited is fixed before the merge and is
not described in a public issue or pull request: if it is already on main, it goes to the owner through a
private security advisory, as [audits/README.md](audits/README.md) says. Creating one needs admin rights
or private vulnerability reporting, which was off in both repositories on 2027-01-01: without either, tell
the owner directly that there is something to report in private, and write no detail in public. If a
secret may already have been exposed, tell the owner at once, so that it is revoked.

**If main is red,** repair it before anything else is merged: find the cause, then fix it or revert the
change, in a pull request of its own under the same gate. Re-run a job that failed for a reason outside the
repository, and say so. This holds for this project's changes. Main of spatially-relate also moves through
other people's work: if one of their commits broke it, do not fix or revert it. Tell the owner, and hold
back merges there whose checks the failure would hide.

**If two texts disagree,** the owner's recorded answer holds (PLAN section 11 and "Answered by the owner" on
an issue, the newer over the older). Then come AGENTS.md, the rest of PLAN, the issue and this document.
That order is a judgement, apart from AGENTS.md calling the plan the specification. An issue that departs
from the plan on purpose says so, and its pull request changes the plan. Correct the text that is wrong, or
put the question into the index.

**Names and addresses.** No personal name or e-mail address of the owner, a user or a contributor goes
into files, commit messages or requests to other services. The exception is the attribution that a
source needs: manifests and knowledge entries name the authors of data and papers (AGENTS.md, rule 2).
The repository requires no trailer in a commit message. Do not copy the lines about a tool that end
older commits; add only what your own tool or the owner asks for.

**Bringing a branch up to date.** Merge main into it. Never rebase or force-push a pushed branch. In a
conflict, lists and tables keep both sides. Generated files are never merged by hand: keep either side
and run the builder from "Only to rebuild data".

## What only the owner does

- Reviews and merges pull requests on `intake/...` and `automation/...` branches. A coding agent never
  approves or merges them.
- Adds secrets and holds the keys: for model providers, the Climate Data Store and the object store. An
  agent never asks for, stores or handles one. In the finished design a key is a secret on GitHub (of the
  repository, or of a protected environment as #96 proposes for the object store), or a user's own key
  typed into the browser. Today only the command `node pipeline/intake/intake.mjs` uses
  one: it reads `ANTHROPIC_API_KEY` or `OPENAI_API_KEY` from the environment, so a run with a key is the
  owner's. An agent can use `--dry-run` or `--provider file`, which need none:
  [intake/README.md](../intake/README.md).
- Changes repository settings, answers the questions in the two indexes, and measures on real hardware.

**The scheduled runs.** The owner wants to supervise the first observations refresh (#60) and the first
source watch (#51), and decided that `observations.yml` and `watch.yml` are to be disabled until then. The
owner disables them in the Actions tab. The maintainer does not enable or start them. On 2027-01-01, when
this was written, GitHub still listed both as active. To look:
`gh api repos/johnymontana/world-data-models/actions/workflows --jq '.workflows[] | [.path, .state]'`.
While they are active, the refresh is next due on Monday 4 January 2027 and the watch on Tuesday 5 January,
and a scheduled watch run is never a dry run. If one runs all the same, main does not change:

- The refresh pushes its branch if a source has changed. Without the setting of #60 it then fails at its
  last step, when it opens the pull request.
- The watch opens real issues: at most five per source, and one digest. It starts no intake, as that
  workflow does not exist yet. #51 says to count such a run as the first real one.

**On the path of the work.** Two set-ups of the owner hold up work that is otherwise the maintainer's:

- **The object store for large packs (#96):** a Cloudflare R2 bucket, a custom domain, and a credential
  kept as a secret: of the repository or, as #96 proposes, of a protected environment. Until then nothing
  is uploaded, so #66 cannot be finished, nor the large files of
  #68, #69, #97 and #100. Behind #66 and #68, by "Depends on", are the place pages (#74 to #78, #80 to #82)
  and the end of Phase 2 (#110). Before the owner acts, the maintainer can build #95, the upload workflow
  and its check in #96, and the packs themselves with their tests. By judgement #74, #75 and #76 can go
  ahead too once the code of #66 and #68 is on main: their browser checks use a synthetic study area. #96
  also names #64, but does not wait for it. Once the set-up exists, the maintainer starts the upload
  workflow. That is a reading of the owner's answer, "Cloudflare R2, I'll set it up", whose option said
  that the maintainer "waits for your set-up to upload". The workflow
  uploads only files named in a manifest on main, and nobody but the workflow reads the credential. If
  the owner protects the environment with a required reviewer, each upload also waits for that approval.
- **The Climate Data Store key (#29):** the owner registers there, adds the key as a repository secret,
  and starts the workflow that builds the pack. #30 waits for that pack, and with it the end of Phase 1
  (#50), unless #30 is moved (see "How the work is organised"); so do #85 and #102. #97 needs the same key,
  and #98 waits for #97. Before the owner acts, the maintainer can prepare the builder, its tests and the
  workflow. A workflow can be started by hand only once it is on main, so this takes two pull requests:
  first the builder and the workflow, without "Closes", then the pack with the criteria that need its data.
  The first one also settles two things and writes them on the issue: the name of the secret, and how the
  built files reach the repository. By judgement the simplest way is an artifact of the run, which the
  maintainer checks and commits: it needs no write permission. The large files of #97 go to the store of
  #96 instead. A workflow that pushes a branch follows [automation.md](architecture/automation.md), and
  the owner merges that branch.

| Issue | What the owner does | What waits |
| --- | --- | --- |
| #96 | Create the bucket, the domain and the credential; approve an upload if the environment asks for it | The upload: see above |
| #29 | Add the Climate Data Store key, then start the workflow that builds the pack | #30, #50, #85, #102, #97: see above |
| #60 | Allow workflows to open pull requests (a setting), enable `observations.yml` again if it is disabled, then supervise one refresh | #61, #64 |
| #51 | Set the variable `MAX_AUTO_INTAKES` to `0`, enable `watch.yml` again if it is disabled, then run it by hand | #61 |
| #150 | Name a laptop and a phone. Run the measurements once `npm run perf` is built | Its own results. #50 does not wait: see "How the work is organised" |
| #194 | On GitHub choose New issue, then New model, and note whether the form shows its seven questions | one criterion |
| #196 | Tell the authors of PRIMAP-hist that the project uses their dataset, as its Zenodo record asks | one criterion |
| #177, #178 | Look at map lines on a real graphics card; start `ci.yml` by hand on a branch | one criterion each |
| #61 | Add `ANTHROPIC_API_KEY` or `OPENAI_API_KEY` as a secret, then supervise the first intakes | #62, #63 |
| #62, #161, #158 | Try the browser import and the Ask page with a real key; do, or name a person for, the screen-reader pass | themselves |
| #162, #163 | Say when Firefox and Safari start; provide a Mac and an iPhone or iPad | themselves |
| #133, #136 | Measure on one integrated and one discrete graphics card | #137, #144 |

#102 and #126 carry `owner-action` only for a question that has an assumption, so they do not wait for the
owner. What keeps #31 open is not the owner's: see "What to do next". The owner's actions in
spatially-relate are in its own section below.

## What to do next

Start with the first row whose issue is open, unless step 9 of "Start here" finds something to finish. #31
is open and not in this table: it waits for a service and stops nothing except the issues that name it.
Finish it as soon as the service answers, at the latest with row 20. Everything that the issues in this
table depend on is closed, except that one step of #203 waits for #177. #29 and #150 end with a step of
the owner's: do the rest and go on. The order is a judgement from size, from what waits for what, and from
the files the issues name, so an unnamed clash is possible. "After" means better after, because of shared
files. #190 changed the warming map and its builder, and #191 most pages with a model, so line numbers in
older issues may have moved.

| Order | Issue | Size | Why here | Not at the same time as |
| ---: | --- | --- | --- | --- |
| 1 | #180 "Not assessed" browser check | S | One expression; a first change | |
| 2 | #199 Leftovers of the Charleston data | S | #36 reads this data, and publishing the street extract has a date: see below the table. It starts with tools to build: the Relate CLI 1.7.0 and an extension from a spatially-relate checkout, see "Only to rebuild data". If they cannot be had, cut at least the extract, tell the owner and take the next row | #36 |
| 3 | #179 Checking provider | S | Settles the interface #57 and #160 use | #160, #182, #183, #192 |
| 4 | #178 Checks on automated branches | S | Strengthens what #54 and #55 extend | #54, #167 |
| 5 | #54 Button that rebuilds a knowledge branch | S | #55 waits for it, then #59 and #61 | #178 |
| 6 | #182 Faults of the local library | S | Saves #57 and #59 workarounds. Its text says that no page uses the library; `/knowledge` now does | #149, #159, #165, #179, #192, #193 |
| 7 | #192 Leftovers of the knowledge page | S | After #182, and before #57 makes libraries common | #179, #182, #193 |
| 8 | #165 Gaps in the store runtime | S | Before #95 and #149 | #149, #159, #182 |
| 9 | #193 Leftovers of the foundation fixes | S | Settles how a browser check waits; before #18, in the same file | #18, #27, #150, #182, #192, #194, #195, #196, #203 |
| 10 | #194 Gaps in the validation check | S | Before #37 and #39 add validation records | #166, #193, #198, #200 |
| 11 | #200 Leftovers of the inundation model | S | Before #36 and #76 build on the service. Its question is about the function that #194 changes | #36, #194 |
| 12 | #198 Notes and limit of the RCMIP comparison | S | #146 should follow its decision | #39, #146, #150, #194 |
| 13 | #148 One pinned Relate version | S | #79 waits for it | #146 |
| 14 | #27 Start page at the root | S | Answered by the owner; #45 waits for it | #21, #147, #167, #193 |
| 15 | #147 Page and site sizes in CI | S | Simpler after #27; #96 waits for it | #27 |
| 16 | #183 Leftovers of the experiments | S | #26 copies this structure | #26, #179, #201 |
| 17 | #167 Leftovers of the observations | S | Before #22 builds on that code | #22, #27, #178 |
| 18 | #22 Three temperature datasets | S | After #167 | #167 |
| 19 | #195 Gaps in the audit record | S | Its question 3 and its check come before the second audit. Two of its items are done: `docs/audits/open-items.md` names the newer follow-up issues, and AGENTS.md asks for the same as `docs/audits/README.md` | #18, #193, #152 to #155 |
| 20 | #197 Leftovers of the degree-days page | S | Can share a day of the service's limit with #31 | #21, #31, #57, #159, #201 |
| 21 | #196 Leftovers of emissions by gas | S | Steadies `explorer-drag`, which can fail under load: see "Traps" | #150, #193 |
| 22 | #166 Leftovers of the energy balance pages | S | Before #201, which uses its words for a baseline | #194, #201 |
| 23 | #181 Leftovers of stock turnover | S | No other issue waits for it. Its item on the "will be recorded" text looks settled by #191: check first | |
| 24 | #18 Warn outside FaIR's valid range | S | After #193; #124 waits for it | #39, #49, #193, #195 |
| 25 | #177 Leftovers of the warming map | S | Before #203 and #29, which edit the same files. Its counts of 20 sources are from before #190: the pack now lists 40 from CMIP6 | #29, #48, #203 |
| 26 | #203 Leftovers of precipitation and seasons on the map | S | After #177, which rewrites the same knowledge entry; its other items wait for nothing. Before #29, in the same builder | #29, #43, #47, #48, #177, #193 |
| 27 | #21 Licence label on every page | S | The panel of #191 already shows licences; #156 waits for #21 | #27, #197 |
| 28 | #49 Terms of the AR6 scenario database | S | The owner dropped the data, so only its first three success criteria and a link from the explorer are left. Closes an item of Phase 1 | #18, #201 |
| 29 | #146 Every documented check in CI | M | After #148 and #198; later changes then get these checks | #148, #198 |
| 30 | #36 What floods in Charleston | L | After #199 and #200; #65 and #75 wait for it | #149, #159, #199, #200 |
| 31 | #43 Share year and place | M | #44 waits for it, then #45 and #46 | #47, #48, #203 |
| 32 | #37 World3 as a graph | L | #38 and #111 wait for it; mostly new files | |
| 33 | #39 New FaIR calibrations | M | After #18 and #198; #40 waits for it, then #41 | #18, #198 |
| 34 | #29 Climatology and humidity patterns | M | After #177 and #203. Prepare the builder, its tests and the workflow; the owner adds the key and starts it. #30 waits for the pack, and in Phase 2 #85 and #102 | #177, #203 |
| 35 | #201 Lineage panel for experiments and degree days | M | After #166, #183 and #197, on the same pages. Before #26 | #26, #31, #49, #166, #183, #197 |
| 36 | #26 Three more experiments | M | After #183 and #201, whose rule for recording it follows; #125 waits for it | #183, #201 |
| 37 | #57 Import a paper in the browser | M | After #179, #182 and #192; #58 and #59 wait for it | #31, #159, #197 |
| 38 | #160 The explainer's question loop | M | After #179; #161 waits for it | #179 |
| 39 | #149 Replace workers over their memory budget | M | After #165 and #182; #65 and #127 wait for it | #36, #159, #165, #182 |
| 40 | #150 Measuring command, `npm run perf` | M | The contributor's part only, merged without "Closes"; then the owner measures. #50 does not wait for that: see "How the work is organised" | #193, #196, #198 |
| 41 | #157 Accessibility checks in CI | M | After the page changes; #158 waits for it | any page work |
| 42 | #159 Offline use | M | After #57, #149 and #165 | #31, #36, #57, #149, #165, #182, #197 |
| 43 | #47 Detailed world map | M | After #43 | #43, #48, #203 |
| 44 | #48 Equal-area world view | M | After #43 | #43, #47, #177, #203 |
| 45 | #20 Bring the documents in line | S | Last of Phase 1 but #50: it checks them against main | all document changes |

**The street extract in #199 has a date.** The owner's answer is to publish it, and #199 has the steps: as
a release asset of this repository, with a licence, an attribution and a SHA-256 per file, and its address
in the pack's README. Publishing cannot be taken back, so check first that the files hold no phone number,
e-mail address, website or social link. Cut the extract while Overture still serves release 2026-12-16.0.
After that nobody without a private copy can rebuild the bundle. The owner holds a copy of the extract of
the first build, packed in the layout the builder's `--cache` expects: if the release is gone, ask for it.

- **When.** Overture keeps a release for at most 60 days, which is until 14 February, and keeps two. Its
  [release calendar](https://docs.overturemaps.org/release-calendar/), read on 2027-01-01, has the next
  ones on 20 January and 24 February. To see what is in the bucket (on 2027-01-01: 2026-11-18.0 and
  2026-12-16.0):
  `curl "https://overturemaps-us-west-2.s3.us-west-2.amazonaws.com/?list-type=2&prefix=release/&delimiter=/"`
- **Without the Relate CLI.** The builder asks for it before it cuts anything, but its function `extract`
  needs only `duckdb` and `numpy`. Running it alone has not been tried.

**#31 is open for one criterion.** One real, full-length answer of Open-Meteo must still be recorded and
used in the browser check. On 2027-01-01 at 09:48 UTC the service refused the request for its daily
limit, until about 00:00 UTC on 2 January. The limit counts per address, so another machine may not have
to wait. Ask once, not in a loop: the request counts as 574 of the 600 calls a minute. #197 wants two
more requests; leave more than a minute between them.

**Merge one at a time** whatever edits `docs/architecture/app-foundation.md`,
`docs/features/data-licences.md`, `docs/audits/open-items.md`, `validation/README.md`, `AGENTS.md`,
`app/README.md`, `.github/workflows/ci.yml` or the built knowledge pack. Nearly every issue touches one
of them.

**Waiting for another issue:** #30 for #29 and the owner's key; #38 for #37; #40 for #39; #41 for #40; #44
for #43; #45 for #27 and #44; #46 for #44; #55 for #54; #58 for #57; #59 for #55 and #57; #61 for #54 and
#55 and the owner's runs in #51 and #60; #62 for #57, #58, #59 and #61; #63 for #61; #64 for the owner's
run in #60; #156 for #21; #158 for #157 and a person with a screen reader; #161 for #57, #156, #157 and
#160. #162 and #163 wait for the owner's schedule, and #163 also for #159 and #162. #50 closes Phase 1 and
comes last in it.

**Open questions near this work.** None of them stops work: build on the assumption in #164. An answer
helps most before these start, because a late one costs the most rework there:

- #36: whether the page shows sea levels up to 2150, or tides come in (question 1 of #199).
- #37 (where equations are compiled, and a store per model; #111 and #112 follow it) and #39 (one FaIR
  calibration or two).
- #72: the agreement rule of the map, and the two models left out because their files say non-commercial
  (decisions 1 and 3 of #177). The rule for dry places (#203) is best answered with them, because another
  answer to any of the three means a rebuild of the pattern pack.
- #66: whether a live public basemap may be used.
- #201: whether a degree-days result is recorded as a run or only gets a panel, and whether the extra
  runs on `/fair` are recorded.
- Also #22 (terms of one ocean heat series), #38 (the page's address), #55 (assessment reports), #59
  (what a user may offer back), #146 (a limit for one FaIR comparison: #198), #152 to #155 (the audit
  format: #195), #156 (a fifth word, for output of climate models: #197), #200 (what the
  validation check accepts as a test for equality) and #167.

#35 is closed, but its question is not answered: a grid without a sea cell gives a named error. Another
answer would change the crate's interface, so it is best given before #36 and #76 use it.

**Where the work still stops.** Do everything up to the owner's step, write on the issue what the owner
has to do, and take the next issue. This holds for uploads (#96, and the large files of #66, #68, #69, #97
and #100), for packs that need the Climate Data Store key (#29, #97), for the other rows of the table in
"What only the owner does", and for #116 if no terms are found that cover its source file: that question
then goes to the owner.

**Later phases.** After Phase 1 and knowledge intake come Phase 2, the second audit, Phase 3 and Phase 4.
These wait for no open issue:

- Phase 2: #67, #70, #84, #86, #91, #92, #95, #99, #105 and #108. Start with #95, then #96 as far as it
  goes without the owner: #66, #68 and #69 come after them, because their large files go to the store.
  Building and testing those packs does not wait for the upload. #74 and #75 wait for #66, the street
  basemap: for its code, not for the upload (see "On the path of the work"). #67, the real atlas bundle,
  is next, and #69, #72, #90, #98, #106, #107 and #126 wait for it. #68 and #70 should reuse the findings
  and the code behind `packs/coast-charleston`. #105 names neither the first year of its tracks nor the
  size limit of the pack: choose both and write them into the issue, with the reason, before the build.
- Second audit: #154 first, then #152, #153 and #155. They fix nothing: each adds a record and files
  issues.
- Phase 3: #117, #120, #121 and #122. Phase 4: #129, #130, #134, #135, #138, #141 and #142. The stretch
  models #141, #142 and #143 hold the phase open.

The way to the place pages starts in the table above: #36 and #149 open #65; #65 and #66 open #74; then
comes #75, and #76 after #68, #70 and #75. #85 and #102 wait for #29.

## spatially-relate

The library behind the spatial work, at `johnymontana/spatially-relate`. Paths here are in that
repository. This section was checked against its main at `8c6654a`. Other people's work on parcels moved
that main several times in the hours after, so read its state yourself: "State" has the latest commit seen.

- **Rules.** Read its `AGENTS.md`, then `CONTRIBUTING.md`, which has the checks. User-facing changes go
  under "Unreleased" in `CHANGELOG.md`, `browser/CHANGELOG.md` or `examples/py/CHANGELOG.md`. Never add
  a version heading or edit a version by hand: on main a new heading requests publication.
- **Decision records** are in `docs/adr/ADR/`; `docs/adr/README.md` says when one is needed. A new one
  starts as `proposed`, and only the owner accepts. Other people's pull requests take numbers too: on
  2027-01-01 the parcel work added 0098 to 0100, and 0100 was the highest on main when this was written.
  Look at the open pull requests and branches first, then take the next number above the highest. The
  records for our work, 0077, 0078, 0080 to 0082 and 0089, are still `proposed`
  (johnymontana/spatially-relate#320).
- **CI.** Two macOS jobs can queue for hours (johnymontana/spatially-relate#315). They do not block a
  merge when the Linux, browser and end-to-end jobs pass. An npm release does wait.
- **Our work** is in the three "Climate lab" milestones, for Phase 1, Phase 2, and Phases 3 and 4. Each
  issue gives its order in its milestone. What finishing the app needs of them, by judgement: all of Phase
  1 there except johnymontana/spatially-relate#320, which is the owner's; of Phase 2,
  johnymontana/spatially-relate#274, johnymontana/spatially-relate#275, johnymontana/spatially-relate#280
  and the release johnymontana/spatially-relate#340; of Phases 3 and 4, none. The other issues stay open,
  unless an issue of the app turns out to need one.
- **When.** No issue in the table of "What to do next" waits for an open one there, so the app's table
  comes first. The exceptions are johnymontana/spatially-relate#350 and then the release,
  johnymontana/spatially-relate#316: do them early, because #79 waits for the release. The rest of Phase 1
  there fits in beside the app's work. Its Phase 2 waits until Phase 2 begins here. This is a judgement.
- **Phase 1** (8 open issues). Ready and small, in this order by judgement:
  johnymontana/spatially-relate#350, johnymontana/spatially-relate#316 (the release),
  johnymontana/spatially-relate#344 (not beside johnymontana/spatially-relate#317),
  johnymontana/spatially-relate#317 (measure first; then the stored values may change for the extreme
  rings only), johnymontana/spatially-relate#349 (expect small conflicts with the two before it) and
  johnymontana/spatially-relate#364.
- **Releases** are the maintainer's: johnymontana/spatially-relate#316 as version 1.0.0, later
  johnymontana/spatially-relate#340. `docs/npm-releases.md` has the steps. Merging the pull request that
  its workflow prepares requests publication, so merge it only when the criteria of the issue that can be
  met before publication are met. Publication itself waits for CI on that commit, the macOS jobs included:
  never force it past them. Check the other criteria after publication. The one-time setup there (the
  `npm` environment and the trusted publisher) is a setting: if it is missing, or the environment asks
  for an approval, that is the owner's. The release pull request is opened by a workflow, so GitHub may
  start no checks on it until they are approved (`docs/npm-releases.md`, step 3). No checks is not green:
  an approval the maintainer cannot give is the owner's too.
- **Phase 2** (31 open issues). The app needs few of them. johnymontana/spatially-relate#274 (threshold
  polygons) comes first in the order, then johnymontana/spatially-relate#275 (hazard routing); both are
  ready. johnymontana/spatially-relate#340 publishes them, and #80 and #81, and with them the Phase 2 exit
  check #110, wait for it. Start these two when Phase 2 starts here, before the app reaches #76.
  johnymontana/spatially-relate#280 is ready too, and #106 needs it. No other open issue of this milestone
  blocks one of the app. Of the 31, 23 wait for no open issue. The others are
  johnymontana/spatially-relate#266, johnymontana/spatially-relate#268, johnymontana/spatially-relate#325,
  johnymontana/spatially-relate#326, johnymontana/spatially-relate#329, johnymontana/spatially-relate#333,
  johnymontana/spatially-relate#339 and johnymontana/spatially-relate#340: see "Depends on" in each.
- **Phases 3 and 4** (7 open issues). No issue of the app waits for one, so they are not part of
  finishing the app: leave them open. Only johnymontana/spatially-relate#277 waits for others
  (johnymontana/spatially-relate#276 and johnymontana/spatially-relate#329).
- **macOS jobs** (johnymontana/spatially-relate#315): the choice is the owner's and still open, but it has
  a row in johnymontana/spatially-relate#343, so the general answer applies: build on its assumption, which
  is to cancel superseded runs and to run macOS only on main and nightly. Do it before
  johnymontana/spatially-relate#340, which names it under "Depends on". A release still waits for the macOS
  result on its commit.
- **The owner's:** johnymontana/spatially-relate#320 (decision records; 0080 after
  johnymontana/spatially-relate#317). Of the 19 questions in johnymontana/spatially-relate#343, those of
  johnymontana/spatially-relate#316 and johnymontana/spatially-relate#317 are answered.
- **Not ours:** the milestones "Spatially-relate review" and "Parcel data", and their branches
  (`parcel/...` and `claude/parcels-...`). Do not take those for unmerged work of this project.

**How the app uses it.** `app/package.json` pins `@johnymontana/spatially-relate` at 0.6.0. No page
imports it: only a spike, the two bundle checkers in `pipeline/` and
`app/src/lib/coast/coast-data.test.ts` do. The atlas, the pattern pack and the coast bundle are built
with its native extensions and record the commit. #79 is the brief for a newer release; it waits for
#148 and johnymontana/spatially-relate#316. Rebuild the atlas first, then the patterns, whose manifest
holds the atlas's checksum.

## Traps

| Trap | Where it is described |
| --- | --- |
| CI builds and runs the browser checks with `BASE_PATH=/world-data-models`. Do the same locally, for both, or a path that ignores the base passes locally and fails in CI and on the site | `app/README.md`, `app/scripts/e2e.mjs` |
| The table in `docs/features/data-licences.md` goes stale when a manifest changes, and the licence test fails. Run `UPDATE_LICENCES=1 npm test` in `app/` | `docs/features/data-licences.md` |
| A new unit test that runs the model, the engine or several stores sets its own time limit; the default is 5 s. Never loosen a comparison or add retries | `docs/architecture/app-foundation.md`, "Tests" |
| On a busy machine the coast bundle test is slow (limit 360 s), and the browser check `explorer-drag` has failed. Run a check that timed out again by itself before concluding anything | The comment in `app/src/lib/coast/coast-data.test.ts` and #199; #196. The advice is written only here |
| A browser check waits for a result by looking for a state that only the result has. A click on a link navigates a frame later: wait for the new page's title before looking for anything the old page also has. Clicking the link of the page already open takes the focus away later, with nothing to wait for | `docs/architecture/app-foundation.md`, "Tests"; #193; `goTo` in `app/e2e/shell.mjs`; #204, where a check failed on CI for this reason |
| A browser check for a live source exports `liveOrigins` and answers every request itself. A route that passes a request on reaches the real service, and the file still passes | `app/scripts/e2e.mjs`, #197 |
| `node validation/check.mjs` fails when a marked tolerance, a golden file or a pack file changes without its record or manifest. It only reads text: passing does not prove that no limit was loosened | `validation/README.md`, #194 |
| A pull request opened by a workflow starts no checks by itself. `pipeline/github/start-checks.mjs` starts them | `docs/architecture/automation.md` |
| Workflows can open pull requests only if the owner has allowed it in the settings. Whether it is on could not be read | #60 |
| Two tabs share durable stores through locks, and a page must not make its own coordinator. Read this before touching `app/src/lib/runtime/` | `docs/architecture/app-foundation.md`, "Stores" |
| `npm run spike:multi-store` overwrites the committed `docs/spikes/02-multi-store.results.json`. Restore it unless you mean to update the write-up too. CI discards its measurements | `docs/spikes/02-multi-store.md`, #146 |
| Rust is not pinned and Clippy fails on warnings, so a new stable release can break CI. Compare `rustc --version` first | `.github/workflows/ci.yml` |
| The three builders that use spatially-relate (atlas, patterns, coast bundle) refuse a checkout with uncommitted changes. The extension version does not identify the code; the commit does | `pipeline/build_atlas.sh` |
| GitHub's counters on milestones lag behind: count the issues. In spatially-relate other people's work goes on at the same time, so main moves under you | not written elsewhere |

## What did not come along

These were on the previous maintainer's machine and are in no repository:

- The scripts that created the issues and ran the parallel rounds of building and review, and the raw
  review records. What mattered in them is in the follow-up issues named above.
- A Relate command-line tool built from source, and a spatially-relate checkout with its extensions
  built. Only the atlas, the pattern pack and the coast bundle need them: "Only to rebuild data".
- The source files that the builders had downloaded. Most can be fetched again. The U.S. EIA and Our World
  in Data replace theirs, so a rebuild of `packs/emissions-history` stops once they have done so. The
  budget packs have been rebuilt only from files already downloaded: #64, #152.
- The cached Overture extract behind the Charleston streets. The owner holds a copy, handed over on
  2027-01-01: ask for it. While release 2026-12-16.0 is in the public bucket,
  `pipeline/build_coast_bundle.py` can also cut it again: #199.
