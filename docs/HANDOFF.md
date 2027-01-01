# Handoff

Written on 2027-01-01 for the next maintainer, who may be a coding agent, and for
the owner who directs the work. The block "State" is a snapshot of that day; the
rest describes how the project works and what comes next. It was checked against
main at `85c5b21`. Whoever next hands over replaces the State block and the date.

"The owner" is the owner of the repository on GitHub. "The maintainer" is whoever runs the
work from day to day, which may be a coding agent. "#N" is an issue or pull request here;
`johnymontana/spatially-relate#N` is one in the library this app uses. The published site is
<https://johnymontana.github.io/world-data-models/>.

## Start here

1. Read [AGENTS.md](../AGENTS.md): layout, checks and rules.
2. Read [PLAN.md](PLAN.md), sections 1 to 3, 8, 9 and 11. It is the specification,
   and section 11 records decisions that are already made.
3. Read "State" below, then the open pull requests: `gh pr list`. "Access to GitHub" says
   what you need for that and for pushing.
4. Set up the machine ("Set up a machine") and run its short test.
5. Read [app-foundation.md](architecture/app-foundation.md) before building a page
   or a model, and [automation.md](architecture/automation.md) before touching a workflow.
6. Read #164, the owner's open questions with the assumption used for each.
7. Ask the owner whether you may merge: "How a change lands", step 5.
8. Finish what "State" lists as open before starting anything that edits the same files.
9. Take the first free issue from "What to do next". #180 is a good first change.

## State on 2027-01-01

<!-- state:begin -->
<!-- state:end -->

## What exists on main

Issues #17, #23, #24, #28, #31, #33, #34, #35, #42, #145 and #151 were being worked
on when this was written. "State" says how each ended; what they add is not in these tables.

### Pages

Each page is a directory in `app/src/routes/`, and its check is in `app/e2e/`.

| Address | Shows | Model and data | Check | Document |
| --- | --- | --- | --- | --- |
| `/` | Stores: the databases in the tab, with a query console | knowledge and atlas packs | `stores.mjs` | none |
| `/observations` | Observed indicators and dataset spread | `packs/observations` | `observations.mjs` | [observations](features/observations.md) |
| `/fair` | Ensemble warming for an emissions scenario | FaIR | `fair.mjs`, `fair-explorer.mjs` | [fair-explorer](features/fair-explorer.md) |
| `/globe` | Warming by place, with model spread | FaIR run, warming patterns | `warming-map.mjs` | [warming-map](features/warming-map.md) |
| `/experiments` | Sensitivity, carbon budget and aerosols as open questions | FaIR, two-layer | `experiments.mjs` | [experiments](features/experiments.md) |
| `/carbon-budget`, `/kaya` | CO2 left for a limit; drivers of emissions | TypeScript, FaIR | `carbon-budget.mjs` | [carbon-budget](features/carbon-budget.md) |
| `/energy-balance`, `/two-layer` | Ice-albedo tipping; fast and slow warming | `wdm-ebm` | `energy-balance.mjs` | [energy-balance](features/energy-balance.md) |
| `/stock-turnover` | How long old cars and power plants keep emitting | TypeScript, FaIR | `stock-turnover.mjs` | [stock-turnover](features/stock-turnover.md) |

`shell.mjs` checks every page, `charts.mjs` the shared charts and `library.mjs` the
local library, which no page uses yet.

### Models and their references

| Model | Code | Reference |
| --- | --- | --- |
| FaIR | `crates/wdm-fair` | Python FaIR 2.2.5 and 2.3.0: [validation/fair](../validation/fair/README.md) |
| Latitude energy balance, two-layer | `crates/wdm-ebm` | climlab and SciPy: [validation/ebm](../validation/ebm/README.md) |
| Stock turnover | `app/src/lib/turnover/` | SciPy tables: [validation/turnover](../validation/turnover/README.md) |
| Carbon budget, Kaya | `app/src/lib/budget/` | unit tests beside the code |

### Data

| Pack | Holds | Builder |
| --- | --- | --- |
| `packs/scenarios` | FaIR calibration and eight SSP scenarios | `validation/fair/build_pack.py` |
| `packs/ar6-budgets`, `packs/emissions-history` | Carbon budgets; past emissions and Kaya inputs | `pipeline/build_budget_packs.py` |
| `packs/ar6-warming` | Assessed warming for five SSPs | `pipeline/build_ar6_warming_pack.py` |
| `packs/observations` | Observed indicators | `pipeline/observations/mirror.py` |
| `packs/stock-turnover` | Lifetimes, numbers in use, emissions | `pipeline/build_turnover_pack.py` |
| `app/static/packs/patterns` | Warming per degree, ten models | `pipeline/build_pattern_pack.py` |
| `app/static/packs/atlas` (placeholder) | 58 IPCC regions | `app/scripts/build-seed-packs.mjs` |
| `app/static/packs/knowledge` | The knowledge graph | `pipeline/knowledge/build.mjs` |
| `app/static/basemap` (placeholder) | Natural Earth land and coast | none found; the manifest says unmodified copies |

`app/static/bundles/` holds `knowledge.rl`, `atlas.rl` (placeholder) and
`atlas-native.rl`, the one the map uses, built by `pipeline/build_atlas.sh`. Not every
pack is under an open licence: [data-licences.md](features/data-licences.md).

### Knowledge, intake and workflows

- **Knowledge graph:** 273 entries in `knowledge/entries/`. [Its README](../knowledge/README.md)
  says how to add one and rebuild the pack.
- **Paper intake:** `intake/core/` and `pipeline/intake/` run from the command line only.
  The workflow (#55) and the page (#57) are not built: [paper-intake.md](features/paper-intake.md).
- **Workflows** (`.github/workflows/`). None refers to a repository secret. `ci.yml` runs on
  every pull request and push to main. `knowledge.yml`, `intake-checks.yml` and
  `watch-tests.yml` run on pull requests that touch their paths, and so does the offline
  self-test of `observations.yml`. `pages.yml` publishes the site on every push to main.
  `observations.yml` refreshes its pack on Mondays at 05:23 UTC and opens a pull request.
  `watch.yml` looks for new sources on Tuesdays at 04:41 UTC and opens issues:
  [source-watch.md](features/source-watch.md). All can be started by hand.

Other documents: [knowledge-format.md](features/knowledge-format.md) and
[knowledge-content.md](features/knowledge-content.md) for the graph, [audits](audits/README.md)
for the first audit, `docs/spikes/` for measurements and `docs/research/` for the background.
`README.md`, `app/README.md`, the page orders in `app-foundation.md` and the layout in
PLAN section 12 are stale in places. #20 corrects them.

## Set up a machine

CI runs on `ubuntu-latest`. The last column is from its logs on 2027-01-01.

| Tool | Pinned | CI used |
| --- | --- | --- |
| Node | 22; the app asks for 22.17 or newer | 22.24.0 |
| Rust with `rustfmt`, `clippy` and `wasm32-unknown-unknown` | `stable`, **not pinned** | 1.101.0 |
| Python | 3.12 for the knowledge bundle | 3.12.16 |
| `relate-db` wheel | 1.7.0, the same as the app's engine | 1.7.0 |
| Playwright, installed **globally** | 1.63.0 | 1.63.0 with its own Chromium |

This block combines the CI steps. **It has not been run as one script.** Install git,
Node, [rustup](https://rustup.rs) and Python 3 with `venv` first, and the GitHub command-line
tool [`gh`](https://cli.github.com) for the work on issues and pull requests.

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
node pipeline/knowledge/validate.mjs
node pipeline/knowledge/build.mjs --check --python .venv/bin/python
node pipeline/knowledge/check-bundle.mjs
node pipeline/knowledge/check-browser.mjs
(cd app && BASE_PATH=/world-data-models npm run build)
```

- Playwright is not in `app/package.json`, so `npm ci` does not install it. Keep the
  version: it decides the Chromium. The harness's own error message names none.
- A sandbox must allow github.com, the npm registry, PyPI, the Rust download hosts, the
  apt mirrors and `cdn.playwright.dev`.
- Checks need no secret or key. That they need no network was read from the code, not tried.

### Access to GitHub

Both repositories can be read without signing in. To work on them the owner has to give you
access: an account that may write to the repository, or a token.

- **What it must allow,** here and in spatially-relate: push branches, open and edit pull
  requests, edit issues and labels (the rows of #164, follow-up issues), and read and re-run
  workflow runs. Changing a file in `.github/workflows/` needs the separate permission for
  workflows. This list was not tried with a token that has nothing else.
- **Sign in** with `gh auth login`, or set `GH_TOKEN` in the environment, then run
  `gh auth setup-git` so that `git push` uses it. Never write the token into a file here.
- **Without `gh`,** push with git and do the rest on the website or through GitHub's REST API.
  If you cannot open pull requests or edit issues at all, push the branch and give the owner
  the text.

### Checks

[AGENTS.md](../AGENTS.md) lists the checks. This table says what each group needs.

| Checks | Need | CI job |
| --- | --- | --- |
| `cargo ...` | Rust, the WebAssembly target | CI / Rust models |
| `pipeline/knowledge/validate.mjs`, `build.mjs --check`, the knowledge tests | Node, git, `.venv` | Knowledge / Entries, pack and core |
| `check-browser.mjs`, `check-bundle.mjs` in `pipeline/knowledge/` | Playwright; `npm ci` in `app/` | Knowledge / Core in a browser, bundle in the engine |
| `npm run check`, `npm test`, `npm run build` | `npm ci`; Rust for the last two | CI / Web app |
| `npm run e2e` | as the build, and Playwright; about 7 minutes on GitHub's runner | CI / Browser checks |

No workflow runs `npm run spike:multi-store` (#146). Workflows also run the checks below,
which AGENTS.md does not list. Run them from the root:

```sh
# CI / Rust models. The two lines on the FaIR module need the WebAssembly build first
python3 validation/fair/verify_checksums.py
python3 validation/fair/test_verify_checksums.py
python3 validation/fair/test_provenance.py
python3 pipeline/test_pack_dir.py
node crates/wdm-fair/js/bench.mjs --check
node --test crates/wdm-fair/js/wdm-fair.test.mjs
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

None of this is needed for the checks. Use one virtual environment per builder, and follow
the header of each script.

| To rebuild | Command or document | Needs |
| --- | --- | --- |
| Knowledge pack and bundle | `node pipeline/knowledge/build.mjs --python .venv/bin/python` | the wheel |
| Licence table | `UPDATE_LICENCES=1 npm test` in `app/` | as `npm test` |
| `atlas-native.rl` | `pipeline/build_atlas.sh`, then `node pipeline/check_atlas_bundle.mjs` | Relate CLI, extensions, network |
| Warming patterns | `pipeline/build_pattern_pack.py` | the same, CMIP6 downloads |
| Other packs | the builders in the table "Data" | network; `pdftotext` for two of them |
| Golden files | the READMEs under `validation/` | pinned Python packages |

- **Relate command-line tool, exactly 1.7.0.** [04-bundle.md](spikes/04-bundle.md) builds it
  from the `v1.7.0` tag of `relatedb/relate`. CI of spatially-relate downloads the release
  instead (`.github/actions/install-relate/action.yml` there). Whether the download works
  from a new machine was not confirmed.
- **Extensions** `geo-import`, `geo-enrich` and `geo-analyze`, built from a clean
  spatially-relate checkout. The header of `pipeline/build_atlas.sh` has the commands for the
  first two and for installing them; the header of `pipeline/build_pattern_pack.py` has the
  build command for `geo-analyze`, which is installed the same way. The committed data was
  built at `f7724adb51c2c902649534872e20012bec6984ff`.

## How the work is organised

- **Issues.** Everything still to build is an issue in a milestone: one per phase, plus
  "Knowledge intake" and "Throughout". PLAN gives the reasons; the issue is the brief.
- **Form of an issue.** A first line with size and order, then Summary, Why, "Decision
  needed" where the owner must choose, What to build, How to build, Success criteria as a
  checklist, Depends on, Out of scope and References.
- **Decisions.** "Decision needed" ends with "Until decided, this issue assumes: ...". Work
  does not wait for an answer where an assumption is stated; a late answer may mean rework.
- **Decision indexes.** #164 here and johnymontana/spatially-relate#343 there have one row
  per question. A new question gets a row and an assumption. When the owner answers, mark
  the row "Answered by the owner on <date>", write the answer under "Decision needed" in
  the issue, and remove `needs-decision` once all of that issue's questions are answered.
- **Labels that steer work:** `needs-decision`, `owner-action`, and `blocked` (waits for
  another issue or an answer). The others name the area.

## How a change lands

1. **One issue, one branch, one pull request.** Branch from main. Write "Closes #N" only if
   every success criterion that an agent can meet is met. A criterion that only the owner can
   meet does not block, but the merge closes the issue, and the criterion would be lost with it.
   Name it in the pull request and put it into a follow-up issue labelled `owner-action`. #178
   holds one that was left behind by #52.
2. **Say what was run.** The pull request lists each criterion with its evidence, the checks
   that ran, and what was not verified.
3. **Independent review.** PLAN section 11 is binding: a clean review by an agent that did not
   write the change and that runs on a different model. In practice each change had two
   reviews, and the reviewers worked independently. One tried to break it: inputs, timing,
   failure paths. The other checked it against the success criteria, the science and
   AGENTS.md. Keep both where you can. Findings are fixed on the branch.
   If you work alone, use a sub-agent or a separate session that gets the issue, the diff and
   AGENTS.md, but not your reasoning. Reading your own diff again is not a review. If you
   cannot run a reviewer on a different model, say so in the pull request and ask the owner.
4. **Last check.** Merge main into the branch, run the quick checks and read every CI job.
5. **Merge gate** (PLAN section 11): all CI jobs green, a clean independent review after
   fixes, and a look at the diff by the maintainer. Main is not protected and every merge
   publishes the site, so nothing but this gate stops a bad merge.
   **Who merges is not written down.** The plan does not say whether a coding agent that is
   the maintainer may merge its own pull requests. Ask the owner once, before the first merge,
   and record the answer in PLAN section 11. Until then leave a finished pull request open
   for the owner.
6. **Squash merge.** The message says what changed, what was not verified and the known
   limits. `git log` has examples.
7. **Follow-up.** What a review leaves open becomes one issue per pull request, checked
   against main before it is filed. These exist: #165, #166, #167, #177 to #183,
   johnymontana/spatially-relate#344, johnymontana/spatially-relate#345,
   johnymontana/spatially-relate#349 and johnymontana/spatially-relate#350.

**Names and addresses.** No personal name or e-mail address of the owner, a user or a
contributor goes into files, commit messages or requests to other services. The exception is
the attribution that a source needs: manifests and knowledge entries name the authors of data
and papers (AGENTS.md, rule 2). The repository requires no trailer in a commit message. Older
commits end with lines about the tool that wrote them; do not copy those. Add only what your
own tool or the owner asks for.

**Bringing a branch up to date.** Merge main into it. Never rebase or force-push a pushed
branch. In a conflict, lists and tables keep both sides. Generated files are never merged by
hand: keep either side and run the builder from "Only to rebuild data".

## What only the owner does

- Reviews and merges pull requests on `intake/...` and `automation/...` branches. A coding
  agent never approves or merges them.
- Adds secrets and holds the keys for model providers. An agent never asks for, stores or
  handles one. In the finished design a key is a repository secret, or a user's own key typed
  into the browser. Today only the command `node pipeline/intake/intake.mjs` uses one: it reads
  `ANTHROPIC_API_KEY` or `OPENAI_API_KEY` from the environment, so a run with a key is the
  owner's. An agent can use `--dry-run` or `--provider file`, which need none:
  [intake/README.md](../intake/README.md).
- Changes repository settings, answers the questions in the two indexes, measures on real
  hardware and releases packages.

**Before the scheduled runs:** the observations refresh is next due on Monday 4 January 2027
and the source watch on Tuesday 5 January. A scheduled watch run is never a dry run. #60 and
#51 are the supervised first runs, or the workflows can be disabled until then.

| Issue | What the owner does | What waits |
| --- | --- | --- |
| #60 | Allow workflows to open pull requests (a setting), then supervise one refresh | #61, #64 |
| #51 | Set the variable `MAX_AUTO_INTAKES` to `0`, then run the source watch by hand | #61 |
| #40 | Decide whether CMIP7 marker emissions may be committed | #41, #50 |
| #49 | Ask the publisher of the AR6 scenario database, or drop the item | closing Phase 1 (#50) |
| #150 | Name a laptop and a phone, then run the measurements | #50 |
| #177, #178 | Look at map lines on a real graphics card; start `ci.yml` by hand on a branch | one criterion each |
| #61 | Add `ANTHROPIC_API_KEY` or `OPENAI_API_KEY` as a secret, then supervise the first intakes | #62, #63 |
| #62, #161, #158 | Try the browser import and the Ask page with a real key; do, or name a person for, the screen-reader pass | themselves |
| #162, #163 | Say when Firefox and Safari start; provide a Mac and an iPhone or iPad | themselves |
| #96, #97 | Choose a host for large packs and create its credential; Climate Data Store key | #97, #98, #100 |
| #102, #105, #106 | Choose map variables; settle the terms of storm tracks and of river basins | themselves |
| #126, #128, #144 | Confirm the country model and the exit criteria of Phases 3 and 4 | themselves |
| #130 | Ask the GREB authors for a licence | nothing; the default is our own code and inputs |
| #131 | The same licence, or agree that the published source may be read for the numerics the papers leave out | itself, then #132 and #133: no code is written without one of the two |
| #133, #136 | Measure on one integrated and one discrete graphics card | #137, #144 |

#34 still carries `owner-action`, but its two questions are answered. The owner's actions in
spatially-relate are in its own section below.

## What to do next

Finish what "State" lists as open first: many ready issues touch the same files. Every
dependency of the issues in this table is merged. The order is a judgement from size, from
what waits for what, and from the files the issues name, so an unnamed clash is possible.
"After" means better after, because of shared files.

| Order | Issue | Size | Why here | Not at the same time as |
| ---: | --- | --- | --- | --- |
| 1 | #180 "Not assessed" browser check | S | One expression; a first change | |
| 2 | #179 Checking provider | S | Settles the interface #57 and #160 use | #160, #182, #183 |
| 3 | #178 Checks on automated branches | S | Strengthens what #54 and #55 extend | #54, #167 |
| 4 | #54 Button that rebuilds a knowledge branch | S | #55 waits for it, then #59 and #61 | #178 |
| 5 | #183 Leftovers of the experiments | S | #26 copies this structure | #26, #179 |
| 6 | #167 Leftovers of the observations | S | Before #22 and #27 build on that code | #22, #23, #178 |
| 7 | #182 Faults of the local library | S | Saves #57 and #59 workarounds | #17, #24, #149, #165 |
| 8 | #165 Gaps in the store runtime | S | Before #95 and #149 | #17, #149, #159, #182 |
| 9 | #148 One pinned Relate version | S | #79 waits for it | #35, #145, #146, #151 |
| 10 | #27 Start page at the root | S | Answered by the owner; #45 waits for it | #17, #21, #167 |
| 11 | #147 Page and site sizes in CI | S | Simpler after #27; #96 waits for it | #27 |
| 12 | #166 Leftovers of the energy balance pages | S | After #23 and #145 | #23, #145 |
| 13 | #181 Leftovers of stock turnover | S | After #23 | #23 |
| 14 | #18 Warn outside FaIR's valid range | S | After #17, #23 and #145; #124 waits for it | #17, #23, #39, #145 |
| 15 | #177 Leftovers of the warming map | S | After #28 | #28, #29, #48 |
| 16 | #21 Licence label on every page | S | After #23; #156 waits for it | #23, #27 |
| 17 | #22 Three temperature datasets | S | After #167 | #167 |
| 18 | #43 Share year and place | M | #44 waits for it, then #45 and #46 | #17, #28, #47, #48 |
| 19 | #37 World3 as a graph | L | #38 and #111 wait for it; mostly new files | #35 |
| 20 | #39 New FaIR calibrations | M | After #18 and #42; #40 waits for it | #18, #42 |
| 21 | #29 Climatology and humidity patterns | M | After #28; #30 waits for it | #28, #177 |
| 22 | #26 Three more experiments | M | After #183 | #183 |
| 23 | #57 Import a paper in the browser | M | After #179 and #182; #58 and #59 wait for it | #24, #31, #159 |
| 24 | #160 The explainer's question loop | M | After #179; #161 waits for it | #179 |
| 25 | #149 Replace workers over their memory budget | M | After #165 and #182 | #159, #165, #182 |
| 26 | #157 Accessibility checks in CI | M | After the page changes; #158 waits for it | any page work |
| 27 | #159 Offline use | M | After #57, #149 and #165 | #31, #57, #149, #165, #182 |
| 28 | #47 Detailed world map | M | After #28 and #43 | #28, #43, #48 |
| 29 | #48 Equal-area world view | M | After #28 and #43 | #28, #43, #47, #177 |
| 30 | #20 Bring the documents in line | S | Last: it checks them against main | all document changes |

Merge one at a time whatever edits `docs/architecture/app-foundation.md`,
`docs/features/data-licences.md`, `AGENTS.md`, `app/README.md`, `.github/workflows/ci.yml`
or the built knowledge pack. Nearly every issue touches one of them.

**Waiting for another issue:** #30 for #29; #36 for #34 and #35; #38 for #37; #40 for #39 and
the owner; #41 for #40; #44 for #43; #45 for #27 and #44; #46 for #23 and #44; #55 for #54;
#58 for #57; #59 for #55 and #57; #61 for #54 and #55 and the owner's runs in #51 and #60; #62
for #57, #58, #59 and #61; #63 for #61; #64 for the owner's run in #60; #146 for #17; #152 to
#155 (second audit) for #151; #156 for #21; #161 for #57, #156, #157 and #160. #50 closes
Phase 1 and comes last in it.

**Decisions that gate near work.** In Phase 1 only #40 and #49 stop until the owner answers.
The other questions there have a default in #164 that lets work go on. An answer helps most
before these start: #28 and #72 (decisions 1 and 3 of #177: the agreement rule of the map, and
the two models left out because their files say non-commercial), #37 (where equations are
compiled, and a store per model; #111 and #112 follow it), #39 (one FaIR calibration or two),
#29 (a Climate Data Store key), #167 and #22 (terms of some observation series), #38 (the
page's address), #55 (assessment reports) and #59 (what a user may offer back). #35 asks what a
grid without a sea cell returns.

**Later, some defaults are to stop.** Do not read a default in #164 as leave to start these:

| Issue | Until the owner answers | Also held |
| --- | --- | --- |
| #96 | No upload: the host and its credential are the owner's | #97, #100 |
| #97 | Not built without a Climate Data Store key | #98 |
| #105, #106 | No data is committed and the issue stays `blocked` | |
| #131 | No code is written | #132, #133 |
| #128, #144 | The closing check is not written | closing Phases 3 and 4 |

**Later phases.** The next wave is Phase 2, a second audit and Phase 3 (PLAN section 8). These
wait for no open issue:

- Phase 2: #67, #70, #84, #86, #91, #92, #95, #99 and #108. #67, the real atlas bundle, comes
  first in the milestone's order among them, and #69, #72, #90, #98, #106, #107 and #126 wait
  for it. #84 can start, but its coastal site comes from the entry that #34 writes.
- Phase 3: #117, #120, #121 and #122.
- Phase 4: #129, #130, #134, #135, #138, and the stretch work #141 and #142.

Many other issues of Phase 2 start from #34. Ask the owner early about #66 (where large files
go) and #96.

## spatially-relate

The library behind the spatial work, at `johnymontana/spatially-relate`. Paths here are in
that repository; main was at `88400e0`.

- **Rules.** Read its `AGENTS.md`, then `CONTRIBUTING.md`, which has the checks.
  User-facing changes go under "Unreleased" in `CHANGELOG.md`, `browser/CHANGELOG.md` or
  `examples/py/CHANGELOG.md`. Never add a version heading or edit a version by hand: on main
  a new heading requests publication.
- **Decision records** are in `docs/adr/ADR/`; `docs/adr/README.md` says when one is needed.
  A new one starts as `proposed`, and only the owner accepts. The highest number on main is
  0089. Take the next one above the highest, after looking at open branches and pull requests.
- **CI.** Two macOS jobs can queue for hours (johnymontana/spatially-relate#315). They do not
  block a merge when the Linux, browser and end-to-end jobs pass. An npm release does wait.
- **Our work** is in the three "Climate lab" milestones, for Phase 1, Phase 2, and Phases 3
  and 4. Each issue gives its order in its milestone.
- **Phase 1** (10 open issues). Being worked on, see "State": johnymontana/spatially-relate#319,
  johnymontana/spatially-relate#322 and johnymontana/spatially-relate#345. Ready next:
  johnymontana/spatially-relate#344 (not beside johnymontana/spatially-relate#317),
  johnymontana/spatially-relate#349, and johnymontana/spatially-relate#350 after
  johnymontana/spatially-relate#322.
- **Phase 2** (31 open issues). The app needs few of them. johnymontana/spatially-relate#274
  (threshold polygons) comes first in the order, then johnymontana/spatially-relate#275 (hazard
  routing); both are ready. johnymontana/spatially-relate#340 publishes them, and #80 and #81, and
  with them the Phase 2 exit check #110, wait for it. Start these two when Phase 2 starts here,
  before the app reaches #76. johnymontana/spatially-relate#280 is ready too; #106 needs it, but is
  blocked by the owner's answer. No other open issue of this milestone blocks one of the app.
  They are improvements, or replace code the app has of its own, and 22 of the 31 wait for no
  open issue. Nine do wait:

  | Issue | Waits for |
  | --- | --- |
  | johnymontana/spatially-relate#266 | johnymontana/spatially-relate#267 |
  | johnymontana/spatially-relate#268 | johnymontana/spatially-relate#267, johnymontana/spatially-relate#338 |
  | johnymontana/spatially-relate#325 | johnymontana/spatially-relate#269 |
  | johnymontana/spatially-relate#326 | johnymontana/spatially-relate#266, johnymontana/spatially-relate#267, johnymontana/spatially-relate#269 |
  | johnymontana/spatially-relate#327 | johnymontana/spatially-relate#319 |
  | johnymontana/spatially-relate#329 | johnymontana/spatially-relate#276 |
  | johnymontana/spatially-relate#333 | johnymontana/spatially-relate#331 |
  | johnymontana/spatially-relate#339 | johnymontana/spatially-relate#274 |
  | johnymontana/spatially-relate#340 | johnymontana/spatially-relate#274, johnymontana/spatially-relate#275, johnymontana/spatially-relate#315, johnymontana/spatially-relate#316 |

- **Phases 3 and 4** (7 open issues). No issue of the app waits for one, so leave them until the
  work above is done. Only johnymontana/spatially-relate#277 waits for others
  (johnymontana/spatially-relate#276 and johnymontana/spatially-relate#329).
- **The owner's:** johnymontana/spatially-relate#315 (macOS jobs),
  johnymontana/spatially-relate#316 (npm release, version 1.0.0 or 0.7.0),
  johnymontana/spatially-relate#320 (decision records) and
  johnymontana/spatially-relate#340 (the later npm release, for #80 and #81). The owner also
  decides the rule for rings round a pole in johnymontana/spatially-relate#317; the fix itself is
  not the owner's. None of the 19 questions in johnymontana/spatially-relate#343 was answered.
- **Not ours:** the milestones "Spatially-relate review" and "Parcel data", and their branches.

**How the app uses it.** `app/package.json` pins `@johnymontana/spatially-relate` at 0.6.0. On
main only `app/spikes/multi-store.mjs` and `pipeline/check_atlas_bundle.mjs` import it. The
atlas and the pattern pack are built with its native extensions and record the commit. #79 is
the brief for a newer release; it waits for #148 and johnymontana/spatially-relate#316.
Rebuild the atlas first, then the patterns, whose manifest holds the atlas's checksum.

## Traps

| Trap | Where it is described |
| --- | --- |
| CI builds and runs the browser checks with `BASE_PATH=/world-data-models`. Do the same locally, for both, or a path that ignores the base passes locally and fails in CI and on the site | `app/README.md`, `app/scripts/e2e.mjs` |
| The table in `docs/features/data-licences.md` goes stale when a manifest changes, and the licence test fails. Run `UPDATE_LICENCES=1 npm test` in `app/` | `docs/features/data-licences.md` |
| Unit tests can exceed their 5 s limit on a loaded machine. Rerun a timeout alone before concluding anything. Never loosen a limit or tolerance to get green | #17, #175 |
| A pull request opened by a workflow starts no checks by itself. `pipeline/github/start-checks.mjs` starts them | `docs/architecture/automation.md` |
| Workflows can open pull requests only if the owner has allowed it in the settings. Whether it is on could not be read | #60 |
| Two tabs share durable stores through locks, and a page must not make its own coordinator. Read this before touching `app/src/lib/runtime/` | `docs/architecture/app-foundation.md`, "Stores" |
| `npm run spike:multi-store` overwrites the committed `docs/spikes/02-multi-store.results.json`. Restore it unless you mean to update the write-up too. Whether it passes on today's main is not known | `docs/spikes/02-multi-store.md`, #146 |
| Rust is not pinned and Clippy fails on warnings, so a new stable release can break CI. Compare `rustc --version` first | `.github/workflows/ci.yml` |
| Both builders that use spatially-relate refuse a checkout with uncommitted changes. The extension version does not identify the code; the commit does | `pipeline/build_atlas.sh` |
| GitHub's counters on milestones lag behind: count the issues. In spatially-relate other people's work goes on at the same time, so main moves under you | not written elsewhere |

## What did not come along

These were on the previous maintainer's machine and are in no repository:

- The scripts that created the issues and ran the parallel rounds of building and review,
  and the raw review records. What mattered in them is in the follow-up issues named above.
- A Relate command-line tool built from source, and a spatially-relate checkout with its
  extensions built. Only the atlas and the pattern pack need them: "Only to rebuild data".
