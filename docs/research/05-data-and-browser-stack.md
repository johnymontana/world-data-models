# Data sources and browser stack for a static-hosted climate app (checked 2026-12-31)

## 0. Verification legend

- **[T]** = I tested it today with `curl -H "Origin: https://example.com" -H "Range: bytes=0-99"` and read the response headers. This is a header check only: no OPTIONS preflight and no real browser.
- **[R]** = read from the npm, crates.io or PyPI registry JSON, or MDN browser-compat-data 8.1.14 (2026-12-17).
- **[S]** = from web-search summaries or a fetched page.
- **[M]** = from memory, **UNVERIFIED**.
- **[L]** = licence wording read on 2027-01-01 on the publisher's page or in the DOI record. Where it says "no licence found", ask the publisher or find the terms before committing the data. Exception, decided 2027-01-01: NOAAGlobalTemp, NASA GISTEMP and the NOAA greenhouse gas records may be committed, labelled "US Government work, no licence statement", with the citation the provider asks for.
- **LIVE** = anonymous, CORS and range all worked in my test. **BAKE** = must be pre-processed into static assets.

The re-runnable CORS probe is `pipeline/cors-probe.sh` in this repo.

## 1. Findings that change the plan

1. **Pangeo CMIP6 Zarr is CORS-open but its chunking is unusable for maps.** `gs://cmip6` and `s3://cmip6-pds` both return `ACAO: *` with ranges [T]. But GFDL-ESM4 ssp585 `Amon/tas` is shape `[1032,180,288]` with chunks `[862,180,288]`, and chunk `0.0.0` is 107.5 MB (blosc-lz4) [T]. One map costs a 100 MB download, so bake CMIP6.
2. **ARCO-ERA5 is live and current.** Its attributes show `valid_time_stop 2026-09-30`, ERA5T to `2026-12-25`, last updated today [T]. `2m_temperature` is chunked `[1,721,1440]`, about 2.35 MB per hourly global field; it is Zarr v2 despite the `zarr-v3` path [T].
3. **Public GCS buckets without bucket CORS are still readable through the JSON API.** The plain `storage.googleapis.com/<bucket>/…` path for ARCO-ERA5 sends no ACAO. `https://storage.googleapis.com/download/storage/v1/b/<bucket>/o/<url-encoded-object>?alt=media` echoes the Origin and honours Range [T]. It also worked for `weatherbench2` and `ar6-lsl-simulations-public-standard`. This needs a custom zarrita store, about 20 lines.
4. **Many agency files have no CORS** [T]: GISTEMP, HadCRUT, PSMSL, NSIDC Sea Ice Index, FIRMS, Copernicus Climate Pulse, WorldPop, ESA WorldCover S3, Copernicus DEM S3, RCMIP S3, WRI files, WorldClim, GADM. The only "backend" needed is a scheduled GitHub Action that mirrors them into static packs.
5. **The rendering stack moved in 2026** [R]:
   - MapLibre GL JS 6.23.1 is ESM-only; the WebGPU backend is on the roadmap and not shipped [S].
   - deck.gl 10.0.0 was released 2026-12-25 and uses WebGPU by default, with WebGL2 fallback [S].
6. **WebGPU is baseline except Firefox on Linux and Android** [R]. All WebAssembly 3.0 features plus JSPI are in current Chrome 159, Firefox 162 and Safari 27.3 [R].
7. **`COEP: credentialless` is missing in Safari and Firefox Android** [R]. Threads therefore need `require-corp`, and every third-party fetch must be CORS-mode. Host where you control headers.
8. **CMIP7 Fast Track output has started to appear.** ESGF-NG opened for publishing on 2026-05-11. A tracker indexed on 2026-12-09 shows 14 models, 29 of 62 experiments and 647 datasets [S] (https://www.climate-resource.com/tools/esm-model/cmip7-availability). I found no cloud-Zarr mirror. Design the baking pipeline to be CMIP-generation agnostic.

## 2. Part 1: data sources

### 2.1 Observed indicators

| Source | What / format | Licence | Browser access |
|---|---|---|---|
| HadCRUT5 | Current version is 5.2.0.0 [S]; CSV and NetCDF, 5° grid; https://www.metoffice.gov.uk/hadobs/hadcrut5/ | Open Government Licence v3, attribution required [L] | No CORS [T]: BAKE |
| Berkeley Earth | `berkeley-earth-temperature.s3.us-west-1.amazonaws.com/Global/Land_and_Ocean_summary.txt`; 1° gridded NetCDF | **CC BY-NC 4.0** [L]: "for non-commercial use only", https://berkeleyearth.org/data/ | LIVE (real browser, 2027-01-01, [spike 5](../spikes/05-live-data.md)). Usable, **flagged non-commercial**; credit Berkeley Earth. The blended IGCC series, which includes it, is CC BY 4.0 |
| NASA GISTEMP v4 | `data.giss.nasa.gov/gistemp/tabledata_v4/*.csv`; 2° grid | Asks for citation; no licence found [L]: US Government work, may be committed (section 0) | No CORS [T]: BAKE |
| NOAAGlobalTemp v6 | `www.ncei.noaa.gov/data/noaa-global-surface-temperature/v6/access/` | Asks for citation (doi:10.25921/rzxg-p717); no licence found [L]: US Government work, may be committed (section 0). Version 6.0 is marked superseded | LIVE [T] |
| ERA5 via ARCO-ERA5 | `gs://gcp-public-data-arco-era5/ar/full_37-1h-0p25deg-chunk-1.zarr-v3`; 0.25° hourly, 1940 onward, 277 arrays; https://github.com/google-research/arco-era5 | CC BY, per the Climate Data Store entry doi:10.24381/cds.adbb2d47; credit Copernicus [L] | LIVE through the JSON-API route [T] |
| ERA5 coarse | `…/ar/1959-2022-6h-64x32_equiangular_conservative.zarr`, chunks `[100,64,32]` [T] | Same | LIVE via JSON API; good emulator training data |
| Icechunk ERA5 | https://registry.opendata.aws/earthmover-era5/, 1940–2025, quarterly [S] | CC BY 4.0 [L] | UNVERIFIED |
| Copernicus Climate Pulse | `sites.ecmwf.int/data/climatepulse/data/series/era5_daily_series_2t_global.csv`; 1.2 MB, modified today [T] | Copernicus; licence text not read | No ACAO for foreign origins [T]: mirror |
| IGCC 2025 | ESSD 18, 3889 (2026-06-11); https://github.com/ClimateIndicator/data tag `v2026.06.02`; two Zenodo releases, 10.5281/zenodo.20499280 (v2026.06.02) and .20600829 (v2026.06.08) [L] | CC BY 4.0 [L] | LIVE through raw.githubusercontent [T]; pin the tag |
| NOAA GML CO2/CH4, Mauna Loa | `gml.noaa.gov/webdata/ccgg/trends/…` | US Government work, public domain by the laboratory's [disclaimer](https://gml.noaa.gov/about/disclaimer.html) [L]; may be committed (section 0) | Connection reset through my proxy: UNVERIFIED, assume BAKE |
| Ocean heat content | NCEI `…/3M_HEAT_CONTENT/DATA/basin/yearly/h22-w0-2000m.dat` | Asks for citation; no licence found [L] | LIVE [T] |
| Sea level | NASA and AVISO need a login [M]; PSMSL `psmsl.org/data/obtaining/…` | PSMSL asks for a reference; no licence found [L]. NASA and AVISO not read | PSMSL has no CORS [T]: BAKE |
| Sea ice | NSIDC G02135 v4.0, `noaadata.apps.nsidc.org/NOAA/G02135/…csv`, 1.9 MB | No licence found in the user guide or DOI record [L] | No CORS [T]: mirror |

### 2.2 Emissions and energy

| Source | Notes | Browser access |
|---|---|---|
| OWID CO2 | `raw.githubusercontent.com/owid/co2-data/master/owid-co2-data.csv`, 15.2 MB; grapher CSV endpoints; CC BY 4.0 for OWID's own work, while third-party series keep their original terms [L]: check each column used | LIVE [T]; still bake to Parquet |
| Global Carbon Budget 2026 | Published November 2026 [S]; https://globalcarbonbudget.org/ (the old `…data.org` host redirects [T]); CC BY 4.0, doi:10.18160/GCP-2026 [L]. The 2023 edition has its own citation terms instead | BAKE (xlsx) |
| Climate TRACE | `api.climatetrace.org/v6` and `/v7` return `ACAO: *` [T]; API is beta and low-volume; release 5.13.0 covers to September 2026; CC BY 4.0 except for the external datasets it lists, such as EDGAR and FAOSTAT [L]; https://climatetrace.org/data | LIVE for small queries; BAKE asset-level |
| CEDS, EDGAR 2026, PRIMAP-hist | CEDS: CC BY 4.0 [L]. EDGAR: no licence found on its dataset pages [L]. PRIMAP-hist: 2.7 and 2.8 (doi:10.5281/zenodo.22876287, 2026-09-29) are **CC BY-NC-SA 4.0**, usable and **flagged non-commercial**, and anything adapted from them is share-alike; 2.6.1 (doi:10.5281/zenodo.15016289) and 2.5 are CC BY 4.0 [L] | BAKE, pinned to a version: the PRIMAP-hist 2.8 CSV files are 73 to 137 MB |
| Ember; Energy Institute | Ember is CC BY 4.0 [L] and its API needs a key [M]; take EI via OWID `owid/energy-data` | BAKE |

Zenodo returned 429 on every attempt on 2026-12-31. On 2027-01-01 a real browser read 100 bytes of one file by range request ([spike 5](../spikes/05-live-data.md)). Still treat Zenodo as an archive, not a CDN. JRC hosts (`jeodpp.jrc.ec.europa.eu`, GHSL download) redirected to a "temporary unavailability" page [T], which is one more reason to mirror.

### 2.3 Model output and scenarios

| Source | Notes | Browser access |
|---|---|---|
| CMIP6 Pangeo | `storage.googleapis.com/cmip6/`, `cmip6-pds.s3.amazonaws.com/`; the catalogue CSV is 82 MB [T] | CORS works; BAKE for chunking |
| ESGF | ESGF-NG; the ORNL bridge search has no ACAO [T]; CMIP6 closed to new publication 2025-04-07 [S] | BAKE |
| NEX-GDDP-CMIP6 | `nex-gddp-cmip6.s3.us-west-2.amazonaws.com`; 0.25° daily, 1950–2100; NetCDF4 about 245 MB per model, variable and year [T]; COG bucket `nex-gddp-cmip6-cog` [T]; CC0 since September 2022 [S]; https://registry.opendata.aws/nex-gddp-cmip6 | CORS `*` on both [T]; NetCDF needs offline references; BAKE indices |
| Open-Meteo APIs | `climate-api`, `archive-api`; point time series, no key; `ACAO: *` [T] but at times 429 from a shared IP. The data are CC BY 4.0, but the free API is for non-commercial use only, under 10,000 calls a day [L] | LIVE for the climate API (real browser, 2027-01-01, [spike 5](../spikes/05-live-data.md)); `archive-api` not tested there. Usable, **flagged non-commercial**; it answered one run of three, so handle 429 and failed requests |
| IPCC WGI Atlas | https://github.com/IPCC-WG1/Atlas: regional aggregate CSVs; `reference-regions/IPCC-WGI-reference-regions-v4.geojson`, 696 KB; CC BY 4.0 | LIVE [T]; bake anyway |
| AR6 sea-level projections | `gs://ar6-lsl-simulations-public-standard` Zarr; CC BY 4.0, doi:10.5281/zenodo.5914710 [L] | LIVE via JSON API [T]; bake quantiles |
| AR6 Scenarios Database, version 1.1 | [DOI record](https://doi.org/10.5281/zenodo.7197970) [L], read 2027-01-01 (#49). Files restricted. Scientific research and science communication allowed. Redistribution of substantial parts is restricted. Full legal text unverified. | Link only. The owner dropped the subset. |
| SSP database | IIASA `data.ece.iiasa.ac.at`. Registration and terms unverified [M]. | Check the terms before any use |
| RCMIP | `rcmip-protocols-au.s3-ap-southeast-2.amazonaws.com/v5.1.0/…csv`, 48 MB; **CC BY-SA 4.0**, doi:10.5281/zenodo.4589756 [L]: anything adapted from it is share-alike | No CORS [T]: BAKE |
| FaIR calibration | Zenodo `fair-calibrate`, which states CC BY 4.0 but holds RCMIP and CMIP6 forcing values under CC BY-SA 4.0 [L], see `packs/scenarios/README.md`; `fair` 2.3.0 on PyPI (2026-12-30) [R] | BAKE (a few MB) |
| CarbonPlan | `carbonplan-maps.s3.us-west-2.amazonaws.com` demo pyramids LIVE [T]; the Azure account now returns "Public access is not permitted" [T]; OSN path UNVERIFIED | Use as a format reference |
| CHELSA, WorldClim, CORDEX | WorldClim has no CORS [T] and forbids redistribution, besides being non-commercial [L]; CHELSA path changed (403) [T] | BAKE CHELSA; link out for WorldClim |
| Copernicus CDS, Destination Earth | Need an API key or auth | BAKE or skip |
| ML weather weights | ACE2 has 450 M parameters; checkpoints on Hugging Face [S]. I found no browser or ONNX port of ACE2, NeuralGCM, GraphCast or Aurora [S] | Train small emulators instead |

### 2.4 Geography and exposure

| Source | Notes | Browser access |
|---|---|---|
| Natural Earth | Public domain; `raw.githubusercontent.com/nvkelso/natural-earth-vector`, jsDelivr `world-atlas` | LIVE [T]; bundle it |
| geoBoundaries | gbOpen is under licences compatible with CC BY 4.0 or ODbL, recorded per boundary [L]: check each file; `www.geoboundaries.org/api/current/gbOpen/<ISO>/<ADM>/` | LIVE [T] |
| GADM | No redistribution [L], and non-commercial; no CORS [T] | Avoid |
| Overture Maps | Release `2026-12-16.0` at `overturemaps-us-west-2.s3.amazonaws.com/release/…`; six themes [T]; schema v2.0.0 [S]; ODbL and CDLA-P 2.0 by theme [M] | LIVE: `ACAO: *` and exposes ETag, Content-Range, Accept-Ranges [T] |
| OSM basemap | Protomaps daily planet `build.protomaps.com/20261231.pmtiles`, 140.7 GB, no CORS [T]. Source Cooperative mirror `data.source.coop/protomaps/openstreetmap/v4.pmtiles`, 134.8 GB, CORS `*` with range [T]. OpenFreeMap and VersaTiles public tiles have CORS [T] | Extract to your own bucket; the mirror works for development |
| Elevation | Mapzen terrarium and GeoTIFF tiles `s3.amazonaws.com/elevation-tiles-prod/…` LIVE [T]; Mapterhorn `tiles.mapterhorn.com` LIVE [T]; Copernicus DEM S3 has no CORS [T]; FABDEM is BY-NC-SA [M], so it may be used if flagged non-commercial, once its terms have been read | Use terrarium or Mapterhorn |
| Population | WorldPop 1 km tif, 870 MB, CC BY 4.0 [L], no CORS [T]; GHSL (JRC outage); Kontur H3 on HDX, CC BY 4.0 [M] | BAKE to H3 |
| Land cover, Köppen | WorldCover S3 no CORS [T]; Dynamic World is Earth Engine only [M]; Köppen (Beck 2023, CC BY 4.0 [L]) on figshare behind a WAF challenge [T] | BAKE |
| Hydrology, plants, countries | HydroBASINS echoes Origin but ships zip [T]; WRI power plants CSV 12 MB LIVE on GitHub raw [T]; World Bank API LIVE [T]; WDPA is restricted [M] | BAKE except small CSVs |

### 2.5 Hazards

- **IBTrACS v04r01:** NCEI, LIVE [T]; the last-three-years CSV is 12 MB. Asks for citation (doi:10.25921/82ty-9e16); no licence found [L]. It merges records from agencies of several countries, so it is not simply a US Government work. The owner decided on 2027-01-01 that a pack of tracks may be committed, marked unresolved (PLAN section 11, #105).
- **FIRMS:** 24-hour CSV is 852 KB with no CORS [T]. Licence not read: the NASA Earthdata pages refused the request. Settle the terms before mirroring it on a schedule.
- **Aqueduct 4.0:** `files.wri.org/aqueduct/aqueduct-4-0-water-risk-data.zip` is 261 MB with no CORS [T]; CC BY 4.0, per https://github.com/wri/Aqueduct40 [L]. BAKE.
- **JRC flood maps:** licence not read, the JRC catalogue was unavailable. BAKE; current version UNVERIFIED.
- **SPEIbase:** Open Database License (ODbL), which is share-alike [L], https://spei.csic.es/database.html. BAKE; current version UNVERIFIED.
- **ERA5-HEAT/UTCI:** Licence to use Copernicus Products, which allows redistribution with attribution [L]; doi:10.24381/cds.553b7518. BAKE.
- **NOAA SLR viewer:** US only; licence not read. **Climate Central:** proprietary [M]; link out, do not redistribute.

### 2.6 Catalogue and format standards

- **STAC:** Planetary Computer STAC and its anonymous SAS-token endpoint (`/api/sas/v1/token/<collection>`) both return `ACAO: *` [T]. Earth Search (`earth-search.aws.element84.com/v1`) is LIVE [T].
- **Zarr:** zarrita reads v2 and v3 with sharding and has a `ReferenceStore` for kerchunk references [T, README].
- **Icechunk:** `@earthmover/icechunk` 2.6.1 ships a WASM browser build with fetch storage for public repositories and HTTP virtual chunks through a JS callback [T, README].
- **GeoZarr:** still a draft. Its `multiscales`, `geo-proj` and `spatial` conventions are already implemented by `@carbonplan/zarr-layer` [S, T]. Write pyramids with `topozarr` 0.4.4 [R].
- **GeoParquet:** Parquet has had native GEOMETRY and GEOGRAPHY types since format 2.11 (March 2025). GeoParquet 2.0 is at rc.1 or final (sources conflict) [S]. hyparquet decodes both to GeoJSON [T, README].
- **NetCDF4/HDF5 and GRIB:** h5wasm has no HTTP range file system [S]; build references offline. For GRIB, the `gribberish` and `grib` Rust crates exist [R]; browser builds are untested. Prefer Zarr.
- **Relate range cache:** `docs/research/02-spatially-relate-audit.md` says the cache needs exposed `Content-Range` and a strong ETag. Overture and Source Cooperative expose them; `gs://cmip6` exposes neither [T]. Configure your own bucket accordingly.

## 3. Part 2: browser stack

### 3.1 Map and globe rendering

| Library | Version [R] | Notes |
|---|---|---|
| MapLibre GL JS | 6.23.1 | v6.0 shipped July 2026; globe, terrain, sky; experimental `addProjection` from 6.15 for equal-area and polar maps [S] |
| deck.gl | 10.0.0 | GlobeView is stable; Arrow tables and SQL accessors as layer data; `@deck.gl/maplibre` (from 9.4) for overlaid and interleaved modes; 9.4 added hatch patterns in `FillStyleExtension` [S] |
| @carbonplan/zarr-layer | 0.13.0 | MapLibre custom layer; globe to the poles; reprojection; multiscales; accepts an Icechunk store [T, README]. Supersedes @carbonplan/maps 3.6.0 and zarr-gl 0.7.0 |
| @developmentseed/deck.gl-raster, -geotiff, -zarr | 0.10.0 | Client-side COG and Zarr in deck.gl |
| geotiff / maplibre-cog-protocol | 3.0.5 / 0.10.0 | COG reading |
| pmtiles / @protomaps/basemaps | 4.5.0 / 5.7.2 | Static basemap |
| maplibre-contour | 0.2.0 | Contours from DEM tiles |
| Wind and particles | weatherlayers-gl 2026.9.1; maplibre-gl-wind 0.2.4 (MIT); @sakitam-gis/maplibre-wind 2.0.5 (MIT) | weatherlayers-gl is MPL-2.0 or a commercial licence. `@openmeteo/file-reader` is GPL-2.0-only |
| CesiumJS / OpenLayers / three / globe.gl | 1.148.1 / 10.11.0 / 0.188.0 / 2.46.2 | Alternatives; Cesium is 81 MB unpacked |
| Observable Plot / D3 / d3-geo-projection | 0.6.19 / 7.9.2 / 4.0.1 | Static equal-area figures |

Inference, not tested: interleaving deck.gl with MapLibre shares MapLibre's WebGL2 context, so deck's WebGPU path only applies in overlaid or standalone mode.

### 3.2 Array and data access

| Library | Version [R] | Notes |
|---|---|---|
| zarrita / @zarrita/storage | 0.7.8 / 0.2.1 | Primary Zarr reader |
| hyparquet / parquet-wasm / apache-arrow | 1.35.4 / 0.9.0 / 21.2.0 | hyparquet is 318 KB of pure JS; parquet-wasm is 16 MB unpacked |
| DuckDB-WASM | 1.33.1-dev57.0 (June 2026) | 149 MB unpacked across builds; JS HTTP layer needs CORS; spatial loads on demand [S]. Comparison point only |
| @geoarrow/geoarrow-js; @geoarrow/deck.gl-layers | 0.3.3; 0.3.2 | deck v10 takes GeoArrow natively |
| h5wasm / netcdfjs / gdal3.js | 0.11.1 / 4.0.0 / 2.8.1 | netcdfjs is NetCDF-3 only [M]; gdal3.js is stale (2024), 42 MB, LGPL |
| proj4 / h3-js / @turf/turf / flatgeobuf | 2.23.1 / 4.5.0 / 7.5.1 / 4.8.0 | — |
| s2js / healpix-ts | 1.44.0 / 1.1.0 | Other grids |
| Rust crates for WASM | geo 0.34.0, h3o 0.12.0, proj4rs 0.3.1, zarrs 0.23.15, icechunk 2.6.1, parquet and arrow 60.3.0, geoarrow 0.10.0, flatgeobuf 7.2.0, pmtiles 0.28.1, rstar 0.14.0, tiff 0.11.3, netcdf3 0.6.1 | Prefer these over JS equivalents inside the Relate workers |

### 3.3 Compute

**WebGPU** [R, plus the gpuweb status wiki edited 2026-10-02: https://github.com/gpuweb/gpuweb/wiki/Implementation-Status]

| Browser | Status |
|---|---|
| Chrome/Edge desktop | Shipped since 113; Linux from 144, Intel Gen12+ only |
| Chrome Android | Shipped since 121 (Android 12+) |
| Safari macOS/iOS | Shipped since 26 |
| Firefox | Windows since 141; Apple-silicon macOS since 145/147; no Linux, Intel Mac or Android |

- WGSL has f32, i32, u32, and f16 with the `shader-f16` feature; there is no f64. Spec default limits include a 128 MiB storage-buffer binding and an 8192-pixel 2D texture [M]. Request higher limits and keep a WASM fallback.
- Rust: wgpu 31.0.1, Burn 0.22.1, candle-core 0.11.1, tract-onnx 0.23.12 [R].
- JS inference: onnxruntime-web 1.31.1, @huggingface/transformers 4.4.0 [R].
- WebNN is behind a flag in Chrome [R]; an origin trial ran in Chrome 146–148; Firefox is implementing; nothing from Safari [S]. Do not depend on it.

**WebAssembly features** [R]

| Feature | Chrome | Firefox | Safari |
|---|---|---|---|
| SIMD | 91 | 89 | 16.4 |
| Threads | 74 | 79 | 15.2 |
| Exception handling | 95 | 100 | 15.2 |
| memory64 | 133 | 134 | 27.3 (2026-12-14) |
| JSPI | 137 | 153 | 27 |
| Relaxed SIMD | 114 | 146 | 27.3 |

- The component model is not native in browsers; `jco` 1.44.0 transpiles and calls browser support experimental [S].
- Tooling: wasm-bindgen 0.2.132 (released today) and wasm-pack 0.15.2 (2026-12-16) are maintained after the 2025 rustwasm-org sunset. wasm-bindgen-rayon is 1.3.0 (2024) [R].

**Cross-origin isolation** [R]
- `credentialless` works in Chrome 96+ and Firefox 119+ desktop only.
- GitHub Pages cannot set headers; `coi-serviceworker` 0.1.7 (2023) is the workaround.
- Under `require-corp`, CORS-mode fetches to ACAO buckets still work [M].

**Storage and workers** [R]
- OPFS `createSyncAccessHandle` works in dedicated workers in Chrome 102, Firefox 111 and Safari 15.2; Safari gained `createWritable` only in 26.
- Web Locks, BroadcastChannel, Compression Streams and OffscreenCanvas are baseline.
- Quotas and Safari's 7-day eviction for non-installed sites are from memory [M]; call `navigator.storage.persist()`.
- Comlink 4.4.2 (2024) is stable.
- One worker per Relate store isolates the wasm32 memory ceiling the Relate audit flags.

### 3.4 Application, charts and cartography

- **Frameworks** [R]: Svelte 5.64.0, SvelteKit 3.7.1, React 19.3.1, Vite 8.4.6, Solid 2.0.6. Bindings: svelte-maplibre-gl 2.4.2, @vis.gl/react-maplibre 8.2.0. deck.gl v10's React renderer requires React 19 [S].
- **Charts** [R]: Observable Plot 0.6.19, uPlot 1.6.32 (large time series), ECharts 6.1.0, Vega-Lite 6.6.0, Mosaic vgplot 0.37.0 (assumes DuckDB).
- **Tours** [R]: scrollama 3.2.0, driver.js 1.14.0 (MIT). shepherd.js 16 is AGPL-3.0; avoid it.
- **Lab mode** [R]: Observable Notebook Kit 2.12.1, Observable Framework 1.13.4, marimo 0.26.1, JupyterLite 0.9.0, Pyodide 314.0.8.
- **Cartography** [M]:
  - Use Crameri colour maps (`vik`, `batlow`), cmocean, and the IPCC palettes at https://github.com/IPCC-WG1/colormaps.
  - Use diverging maps centred on zero for anomalies, sequential for absolutes, and never rainbow.
  - AR6 marks model agreement with hatching: the simple approach hatches where under 80% of models agree on sign; the advanced approach distinguishes robust signal, no robust signal and conflicting signal.
  - Use equal-area projections for global statistics.
  - Test for colour-vision deficiency and give every map a text or table alternative.

### 3.5 Explainer LLM

@mlc-ai/web-llm 0.2.89 and transformers.js 4.4.0 [R] run small models on WebGPU, but they need multi-GB downloads and are weaker than hosted models. Make bring-your-own-key the default explainer, with tool calls into the Relate stores, and offer the local model as an option.

## 4. Part 3: recommended stack and data packaging

### 4.1 Stack

- **Shell:** SvelteKit 3 with adapter-static, Vite 8 and TypeScript. Use React 19 instead only if you want deck.gl v10's React renderer.
- **Map:** MapLibre GL JS 6.x with the globe as default and `addProjection` Equal Earth for analysis views. Protomaps PMTiles for the basemap, Mapterhorn or terrarium for terrain, `@carbonplan/zarr-layer` for rasters.
- **Overlays:** deck.gl for H3, arcs, trips and particles. Pin 9.4 at first and move to 10.x after a few patch releases, since 10.0.0 is six days old.
- **Compute:** Rust to WASM with wasm-bindgen. Build a single-threaded baseline and a separate threads build behind feature detection. Use wgpu or raw WGSL compute for gridded kernels with a WASM-SIMD fallback, which Firefox on Linux and Android needs.
- **Emulators:** ONNX Runtime Web or Burn for small learned emulators of 50 MB or less.
- **Data plane:** one dedicated worker per Relate store with OPFS, Comlink RPC, Web Locks for single-writer ownership and BroadcastChannel for run events. zarrita and hyparquet (or Rust zarrs and parquet) feed typed arrays. Use Arrow IPC between workers and deck.gl.
- **Charts:** Observable Plot plus uPlot.

### 4.2 Live versus baked

**Read live** (verified CORS):
- ARCO-ERA5 hourly fields, via the JSON-API store.
- Overture GeoParquet, with bbox-pruned row groups.
- geoBoundaries API, Climate TRACE API.
- NCEI: NOAAGlobalTemp, ocean heat content, IBTrACS recent.
- OWID and GitHub-raw CSVs.
- Terrain tiles; Earth Search and Planetary Computer STAC; NEX-GDDP COGs.
- **Non-commercial use only:** Berkeley Earth's summary series (CC BY-NC 4.0) and the free Open-Meteo climate API (data CC BY 4.0).

No licence was found for the three NCEI sources (they ask for citation). NOAAGlobalTemp may be committed under the exception in the legend (section 0). Ocean heat content is a NOAA series too, but the decision does not name it: ask the owner before committing it. IBTrACS may be committed by the owner's decision of 2027-01-01, marked unresolved (#105).

How a licence is labelled, and the class of every source the probe reads, is in [features/data-licences.md](../features/data-licences.md).

**Bake everything else.** The sizes below are my estimates, not measurements.

| Pack | Contents | Format | Estimated size |
|---|---|---|---|
| `indicators` | Global temperature (several datasets; Berkeley Earth flagged non-commercial), CO2/CH4/N2O, ocean heat, sea level, sea ice, IGCC, GCB global; nightly refresh | Parquet (zstd) plus JSON manifest | under 3 MB |
| `emissions-energy` | OWID CO2 and energy, PRIMAP-hist (2.8 flagged non-commercial, or 2.6.1 under CC BY 4.0), Ember, Climate TRACE country and sector | Parquet, sorted by ISO3 and year | 10–25 MB |
| `scenarios-scm` | RCMIP SSP emissions, concentrations and forcing (CC BY-SA 4.0) and FaIR posterior | Parquet | 20–40 MB |
| `cmip6-gwl` | Ensemble p10/p50/p90 and sign agreement for about six variables, by warming level (1.5, 2, 3, 4 °C) and season, 1° | Zarr v3, int16 scale/offset, zstd, sharded, 2-level multiscales, `proj:`/`spatial:` attributes | 30–60 MB |
| `cmip6-time` | Annual anomalies 1850–2100 by SSP at 2°, written twice: map-chunked `[10,90,180]` and series-chunked `[251,15,15]` | Zarr v3 sharded | about 50 MB |
| `era5-clim` | Monthly 1940–2026 temperature and precipitation at 1°, plus 1991–2020 normals at 0.25° | Zarr v3 with pyramids | 80–120 MB |
| `downscaled-indices` | NEX-GDDP-CMIP6 0.25° indices (hot days, wet-bulb, Rx1day, CDD and others) by warming level, ensemble quantiles, land only | Zarr v3 with 3–4 level pyramid | 50–100 MB |
| `basemap` | Protomaps world z0–6, regional extracts on demand; Natural Earth 50 m; AR6 regions | PMTiles, TopoJSON | 60–100 MB |
| `exposure` | Population on H3 res 5 (and 6), city centres, power plants, basins | GeoParquet, PMTiles | 30–120 MB |
| `hazards` | Aqueduct flood depths, IBTrACS tracks (marked unresolved, #105), AR6 sea-level quantiles, Köppen now and future, FIRMS rolling (once its terms are settled) | COG or raster PMTiles, GeoParquet | 100–200 MB |

Chunk rules: keep compressed chunks at about 0.25–1 MB, use shards of 50–200 MB, and prefer zstd. Lazy-load each pack; the first paint should need only `indicators`, the world basemap and the coarsest `cmip6-gwl` level, under about 5 MB.

### 4.3 Hosting

| Host | Limits | Verdict |
|---|---|---|
| GitHub Pages | 1 GB site, 100 GB/month soft bandwidth [S]; no custom headers | Fine for the app and small packs; needs `coi-serviceworker` for threads |
| Cloudflare Pages plus R2 | R2 free tier is 10 GB with zero egress; `r2.dev` is rate-limited so use a custom domain [S]; Pages `_headers` and its 25 MiB per-file cap are from memory [M] | **Recommended.** Set COOP/COEP on the app; on R2 set CORS `*`, expose `Content-Range, ETag, Accept-Ranges, Content-Length`, and use immutable versioned paths |
| Source Cooperative | CORS `*` with all headers exposed [T]; application-based | Good public mirror for the open packs |
| Hugging Face datasets | Echoes Origin, range through a redirect [T]; quotas UNVERIFIED | Secondary mirror and model weights |
| Zenodo | Rate-limited; one file read in a real browser on 2027-01-01 | DOI archive of each pack release only |

### 4.4 Preprocessing toolchain

Versions are from PyPI [R]:
- **Core:** xarray 2026.12.0, zarr-python 3.5.0, icechunk 2.6.1, virtualizarr 2.9.0, obstore 0.12.1.
- **Catalogues:** intake-esm 2025.12.12 for the Pangeo CMIP6 catalogue.
- **Regridding and regions:** xesmf 0.9.2 or xarray-regrid 0.4.2; regionmask 0.13.0 for AR6 regions.
- **Pyramids:** topozarr 0.4.4 (ndpyramid 0.4.0 is from 2024 and legacy); geozarr-toolkit 0.1.2 to validate.
- **Raster:** rio-cogeo 7.0.4, rasterio 1.5.2, rioxarray 0.25.3.
- **Vector and tiles:** geopandas 1.2.1, duckdb 2.0.1 with spatial, h3 4.5.1; tippecanoe and the `pmtiles` CLI (`pmtiles extract`).
- **Scenarios:** pyam-iamc 4.1.0, fair 2.3.0.
- **Keyed sources:** cdsapi 0.7.7 and earthkit-data 1.4.0, run in CI with secrets.

Run it as GitHub Actions: a nightly job for indicators and FIRMS, a quarterly job for gridded packs. Each job writes `manifest.json` with source URL, version or DOI, licence, sha256 and attribution, then uploads to R2 and Source Cooperative.

### 4.5 Implications for spatially-relate

These follow from the gaps in `docs/research/02-spatially-relate-audit.md`:
- An n-dimensional chunked raster type with a time axis, plus Zarr v3 and COG range readers.
- A pluggable URL rewriter, for the GCS JSON-API route.
- Zonal statistics from a grid onto H3 cells, AR6 regions or admin polygons, written to the graph.
- H3 polygon fill and `PARENT` edges.
- Arrow IPC or GeoArrow result transport instead of JSON.
- Pack manifests carrying licence and provenance.

### 4.6 Still unverified

- NOAA GML CORS.
- Current versions of CEDS, EDGAR, SPEIbase, GEBCO and GHSL.
- Contents of the NEX-GDDP COG bucket.
- CarbonPlan's OSN paths.
- The Overture PMTiles path for the December release.
- Hugging Face quotas and the Cloudflare Pages file cap.
- Storage quota figures and WebGPU limit numbers.
- Licences marked [M] above, and those with "no licence found" or "not read".
- Real-browser preflight behaviour for Range requests.
- deck.gl v10 interleaving with MapLibre under WebGPU.
