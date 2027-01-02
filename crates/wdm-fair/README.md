# wdm-fair

A Rust port of the [FaIR](https://github.com/OMS-NetZero/FAIR) reduced-complexity
climate model, laid out for running a whole calibrated ensemble in a fraction
of a second, natively or in WebAssembly.

FaIR turns emissions of greenhouse gases and short-lived forcers into
concentrations, effective radiative forcing and global mean temperature. It is
the simple climate model behind much of the scenario assessment in the IPCC
Sixth Assessment Report. This crate implements the emissions-driven model with
annual steps:

* the four-box gas cycle with state-dependent lifetimes (Leach et al. 2021),
  and the methane lifetime of Thornhill et al. (2021);
* greenhouse gas forcing (Meinshausen et al. 2020), aerosol–radiation and
  aerosol–cloud interactions, ozone, stratospheric water vapour, land use,
  black carbon on snow, contrails, and prescribed solar and volcanic forcing;
* the layered stochastic energy balance model (Cummins et al. 2020), with
  ocean heat content, top-of-atmosphere imbalance, ECS and TCR.

It has no dependencies, uses `f64` throughout and is deterministic. The code
doubles as teaching material: the rustdoc of each step gives the equation it
implements and where it comes from (`cargo doc -p wdm-fair --open`, start at
the `model` module).

## Agreement with the Python package

Tested against Python `fair` 2.2.5 and 2.3.0 with the fair-calibrate v1.4.1
ensemble (841 members) and eight SSP scenarios, 1750–2300. On Linux with
glibc every deterministic output of every member, scenario and year is
identical to the reference to the last bit, for both versions; the tests
assert a relative error below 1e-10. `Reference::V2_3` is the default, because
FaIR 2.2's gas cycle amplifies last-bit differences in `exp` (see
`validation/fair/README.md`, which also has the WebAssembly numbers and
explains how to regenerate the reference).

The same holds for the published emissions of five experiments of the RCMIP
protocol v5.1.0. Three idealised runs use only the emission rows. All five
fall outside the calibration and test the port only. The validation README
explains the difference and lists the experiments this crate cannot run.

Random numbers for internal variability come from a seeded counter-based
generator in this crate. They are reproducible everywhere but are not NumPy's
draws; a stochastic run matches Python only when given the same noise
(`Noise::Provided`), which the tests do.

## Use

```rust
use wdm_fair::{Ensemble, OutputSpec, RunOptions, Scenario, SpeciesTable};

let read = |name: &str| std::fs::read_to_string(format!("packs/scenarios/{name}")).unwrap();
let species = SpeciesTable::from_csv(&read("species_configs_properties.csv"))?;
let ensemble = Ensemble::from_fair_calibrate_csv(species, &read("calibrated_constrained_parameters.csv"))?;
let scenario = Scenario::from_csv(
    ensemble.species(),
    &[&read("emissions_historical.csv"), &read("emissions_ssp245.csv")],
    &read("forcing_solar_volcanic.csv"),
)?;
let options = RunOptions { outputs: OutputSpec::climate(), ..RunOptions::default() };
let out = ensemble.run(&scenario, &options)?;   // flat arrays, member by member
```

Emissions can be edited in place (`Scenario::emissions_mut`, then `refresh`)
to explore other pathways.

The loader above checks properties for the default methane lifetime
method, Thornhill2021, also used by the C and JavaScript interfaces.
For Leach2021, use
`Ensemble::from_fair_calibrate_csv_with_ch4_method(species, calibration, options.ch4_method)`.
Each run checks the properties for its selected method again, so a caller
switching methods cannot run with missing inputs.

## Input it refuses, and runs that leave the model's domain

These are errors that name what is wrong. The right-hand column is what Python
FaIR 2.3.0 does with the same files, set up as in
`validation/fair/make_golden.py`:

| Input | Python FaIR |
| --- | --- |
| a missing calibration column (unless the species table lacks the species it is for) | stops |
| a repeated emissions column | stops |
| a repeated or unknown calibration column | ignores it |
| an empty calibration cell | stops for 11 of the 46 columns (`clim_c`, `clim_kappa`, `clim_epsilon`, `clim_gamma`, solar and volcanic); runs the others, mostly with a term dropped |
| a species without a value for a property the model reads | runs most, with a term dropped |
| a seed that is not a whole number from 0 to 2^53 | runs |
| a NaN in a forcing series | stops |
| forcing years out of order | runs: it takes them by position |

Where the two differ this crate is deliberately stricter: an empty
`fscale_CO2` cell, or no `forcing_efficacy` for CO2 in the species table,
silently removes the forcing of CO2 and gives 0.76 K instead of 3.10 K in
2100 (ssp245, member 420). Running a scenario with an ensemble whose species
are in another order is an error too.

In the species table, `nan` or an empty cell marks a property that does not
apply to a species. It is refused only where the model reads the property and
the calibration does not supply it.

Emissions edited far below zero are different. Python FaIR runs them: when
CO2, CH4 or N2O has fallen below zero its forcing is undefined, is counted as
zero, and the temperatures that follow look plausible. This crate returns the
same numbers and reports, for each member, the year from which they mean
nothing: `Outputs::nonphysical_from`, or `nonphysicalFrom` in JavaScript
(infinity for a run that stays within the domain). Check it after editing
emissions. For scale: with fossil CO2 at −30 Gt/yr from 2030 in ssp245, 10 of
the 841 members get there by 2300; at −40 Gt/yr, 175 do. The
forcing of a halogenated gas is linear and stays defined, so the year its
concentration falls below −0.001 ppt is reported instead. Traces closer to zero
than that are left alone: they occur in the published scenarios (CH2Cl2 reaches
−1.6e-5 ppt).

## In the browser

The `cdylib` build exports a plain C interface (`src/ffi.rs`): opaque
pointers, pointer-and-length arrays, explicit `alloc`/`free`. There is no
binding generator and the module has no imports.

```sh
cargo build -p wdm-fair --release --target wasm32-unknown-unknown
# target/wasm32-unknown-unknown/release/wdm_fair.wasm, about 260 kB
```

`js/wdm-fair.mjs` is a small ES module around it, with types in
`js/wdm-fair.d.mts`:

```js
import { instantiate } from "./wdm-fair.mjs";

const fair = await instantiate(fetch("wdm_fair.wasm"));
const ensemble = fair.createEnsemble(speciesCsv, calibrationCsv);
const scenario = ensemble.createScenario({ emissions: [historyCsv, ssp245Csv], forcing: forcingCsv });
const out = ensemble.run(scenario, { concentration: true, species: ["CO2"] });
out.temperature; // Float64Array [member][timebound][layer]
```

`free()` may be called more than once, and anything else on a freed object
throws. With `copy: false` the arrays of a result are views into the module's
memory: read them from the result (`out.temperature`) each time rather than
keeping one in a variable, because any call that grows the memory empties the
views made before it.

To change emissions, use `scenario.editEmissions((table) => { ... })`. A view
kept from `scenario.emissions()` is emptied in the same way, and JavaScript
ignores writes to it without an error.

```sh
node --test crates/wdm-fair/js/wdm-fair.test.mjs     # tests of the wrapper
```

## Speed

One scenario, 841 members × 550 years, one thread:

```sh
cargo run -p wdm-fair --release --example bench      # native
node crates/wdm-fair/js/bench.mjs                    # WebAssembly under Node 22+
```

`bench.mjs` also checks the WebAssembly build against the golden files (FaIR
2.3 to 1e-10, FaIR 2.2 to the 5e-5 explained in `validation/fair/README.md`)
and fails if the full ensemble with per-species outputs takes 0.5 s or
longer at the median. CI uses `bench.mjs --check` for reference checks only.
For a timed run redirect stdout to a JSON file. Reference diagnostics go
to stderr. A missed budget still writes the report and exits with status 1.
`--limit-ms 1` exercises the failure path. The [performance table](../../docs/performance.md)
awaits a laptop run. Test the reporting code with `node --test crates/wdm-fair/js/bench.test.mjs`.

## Not implemented

Concentration-driven and forcing-driven greenhouse gases, timesteps other
than one year, the Etminan (2016), Myhre (1998) and Leach (2021) forcing
formulas, and the Stevens (2015) and Leach (2021) aerosol–cloud forms. The
calibration shipped in `packs/scenarios` uses none of them.

## Credits and licence

Apache-2.0. The model is the work of the FaIR developers (Leach et al. 2021,
<https://doi.org/10.5194/gmd-14-3007-2021>; Smith et al. 2024,
<https://doi.org/10.5194/gmd-17-8569-2024>); the Python package is
Apache-2.0. [RSCM](https://github.com/lewisjared/rscm), which includes an
earlier Rust port of FaIR, was consulted during design. See `NOTICE`.
