# Validation of `wdm-inundation`

| File | What it is |
| --- | --- |
| `make_golden.py` | Runs the references and writes `golden/` |
| `validation.json` | The comparisons below as data, checked by `node validation/check.mjs` ([format](../README.md)) |
| `requirements.txt` | The exact package versions the committed files were made with |
| `golden/made-up.bin` | 11 grids drawn by hand for this test; none is a real place |
| `golden/random.bin` | 240 random grids of up to 24 × 24 cells, half of them with few heights and so many ties |
| `golden/real.bin` | One window of real elevation, 128 × 128 cells at 1 arc second (source below) |
| `golden/areas.txt` | Areas of 6 latitude-longitude rectangles by PROJ and by GeographicLib |
| `golden/native.txt` | Hashes of everything the native build answers for every grid |
| `golden/index.json` | Versions, checksums, licences, and the source of the real window |

```sh
cargo test -p wdm-inundation -- --nocapture          # needs no Python
cargo build -p wdm-inundation --release --target wasm32-unknown-unknown
node --test crates/wdm-inundation/js/wdm-inundation.test.mjs
cd app && npm run e2e -- inundation                  # headless Chromium
```

Rebuild with Python 3.13 from the repository root.

```sh
python3.13 -m venv .venv-inundation
.venv-inundation/bin/pip install -r validation/inundation/requirements.txt
.venv-inundation/bin/python validation/inundation/make_golden.py
UPDATE_NATIVE=1 cargo test -p wdm-inundation --test golden
```

On 2027-01-01 the last two commands reproduced every committed golden file
byte for byte on Linux 6.18.64 x86-64 with Python 3.13.5, using the pinned
packages and the existing real window. Together they took 14.2 s on a
Xeon Platinum 8573C VM (5 logical CPUs, 4-CPU quota, 16 GiB memory), excluding
installation and using an existing Rust build. Other platforms were not tested.

`make_golden.py --fetch` also reads the real window from its source again,
over the network. `native.txt` is written
by the crate itself, so it is no reference: it only carries the native build's
answers to the tests under Node and in Chromium.

## What is compared

| Test | Against | Tolerance |
| --- | --- | --- |
| Connection levels, every cell | `skimage.morphology.reconstruction(method="erosion")` | none: equal bytes |
| Flooded cells at 10 sea levels a grid, half of them equal to a height of the grid | the components of `scipy.ndimage.label` that hold a sea cell | none |
| Land cells without data | counted in Python, and by hand in `tests/cases.rs` | none |
| Areas | PROJ's equal-area projection (`cea`) and GeographicLib's geodesic polygons of 20,000 points a side | 1e-6 relative; measured 5.2e-11 |
| WebAssembly under Node and in Chromium | the same golden files, and the hashes of the native build for levels, depths, cell counts and areas | none: equal bytes |

All grids are compared with 4 and with 8 neighbours.

**Why reconstruction is the same quantity.** Reconstruction by erosion lowers a
marker image from neighbour to neighbour, never below a mask image, until
nothing changes. With the elevation as the mask, and as the marker the elevation
in the sea cells and infinity elsewhere, a cell ends at the smallest, over all
paths from the sea, of the highest elevation on the path. scikit-image's
version sorts all values and walks down the sorted list (Robinson 2004, as its
documentation cites); it shares no method with a priority queue. The labelled components
are a second definition that needs no levels at all. `make_golden.py` stops if
the two disagree on any grid, and they do not.

Land without data has infinity in the mask, so that nothing passes, and NaN in
the golden file. A sea cell without elevation has minus infinity in both images.

`tests/cases.rs` has the cases worked out by hand, the bad input, and the
properties that hold for any grid, on 300 random grids: the flooded area never
falls as the sea rises; no cell connects below its own height; lowering a cell
never raises a level; turning the grid round, which reverses every tie in the
queue, changes nothing. `src/lib.rs` shuffles the order of the sea cells.

## The made-up grids

`slope`, `basin-behind-a-ridge`, `one-cell-gap`, `diagonal-gap`, `nested-basins`,
`land-below-sea-level`, `island`, `missing-data`, `closed-in-by-missing-data`,
`sea-without-elevation` and `all-sea`. `made_up_grids` in the script draws them.
They and the random grids carry nominal bounds (32.9 to 33° N, 0.1° wide) only so
that an area can be computed.

## The real window

Foster City and the shore of San Francisco Bay, California: low land behind
levees. At 2 m the sea reaches 11,838 land cells with 4 neighbours and 11,880
with 8, where a plain threshold on elevation has 11,928; at 1.5 m it is 7,797
against 8,857.

- **Source:** U.S. Geological Survey, 3D Elevation Program, 1 arc-second digital
  elevation model, tile n38w123 of 2025-08-26
  (`USGS_1_n38w123_20250826.tif`; address in `golden/index.json`). Heights in
  metres above NAVD 88.
- **Licence:** US Government work, public domain
  (`LicenseRef-US-public-domain`). Its
  [catalogue entry](https://www.sciencebase.gov/catalog/item/4f70aa71e4b058caae3f8de1)
  says "All 3DEP products are public domain". The USGS asks for acknowledgement
  and for changes to be described.
- **Changes:** a window was cut out, values unchanged. The sea mask is this
  project's: the largest group of cells, joined by edges, whose elevation is
  exactly 0, the value the source has for the open water of the bay.

It is a test of the algorithm, not a flood map: zero in NAVD 88 is not the mean
sea level there, and the tile may not show every levee. It is not one of the
app's packs, and no page shows it, so it has no row in
[data-licences.md](../../docs/features/data-licences.md).

## Format of the `.bin` files

Grids one after the other, little-endian, without padding:

| Field | Type |
| --- | --- |
| `WDMI` | 4 bytes |
| length of the name; the name | u32; UTF-8 |
| rows, columns, land cells without data, number of sea levels | 4 × u32 |
| latitude of the first row's outer edge, of the last row's, longitude span | 3 × f64 |
| elevation (NaN where there is none) | f32 per cell |
| no data; sea | u8 per cell, each |
| connection level with 4 neighbours; with 8 | f32 per cell, each |
| sea levels | f64 each |
| flooded with 4 neighbours; with 8: bit `i` for sea level `i` | u16 per cell, each |

`js/golden.mjs` and `tests/common/mod.rs` of the crate read it.
