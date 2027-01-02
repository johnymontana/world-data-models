# Working in this repository

An in-browser climate lab with no backend. Read [docs/PLAN.md](docs/PLAN.md)
before any substantial change: it is the specification, and section 11 records
decisions that are already made. [docs/HANDOFF.md](docs/HANDOFF.md) says where
the work stands, which pull requests are open and in what order to finish them.
Much of Phase 1 waits in draft pull requests: look there before starting an issue.

## Layout

```
app/            SvelteKit static app (Svelte 5, TypeScript, Vite)
  src/lib/runtime/   multi-store coordinator and worker hosts (Relate in WASM)
  src/lib/models/    climate models in workers (FaIR), module lookup, percentiles
  src/lib/session/   current scenario and run, registry of runs
  src/lib/lineage/   where a number comes from: recording runs, the panel
  src/lib/charts/    shared chart components
  src/lib/packs/     fetching pack files with checksums verified
  src/lib/live/      readers of live sources, which ask only when the visitor does
  src/lib/knowledge/ search and display of the knowledge graph
  src/lib/library/   a visitor's own imported entries, kept in this browser
  src/lib/experiments/  one directory per experiment, beside its shared parts
  src/lib/globe/     map layer and array-pack reader
  src/lib/<model or page>/  budget, coast, degree-days, energy-balance, gases, turnover ...
  src/routes/        one directory per page; Start is at /, the databases at /stores
  static/packs/      small data packs served with the app, each with a manifest
  static/bundles/    graph stores built ahead of time (.rl)
  e2e/               browser checks, one file per feature
  spikes/            browser harnesses that measure and assert
crates/         Rust models compiled to WebAssembly, one crate per family
packs/          model input packs with manifests
knowledge/      entries of the knowledge graph, their schema and the shared core
intake/         paper intake: modules that run in Node and in a browser
pipeline/       offline builders for packs and bundles, and the scripts workflows run
validation/     reference implementations, golden files and how to rebuild them
docs/           plan, research, spike write-ups
  images/       screenshots and diagrams of the README: see "Diagrams and screenshots"
  audits/       audit method, records and open items: docs/audits/README.md
  architecture/app-foundation.md   read before building a page or a model
  architecture/automation.md       read before adding a workflow
```

## Checks

Run what applies to the files you touched, and say which you ran.

```sh
cargo fmt --all -- --check
cargo clippy --locked --workspace --all-targets -- -D warnings
cargo test --locked --workspace
cargo build --locked --workspace --release --target wasm32-unknown-unknown

node validation/check.mjs     # every model's validation record, every pack's files

# knowledge/ (.venv: Python with the relate-db wheel, see knowledge/README.md)
node pipeline/knowledge/validate.mjs
node --test knowledge/test/*.test.mjs pipeline/knowledge/test/*.test.mjs
node pipeline/knowledge/build.mjs --check --python .venv/bin/python
node pipeline/knowledge/check-browser.mjs
node pipeline/knowledge/check-bundle.mjs     # after npm ci in app/

# docs/audits/
node docs/audits/check.mjs
node --test docs/audits/*.test.mjs

# .github/workflows/ and pipeline/github/
node --test pipeline/github/test/*.test.mjs

cd app
npm ci
npm run check
npm test
npm run build                 # builds the models too: needs the Rust WebAssembly target
npm run e2e                   # headless Chromium; `-- <name>` for one file
npm run spike:multi-store     # headless Chromium
npm run spike:globe-field
npm run spike:inundation      # time and memory, 16 million cells
```

## Rules

1. **Nothing is invented.** Every number shown to a user comes from a model
   run in the tab or from a pack with a manifest. A placeholder is labelled as
   one in the data, in the interface and in the docs.
2. **Every pack has a manifest**: source URL, version or DOI, licence,
   attribution and a SHA-256 per file. The app verifies checksums before use,
   through `app/src/lib/packs/verified.ts` and nowhere else.
   Only data whose licence allows redistribution is committed. Two kinds need a
   decision of the owner that names the source (docs/PLAN.md, section 11): data
   with no licence statement (so far some US Government series, inputs of the
   scenario pack, the CMIP7 marker emissions of #40 and the IBTrACS storm
   tracks of #105), and data that may be passed on only inside a larger product
   (so far HydroSHEDS inside the atlas, #106, on the conditions of its licence).
   Data whose licence forbids redistribution is never committed. No paid data.
   Non-commercial and share-alike data is allowed, and labelled as such in the
   manifest, in the interface wherever it is shown, and in the docs. Write the
   licence as an SPDX identifier, and a missing licence statement as what it
   is, never as an open licence:
   [docs/features/data-licences.md](docs/features/data-licences.md) has the
   markers and the list of what is in the repository. Small tables of numbers
   transcribed from an assessment report that has no open licence may be
   committed: the numbers only, each cited to its report and table, and marked
   in the manifest as cited numbers.
3. **Models are validated against a reference** before they are shown: golden
   files from the reference implementation, or published numbers, with the
   tolerance stated in the test. Never loosen a tolerance to make a test pass.
   Each model has a record of this that CI checks
   ([validation/README.md](validation/README.md)); the steps for a new one are in
   [docs/features/adding-a-model.md](docs/features/adding-a-model.md).
4. **The app loads everything from its own origin** at run time, except data
   sources listed as live-readable in [docs/spikes/05-live-data.md](docs/spikes/05-live-data.md),
   within each service's terms. For the owner's browser import decision
   ([PLAN §11](docs/PLAN.md#11-decisions), 2027-01-01), these include DOI
   lookup at Crossref, DataCite and OpenAlex on request, then OpenAI or
   Anthropic (both if chosen) after the user confirms the source.
   No analytics, no font or script CDNs.
5. **All Relate work runs in workers** through the runtime in
   `app/src/lib/runtime/`. Stores cooperate through shared keys and the
   coordinator's `transfer`, never through shared handles.
6. **Rust model crates have no runtime dependencies** unless a decision in the
   plan says otherwise, and expose a C ABI without wasm-bindgen, as
   `crates/wdm-fair` does.
7. **Explain the science where it is used.** Public Rust items carry the
   equation and its source. Pages say what a model leaves out.
8. **Licences.** Code is Apache-2.0. Data and text written for the project are
   CC BY 4.0. Third-party data keeps its own licence (rule 2).
9. **Browsers.** Chromium is the tested target for now.

## Diagrams and screenshots

The diagrams in `docs/images/*.nifdi.svg` are [nifdi](https://www.npmjs.com/package/@nifdi/mcp)
files: the SVG holds its own editable source. Edit them with the nifdi editor or its MCP
server (`npx -y @nifdi/mcp`), never by hand, and keep the `.nifdi.svg` ending. They state
counts and name stores, packs and tools, so a change to those changes the diagram.

Screenshots are taken from the published site or a production build, in Chromium at
1320 × 860 and twice the pixel density, and saved as WebP 1600 pixels wide. A crop
is fine. If the data shown has a restricted licence, say so beside the picture. Retake one when
its page changes visibly. Never edit what one shows.

## Changes

- One topic per branch and pull request. Keep a page's code in its own route
  directory and its own directory under `app/src/lib/`, so parallel work does
  not collide.
- The maintainer, which may be a coding agent, squash-merges its own pull
  request when all CI jobs are green, an independent review has nothing blocking
  left, and it has read the final diff. Pull requests on `intake/...` and
  `automation/...` branches are the owner's to review and merge.
- The review is two reviewers that did not write the change and get only the
  issue, the diff and this file: one tries to break it, one checks it against
  the criteria and the science. They may run on the author's model family; the
  pull request says which was used.
- A page is discovered from the `page.meta.ts` in its route directory; do not
  edit a shared list to add one.
- Tests come with the change: Rust tests for models, a browser check for
  pages that asserts numbers against the model or the pack.
- What a change leaves undone that nobody would find otherwise goes into the list
  of open items, with an issue or a reason:
  [docs/audits/README.md](docs/audits/README.md). What its reviews leave open
  that is a defect or a promise not kept goes into one follow-up issue instead,
  with a milestone. What would only be nicer is named in the pull request and
  dropped.
- Update the docs a change makes stale, including the README of the directory
  you touched.
- Write measured numbers with what they were measured on, and keep measured
  apart from quoted.
- An issue is the brief for its change. Write "Closes #N" only if every success
  criterion is met that does not need the owner. Put those that do into a
  follow-up issue labelled `owner-action`: the merge closes this one. If the
  result itself cannot exist without the owner's step, such as a pack that needs
  the owner's key, merge what can be built without "Closes" and leave the issue
  open, with a note of what the owner has to do.
- A question for the owner goes into the index, issue #164 (for the library,
  johnymontana/spatially-relate#343), with the assumption used until it is
  answered.
- Bring a pushed branch up to date by merging main, never by rebasing. Rebuild
  generated files with their builder; never merge them by hand.
