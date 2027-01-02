# World3 reference runs

[PyWorld3 1.1](https://pypi.org/project/pyworld3/1.1/) implements the World3
of *Dynamics of Growth in a Finite World* (1974). Its `World3` class
documentation says that the figures in the first printings of *The Limits
to Growth* (1972) used an older version with slightly different numerical
parameters and some missing dynamical phenomena. World3-03 is a later
revision. These runs are illustrative scenarios.

## Check the implementation

With the app dependencies and the Rust WebAssembly target installed, run
from the repository root. The tests read the committed files without Python.

```sh
cargo test --locked -p wdm-sd
cd app
npm test -- src/lib/models/sd
```

[world3.test.ts](../../app/src/lib/models/sd/world3.test.ts) compares
WebAssembly with PyWorld3 at every half-year point. Each run checks 29
stocks and 37 other series, or 26,466 values. Both implementations take
the same forward Euler steps, so the allowance for rounding is
`abs(result − reference) / abs(reference) ≤ 1e-10`. A zero reference
requires an exact zero. Non-finite values fail the test.

Measured with Node 22.24.0 on x86-64 Linux, both runs passed.

| Run | Largest relative error | Series | Year |
| --- | ---: | --- | ---: |
| Standard | 4.3226645706899827e-16 | Labour utilisation `luf` | 2054 |
| Double `nri` | 3.9857463507602754e-16 | Land development `ldr` | 2093 |

The native and WebAssembly standard runs agreed bit for bit across all
231 scalar series. The [store test](../../app/src/lib/models/sd/store.test.ts)
checks the same result from Relate and from the JSON Lines files. The
[worker test](../../app/src/lib/models/sd/service.test.ts) compares its
output with the JavaScript wrapper. The [interpreter test](../sd/README.md)
checks the order of convergence separately. The [validation record](validation.json)
lists the file hashes and tolerances.

## Rebuild the files

Run these commands from the repository root. PyWorld3 (CECILL-2.1) runs
offline after installation. The CSVs contain numerical outputs only.

```sh
python3.13 -m venv .venv-world3
.venv-world3/bin/python -m pip install -r validation/world3/requirements.txt
MPLBACKEND=Agg OPENBLAS_NUM_THREADS=1 .venv-world3/bin/python validation/world3/make_golden.py
```

Two invocations produced byte-identical files on x86-64 Linux with
glibc 2.41, Python 3.13.5 and the versions in `requirements.txt`.

## What the files contain

`standard.csv` uses the package defaults. `double-nri.csv` changes just
`nri`, the initial non-renewable resource stock, from 10¹² to 2 × 10¹²
resource units. Both use forward Euler. The `World3` class documentation
lists a one-year default step, but the constructor and the actual time
grid give **0.5 years**. Each file has 401 rows from 1900 through 2100
inclusive. The first column is `time` in years. The other 66 columns use
the reference units and retain enough digits to recover each binary64 value.

| Series | Columns |
| --- | --- |
| 12 physical stocks | `p1 p2 p3 p4 ic sc al pal uil lfert ppol nr` |
| 5 first-order smooths | `ehspc aiopc lufd ai pfr` |
| 4 three-stage delays | `ple1 ple2 ple`, `diopc1 diopc2 diopc`, `fcfpc1 fcfpc2 fcfpc`, `ppapr1 ppapr2 ppapr` |
| 5 plotted quantities | Resource fraction remaining `nrfr`, industrial output per person `iopc`, food per person `fpc`, population `pop` and persistent pollution index `ppolx` |
| 32 more flows and diagnostics | `FLOWS` and `DIAGNOSTICS` in [make_golden.py](make_golden.py) |

Suffixes `1` and `2` identify the first two delay stages. Stage three keeps
the public name.

## Reading the first row

The [WorldDynamics.jl initialisation table](https://github.com/worlddynamics/WorldDynamics.jl/blob/7315afe159dc23e2af5482c215669b2572545068/docs/src/world3.md#variable-initializations)
sets the pollution appearance rate `ppapr` to the generation rate `ppgr`.
Both PyWorld3 runs start all three stages at 1,567,875 pollution units per
year, or 3/20 of the initial `ppgr` of 10,452,500. The other three delays
start with all stages equal to their input.

The [pack's initial pass](../../app/static/packs/systems-world3/README.md#initial-conditions)
uses full capital utilisation for the first industrial and service outputs.
It uses the Julia starting values of 5 × 10⁹ for agricultural inputs and
1 for the perceived food ratio to compute inputs per hectare and the
maintenance share. As in PyWorld3, the recorded row already holds the
resulting `cuf`, `ai = cai` and `pfr = fr`. Recomputing the first outputs
from those recorded values would change the first step.

## Population diagnostics outside the comparison

The graph follows WorldDynamics.jl equations 17, 18 and 31. Total deaths
`d` sum the current four cohort death flows. The crude rates `cdr` and
`cbr` divide current deaths and births respectively by current population
and multiply by 1,000.

In both PyWorld3 runs `cbr` is NaN in 1900. From 1900.5 it uses the
preceding row's births and the current population. Likewise `d` uses
the preceding row's cohort deaths after 1900, and `cdr` uses that total
and current population. These three reporting series are outside the 66
compared. The tests check the actual birth flow `b` and each death flow
`d1` through `d4` at every step. Neither crude rate feeds a stock. Total
deaths could set births only after the population equilibrium switch
(`pet = 4000`), beyond both runs.
