# wdm-ebm

Two energy balance climate models without dependencies, natively or in
WebAssembly.

* **Latitude model** (`latitude`): annual mean surface temperature from pole to
  pole. Sunlight from the orbit, emission `A + B T` lowered by
  `5.35 ln(CO₂/CO₂ᵣ)`, an albedo that jumps where it is cold enough for ice,
  and diffusive heat transport. Finds equilibria, runs through time, and sweeps
  the solar constant or CO₂ up and down to trace the hysteresis loop between an
  ice-free climate, ice caps and a snowball, with its tipping points.
* **Two-layer model** (`two_layer`): global mean temperature of the surface and
  the deep ocean under any forcing series, solved exactly, split into its fast
  and slow parts, with ECS and TCR. The default parameters are the CMIP5 mean;
  its own forcing for a doubling of CO₂ is 3.45 W m⁻² (ECS 3.05 K, TCR 1.88 K),
  where AR6 has 3.93 (3.48 and 2.14 K).

Each item's rustdoc gives the equation and its source: `cargo doc -p wdm-ebm --open`.

## Validation

`cargo test -p wdm-ebm`. Details, tolerances and how to rebuild the reference
are in [`validation/ebm/README.md`](../../validation/ebm/README.md).

| Compared with | Result |
| --- | --- |
| climlab 0.9.2, 11 equilibria on the same grid | at most 3e-11 K apart (test: 1e-8) |
| North's exact solution, four tipping points, 1° bands | at most 0.04 W m⁻² apart (test: 0.05) |
| climlab's published snowball example | melts between 1830 and 1845 W m⁻², to 58.17 °C; here at 1840.1, to 58.18 °C at 1845 |
| SciPy's DOP853, six two-layer runs | at most 4e-14 K apart (test: 1e-10) |
| FaIR 2.3 under the same forcing, nothing fitted | 5% cooler to 14% warmer (test: 20%) |

## Use

```rust
use wdm_ebm::{LatitudeModel, Params, Start, SweepVariable, TwoLayer};

let model = LatitudeModel::new(Params { co2: 560.0, ..Params::default() }, 180)?;
let climate = model.equilibrium(Start::Today)?;
let sweep = model.sweep(SweepVariable::SolarConstant, 1900.0, 1100.0, 81, Start::Hot)?;
let run = TwoLayer::default().run(&[3.93; 200], 1.0)?;
```

In the browser, `js/wdm-ebm.mjs` wraps the C interface of `src/ffi.rs`, with
types in `js/wdm-ebm.d.mts`. The module is about 105 kB and has no imports.

Under Node 22 on a shared 2.1 GHz Xeon core, one call each: an equilibrium on
180 bands takes 0.5 to 12 ms, a sweep of 81 values there and back 0.37 s.

## Left out

No clouds, seasons, ocean currents, land and sea, or regions; see
[`docs/features/energy-balance.md`](../../docs/features/energy-balance.md).

## Licence

Apache-2.0. The equations are from the papers cited in the code. climlab (MIT)
is used to make the reference files; none of its code is here.
