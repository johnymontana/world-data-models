# wdm-inundation

Connected inundation without dependencies, natively or in WebAssembly: the
lowest still sea level at which the sea reaches each cell of an elevation grid.
After one computation, what floods at any sea level is a comparison per cell.

## Definition

The **connection level** of a cell is the smallest possible highest elevation
along any path to it from the sea:

```text
L(c) = min over paths p from a sea cell to c of ( max over cells x of p of z(x) )
```

A cell is flooded at sea level `s` where `L(c) <= s`, to a depth of `s - z(c)`.
A plain threshold, `z(c) <= s`, also floods inland basins that the sea cannot
reach; here they stay dry until the ground in front of them is overtopped.

It is computed with Priority-Flood, Algorithm 2 of Barnes, Lehman and Mulla
(2014), *Computers & Geosciences* 62, 117–127,
[10.1016/j.cageo.2013.04.024](https://doi.org/10.1016/j.cageo.2013.04.024), read
in the [authors' copy](https://arxiv.org/abs/1511.04463). The paper lets water in
from the edge of the grid; this crate lets it in from the sea cells, and not
from the edge. Elevations are compared and copied, never computed with, so the
result is exact.

## Rules

1. **Diagonals connect or not, as the caller chooses**: 4 neighbours (edges) or
   8 (edges and corners). Behind a dike one cell wide that runs diagonally, the
   land stays dry with 4 and floods with 8. Neither is right everywhere, so a
   page should say which one it uses.
2. **A land cell without data blocks the water.** Its own level is unknown (NaN)
   and the cells it closes in are never reached (infinity), so a flooded area can
   be too small. The number of such cells comes with the result; show it.
3. **Equality floods**: a cell whose connection level equals the sea level is
   flooded. Sea levels are compared in double precision, so a height stored as
   1.1 in single precision (1.10000002…) lies above a sea level of 1.1.

The sea mask, not the elevation, says where water starts: land below sea level
is not sea. A sea cell **with** an elevation is part of every path from it, like
any other cell. A sea cell **without** one is a source that adds no height (its
level is minus infinity). To ignore the heights that an elevation model has
over water, mark the sea cells as without data.

A grid without a sea cell is an error, `no-sea`, and gives no result. So are an
empty grid, arrays of the wrong length, NaN or infinite heights outside the mask
of missing data, and a grid too large for the memory. `Error::name` lists them.

## Left out

This is a still-water surface. It has no flow, so no time the water takes and
no friction; no waves, surge, tide, rivers, rain or groundwater; and no drains,
culverts or flood gates that the grid does not show. A dike narrower than a cell
may be missing from the elevation, and a bridge may stand in it as a wall. Sea
level and elevation must be above the same zero; the crate cannot check that.
A grid is a window: water that would come round through land outside it is not
seen, and the grid does not join up at 180° of longitude. Nothing here was
compared with an observed flood.

## Area

Flooded area is that of the land cells under water, sea cells left out, on the
WGS 84 ellipsoid. A cell between latitudes φ₁ and φ₂, Δλ wide, with semi-minor
axis `b` and eccentricity `e`, has

```text
A = b² Δλ/2 [ sin φ / (1 - e² sin² φ) + atanh(e sin φ) / e ]   from φ₁ to φ₂
```

`src/area.rs` has the series it is evaluated with, which gives the same bytes on
every platform and loses no digits for small cells.

## Use

```rust
use wdm_inundation::{Bounds, Grid, Neighbours};

let connected = Grid::new(rows, cols, elevation, no_data, sea)?.connect(Neighbours::Eight)?;
let bounds = Bounds { first_latitude: 33.0, last_latitude: 32.9, longitude_span: 0.1 };
connected.levels();                          // one per cell
connected.flooded(0.5, &bounds)?.area;       // m²
connected.missing_land_cells();
```

`js/wdm-inundation.mjs` wraps the C interface of `src/ffi.rs`, with types in
`js/wdm-inundation.d.mts`. In the app, use `inundationService()` of
`app/src/lib/models/inundation`, which runs it in a worker. The module is 68 kB
and has no imports.

## Validation

`cargo test -p wdm-inundation`. Every connection level equals scikit-image's
morphological reconstruction bit for bit, and every flooded set equals the
labelled component of the sea from SciPy, on 252 grids, with 4 and with 8
neighbours, at ten sea levels each. The native build, Node and Chromium give the
same bytes. Areas agree with PROJ and with GeographicLib to 1e-10. See
[`validation/inundation/README.md`](../../validation/inundation/README.md).

## Time and memory

Measured on 2027-01-01 on a virtual machine with 4 cores of an Intel Xeon at
2.60 GHz and 16 GB, Linux x86-64, **while other builds kept it busy** (load
average 34 to 50 on 4 cores), so the times are too long rather than too short.
8 neighbours, median of 5 runs, lowest to highest in brackets. Chromium is 159, headless;
the time is that inside the worker, copies into and out of the module included.

| Made-up terrain | Cells | Native | Native peak | Chromium | Module memory | Page process, peak |
| --- | --- | --- | --- | --- | --- | --- |
| coast: hills rising inland | 1 million (1024²) | 59 ms (58–61) | 12 MiB | 395 ms (310–1106) | 12 MiB | 265 MiB |
| flat land | 1 million | 27 ms (25–31) | 13 MiB | 79 ms (60–124) | 14 MiB | 178 MiB |
| rough: a random height per cell | 1 million | 152 ms (140–220) | 16 MiB | 1.0 s (0.75–1.7) | 19 MiB | 207 MiB |
| coast | 16 million (4096²) | 1.7 s (1.6–2.2) | 154 MiB | 3.3 s (2.5–9.1) | 161 MiB | 570 MiB |
| flat land | 16 million | 0.67 s (0.53–0.67) | 183 MiB | 0.67 s (0.65–3.6) | 209 MiB | 607 MiB |
| rough | 16 million | 8.5 s (6.2–12.8) | 225 MiB | 11.8 s (11.1–17.5) | 274 MiB | 674 MiB |

The native runs repeated minutes later, under more load, took up to 4.5 times as
long (coast: 119 ms and 3.1 s). The page process had 133 to 144 MiB before. Its
peak includes making the terrain in the page, which a real page does not do.
Native peaks leave out the mask of missing data, one byte a cell, as it was empty.

[docs/research/04](../../docs/research/04-browser-runnable-models.md) estimated
0.1 to 0.5 s for 16 million cells. Terrain like a real coast took 3 to 7 times
the upper end of that.

A new sea level costs much less: for 16 million cells the worker answers land
cells and area in about 30 ms, and comparing every level on the page's own
thread took 230 to 370 ms (35 to 140 ms for 1 million).

**Largest window a page should accept: 4096 × 4096, 16.8 million cells.** That is
the largest size measured. It took seconds, not minutes, and the page process
stayed below 700 MiB. Above about 1 million cells show that the computation is
running, and compare levels on the GPU or ask the worker, not in a loop on the
page's thread, if a slider is to move smoothly. A shader compares in single
precision, which breaks rule 3 and can show cells as wet that the worker's area
leaves out. Give it the largest single-precision number that is not above the sea
level: `Math.fround(s)`, or the next one below where that is greater than `s`. Only desktop Chromium was
measured; a phone needs its own, smaller limit.

To measure again:

```sh
cargo run --release -p wdm-inundation --example bench -- coast 4096 8 5
cd app && npm run spike:inundation
```

## Licence

Apache-2.0. The algorithm is from the paper cited above; no code of its authors
is here. scikit-image (BSD-3-Clause) and SciPy (BSD-3-Clause) are used to make
the reference files; none of their code is here either.
