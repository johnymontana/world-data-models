# World3 (1974) graph pack

The equations and tables come from
[WorldDynamics.jl 1.0.0](https://github.com/worlddynamics/WorldDynamics.jl/tree/7315afe159dc23e2af5482c215669b2572545068),
whose `docs/src/world3.md` identifies the model in *Dynamics of Growth in
a Finite World* (1974). Keep the MIT notice in [manifest.json](manifest.json)
with the data. The [builder](../../../../pipeline/world3/README.md) explains
the transcription and the counts.

The `World3` class documentation in [PyWorld3 1.1](https://pypi.org/project/pyworld3/1.1/)
says the figures in the first printings of *The Limits to Growth* (1972)
used an earlier version with slightly different numerical parameters and
some missing dynamical phenomena. World3-03 came later. PyWorld3 (CECILL-2.1)
supplied the [offline reference runs](../../../../validation/world3/README.md).
The pack contains none of its code or table file.

## Reading the graph

One `SystemModel` holds the time grid and method. Its key `world3` also
identifies the model in the separate knowledge store. The 277
`SystemVariable` nodes have keys of the form `world3/<name>`. Each carries
its sector, unit and a `locator` in the pinned Julia source. A table has
paired `x` and `y` lists. Its unit applies to `y`, and its description
identifies the input. Lookups interpolate linearly and hold the nearest
endpoint outside the range.

| Relationship | Count | Meaning |
| --- | ---: | --- |
| `PART_OF` | 277 | Variable to model |
| `INFLUENCES` | 445 | Input to the variable that uses it in `initial`, `equation` or both |
| `FILLS` | 27 | Flow added to a stock |
| `DRAINS` | 15 | Flow subtracted from a stock |

Each flow into or out of a stock also has an `INFLUENCES` edge. A signed
rate such as `ai_change` can be negative even though its term is added.
The [seven levers](../../../../docs/features/world3.md#levers) are the
constants with `lever` set to true and inclusive `min` and `max` bounds.

## Initial conditions

The first row is a separate calculation. `initial` supplies each stock's
starting value and overrides four auxiliary equations for 1900 only. The
stock equations then give rates for simultaneous forward Euler updates
every half year through 2100. The first row stays as recorded.

The 12 physical starting stocks follow the sector files under `src/World3/`.
The numbers below are the equation references in the Julia source.

| Stocks | Source |
| --- | --- |
| `p1 p2 p3 p4` | `population/pop4/initialisations.jl`, 2, 6, 10, 14 |
| `ic sc` | `capital/initialisations.jl`, 52, 67 |
| `al pal uil lfert` | `agriculture/initialisations.jl`, 85, 86, 120, 121 |
| `nr` | `nonrenewable/parameters.jl`, 129, set by `nri` |
| `ppol` | `pollution/initialisations.jl`, 142 |

The order matters where a quantity feeds back into its own inputs.

- Industrial and service output (`io`, `so`) first use full capital
  utilisation, as in `capital/initialisations.jl` 83.1. Jobs then determine
  labour utilisation. The recorded `cuf` already reflects the lookup
  against that value. The output equations use the lookup from 1900.5 on.
- Per-hectare inputs `aiph` and the land maintenance share `falm` first
  use agricultural inputs of 5 × 10⁹ and a perceived food ratio of 1
  (`agriculture/initialisations.jl`, 99 and 128). The resulting investment
  and food supply determine the recorded stocks `ai = cai` and `pfr = fr`.
- All five first-order smooths start at their inputs. So do all stages
  of the perception delays `ple`, `diopc` and `fcfpc`. With `aiopc = iopc`,
  income change `fie` is zero, so the family response lookup in equation
  41 gives 0.7. The separate starting estimate in
  `population/common_pop/initialisations.jl` is 0.82.
- The pollution delay (141) stores each stage as an outflow rate. For
  the fixed transmission time `pptd` of 20 years this is three times its
  amount divided by `pptd`. In both reference runs each stage starts at
  `3 * ppgr / pptd`. The final stage `ppapr` supplies the flow `appearance`
  into persistent pollution. See the [first-row comparison](../../../../validation/world3/README.md#reading-the-first-row).
