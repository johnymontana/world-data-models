# Validation

Each model has a record of its reference comparisons and any gaps. The first
command checks the records and the data packs. The second tests the checker.

```sh
node validation/check.mjs            # needs Node, git and cargo
node --test validation/check.test.mjs
```

A review reported in #194 timed the first command at 0.39 s on a shared
four-core Linux machine.

CI runs both on every pull request, in the `Rust models` job. The command prints each
problem with the model and the field, lists the comparisons that are still missing,
and exits 1 if there is a problem. It does not run a model: the tests that the records
name do that, in the other steps of CI.

| Directory | Models | Reference |
| --- | --- | --- |
| [`fair/`](fair/README.md) | FaIR | Python FaIR 2.3.0 and 2.2.5, AR6's assessed warming |
| [`ebm/`](ebm/README.md) | the latitude and the two-layer energy balance model | climlab, SciPy, closed-form solutions, FaIR |
| `budget/` | carbon budget and Kaya calculators ([feature page](../docs/features/carbon-budget.md)) | AR6 and the Global Carbon Budget, cases worked by hand |
| [`inundation/`](inundation/README.md) | connected inundation by a still sea | scikit-image, SciPy, PROJ, GeographicLib, cases worked by hand |
| [`sd/`](sd/README.md) | system dynamics interpreter | two stocks with an exact solution, native and WebAssembly parity |
| [`world3/`](world3/README.md) | World3 (1974) | PyWorld3 1.1, standard and doubled initial resources |
| [`turnover/`](turnover/README.md) | the stock-turnover calculator | SciPy, two closed-form solutions |
| [`degree-days/`](degree-days/README.md) | the degree-days calculator, and its reader of live temperatures | xclim 1.0.2, cases worked by hand, recorded answers of the service |
| `pattern-scaling/` | the warming map ([feature page](../docs/features/warming-map.md)) | the ten CMIP6 models at 2 °C of warming, the IPCC Atlas table of warming levels |
| [`trends/`](trends/README.md) | annual warming trends | statsmodels 0.14.6 with lag-one Newey–West errors and an exact line |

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
`ebm/` are examples with golden files, and `budget/` of published numbers.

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
| `tests` | A list of `{ file, name }`, or `{ file, command }` for a script that exits non-zero. `through`, `tolerances` and `counts` are explained below. A test that is skipped in an ordinary run, by itself or with its `describe`, does not count |
| `by_hand` | Why an ordinary run leaves the comparison out |

## How a tolerance is tied to its test

The record and the test must hold the same numbers. A comment stands above each
statement that has one:

```rust
// tolerance ebm/insolation: 1e-6, 2e-5
for (case, tolerance) in [("present", 1e-6), ("tilted", 2e-5)] {
```

The check reads the numbers in the statement too, so changing one in the code alone
fails. They may be written out or be a constant in capitals that the file declares
once, such as `const TOLERANCE: f64 = 1e-10;`. `1e-10 x4` says that the statement has
the number four times. For `toBeCloseTo(x, 10)` the tolerance is the 5e-11 it allows.

A marker counts for the test it stands in. If the limits are in a function or a
constant outside the test, put the marker there and name it in the record as
`"through": ["energy_balance"]`. The test must use that name. Markers for several
comparisons may stand one above the other.

A test holds every tolerance of its comparison, unless the record lists the ones it
holds as `"tolerances": [5e-5]`. Each tolerance needs a test that holds it.

By default each tolerance occurs once per test. For repeated limits, give the
test a `counts` list with one positive integer per tolerance, in the order of the
test's `tolerances` or, if omitted, the comparison's. For example, the equilibrium
test in `ebm/` uses `"counts": [3, 1, 1, 2]` because it marks three limits of
1e-8, one of 1e-7, one of 1e-9 and two of 1e-12. Count the limits in the source
once, regardless of loop iterations. A marker with `x4` contributes four.

Each `0` marks one equality assertion. Use `assert_eq!`, `assert.equal`, `toBe`
or `toEqual`. A Boolean result such as `.toBe(true)` needs an explicit equality
in the statement, as in `expect(values.every(x => x === 0)).toBe(true)`.

Put a marker above every assertion that holds a tolerance of the comparison. The check
reads text and does not run or understand the code, so it has limits:

- It reports an unmarked limit only if it is written as a recorded number after `<`, or
  in `toBeLessThan` or `toBeCloseTo`. Any other unmarked assertion is not seen.
- It sees the number in the marked statement, not what the code does with it. A limit
  that is multiplied, or handed on in a variable and replaced later, is not noticed,
  nor is an assertion that no longer compares the right things.
- A test that skips itself while it runs looks like one that runs.

Reviewers look for these.

## Packs and bundles

The same command looks at every `manifest.json` under `packs/` and `app/static/`: each
listed file is there with its size and SHA-256, no path leaves the pack's directory,
and no file is unlisted except `README.md`. Each report `app/static/bundles/<name>.json`
must match `<name>.rl`. Files that git ignores are not looked at.

Licences are tested by `npm test` in `app/`
([data licences](../docs/features/data-licences.md)). `fair/verify_checksums.py` also
checks that the FaIR golden files were made from the scenario pack that is here.
