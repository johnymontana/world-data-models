# Spike 3: a field on the globe

Status: built and checked, 2026-12-31. 10 of 10 checks pass. **The plan's exit
test, 60 frames per second while dragging, is not settled by this spike**: the
only machine available renders WebGL in software, where the basemap alone takes
55 ms a frame. What the spike does settle is listed under
[What this settles](#what-this-settles), and how to finish the test on real
hardware under [Not covered](#not-covered).

> **Since then.** This is the record of the spike as it was run. The page, the
> pack and the harness have been rebuilt as the
> [warming map](../features/warming-map.md): ten models instead of one, no
> `?impl=zarr-layer` route, and the picture checks in
> [`app/e2e/warming-map.mjs`](../../app/e2e/warming-map.mjs), which
> `npm run spike:globe-field` now runs. The timings are not repeated there;
> `app/spikes/globe-field.mjs` is in the history at commit 2faa6df.

- Page: [`app/src/routes/globe/`](../../app/src/routes/globe/+page.svelte), with
  its parts in [`app/src/lib/globe/`](../../app/src/lib/globe/)
- Pack: [`app/static/packs/patterns/`](../../app/static/packs/patterns/manifest.json),
  built by [`pipeline/build_pattern_pack.py`](../../pipeline/build_pattern_pack.py)
- Harness: `app/spikes/globe-field.mjs` (removed, see above)
- Raw numbers from the last run: [`03-globe-field.results.json`](03-globe-field.results.json)

Reproduced at that commit with `cd app && npm install && npm run spike:globe-field`. On a
machine with a graphics card add `-- --headed`.

![The warming pattern scaled to 3 °C of global warming, on the globe](img/03-globe-field.png)

## Question

Can a global gridded field, stored as a small Zarr pack, be drawn on a MapLibre
GL JS globe and re-scaled live in a shader (`shown value = ΔT × pattern`, with
ΔT driven by a slider or an animation) at interactive frame rates, with the
antimeridian seam and the poles handled correctly?

## What was built

**A pattern pack.** One real field: the pattern of near-surface air temperature
change per degree of global warming, from one CMIP6 model.

| | |
| --- | --- |
| Field | (mean `tas` 2081–2100, SSP5-8.5) − (mean `tas` 1995–2014, historical), divided by its own area-weighted global mean. Unit: °C per °C. Global mean exactly 1; range −0.286 to 3.365 |
| Model | GFDL-ESM4, member r1i1p1f1, table Amon, grid label gr1. The model warms 3.109 °C between the two periods |
| Read from | The public Pangeo CMIP6 Zarr stores on Google Cloud Storage (`gs://cmip6/CMIP6/…/v20190726` and `…/v20180701`); four source chunks, about 230 MB, in 6 s |
| Grid | 288 × 180 cells, 1.25° × 1°, cell-centred, longitude 0.625° to 359.375°, rows south to north. The outer cell edges are exactly at the poles |
| Stored as | Zarr v3 group: `pattern` float32 in four 90 × 144 chunks, gzip level 9, plus `lat` and `lon`. 11 files, 189,223 bytes with the manifest |
| Licence | CC BY 4.0. See the note below |
| Citations | Krasting et al. 2018, doi:10.22033/ESGF/CMIP6.8597 (historical); John et al. 2018, doi:10.22033/ESGF/CMIP6.8706 (ssp585); the CMIP6 acknowledgement. All in the manifest |

*Licence note.* The `license` attribute inside both source files still reads
CC BY-SA 4.0, because the files were written before the modelling centre changed
its terms. The CMIP6 controlled vocabulary records the change for GFDL-ESM4
("2018-07-01: initially published under CC BY-SA 4.0; 2022-06-08: relaxed to
CC BY 4.0"), and the DataCite records of both DOIs say CC BY 4.0. The manifest
keeps the text from the file verbatim in `licence_in_file`, the current licence
in `licence`, and the reason in `licence_note`. Every one of the 43 candidate
models carries an older share-alike or non-commercial text in its files, so
this will come up for every CMIP6 pack. **Someone should confirm that reading
before the pack is published.**

The manifest follows the style of the graph packs, with `kind: "array"`, a grid
description, statistics, and a SHA-256 per file. The page checks every file it
fetches against those checksums before decoding it.

**A Globe page** at `/globe`, linked from a new shared navigation bar:

- MapLibre GL JS 6.23.1 with the globe projection. The basemap is Natural Earth
  1:110m land and coastline (public domain, tag v5.1.2), served as GeoJSON from
  the app's own origin; `static/basemap/manifest.json` records source and
  checksums. No tile host, CDN or font host is contacted.
- The pack is read with zarrita 0.7.8 and uploaded as one 288 × 180 `R32F`
  texture (207,360 bytes).
- A custom layer draws `ΔT × pattern` through a diverging ramp (ColorBrewer
  RdBu, 11 classes, reversed, fixed domain ±10 °C) with a legend.
- A slider from 0 to 5 °C and a Play button that sweeps it. While playing, the
  panel shows the measured interval between frames.
- "Show raw grid cells" switches from interpolation to one flat colour per
  cell.
- Moving over the globe shows the longitude and latitude, the cell, its stored
  value, and the value drawn; a click pins it. These numbers come from the same
  `Float32Array` that fills the texture, on the CPU.

![Raw grid cells across the antimeridian near Antarctica, with a pinned probe](img/03-globe-field-antimeridian-cells.png)

**A harness** that builds the app, serves it with `vite preview`, drives
headless Chromium and asserts on what it finds.

**Environment.** Chromium 159.0.8154.112 headless, Linux x64, 4 virtual cores
(Xeon, 2.1 GHz), Node 22.24.0. WebGL renderer string, from
`WEBGL_debug_renderer_info`:

```
ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)
```

That is a software rasteriser: every pixel is shaded on the CPU.

## Which rendering route, and why

Two routes were built against the same pack and the same page, and measured.

**(b) A hand-written `CustomLayerInterface` is the one kept**
([`field-layer.ts`](../../app/src/lib/globe/field-layer.ts), 379 lines).

**(a) `@carbonplan/zarr-layer` 0.13.0** (MIT) works and is not needed here. It
is kept as a dev dependency behind `/globe?impl=zarr-layer`
([`zarr-layer-variant.ts`](../../app/src/lib/globe/zarr-layer-variant.ts)) so
the comparison can be repeated; it should be removed when the comparison is no
longer wanted. deck.gl was not tried, since neither route failed.

| | (b) hand-written layer | (a) zarr-layer 0.13.0 |
| --- | --- | --- |
| Draws on the MapLibre 6.23.1 globe | yes | yes |
| Custom uniform updated per frame | yes | yes (`customFrag`, `uniforms`, `setUniforms`) |
| Interpolation between cells | bilinear, done in the shader, missing cells left out | none: data textures are sampled nearest, with no option seen |
| Picture equals the numbers, 6 views with raw cells | 6 of 6 (worst channel difference 1/255) | 2 of 6; in the two close-up views and both pole views 13 to 255 pixels per view differ by up to 39/255 |
| Array available to the page for the probe | yes, the same array | no: the page has to read the store a second time (11 more requests) |
| File integrity check | SHA-256 per file against the manifest | none |
| Scripts and styles on first load, compressed | 329,480 bytes | 433,938 bytes (+104 KB: its own renderer, proj4, a triangulator, a reprojection library) |
| Draw time while animating, p50 / p95 (software) | 72.2 / 75.2 ms | 81.9 / 116.8 ms |
| First field frame after navigation | 830 to 919 ms | 1,164 ms |

On the picture row: zarr-layer's wrong pixels all sit along cell edges (for
example 169.3° E, 71.0° S and 15.0° E, 77.4° N), which means cell boundaries are
drawn about a pixel away from where the map's own unprojection puts them. The
hand-written layer had exactly this fault with a fixed 2° mesh, and fixing it
is described below. The cause inside zarr-layer was not investigated.

zarr-layer's strengths are things this pack does not need: multiscale pyramids,
tiled stores, and reprojection from other coordinate systems. If the app later
shows a field too large for one texture, that is the time to look again.

### How the hand-written layer stays correct

- **Geometry.** A lattice of longitude and latitude points is projected by
  MapLibre's own shader prelude (`projectTile`), so the layer follows the globe,
  the globe-to-flat transition and the flat map. Rows that reach a pole use
  MapLibre's pole vertices.
- **Lookup per pixel.** Each vertex carries its direction on the unit sphere.
  The fragment shader turns the interpolated direction back into longitude and
  latitude and reads the texture with `texelFetch`. Nothing is interpolated
  across the antimeridian, so there is no seam to hide; longitude wraps in the
  grid, latitude clamps, and the caps poleward of the last row are filled.
- **No float filtering.** Bilinear interpolation is written out in the shader:
  four fetches, weights renormalised over the cells that are present. A missing
  cell (NaN in the array, stored as 1e30) is not drawn and cannot pull its
  neighbours' colours towards it. This also avoids `OES_texture_float_linear`,
  which not every device has.
- **One uniform per frame.** Changing ΔT sets `u_delta` and asks for a repaint.
  No array is touched on the CPU and nothing is uploaded.

## Results

### Checks

| Id | Check | Result |
| --- | --- | --- |
| a | The field is read from the Zarr pack and drawn; every request goes to the app's own origin | pass: 29 requests, none external |
| b | Probe values equal the Zarr values, decoded independently in Node, at known cells including the seam columns and the pole rows | pass: 44 probes and all 51,840 cells equal exactly; area-weighted mean 1.000000 |
| c | Hovering shows the cell value and the scaled value; off the globe the readout clears | pass |
| d | Screenshot pixels have the colour their value should have, smooth and raw | pass: worst 5.1/255 smooth, 1/255 raw |
| e | No gap and no doubled column at ±180° (the mesh seam) or at 0° (where the 0–360° grid wraps), far and close | pass: 8 views, 215,373 pixels, worst 4/255 |
| f | Both poles are filled with the field | pass: 4 views, worst 1/255 |
| g | Two screenshots at device scale factor 2 are saved | pass |
| h | Missing cells are not drawn and do not bleed into their neighbours (a block of cells set to NaN across the seam) | pass: about 49,000 background pixels in the hole, worst 1.3/255 on the rest |
| i | Frame times are recorded | recorded, see below |
| j | zarr-layer draws the same pack with a custom uniform, and is timed | pass, see the table above |

How the picture checks work: the harness takes a screenshot, asks the map which
longitude and latitude each sampled pixel shows, computes on the CPU the colour
that `ΔT × value` should have, and compares. A check fails if any compared
pixel is off by more than 6/255 in any channel. Pixels whose footprint crosses
a cell edge (raw mode) or touches the rim of the hole or the limb are left out,
because their colour legitimately depends on sub-pixel position. So checks e
and f assert more than "coloured, not background": they assert the *right*
colour on both sides of each meridian and around each pole.

### Frame times: software-rendered lower bounds

The current map's [hardware measurements](../performance.md) are pending.
Open `/globe?perf` to measure 600 intervals each for slider motion, rotation
and both together. The panel withholds frame timings on a software renderer.
The older measurements below describe the spike.

**These are not the frame rates a user will see.** They were measured on a CPU
rasteriser with 4 cores and show what the page costs when the graphics card is
missing. They cannot show 60 frames per second and do not show that it is out
of reach either.

Viewport 1280 × 800. 120 frames per scenario. Three measures:

- *script*: change something and have the map issue its draw calls. This is the
  main-thread cost of a frame and does not depend on the graphics hardware.
- *draw*: the same, then wait for the pixels (`readPixels`). The whole frame on
  this rasteriser.
- *interval*: time between animation frames while the page animates. The
  weakest of the three here: it is quantised to the browser's 16.7 ms tick and
  the compositor can run ahead of the rasteriser.

| Scenario | script p50 / p95 | draw p50 / p95 | interval p50 / p95 |
| --- | --- | --- | --- |
| Basemap only, nothing changes | 0.8 / 1.1 ms | 55.5 / 57.9 ms | 66.6 / 66.8 ms |
| Basemap only, rotating | 1.0 / 1.6 | 55.0 / 75.3 | 66.6 / 66.7 |
| Field, nothing changes | 1.1 / 1.7 | 71.9 / 75.3 | 66.8 / 83.4 |
| **Field, animate ΔT, still camera (uniform only)** | **1.3 / 1.8** | **72.2 / 75.2** | **50.0 / 66.7** |
| Field, rotating, ΔT fixed | 1.1 / 1.8 | 47.9 / 54.6 | 66.7 / 83.4 |
| **Field, rotating and animating ΔT** | **1.5 / 1.8** | **71.1 / 75.5** | **66.7 / 83.4** |
| Field, texture uploaded again every frame | 1.4 / 2.0 | 72.2 / 74.6 | 83.2 / 83.4 |
| Field, animate ΔT, raw cells | 1.2 / 1.6 | 70.1 / 73.6 | 50.0 / 66.7 |
| Field at device scale factor 2, animate ΔT | 1.4 / 2.1 | 162.1 / 167.6 | 150.0 / 216.7 |
| Field at device scale factor 2, rotating and animating | 1.6 / 2.8 | 121.7 / 158.6 | 166.7 / 216.5 |

What can be read from this:

- The page's own work per frame is 1 to 2 ms of script, with or without the
  field. That leaves about 15 ms of a 16.7 ms frame for the graphics card.
- On this rasteriser the basemap (a background, one fill, one line layer) costs
  55 ms and the field adds about 17 ms. The field shader is four texture
  fetches, an `atan`, an `asin` and one ramp lookup per pixel.
- **Uniform-only update against texture re-upload: no measurable difference at
  this size.** Uploading the 207 KB texture takes 0.5 ms (p95 0.8 ms). The
  uniform route still matters for larger fields and because it needs no CPU
  pass over the array.
- Cost follows the number of pixels shaded: four times the pixels took 2.2
  times as long.
- These numbers move with whatever else the machine is doing. An earlier full
  run, while other jobs were using the same four cores, gave 102 ms where this
  one gives 72 ms. The JSON file holds the last run only.

### Time to first field frame

From navigation to the first frame with the field drawn, each in a fresh
browser context with an empty cache, served from localhost: **919 ms and
830 ms**. Of that, fetching, checking and decoding the pack took 641 ms and
426 ms. Across runs on a quiet machine the range was 830 to 1,117 ms; the busy
run mentioned above took 1.9 to 2.4 s. Network latency is not in these numbers.

### Bytes

| What | Requests | Bytes over the wire | Note |
| --- | --- | --- | --- |
| Pattern pack | 10 | 184,130 | Manifest and nine store files. On disk 189,223 bytes in 11 files; the root `zarr.json` is not fetched. The chunks are already gzip, so transport compression gains 3% |
| Basemap | 2 | 278,067 | `vite preview` sent the GeoJSON uncompressed; gzip would make it 102,053 |
| Scripts and styles | 15 | 329,480 | Compressed. The Globe page's own chunk, which holds MapLibre, is 267,390 of it (1,004,347 uncompressed) |
| MapLibre worker script | 1 | not reported by the browser | 506,836 bytes on disk, 144,986 gzip |
| Whole first load | 29 | 792,371 plus the worker | About 0.94 MB |
| Texture in graphics memory | | 207,360 | 288 × 180, one 32-bit float per cell |

### Limits found

| | This machine | What to plan for |
| --- | --- | --- |
| `MAX_TEXTURE_SIZE` | 8,192 | WebGL2 guarantees 2,048. A 0.25° global field (1,440 × 721) fits in one texture everywhere |
| `MAX_ARRAY_TEXTURE_LAYERS` | 2,048 | WebGL2 guarantees 256: enough for 12 months or a few dozen patterns |
| `MAX_3D_TEXTURE_SIZE` | 2,048 | Guaranteed 256 |
| Linear filtering of float textures | available | Optional (`OES_texture_float_linear`); the layer does not use it |
| Rendering to float textures | available | Optional (`EXT_color_buffer_float`); not used |
| WebGPU | `navigator.gpu` exists, no adapter | Not testable here. MapLibre 6 hands a custom layer a WebGL2 context, so the layer does not depend on it |

Time of the upload call for larger fields, with synthetic buffers: the median
of 15 uploads (7 for the stacks) on this machine.

| Texture | Size | Upload |
| --- | --- | --- |
| 288 × 180 (this pack) | 0.2 MB | 0.2 ms |
| 1,440 × 721 (0.25°) | 4.2 MB | 1.4 ms |
| 288 × 180 × 12 layers (12 months) | 2.5 MB | 1.1 ms |
| 1,440 × 721 × 12 layers | 50 MB | 13.2 ms |

These stacks were uploaded and timed, not drawn.

## What failed or surprised

1. **A fixed mesh is wrong when zoomed in.** The first version used a 2° mesh
   over the whole world. Flat facets sit up to 0.03% of the globe's radius
   inside the sphere. That sounds like nothing, but at zoom 5.5 the radius is
   11,600 pixels and the camera is close, so the error in depth becomes a shift
   of one to two device pixels towards the edge of the screen: 107 of 33,043
   pixels had the wrong cell's colour. The lattice now covers only the part of
   the world in view, so its facets shrink with the view (about 0.1° at that
   zoom), and the same check finds none. The screenshot comparison found this;
   by eye the picture looked right.
2. **zarr-layer shows the same symptom**, as the table above records, and has
   no smooth sampling.
3. **zarr-layer's default colour lookup is off by half a texel at each end.**
   It makes one texel per colour given and samples at `t`, so with an
   11-colour ramp, colours were up to 34/255 away from the legend until the
   custom fragment shader sampled at texel centres.
4. **Zstandard costs more than it saves.** gzip level 9 and zstd gave the same
   size for this field (177,353 and 177,078 bytes), but zarrita loads its zstd
   decoder as a 747 KB script and its Blosc decoder as 603 KB, while gzip is
   decoded by the browser. The pack uses gzip. Both decoders are still emitted into `build/`
   as chunks that nothing fetches.
5. **Zarr store keys start with a slash.** Joining them to a directory URL that
   ends in one gives a double slash and a "not found" that reads like a missing
   array.
6. **`asset()` only accepts literal paths of static files**, so the store URL
   has to be derived from the manifest's URL rather than built from a name.
7. **`vite preview` keeps its file list from start-up.** After a rebuild it
   answers 404 for the new hashed chunks until restarted.
8. **Requests from MapLibre's worker are invisible to a page-level DevTools
   session.** The first harness version saw no basemap requests, which would
   have made "no external requests" a check with a blind spot. Playwright's own
   request events do include them, and the harness now uses those.
9. **All GL work belongs inside `render`.** MapLibre resets GL state before a
   custom layer draws and marks its own state dirty afterwards. Nothing
   promises that for calls made at other times, so the layer uploads its
   textures on the next frame rather than when the data arrives.
10. **The GitHub API refused a request** for the Natural Earth repository's
    commit id (the proxy's policy for this session). It was not worked around;
    the basemap manifest records the tag, v5.1.2, and file checksums instead.

## What this settles

- A Zarr v3 pack of 189 KB, read with zarrita and verified file by file, is
  enough to put a real global field on the globe in under a second on
  localhost.
- A hand-written custom layer of under 400 lines is enough. It uses only the
  documented custom-layer interface and the shader prelude MapLibre passes in.
- The seam and the poles are solved by looking the value up per pixel from a
  direction on the sphere, and this is asserted against screenshots.
- Scaling in the shader costs one uniform per frame and 1 to 2 ms of script.
- The frame rate on real hardware is **not** settled.

## Recommendations

### For the app's array plane

1. **Keep the hand-written field layer** and drop `@carbonplan/zarr-layer`
   from the plan as the starting point. Revisit it only for fields that need a
   pyramid.
2. **No pyramid up to 0.25°.** 1,440 × 721 is 4.2 MB as float32, fits every
   WebGL2 device, and uploads in about a millisecond.
3. **Array pack format.** Keep `kind: "array"` manifests with a grid
   description, statistics, licence fields (`licence`, `licence_in_file`,
   `licence_note`), and a SHA-256 per file that the reader enforces.
4. **Codec: gzip unless measured otherwise.** For packs with many fields, store
   int16 with Zarr's `scale_offset` and `cast_value` codecs. Tried on this
   field outside the app: 71,692 bytes of chunks against 178,055 (40%), a
   largest error of 0.0005 °C per °C, and zarrita 0.7.8 decodes it back to
   `Float32Array` with no extra code. It needs the `cast-value-rs` package when
   building with zarr-python 3.5.
5. **Chunk by layer, not by tile, at this size.** Four spatial chunks cost four
   requests and bought nothing. For a 12-month or multi-pattern stack, make
   each month or pattern one chunk holding the whole plane, load layers on
   demand into a `TEXTURE_2D_ARRAY`, and blend in the shader
   (`baseline + ΔT × pattern`, or two months mixed).
6. **Keep the array on the CPU for the probe.** It is the same bytes as the
   texture, and the probe then needs no read-back from the graphics card.
7. **Decode in a worker** once arrays pass a few megabytes. Here it runs on the
   page thread; fetch, checksum and decode took 0.4 to 0.6 s together and were
   not timed apart.
8. **Fixed colour domain.** The ramp's ends stay at ±10 °C whatever ΔT is, so
   the picture changes because the field does. The legend marks the ends as
   "≤" and "≥".
9. **Rename or pre-compress the basemap files**, or move to the planned PMTiles
   basemap: GeoJSON may be served uncompressed (it was here), which is 176 KB
   more than needed.
10. **Finish the exit test on hardware.** Run the harness with `--headed` on a
    laptop with an integrated graphics card and on a phone-class device, and
    record the renderer string beside the numbers. The Play button's readout
    gives the same number without the harness.

### For spatially-relate

Nothing in spatially-relate was called by this spike, so no missing capability
blocked it. Everything it would have provided was written in the app instead,
which is the evidence for these proposals:

- **SR-01** (global grids: 0–360° longitude, rows touching the poles, wrap-aware
  sampling). The pack's grid is exactly the case the raster kernel rejects. The
  probe's wrap-in-longitude, clamp-in-latitude lookup is 102 lines in
  [`grid.ts`](../../app/src/lib/globe/grid.ts) and should be the kernel's job.
- **SR-04** (Zarr reader). 121 lines over zarrita in
  [`pattern-pack.ts`](../../app/src/lib/globe/pattern-pack.ts). Two things for
  the proposal: verify files against a manifest inside the store adapter, and
  prefer gzip because of the decoder sizes above.
- **SR-20** (grid to texture). `field-layer.ts` is a working candidate,
  including bilinear sampling that leaves missing cells out. The proposal
  should say that the lookup must be per pixel on the sphere, and that a fixed
  mesh is not accurate when zoomed in.
- **SR-06** (typed-array results). The layer and the probe both want a
  `Float32Array`; a JSON string would have to be parsed back into one.
- **SR-23** (licence and provenance in pack manifests). The array manifest here
  is a concrete shape, including the case where the licence inside the file is
  out of date.
- **SR-03** and **SR-02** will matter next: a 12-month stack needs a time axis,
  and the shader assumes evenly spaced latitudes, which Gaussian grids do not
  have.

## Not covered

- **Frame rates on a graphics card**, on a phone, and in Firefox and Safari.
  This is the open part of the exit test.
- **WebGPU.** No adapter in this browser.
- **The flat map's repeated worlds.** With the projection set to mercator the
  field is drawn once; the copies of the world to either side show only the
  basemap. Looked at once, not asserted.
- **A tilted camera** and the globe-to-flat transition at high zoom. Looked at
  once (60° pitch at zoom 4.2), not asserted.
- **Zoom above 5.5** in the picture checks.
- **Loss of the WebGL context.** The layer frees its resources when removed but
  restoring after a context loss was not tried.
- **Grids that are not regular and global**: regional, Gaussian or curvilinear.
- **Drawing a stack.** Array textures were uploaded and timed only.
- **Real network conditions.** Everything was served from localhost.

## Note on the results file

`03-globe-field.results.json` is from a later full run of the same harness on
the same machine (10 of 10 checks). Its timings differ a little from the tables
above, which come from the run made when this was written.
