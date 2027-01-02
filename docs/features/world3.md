# World3 from a graph

World3 links population, capital, agriculture, non-renewable resources and
persistent pollution in a single global model. The service runs the 1974
version in *Dynamics of Growth in a Finite World*. Its [graph pack](../../app/static/packs/systems-world3/README.md)
contains the equations that run and the relationships a reader can query.
There is no World3 page yet.

## Reading a run

One feedback loop starts with industrial output per person. Higher output
can raise resource use per person. As the resource stock falls, extraction
can take a larger share of capital, leaving less for industrial production.
In the graph, follow `iopc` through `pcrum`, `nrur`, `nr`, `nrfr` and
the `fcaor` lookups to `io` and back to `iopc`. The stock `nr` carries
the effect of this step's use into the next step.

Compare the standard run with twice the starting resources. Both start
with `nrfr = 1` because each divides the remaining stock by its own initial
stock. Trace the effect on industrial output per person (`iopc`), food per
person (`fpc`), population (`pop`) and the pollution index (`ppolx`).
The index divides persistent pollution by a fixed 1970 reference value.
Pollution takes time to appear, so a change in generation can precede a
change in the index by several steps.

These illustrative scenarios show how feedback and delays interact under
the model's assumptions. A single global stock hides regional differences
in resource access. The pollution index combines several processes and
cannot give a CO₂ concentration or a temperature. Calibration targets are
unrecorded here. The [numerical checks](../../validation/world3/README.md)
test agreement with another implementation. They provide no observational
test or forecast uncertainty.

## Levers

The lab sets these inclusive bounds for experiments. They carry no
observational or probabilistic interpretation. `nri` applies at the start
of the run. For the five policy settings, `switch(before, after, year)`
uses the first value **through** the threshold year. With `pyear = 1975`,
the first row using the second value is 1975.5. The paired defaults agree,
so changing the policy year alone leaves the policy effects unchanged.

| Name | Default | Bounds | Effect |
| --- | ---: | ---: | --- |
| `nri` | 10¹² | 10¹²–2 × 10¹² | Initial non-renewable stock in resource units |
| `pyear` | 1975 | 1900–2100 | Last year under the original policy |
| `alic2` | 14 | 12–18 | Industrial capital lifetime in years. A longer life reduces depreciation |
| `fioac2` | 0.43 | 0.40–0.45 | Share of industrial output consumed, leaving less to reinvest as the share rises |
| `lyf2` | 1 | 1–1.25 | Multiplier on agricultural yield |
| `nruf2` | 1 | 0.5–1 | Multiplier on resource use |
| `ppgf2` | 1 | 0.5–1 | Multiplier on industrial and agricultural pollution generation |

Resource efficiency and pollution control are separate choices. Equation
139 uses resource use per person before the `nruf` multiplier. Changing
`nruf2` affects industrial pollution indirectly through the rest of the
model. Health services switch independently after `iphst = 1940`.

## Calling the service

```ts
import { world3Graph, sdService } from '$lib/models/sd'

const graph = await world3Graph()
const standard = await sdService().run(graph)
const doubled = await sdService().run(graph, { nri: 2e12 })
const populationIn2100 = doubled.values[400 * doubled.names.length + doubled.names.indexOf('pop')]
```

The [store reader](../../app/src/lib/models/sd/store.ts) opens the read-only
`systems-world3` store on demand. The [worker](../../app/src/lib/models/sd/worker.ts)
compiles the records in TypeScript and runs the verified [Rust module](../../crates/wdm-sd/README.md)
in WebAssembly. A newer request supersedes earlier ones, whose promises
reject with `AbortError`. The service keeps at most one run in progress
and the newest waiting request.

The [compiler](../../app/src/lib/models/sd/compiler.ts) checks lever bounds,
dependencies and flow signs, and names cycles that cannot be ordered.
It orders initial expressions separately from recurring ones. At each step
all stocks advance together by forward Euler. The result has 401 rows from
1900 through 2100 at half-year intervals. Row `i` starts at
`values[i * names.length]`. The 231 columns follow `names` in alphabetical
order. Lookup coordinates stay in the graph.

When recording a run, pass the verified module and pack identities, the
graph and the worker's result to [`describeWorld3Run`](../../app/src/lib/models/sd/describe.ts).
It takes all seven settings from the returned columns. A later change to
the controls cannot change those inputs. The summary reports the five
indicators in the last row with their graph units. The replay test uses
the stored settings to reproduce every byte of the result.

## Timing

On 2 January 2027 a standard run in Chromium 153.0.8010.12 took a median
5.15 ms over 30 runs after one warm-up. The range was 3.50 to 8.80 ms.
The Linux VM used a Xeon Platinum 8573C with five logical CPUs, a quota of
four and a one-minute load average of 1.12 at the start.

The [measurement](../../app/spikes/world3.mjs) times the WebAssembly call
including the copies of the compiled program and the 401 × 231 result.
It excludes reading the store, compiling the graph, instantiating the
module and checking the result. To repeat it with Chromium installed,
run these commands from `app/`.

```sh
npm run wasm
node --experimental-strip-types spikes/world3.mjs
```
