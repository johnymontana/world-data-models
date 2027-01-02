# Building the World3 graph

Run from the repository root with Node 22.17 or later. The build is offline.

```sh
node pipeline/world3/build.mjs
node pipeline/world3/build.mjs --check
node --test pipeline/world3/build.test.mjs
```

[model.mjs](model.mjs) holds the equations, constants, initial conditions
and lever bounds. [tables.json](tables.json) holds the lookup coordinates.
[build.mjs](build.mjs) checks the metadata, derives the edges and writes
the [pack](../../app/static/packs/systems-world3/README.md) and its checksums.
The test rebuilds in memory, checks the inventory and exercises missing
units, sectors and source locators. The compiler independently checks the
edges against the parsed expressions.

## Sources and counts

The source is [WorldDynamics.jl 1.0.0](https://github.com/worlddynamics/WorldDynamics.jl/tree/7315afe159dc23e2af5482c215669b2572545068)
under the [MIT licence](LICENSE). The builder includes its notice in the
manifest. The `historicalrun` function in `src/World3/world3/scenarios.jl`
selects the coupled sectors and four population cohorts.
The [equation list](https://github.com/worlddynamics/WorldDynamics.jl/blob/7315afe159dc23e2af5482c215669b2572545068/docs/src/world3.md)
identifies the 1974 model. Appendix numbers in locators refer to this
source's numbering. No values were taken directly from the book.

The list covers numbers 1–149, including the three supplementary output
shares grouped here under capital. It has 157 equation rows because
37, 40, 46 and 141 each describe three stages. The graph makes the
individual rates of change explicit.

| Kind | Count | Derivation |
| --- | ---: | --- |
| Stock | 29 | 12 physical stocks, 5 first-order smooths and 12 stages of the four longer delays |
| Flow | 37 | 19 direct rates, 17 signed `_change` rates and `appearance`, the flow from the last pollution delay stage into `ppol` |
| Auxiliary | 110 | 109 other numbered equations plus the `pptd` switch in `pollution/subsystems.jl` 141.1 |
| Constant | 55 | 52 rows in the parameter list, less the unused adaptive control delay `tdd`, plus `iphst`, `nri`, `pptd1` and `pptd2` from sector parameter files |
| Table | 46 | 17 population, 9 capital, 16 agriculture, 3 resources and 1 pollution |

For equations, follow the sector's `subsystems.jl` where the comments
and rendered list differ. For example, equation 133 there is `nr / nri`.
The resource use factor multiplies the use rate in 130. The rendered list
also puts it in 133. The graph uses `b` and `d` for Julia's `br` and `dr`.
In 138, the historical run leaves adaptive pollution control off, so
`ppgf2` is the fixed post-policy factor (`ppgf21` in the Julia parameters).
The [initial pass](../../app/static/packs/systems-world3/README.md#initial-conditions)
follows the [PyWorld3 reference runs](../../validation/world3/README.md).

## Lookup tables

Each locator names a Julia symbol in `tables.jl`. The `y` values follow
`_tables` and the `x` values span `_ranges` at uniform spacing including
both ends. The 46 tables contain 370 points. Keep both sides of a switch,
even where the coordinates agree. Of the 60 tables listed upstream, five
capital and four pollution tables supply inputs for isolated sector runs.
Five further pollution tables (`pctcm`, `lmp1`, `lmp2`, `lfdr1`, `lfdr2`)
belong to separate control and damage subsystems. All 14 are unused here.

At input 200, `mlymc` follows `agriculture/tables.jl` (0.008). The
rendered table gives 0.009. The `jpicu` and `jpscu` lookups give jobs per
thousand dollars. Equations 75 and 77 multiply by 0.001 to get jobs per
dollar. Units inferred from the equations use model dollars and kilograms
of food. The sources inspected specify no currency base year.
