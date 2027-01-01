# Knowledge

The source of the app's `knowledge` store: claims and where they come from,
concepts, variables, models, scenarios, datasets and open questions. Plain
text, one entry per file, so that two pull requests that add different papers
never touch the same file.

```
entries/<type>/<id>.json   one entry per file
retired/<id>.json          ids that were removed and must never be used again
schema/entry.schema.json   the shape of every type, as JSON Schema (generated)
core/                      shared modules: rules, labels, pack, impact, local library
test/                      unit tests; cases.mjs has a failing example per rule
```

The commands are in `../pipeline/knowledge/`. What the entries cover, how their
numbers were checked and what is missing is in
[../docs/features/knowledge-content.md](../docs/features/knowledge-content.md).

## Add a source and a claim by hand

1. **Is it already there?**

   ```sh
   node pipeline/knowledge/query.mjs doi 10.5194/gmd-14-3007-2021
   ```

2. **Write the source**, `knowledge/entries/sources/<id>.json`. The id is lower
   case words and digits joined by hyphens, and the file has the same name.

   ```json
   {
     "format": 1,
     "type": "Source",
     "id": "boardman-2026-emergent-constraints",
     "kind": "journal-article",
     "title": "Emergent constraints on climate sensitivity and recent record-breaking warm years",
     "authors": ["Patric J. L. Boardman", "Joseph Clarke"],
     "year": 2026,
     "container": "Earth System Dynamics",
     "doi": "10.5194/esd-17-829-2026",
     "peer_reviewed": "yes",
     "peer_review_basis": "The journal describes peer review of every paper on its review process page.",
     "licence": "CC-BY-4.0",
     "open_access": "open",
     "as_of": "2027-01-01"
   }
   ```

   (Two of the six authors are shown here; the file lists all of them.)

3. **Write the claim**, `knowledge/entries/claims/<id>.json`, in your own words,
   with the place in the source where a reader finds it:

   ```json
   {
     "format": 1,
     "type": "Claim",
     "id": "boardman-2026-tcr",
     "statement": "An emergent constraint that uses observed warming through 2024 gives a transient climate response of 1.81 K.",
     "basis": "single-study",
     "quantity": {
       "value": 1.81,
       "ranges": [
         { "low": 1.49, "high": 2.12, "meaning": "likely range" },
         { "low": 1.28, "high": 2.33, "meaning": "very likely range" }
       ],
       "unit": "K",
       "conditions": "at the time CO2 doubles, rising 1% a year"
     },
     "status": "current",
     "as_of": "2026-06",
     "verification": "checked",
     "supported_by": [
       {
         "source": "boardman-2026-emergent-constraints",
         "locator": { "section": "Results", "table": "Table 2", "page": "834" },
         "evidence_basis": "full-text"
       }
     ],
     "about": ["transient-climate-response"],
     "supports": ["ar6-tcr"]
   }
   ```

4. **Check, build, and see what it changes.**

   ```sh
   node pipeline/knowledge/validate.mjs --fix       # canonical layout, then every rule
   node pipeline/knowledge/build.mjs --python .venv/bin/python
   node pipeline/knowledge/impact.mjs --from origin/main
   ```

   The bundle needs Python with the `relate-db` wheel at the engine's version:
   `uv venv .venv && uv pip install --python .venv/bin/python relate-db==1.7.0`.
   Commit the entries together with the rebuilt pack and bundle.

### If the pack conflicts with main

In GitHub Actions choose **Rebuild knowledge**, then **Run workflow** on
`main`. Give the number of the open pull request. It must be a branch of
this repository targeting main. Use the same button after editing an entry
in GitHub, for example to mark a claim as checked.

The workflow merges main and regenerates the pack, bundle and entry schema.
It stops on any other conflict or a validation error. It comments on the
pull request and starts checks on a pushed commit. If the branch and
generated files are current, nothing is pushed. Review the changes and
check that the runs cover the current head.

For a local rebuild, start with a clean checkout of the pull request branch.
This also works if GitHub refuses the workflow's push because the merge
updates workflow files.

```sh
git fetch origin main
git merge --no-commit --no-ff origin/main
git status
```

Resolve any conflicts in the entries, code or documentation first and stage
each resolution. If you cannot resolve them, stop. The following commands
replace the generated files, including conflicted ones. Use the wheel from
step 4 above. Inspect the staged changes before committing, and skip the
commit and push if there is no merge or change to make.

```sh
node pipeline/knowledge/validate.mjs &&
node pipeline/knowledge/build.mjs --python .venv/bin/python &&
git add -A -- app/static/packs/knowledge app/static/bundles/knowledge.rl app/static/bundles/knowledge.json knowledge/schema/entry.schema.json &&
git diff --cached --stat
```

Only after all these commands succeed and you have reviewed the changes,
commit and push on the pull request branch.

```sh
git commit -m "Rebuild the knowledge pack and bundle" &&
git push origin HEAD
```

## Types

| Type | Says | Links to |
| --- | --- | --- |
| `Source` | A publication, dataset or piece of software | `is_version_of`, `is_preprint_of`, `supersedes` another source |
| `Claim` | One statement, in the project's own words, with an optional quantity | `supported_by` sources; `about` a concept, variable, scenario, scenario set or model; `updates`, `contrasts_with`, `supports` another claim |
| `Concept`, `Variable` | A term, or a quantity models read and write, with other names for search | `described_in` a source |
| `ModelFamily`, `Model` | What a model is, takes and computes | `family`, `takes`, `computes`, `described_in` |
| `ScenarioSet`, `Scenario` | A family of scenarios and its members | `in_set`, `succeeds`, `described_in` |
| `Dataset` | A pack in this repository, by the path of its manifest | `provides` variables and scenarios, `described_in` a source |
| `OpenQuestion` | Something the field has not settled | `about` |
| `Experiment` | A page of the app where a visitor tries an open question | `addresses` a question; `uses_models`, `uses_scenarios`, `uses_datasets`; `shows` claims |

`TippingElement` is reserved for later work and refused today.

An experiment's id is `experiment-` and the name of its directory in
`app/src/lib/experiments/`, because an id names one entry of any type and its
question already has the plain one. Its `summary` and `leaves_out` describe the
page. A statement about the climate belongs in a claim that the experiment
`shows`. See [docs/features/experiments.md](../docs/features/experiments.md).
[`schema/entry.schema.json`](schema/entry.schema.json) lists every field.

Fields that need a word:

- **`basis`** of a claim: `assessed` (an assessment report's own judgement),
  `single-study`, `synthesis` (a review that combines lines of evidence),
  `observation`, `model-result` or `definition`.
- **`quantity.ranges[].meaning`** says what the range is, in the source's terms:
  "likely range", "5-95% range", "spread of the models". The first range is the
  one shown first.
- **`confidence`** holds the calibrated terms of the source, and only if the
  source uses them. The schema accepts the IPCC's terms and no others.
- **`verification`**: `checked` means the statement and its numbers were compared
  with the source document itself. Anything taken from notes, this project's
  research documents included, is `to-verify`.
- **`evidence_basis`**: whether the `full-text` or only the `abstract` was read.
- **`quote`**: the short passage a reviewer can search for. It stays in the
  file and is not shipped with the app.
- **`supports` and `contrasts_with`** exclude each other, and neither says which
  of two results is right. If the source itself says that it agrees or disagrees
  with the other result, follow the source. Otherwise compare, and only when
  both claims estimate the same quantity under the same conditions:
  - `supports`: the best value lies inside the other claim's first range. If it
    gives only a range, that whole range does.
  - `contrasts_with`: the best value lies outside the other claim's first range.
    If it gives only a range, the two ranges do not overlap.
  - Anything else, or a different quantity: no link. Being `about` the same
    concept already connects the two. The sensitivity of the models that fit an
    observation best, for example, is not an estimate of the climate's.
- **`peer_review_basis`**: how it is known that a source was or was not peer
  reviewed. If you have not checked, write `"peer_reviewed": "unknown"`.
- **`placeholder: true`** marks an entry with descriptive text that still has no
  source. The pack's manifest lists them.

## Rules

`node pipeline/knowledge/validate.mjs` checks them and names the rule it
reports. `core/validate.mjs` has the full list. The ones to know:

- **Nothing without a source.** Every claim names at least one source and the
  section, table, figure or page. Descriptive text names a source or is marked
  as a placeholder.
- **Assessed values are protected.** Only claims from sources of kind
  `assessment-report` are `assessed`, and only such a claim may update,
  supersede or contest one. The same holds for every other claim that rests on
  assessment reports alone, whatever its `basis`: a report's observed warming is
  not replaced by a preprint either. Everything else is recorded beside it, with
  `supports` or `contrasts_with`, where those apply.
- **Adding is enough.** A claim that another one `updates` is shown as
  superseded from then on. Its own file need not change.
- **DOIs** are required for literature and written in lower case without an
  address. A dataset or software without one needs `url` and `version`.
- **Say what a reader would miss.** `test/content.test.mjs` asks this of every
  entry: a scenario says what it is for (`framing`), and "CO2 emissions" where it
  means emissions; a model's `summary` says what it is calibrated to and what it
  was checked against, or that this is not recorded; a confidence term in a quoted
  passage is in the claim too.
- **Ids are for ever.** Removing an entry needs a file in `retired/`:
  `{ "id": "…", "retired": "2027-01-01", "reason": "…" }`, optionally with
  `replaced_by`.
- **Nothing is dated ahead.** No `as_of` or retirement date lies after today
  (one day is allowed, for time zones), and no publication year after the next
  one. The newest `as_of` of a source becomes the pack's `built` date.
- **Plain text only**: no markup, links, line breaks or invisible characters,
  and a length limit.
- **A dataset agrees with its manifest.** One of its sources is a source the
  manifest names, by DOI or address; `version` is the version the manifest gives
  for it (or the manifest's own, if it has one); `licences` are those of the
  pack's own files. Licences and versions of what a source was made from in turn
  are provenance and do not count. When a pack's file licences change, the entry
  changes with them.

With `--against <git revision>` the validator also says what kind of change a
branch makes, by exit code: 0 additive (only new entries, and the pack and
bundle built from them), 10 existing entries or any other file changed, 11
protected claims or their sources touched or added, 1 not valid, 2 called
wrongly. A new claim that is `assessed`, a new claim that rests on assessment
reports alone and a new assessment report all give 11, because only a person can
say that the report really states it. What 0 does and does not promise is in
[the format's description](../docs/features/knowledge-format.md#for-the-importers).

## Labels

Labels are computed from the fields. An entry cannot supply its own.

| Kind | Label |
| --- | --- |
| journal article | "Peer-reviewed article", "Journal article, not peer reviewed" or "Journal article, peer review unknown" |
| preprint | "Preprint, not peer reviewed" |
| assessment report | "Assessment report" |
| report, working paper, technical note, book, other | the kind, then "peer reviewed", "not peer reviewed" or "peer review unknown" |
| dataset, software | "Dataset", "Software" |

What a user imports in their own browser is labelled "Imported by you, not
reviewed by the project", followed by the label of its kind.

## Where code goes

- **`knowledge/core/`**: everything that both Node and a browser need. Plain ES
  modules that import only each other and use only what both hosts have
  (`URL`, `TextEncoder`, `crypto.subtle`, `fetch`). No `node:` imports; a test
  enforces this. Import from `core/index.mjs`, which has types beside it.
- **`pipeline/knowledge/`**: Node entry points. They read files, run git and
  print; the decisions are made in the core.

New code that both hosts share, such as the paper intake, follows the same
split: a directory of shared modules, and thin entry points under `pipeline/`.

## Checks

```sh
node --test knowledge/test/*.test.mjs pipeline/knowledge/test/*.test.mjs
node pipeline/knowledge/build.mjs --check --python .venv/bin/python
node pipeline/knowledge/check-browser.mjs        # the core in headless Chromium
(cd app && npm ci) && node pipeline/knowledge/check-bundle.mjs
```

`.github/workflows/knowledge.yml` runs all of them.
The branch tests build real bundles in temporary repositories. Install
the wheel from step 4 in `.venv`, or set `RELATE_PYTHON` to that Python.

## Licence

The entries are CC BY 4.0, as all text and data written for the project. They
state facts from their sources in the project's own words; `licence` in a
source entry is the licence of that source, not of the entry.

The passages in `quote` are not covered by CC BY 4.0. They remain the property
of their owners, the IPCC among them, whose reports are not under an open
licence. They are kept short (at most 400 characters, which the validator
enforces), attributed through the source and locator beside them, there only so
that a reviewer can find the passage, and not shipped with the app.
