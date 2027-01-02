# Browser-runnable climate models: feasibility survey (as of 2026-12-31)

**Legend.** ✔ = checked against a source this session. (K) = from background knowledge, not re-checked. **UNVERIFIED** = could not be confirmed. All browser-cost figures are my estimates unless a source is given. Port difficulty: S ≈ days, M ≈ 1–3 weeks, L ≈ 1–2 months, XL ≈ a quarter or more, or research-grade.

**Three findings that change the plan**

1. **RSCM** is a Rust reduced-complexity framework, Apache-2.0, with a **port of FaIR v2.2.5** (ensemble runs, conversion from a configured `fair.FAIR`) plus MAGICC7 components validated against MAGICC 7.5.3 ✔. It has Python bindings and no WASM target mentioned, but it is the obvious base for `wasm32`. https://github.com/lewisjared/rscm
2. **hector-wasm** is an Emscripten build of Hector 2.5.0 that runs in under 1 s per scenario in the browser ✔. It is AGPL-3.0 and was last pushed in 2024. https://github.com/frnsys/hector-wasm
3. **I found no browser FaIR, no WebGPU GCM and no WASM SPEEDY.** The searches were not exhaustive (GitHub repo search returned nothing for most multi-word queries), so treat this as "none surfaced". The closest prior art:
   - En-ROADS (Vensim → C → WASM via SDEverywhere) ✔
   - Deluge (WGSL local-inertial flood solver) ✔ https://devpost.com/software/deluge
   - Celeris-WebGPU (Boussinesq coastal waves) ✔ https://github.com/cwedk/celeris
   - NCAR MUSICA's JavaScript live demo (appeared in search results; not opened) https://musica.readthedocs.io/en/latest/user_guide/javascript/demo.html
   - "Zero" (WebGPU globe reading ECMWF open data, visualisation only) ✔ https://forum.ecmwf.int/t/zero-browser-based-ifs-visualization-using-ecmwf-open-data/14616

---

## A. Global simple and reduced-complexity models

| Model | Computes / standing | Size | Language, licence, repo | Web ports | Calibration data | Browser cost | Port |
|---|---|---|---|---|---|---|---|
| **FaIR v2.2** | Emissions → concentrations → ERF → GMST. Successor to FaIR v1.6.2, which AR6 used beside MAGICC v7.5.3; v2.2 came out in 2024, after AR6. | Around 50–60 species (K). Four-pool gas cycle with state-dependent lifetime scaling; forcing for CO₂/CH₄/N₂O; aerosol ari/aci; 3-layer stochastic energy balance; annual step, 1750–2100+. | Python, Apache-2.0 ✔ https://github.com/OMS-NetZero/FAIR. Papers: https://gmd.copernicus.org/articles/14/3007/2021/ and https://gmd.copernicus.org/articles/17/8569/2024/ | None found. RSCM Rust port exists ✔. | fair-calibrate on Zenodo, CC BY 4.0 ✔ (details below). | Rust/WASM: roughly 0.1 ms per member-scenario, so a full ensemble in about 0.1–0.3 s on one thread (estimate). | **S–M** via RSCM; M for a clean-room port. |
| **MAGICC 7** | Same scope plus upwelling-diffusion ocean, permafrost, sea level. AR6 workhorse. | Fortran. | 7.5.3 binary CC BY 4.0; AR6 probabilistic set CC BY-NC; live.magicc.org non-commercial; 7.6+ developed openly on GitLab, licence not confirmed ✔ https://magicc.org/download/magicc7 | Server-side only. | AR6 600-member set is non-commercial. | — | Do not port. Use RSCM's MAGICC7 components if needed (L). |
| **Hector v3** | Carbon cycle with ocean chemistry, forcing, diffusive ocean heat. AR6-era RCMIP participant. | C++, ODE solver, annual output. | GPL-3.0 ✔ https://github.com/JGCRI/hector | hector-wasm ✔; hectorui is a server-side R Shiny app ✔ https://joss.theoj.org/papers/10.21105/joss.02782 | Matilda parameter sets (K). | About 0.5–1 s per run ✔ (old version). | S to rebuild with Emscripten. GPL/AGPL is copyleft. |
| **CICERO-SCM** | Used in AR6 WG3. Upwelling-diffusion ocean. | Python. | Apache-2.0 ✔ https://github.com/ciceroOslo/ciceroscm | None. | In repo. | ms. | M. Low marginal value after FaIR. |
| **OSCAR v3** | Regionalised land carbon and land-use bookkeeping. | Python/xarray, heavier. | CeCILL (K, **UNVERIFIED**). | None. | — | Seconds. | L. Skip. |
| **MCE, EMGC** | Small impulse-response model; regression model. | — | **UNVERIFIED** licences and repos. | — | — | — | Skip. |
| **GREB / Monash model** | Global 3.75° (96×48) energy balance with three layers; process switches. Peer-reviewed teaching model. | Fortran, about 1–2 simulated years per second natively ✔ https://users.monash.edu.au/~dietmard/content/GREB/code.html. 12-hour step (K). | Code: github christianstassen/greb-official; **licence UNVERIFIED**. | The Monash web tool serves a database of 1,300+ pre-run experiments rather than running live ✔ https://gmd.copernicus.org/articles/12/2155/2019/ | Climatology input fields ship with the code. | About 1 simulated year per second in WASM (estimate). | **M** (a few thousand lines; rewrite in Rust or WGSL). Best "spatial physics" value. |
| **Two-layer energy balance** (Geoffroy/Held) | GMST from forcing; explains TCR vs ECS. | 2 ODEs. | Trivial. | — | Per-ESM CMIP6 fits from the Geoffroy-style literature (K). | µs. | S |
| **0-D / 1-D Budyko–Sellers** | Ice-albedo feedback, snowball hysteresis. | About 90 latitude bands, implicit diffusion. | Reference: climlab, MIT ✔ https://github.com/climlab/climlab | — | None. | Under 1 ms per step. | S |
| **Daisyworld; Stommel 2-box / Rahmstorf AMOC; Lorenz-63/84/96** | Feedback, tipping, bistability, predictability. | 2–40 ODEs. | Textbook. https://github.com/JuliaDynamics/ConceptualClimateModels.jl (MIT ✔) is a good equation catalogue. | Several small JS demos. | None. | µs; 10⁵-member ensembles on WebGPU. | S |
| **Carbon box models** (Bern impulse response, BEAM) | Airborne fraction, ocean carbonate chemistry. | 4 exponentials / 3 boxes. | From papers (Joos 2013; Glotter 2014) (K). | — | Published coefficients. | µs. | S |
| **Radiative-convective** | Vertical temperature profile, forcing, water-vapour feedback. | 30–100 levels. | climlab MIT ✔ (its RRTMG/CAM3/Emanuel schemes are Fortran: https://github.com/climlab/climlab-rrtmg). konrad: **UNVERIFIED**. | UChicago "Run This Model" is browser-interactive ✔ https://climatemodels.uchicago.edu/; much of it is server-side (K). | Grey or band model: none. Correlated-k: tables, MBs. | Grey/band: ms. RRTMG in WASM: tens of ms per column. | Grey/band **S**; RRTMG via Fortran→WASM **L**. |
| **Line-by-line demo** | CO₂ 15 µm band saturation and the log law. | 10⁴–10⁵ lines, Voigt sum on WebGPU. | Needs HITRAN lines; **redistribution terms UNVERIFIED**. | — | Line subset, a few MB. | Seconds on GPU. | M (stretch). |
| **Shallow-water / barotropic vorticity on the sphere** | Rossby waves, jets, instability. | T42–T85 spectral or a 256×128+ grid. | SpeedyWeather.jl has both, EUPL-1.2 ✔. | None found on the sphere. | Orography optional. | Real-time. | **M** |
| **SPEEDY / SpeedyWeather primitive equations** | Real 3-D atmosphere with simplified physics. Research-grade intermediate GCM. | T30–T32, 8 levels. | speedy.f90 (licence shows as "other") https://github.com/samhatfield/speedy.f90; SpeedyWeather.jl reports about **1,400 simulated years per day natively at T32L8** ✔ https://github.com/SpeedyWeather/SpeedyWeather.jl | None. | Boundary files: SpeedyWeatherAssets. | About 1 simulated year per minute natively; expect 2–5 minutes per year in WASM (estimate). | **XL** |
| **PlaSim, Isca, Veros** | Fuller GCMs / ocean. | PlaSim is Fortran; Isca is GFDL FMS; Veros is Python/JAX, GPL-3 ✔. | — | None. | — | — | **Not feasible** as ports. |
| **Build Your Own Earth** | Pre-computed GCM runs (K). | — | — | Web. | — | — | Use as a pattern: ship a pre-run library. |

**FaIR calibration assets** (all CC BY 4.0 ✔)

- **v1.4.1**: FaIR 2.1.3, AR6-consistent, **841 members**, `calibrated_constrained_parameters.csv` is 755 kB. https://zenodo.org/records/10566813
- **v1.6.1** (published 2026-10-07): fair 2.2.4, CMIP7 historical forcings, **500-member** posterior per the record page; CSV 820 kB plus `species_configs_properties.csv` (15 kB), CMIP7 historical emissions (98 kB), and solar/volcanic/land-use forcing files. https://zenodo.org/records/10566646/latest
- One search summary gave 841 members for v1.6, which conflicts with the record page. Check before hard-coding.
- The record warns that the newest calibration is not always the right one; a search summary of the v1.4.5 record says v1.4.0 is recommended for AR6/CMIP6-style scenarios (not opened directly).
- Total runtime bundle is under 2 MB.
- Scenario inputs: RCMIP protocol files https://zenodo.org/records/4589756. An RCMIP phase 3 protocol appeared in 2026: https://zenodo.org/records/20430630.

**Honest verdict on GCMs.** Shallow-water on the sphere is clearly feasible. GREB is feasible and high value. A SPEEDY-class model is feasible only as a dedicated XL project giving "watch a year of weather in a few minutes", not interactive climate sensitivity experiments. Everything larger should be pre-computed.

---

## B. Spatial emulators and pattern scaling

| Approach | What it gives | Standing | Code | Browser cost | Assets | Port |
|---|---|---|---|---|---|---|
| **Linear pattern scaling** | Local field = baseline + pattern × ΔGMST. | Standard. A linear-regression emulator beat the 100M-parameter ClimaX on 3 of 4 ClimateBench variables; deep learning helps only for local rainfall when trained on large ensembles ✔ https://arxiv.org/abs/2408.05288 | https://github.com/blutjens/climate-emulator (CC BY 4.0 ✔), https://github.com/duncanwp/ClimateBench (MIT ✔) | One multiply-add per pixel in a shader. | See sizing below. | **S** runtime; offline pipeline M. |
| **Warming-level maps** (IPCC Atlas method) | Multi-model mean and spread of 20-year windows at +1.5/2/3/4 °C. | AR6 WG1 Atlas. | The Atlas repo provides warming-level crossing-year tables and reference regions ✔ (via mirror) https://github.com/gutierjm/Atlas, https://arxiv.org/abs/2204.14245. Licence not confirmed. | Texture blend. | 4 levels × variables × seasons, tens of MB. | **S** |
| **MESMER / -M / -X** | Per-ESM forced response plus spatially correlated variability; monthly; extremes. | Published emulator family. | GPL-3.0 ✔ https://github.com/MESMER-group/mesmer | Sampling: matrix-vector multiply per year, ms. | Per ESM: regression coefficients plus localised covariance. Dense Cholesky for about 3,000 land cells is about 36 MB; truncated EOFs cut this to 2–5 MB (estimate). Bundle sizes **UNVERIFIED**. | **M–L** |
| **STITCHES** | Stitches archive windows matched on GMST trajectory. | JGCRI. | JGCRI/stitches (K). | Matching is cheap; the archive pull is not. | Requires the CMIP6 archive. | **L** — poor fit. |
| **Linear response / Green's-function emulators** | Spatial response to regional aerosol or greenhouse-gas impulses. | Active research; repo seen: cbwomack/Emulator_Training_Data. Details **UNVERIFIED**. | — | Convolution, ms. | Kernels per forcing region, MBs. | M (v2). |
| **ML emulators** | Autoregressive atmosphere. | ACE2 is about 450M parameters per a secondary source (about 1.8 GB at f32) https://github.com/ai2cm/ace (Apache-2.0 ✔); NeuralGCM is JAX with a physics core https://github.com/neuralgcm/neuralgcm (Apache-2.0 ✔); LUCIE trains in 2.4 h on one GPU, parameter count **UNVERIFIED**. | ONNX Runtime Web with WebGPU. | Not interactive at these sizes. | 0.4–2 GB. | **XL** — not recommended. |

**Pattern asset sizing.** A 1° global field is 64,800 cells: about 130 kB as int16, 30–60 kB compressed. Multi-model median plus 10th and 90th percentiles × 6 variables × 17 time slices (12 months, 4 seasons, annual) ≈ 40 MB raw, about 12–15 MB compressed. A per-ESM option at 2.5° is about 2 MB per model. Source data: CMIP6 (licence terms vary by model ✔ https://pcmdi.llnl.gov/CMIP6/TermsOfUse/TermsOfUse6-2.html).

A practical ML niche is a small (<20 MB) network you train yourself for super-resolution or pattern residuals.

---

## C. Integrated assessment and system dynamics

| Model | Computes / standing | Size | Code and licence | Browser cost | Port |
|---|---|---|---|---|---|
| **DICE-2016R / DICE-2023** | Optimal growth with climate damages; social cost of carbon. Canonical benchmark. | About 20 equations, 5-year steps; an optimisation over roughly 160 control variables (K). | Official GAMS/Excel licence **UNVERIFIED**. Ports: DICEModel.jl (MIT ✔) https://github.com/sylvaticus/DICEModel.jl; DICE.jl (MIT ✔) https://github.com/Libbum/DICE.jl; a Python DICE-2023 based on the original code ✔ https://ivo-welch.info/research/dice/README.html | Simulation with fixed policy: µs. Optimisation: 0.1–2 s (estimate). | **S** simulation, **M** optimiser. |
| **FUND, PAGE** | Regional and sectoral damages; Stern-style uncertainty. | 16 regions / 8 regions. | MimiFUND.jl, MimiPAGE2020.jl — MIT ✔ https://github.com/fund-model/MimiFUND.jl, https://github.com/openmodels/MimiPAGE2020.jl | ms; Monte Carlo in seconds. | M / M–L. |
| **GIVE** | FaIR plus sea level plus sectoral damages with probabilistic socio-economics; basis of the EPA ~$190/t figure (K). | Large; coastal module is heavy. | MimiGIVE.jl, MIT ✔ https://github.com/rffscghg/MimiGIVE.jl | Full model impractical. | **XL**. Build "GIVE-lite" (FaIR pulse + damage functions + Ramsey discounting) as **M**. |
| **En-ROADS / C-ROADS** | Energy-economy-climate policy simulator. | Large Vensim model. | **Model files are proprietary (licensable)**; technical reference with an equation viewer is CC BY 4.0 ✔ https://docs.climateinteractive.org/projects/en-roads-reference-guide/en/latest/. The toolchain **SDEverywhere** is MIT ✔ https://github.com/climateinteractive/SDEverywhere | Sub-second. | Cannot ship the model. Reuse the toolchain. |
| **World3 / World3-03** | Limits to Growth. | Roughly 150–300 equations, dt 0.5 yr (K). | PyWorld3 (CeCILL 2.1 ✔) https://github.com/cvanwynsberghe/pyworld3; WorldDynamics.jl (MIT ✔); TypeScript ports serroba/world3 (GPL-3 ✔) and dasmirlan/New-World3 (MIT ✔, unvetted). | Estimate under 5 ms. The [World3 1974 run](../features/world3.md#timing) took a median 5.15 ms in Chromium on 2 January 2027. | **S** |
| **Earth4All** | 2022 successor: inequality, wellbeing, energy, climate. | Vensim. | Earth4All.jl, MIT ✔, includes the Vensim source https://github.com/worlddynamics/Earth4All.jl. Check the Vensim file's own terms. | ms. | **S–M** via SDEverywhere or a hand port. |
| **Kaya decomposition, stock-turnover, abatement curves, carbon-budget allocation** | Drivers, inertia, equity. | Algebra and cohort arrays. | Own code. Data: Global Carbon Budget, PRIMAP-hist, Our World in Data, AR6 remaining budgets (K). IEA data is licence-restricted. | µs. | **S** |

---

## D. Local and regional impact models

| Model | Method | Data and licence | Browser cost | Port |
|---|---|---|---|---|
| **Sea-level rise + bathtub inundation** | Priority-flood from ocean cells gives each cell the lowest water level at which it connects to the sea; the slider is then a threshold. Add tide datum and return-level offsets. | AR6 projections, CC BY 4.0, 18.9 GB full ✔ https://doi.org/10.5281/zenodo.5914710; a 1° quantile subset is a few MB. DEMs: Copernicus GLO-30 (free with attribution; two-country exception ✔); **FABDEM is CC BY-NC-SA 4.0** ✔; **CoastalDEM is a paid licence** ✔; **DeltaDTM is CC BY 4.0** per its data paper ✔ https://www.nature.com/articles/s41597-024-03091-9 | 16M-cell tile: 0.1–0.5 s once, then instant (estimate). For made-up coastal terrain the native and Chromium medians were 1.7 s and 3.3 s on a busy 4-core machine, and 1.95 s and 2.81 s on an otherwise idle VM. A new level on that VM took 29 ms in the worker ([wdm-inundation](../../crates/wdm-inundation/README.md#time-and-memory)). | **S–M** |
| **Flood** | HAND (flow direction, accumulation, height above nearest drainage); 2-D local-inertial solver on WebGPU; rain-on-grid. | DEM; rainfall intensity curves; land cover. Reference code: LISFLOOD-FP (GPL-3 ✔), SFINCS (GPL-3 ✔), whitebox-tools (Rust, MIT ✔). | HAND 1–5 s per tile; solver real-time at 1–4k². Deluge reports 0.92% flooded-area difference and 6 cm median depth error against a 4096² reference ✔. | HAND **M**; solver **M–L** |
| **Urban heat island** | Slab surface energy balance per land-cover fraction, or land-surface-temperature regression. SUEWS is MPL-2.0 ✔ but heavy. | Land cover, Landsat temperature, building height. | ms per tile. | **M** |
| **Heat stress** | Wet-bulb (Stull, Davies-Jones), WBGT, UTCI polynomial, Humidex, Heat Index. | T, humidity, wind, radiation. Libraries: thermofeel (Apache-2.0 ✔), pythermalcomfort (MIT ✔), **jsthermalcomfort** (JS, MIT ✔) https://github.com/FedericoTartarini/jsthermalcomfort, a Rust port NairAssoc/thermalcomfort (MIT ✔). | Per-pixel shader. | **S** |
| **Degree days / energy demand** | HDD/CDD from daily T. | Daily series. | Trivial. | S |
| **Water balance** | Thornthwaite or Penman-Monteith evapotranspiration, bucket, GR4J (4 parameters), degree-day snow. | Daily P, T. Reimplement GR4J from the paper rather than a GPL package. | 100 years daily in under 1 ms. | S |
| **Drought (SPI/SPEI)** | Gamma / log-logistic fits, rolling sums. | Monthly P, evapotranspiration. Reference: climate_indices (BSD-3 ✔). | ms per cell. | S–M |
| **Fire weather and spread** | Canadian FWI equations; Rothermel with cellular automaton or minimum travel time. | Noon weather; fuels and slope (LANDFIRE is US-only (K)). **cffdrs-ng is C, MPL-2.0** ✔ https://github.com/nrcan-cfs-fire/cffdrs-ng; Cell2Fire GPL-3 ✔. | FWI trivial; spread real-time on GPU. | FWI **S**; spread **M–L** |
| **Crop yield** | Growing-degree-days with heat-kill and water-stress response; AquaCrop-OSPy (Apache-2.0 ✔) as reference; published polynomial crop-model emulators in CO₂/T/water/N (**UNVERIFIED**). | Crop calendars, soils. | ms. | Degree-day **S**; AquaCrop-lite **L** |
| **Glaciers** | Degree-day mass balance on elevation bands with volume–area scaling, or pre-computed projections by warming level. OGGM is BSD-3 ✔. | Glacier outlines and hypsometry (K). | ms. | **M** |
| **Permafrost** | Stefan or Kudryavtsev active-layer depth. | Air temperature, snow, soil. | Trivial. | S |
| **Köppen-Geiger reclassification; climate analogs** | Rule tree on 12 monthly T/P; nearest climate in normalised space. | Baseline climatology plus pattern deltas. | Shader; brute-force analog search over ~250k cells in 10–50 ms. | **S / S–M** |
| **Air-quality co-benefits** | Emissions → PM2.5 via source-receptor matrices → mortality. | Matrix and licence terms **UNVERIFIED**. | ms. | M (data-limited) |
| **Risk (CLIMADA-style)** | Impact = exposure × damage function(hazard); exceedance curves. CLIMADA is GPL-3 ✔ — reimplement the algebra. | Hazard sets, exposure, damage functions. | Sparse multiply, ms–s. | Engine **S–M**; data L |
| **Extreme-value statistics** | GEV fits; non-stationary GEV with GMST covariate for risk ratios and return-period shifts; bootstrap. Reference: pyextremes (MIT ✔). | Annual maxima. | Fit under 10 ms; 1,000 bootstraps under 2 s in a worker. | **S–M** |
| **Bias correction / downscaling** | Quantile delta mapping. Reference: xclim (Apache-2.0 ✔). | Observed plus model daily series. Open-Meteo Climate API offers downscaled CMIP6 daily data to 2050 under CC BY 4.0; resolution is "up to 20 km" per its docs ✔ https://open-meteo.com/en/docs/climate-api | ms per site. | **S** |
| **Tropical-cyclone wind / surge** | Holland wind profile along tracks; surge needs a 2-D solver with wind stress. | Track data (K). | Wind: ms. | Wind **S**; surge **L** |

---

## E. Existing tools worth learning from

| Tool | What to copy | Tech |
|---|---|---|
| En-ROADS / C-ROADS | Slider → instant result; strong documentation. | Vensim → C → WASM ✔ |
| IPCC WG1 Interactive Atlas; Copernicus Interactive Climate Atlas | Warming-level and time-slice toggle; reference regions; robustness hatching. | Server-rendered (K) |
| Climate Central screening tool; NOAA Sea Level Rise Viewer | Connectivity-aware bathtub; plain uncertainty language. | Pre-rendered tiles (K) |
| NASA Sea Level Projection Tool | AR6 quantiles at tide gauges and 1° grid ✔ https://sealevel.nasa.gov/data/tools/ipcc-ar6-projections-licensing-and-acknowledgements | — |
| Probable Futures | Maps by warming level with narrative. | Vector tiles (K) |
| Climate Action Tracker; Carbon Brief | Policy → temperature "thermometer"; explainers. | Server-side models (K) |
| earth.nullschool; Windy; Zero | Particle flow fields; Zero reads forecast data straight into WebGPU ✔. | Canvas / WebGL / WebGPU |
| Monash Simple Climate Model | Process on/off "deconstruction" ✔. | Pre-run database |
| live.magicc.org; hectorui | Scenario builders; both server-side ✔. | — |
| UCAR Very Simple Climate Model; PhET Greenhouse | Minimal teaching models. | JS / HTML5 (K) |
| UChicago "Run This Model" | Catalogue of small interactive models ✔. | Mixed |
| CarbonPlan maps | Zarr pyramids rendered on GPU; repo not opened this session; licence MIT per demo and forks ✔. https://github.com/carbonplan/maps, zarrita.js (MIT ✔) https://github.com/manzt/zarrita.js | regl + Zarr |
| Climate TRACE; Global Forest Watch; Resource Watch; Earth Engine apps | Asset-level emissions; raster decoding in shaders; server compute. | (K) |
| Climate Reanalyzer; Climate Pulse; Berkeley Earth | "Where are we now" observational context. | (K) |
| NVIDIA Earth-2 / Google demos | ML weather, all server-side GPU. | — |

---

## F. Numerical and engineering notes

- **Rust → WASM.** 128-bit SIMD is widely available. Threads need `SharedArrayBuffer`, which needs cross-origin isolation headers, and every CDN asset must then be CORS-compatible. Start with a Web Worker pool, one single-threaded instance per worker; it needs no special headers and scales ensembles linearly. `nalgebra` and `ndarray` compile cleanly to `wasm32` (K); confirm `faer`'s threading features can be disabled.
- **ODE solvers.** FaIR, DICE and World3 are fixed-step maps. Stiff box models need an implicit or Rosenbrock scheme; hand-rolled RK4 and Dormand–Prince cover the rest.
- **Ensembles.** A 500–841-member FaIR run is the core interaction. Stream quantile bands to the UI. Keep parameters in a struct-of-arrays so one loop runs all members with SIMD.
- **WebGPU.** Supported in Chrome/Edge, Safari 26 and Firefox 141+ on Windows (macOS ARM from 145; Linux, Android and Intel Macs in progress as of late 2025 ✔ https://web.dev/blog/webgpu-supported-major-browsers). WGSL has **no f64**. Consequences:
  - store elevations relative to the tile minimum;
  - use conservative schemes and report mass drift;
  - do not use the GPU for long stiff integrations (FaIR and carbon cycles stay in f64 WASM);
  - spectral transforms are painful on GPU, so prefer grid-point stencils there and keep spectral cores in WASM.
- **Pyodide as oracle.** Pyodide now versions with Python (314.x, June 2026 ✔) and WASM wheels can be published to PyPI ✔ https://simonwillison.net/2026/Jun/13/publishing-wasm-wheels/. Older figures put the core at about 6–7 MB and scipy at about 12.6 MB ✔ (dated). `fair` should install via micropip — **UNVERIFIED, test it**. climlab's pure-Python parts should work; its Fortran radiation will not without a WASM build. Use Pyodide for an optional validation panel and in CI; keep it off the interactive path.
- **Fortran and Julia.** LFortran compiles to WASM via LLVM but is alpha (9 of 10 production codes toward beta ✔ https://lfortran.org/). A flang WASM route exists (search hits for webR 0.6.0 and the Pyodide scipy build suggest production use; not opened). Julia → WASM is not production-ready (K, **UNVERIFIED**). For GREB or SPEEDY, a Rust rewrite or WGSL beats compiling legacy Fortran.
- **Determinism.** WASM f64 arithmetic is deterministic across engines except NaN bit patterns (K). Ship your own `exp`/`log`/`pow` (e.g. `libm`) rather than relying on host math, and use seeded counter-based RNGs per member. GPU results are not bit-reproducible across vendors; label them as such.
- **Validation.** For FaIR, generate golden CSVs from Python `fair` for the standard SSPs across all members and require relative error under 1e-10 in CI, then compare ensemble percentiles to the published assessed ranges. RSCM already tests against MAGICC ✔. Use RCMIP protocol scenarios as the shared input set. For flood solvers use analytic dam-break and basin tests plus a native reference run; for indices use xclim, thermofeel and climate_indices outputs as fixtures.
- **Licences.** Apache/MIT/BSD: FaIR, RSCM, CICERO-SCM, the Mimi models, climlab, OGGM, xclim, thermofeel. GPL/AGPL/EUPL (reimplement from papers, do not link): Hector, MESMER, CLIMADA, SpeedyWeather, Veros, SFINCS, LISFLOOD-FP, Cell2Fire. Non-commercial or proprietary: MAGICC probabilistic set, FABDEM, CoastalDEM, En-ROADS model.

---

## Prioritised shortlist

**MVP — global understanding, instant feedback**

1. **FaIR v2.2 in Rust/WASM** (start from RSCM) with constrained ensemble and SSP presets. It is the same family as the FaIR v1.6.2 that AR6 used, not the same version, and every other module consumes its GMST. *Assets:* calibration CSVs, species configs, historical and SSP emissions; under 2 MB.
2. **Two-layer and 0-D energy balance explorer.** Teaches ECS, TCR and ocean lag in a few ODEs. *Assets:* per-ESM parameter table, a few kB.
3. **Carbon-budget, Kaya and stock-turnover calculators** tied to FaIR's transient response. Connects policy levers to temperature. *Assets:* national emissions, population and GDP series; about 5–20 MB.
4. **Pattern scaling and warming-level maps** driven by FaIR GMST, for temperature and precipitation by month. The cheapest credible global-to-local bridge, and it beats large ML models on benchmarks. *Assets:* 12–40 MB of pattern tiles.
5. **Heat-stress and degree-day indices** on those fields. Human-relevant impact for days of work. *Assets:* baseline climatology of T, humidity and wind.

**v1 — local impacts and uncertainty**

6. **Sea-level rise with connectivity-aware inundation.** The most tangible local impact. *Assets:* AR6 sea-level quantiles (a few MB); DEM tiles streamed on demand (GLO-30 or DeltaDTM).
7. **Extreme-value attribution** (non-stationary GEV with GMST covariate) and **quantile delta mapping** for point series. This is the state-of-the-art extremes method. *Assets:* station or reanalysis series fetched per location.
8. **Köppen-Geiger shift and climate-analog search.** Intuitive and spatial-query-heavy. *Assets:* monthly T/P climatology, about 20–60 MB at 0.25–0.5°.
9. **1-D Budyko–Sellers, Stommel/AMOC, Lorenz and Daisyworld sandbox.** Tipping points, hysteresis and chaos for little effort. *Assets:* none.
10. **DICE-2023 and a "GIVE-lite" social cost of carbon** coupled to FaIR. Makes damage-function and discounting debates explicit. *Assets:* DICE parameters; damage-function coefficients.
11. **Water balance (GR4J, snow, evapotranspiration) with SPI/SPEI and FWI.** Covers hydrology, drought and fire weather cheaply. *Assets:* daily forcing per site or basin.

**v2 — spatial physics and richer emulation**

12. **GREB-class global energy balance model** (Rust or WGSL) with process switches. The best live spatial climate physics that fits in a tab. *Assets:* climatology inputs, about 5–20 MB; confirm the code licence first.
13. **WebGPU flood solver with HAND** for rain-on-grid, river and surge-lite. *Assets:* DEM, land-cover roughness, rainfall intensity curves.
14. **MESMER-style variability emulator** as a clean-room build, for natural variability and ensemble spread per model. *Assets:* per-ESM coefficients and reduced covariance, about 2–5 MB each.
15. **World3-03 and Earth4All.** Systems-thinking counterpoint to the cost-benefit models. *Assets:* equations only.
16. **Risk engine** (hazard × exposure × vulnerability) reusing the hazard layers already built. *Assets:* exposure rasters, damage-function library.

**Stretch**

17. **Shallow-water / barotropic dynamical core on the sphere**, then a SPEEDY-class primitive-equation model. *Assets:* orography and boundary fields.
18. **Radiative-convective column with a band model**, later RRTMG in WASM or a line-by-line CO₂ demo. *Assets:* k-tables or a line subset, a few MB.

**Explicitly not recommended:** porting MAGICC, the full GIVE, STITCHES, PlaSim, Isca or Veros; in-browser ACE2 or NeuralGCM inference; shipping FABDEM or CoastalDEM without a licence.

---

## What I could not confirm

- MCE, EMGC, OSCAR and konrad licences and repos; GREB code licence; official DICE GAMS licence.
- MESMER calibrated-bundle sizes; LUCIE and NeuralGCM weight sizes; the ACE2 parameter count (secondary source only).
- HITRAN redistribution terms.
- NEX-GDDP and Pangeo CMIP6 browser/CORS access; the Atlas repo licence.
- Current Pyodide bundle sizes and whether `fair` installs cleanly under it.
- `gh api` was blocked for external repositories, so licences marked ✔ for repos come from GitHub search metadata rather than LICENSE files.

The [Charleston pack manifest](../../packs/coast-charleston/manifest.json) records
the checks of DeltaDTM v1.1.1 on 1 January 2027. The download page, the repository
record and the dataset README all state CC BY 4.0.
