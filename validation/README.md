# Validation

Every model the app shows is compared with a reference, and every comparison is
written down as data. One command checks that the records and the data packs are true:

```sh
node validation/check.mjs            # needs Node, git and cargo; under a second
node --test validation/check.test.mjs
```

CI runs both on every pull request, in the `Rust models` job. The command prints each
problem with the model and the field, lists the comparisons that are still missing,
and exits 1 if there is a problem. It does not run a model: the tests that the records
name do that, in the other steps of CI.

| Directory | Models | Reference |
| --- | --- | --- |
| [`fair/`](fair/README.md) | FaIR | Python FaIR 2.3.0 and 2.2.5, AR6's assessed warming |
| [`ebm/`](ebm/README.md) | the latitude and the two-layer energy balance model | climlab, SciPy, closed-form solutions, FaIR |
| `budget/` | carbon budget and Kaya calculators ([feature page](../docs/features/carbon-budget.md)) | AR6 and the Global Carbon Budget, cases worked by hand |
| [`turnover/`](turnover/README.md) | the stock-turnover calculator | SciPy, two closed-form solutions |
| `pattern-scaling/` | the warming map ([feature page](../docs/features/warming-map.md)) | none yet: the gap is marked |

How a new model gets in, step by step: [Adding a model](../docs/features/adding-a-model.md).

## What a model must bring

1. A **reference**: software that can be run, published numbers, or a solution in
   closed form. Its licence must allow the use.
2. **Golden files** made by the reference, with the script and the exact package
   versions that made them, or the published numbers written in the test.
3. **Tests** that compare the two, with a tolerance and the reason for it. Never
   loosen one to make a test pass.
4. For a crate, a check of the **WebAssembly module** as well as the native build.
5. A **record** of all this, `validation/<family>/validation.json`.

A model is a crate that builds a `cdylib`, a directory under `app/src/lib/models/`, or
a calculator elsewhere in the app. The first two are found by the check. **Calculators
elsewhere are listed by hand**: add yours to `CALCULATORS` in `check.mjs`. A crate
`crates/wdm-<family>` needs `validation/<family>/` with a `README.md` and a record.
Every other directory here needs a record too.

## The record

Paths start at the root of the repository. Unknown fields are refused. `fair/` and
`ebm/` are examples with golden files, `budget/` of published numbers, and
`pattern-scaling/` of a gap.

| Field | Holds |
| --- | --- |
| `format`, `family` | `1`, and the name of the directory |
| `golden` | Each golden file with its SHA-256. Every file in the directory counts as one, except `README.md`, `validation.json`, `.gitignore`, `requirements*.txt` and scripts (`.py`, `.mjs`) |
| `rebuild` | `commands` that make the golden files, and the `script` they run. Needed if there are any |
| `wasm_check` | `commands` that check the WebAssembly module, and the `script`. Needed for a crate |
| `runtime_dependencies` | Only if a decision allows one: `{ name, decision }`, where `decision` is the first column of its row in [PLAN.md](../docs/PLAN.md#11-decisions) section 11 |
| `models` | One or more, as below |

A model:

| Field | Holds |
| --- | --- |
| `id`, `name` | |
| `code` | Its files and directories |
| `knowledge` | `model`, the id of its entry in `knowledge/entries/models/`, or `none`, the reason why it has none. `note` says where entry and code differ |
| `outputs` | A list of `{ what, kind }`, where `kind` is one of the words of PLAN.md section 9: `observed`, `assessed`, `emulated`, `illustrative` |
| `comparisons` | As below |
| `gaps` | Comparisons that are missing: `{ missing, issue }` with the number of the issue. Do not hide one; the output lists them |

A comparison:

| Field | Holds |
| --- | --- |
| `id` | Used in the markers below |
| `compares` | What is compared, in words |
| `reference` | `kind` is `software` (`name`, `version`, `url`, `licence`), `publication` (`title`, `doi`, `table`; without a DOI, `url` and the day it was `accessed`) or `solution` for a closed form or a case worked by hand (`title`, `doi` if there is one) |
| `tolerances` | A list of `{ value, measure, why }`: the number, what it limits with its unit, and the reason. `0` means equality |
| `golden` | The golden files used. A file of another family may be used |
| `values` | The published numbers. Each must be in a file of the tests, or in `values_from`, the pack file the test reads them from |
| `tests` | A list of `{ file, name }`, or `{ file, command }` for a script that exits non-zero. A test that is skipped in an ordinary run does not count |
| `by_hand` | Why an ordinary run leaves the comparison out |

## How a tolerance is tied to its test

The record and the test must hold the same numbers. Either the test uses a constant,

```rust
const TOLERANCE: f64 = 1e-10;
```

named in the record as `"constants": ["TOLERANCE"]`, or a comment stands above the
statement with the number:

```rust
// tolerance ebm/insolation: 1e-6, 2e-5
for (case, tolerance) in [("present", 1e-6), ("tilted", 2e-5)] {
```

The check reads the number in the statement too, so changing it in the code alone
fails. For `toBeCloseTo(x, 10)` the tolerance is the 5e-11 it allows. Put a
marker above every assertion that holds a tolerance of the comparison: an assertion
without one is not seen.

## Packs and bundles

The same command looks at every `manifest.json` under `packs/` and `app/static/`: each
listed file is there with its size and SHA-256, no path leaves the pack's directory,
and no file is unlisted except `README.md`. Each report `app/static/bundles/<name>.json`
must match `<name>.rl`. Files that git ignores are not looked at.

Licences are tested by `npm test` in `app/`
([data licences](../docs/features/data-licences.md)). `fair/verify_checksums.py` also
checks that the FaIR golden files were made from the scenario pack that is here.
