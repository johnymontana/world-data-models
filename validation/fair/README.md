# Validation of `wdm-fair` against Python FaIR

`crates/wdm-fair` is a Rust port of the FaIR climate model. This directory
holds what is needed to check it against the Python package
[`fair`](https://pypi.org/project/fair/) (Apache-2.0), which is the reference:

| File | What it does |
| --- | --- |
| `calibrations/1.4.1.json`, `calibration.py` | Version, recipe, source pins, pack layout, years, scenarios, member count and reference subsets |
| `fetch_sources.py` | Downloads the upstream inputs (fair-calibrate v1.4.1 and the RCMIP v5.1.0 emissions, both on Zenodo) into `.sources/`, checking pinned SHA-256 hashes |
| `build_pack.py` | Builds `packs/scenarios/` from them: the inputs both implementations read |
| `upstreams.py` | The datasets behind fair-calibrate, their licences and which pack file holds their values; `build_pack.py` writes them into the manifest |
| `test_provenance.py` | Checks the pack's checksums and licence labels, the sources the docs call usable, and the spike write-ups against their results files |
| `rcmip_inputs.py` | Builds `rcmip/`: the emissions of five RCMIP experiments as published, in the pack's names and units. `test_rcmip_inputs.py` tests it and its table of names and units |
| `validation.json` | The comparisons below as data, checked by `node validation/check.mjs` ([format](../README.md)) |
| `make_golden.py` | Runs Python FaIR on the pack, or with `--rcmip` on those experiments, and writes reference outputs |
| `verify_checksums.py` | Checks every file of the pack, of `rcmip/` and of the golden sets against its recorded SHA-256, and that what was made from RCMIP names its licence and source; `test_verify_checksums.py` tests it |
| `golden/fair-2.2/`, `golden/fair-2.3/` | Committed reference outputs for a subset of the ensemble (1.9 MB) |
| `golden/rcmip-fair-2.2/`, `golden/rcmip-fair-2.3/` | The same for the RCMIP experiments (1.1 MB; their inputs in `rcmip/` are 0.8 MB) |
| `compare_calibrations.py` | Historical comparison for #39. It stops until both calibration packs exist. |
| `requirements-fair-*.txt` | The exact package versions the committed outputs were made with |

The Rust tests read the pack and the golden files and need no Python:

```sh
cargo test -p wdm-fair --release
```

They check values for a few members and scenarios only, so a damaged value elsewhere in
the pack would pass them. This checks every byte, and that the golden files
were made from the pack and the RCMIP inputs that are here. The second command
tests those inputs (both need the Python standard library only):

```sh
python3 validation/fair/verify_checksums.py
python3 validation/fair/test_rcmip_inputs.py
```

CI runs all of this, and the WebAssembly check below.

The provenance checks need only the Python standard library. CI runs them in its
"Rust models" job. Run them yourself after touching the pack, its licences or the
spike write-ups:

```sh
python validation/fair/test_provenance.py
```

## What is compared, and how closely

Tolerance: **relative error below 1e-10** for every value compared, where the
relative error of a pair is `|a − b| / max(|a|, |b|)`. A NaN or an infinity
where the other side has a number counts as an infinite error.

| Test (`crates/wdm-fair/tests/`) | Reference | Compared |
| --- | --- | --- |
| `golden.rs` deterministic, FaIR 2.3.0 | 6 members × 3 scenarios (ssp119, ssp245, ssp585) × 551 timebounds | temperature of 3 layers, total forcing, CO2/CH4/N2O concentration, ocean heat content, top-of-atmosphere imbalance, CO2 airborne fraction |
| `golden.rs` deterministic, FaIR 2.2.5 | 3 members × 3 scenarios × 551 timebounds | the same |
| `golden.rs` all species, FaIR 2.3.0 | 6 members × 3 scenarios × 12 years | forcing and concentration of all 61 species |
| `golden.rs` stochastic, both versions | 2 members, ssp245, fed the noise NumPy drew | the same outputs plus stochastic forcing |
| `golden.rs` energy balance, both versions | every 4th member (211) | one-year propagator matrix, forcing vector, ECS, TCR, and for 2.3.0 the noise covariance |
| `rcmip.rs`, FaIR 2.3.0 and 2.2.5 | 3 members × the emissions of 5 RCMIP experiments, every year of each | the same outputs as the deterministic runs above |
| `rcmip.rs` all species, FaIR 2.3.0 | 3 members × 5 RCMIP experiments × 6 to 10 years | forcing and concentration of all 61 species |
| `nonphysical.rs`, FaIR 2.3.0 | member 420, ssp245 with CO2, CH4, N2O, SF6, CFC-12, HFC-134a or sulfur emissions edited far below zero | temperature in 2100, against numbers in the test |
| `ensemble.rs` AR6 check | all 841 members × 5 scenarios | warming in 2081–2100 against the IPCC AR6 assessed ranges (a loose sanity check, not a tolerance) |
| `ensemble.rs` full ensemble (ignored by default) | all 841 members × 8 scenarios × 551 timebounds, or × 5 RCMIP experiments | the deterministic outputs and, for the scenarios, the warming percentiles |

On Linux with glibc the port reproduces both versions of the reference, made
with OpenBLAS's `SkylakeX` kernel ([why](#reproducibility-of-the-reference-itself)), **bit
for bit** on all of the above (maximum error 0), apart from ECS and TCR
(4e-15, computed by a different eigenvalue method), the noise covariance
(5e-16) and the edited N2O case below (relative error 1.27e-15
on Linux x86-64 with Rust 1.101 and Python 3.13.5).

The N2O case uses the environment in `requirements-fair-2.3.0.txt`.
In `make_golden.py`, take `inputs = pack_inputs(["ssp245"])`, set
`inputs[0]["ssp245"].loc[2030.5:, "N2O"] = -100.0` and call
`run(["ssp245"], [420], inputs=inputs)`. The first negative N2O
concentration is at the start of 2058. The 2100 surface temperature
checks the implementation even though this member has left the
model's physical range.

### Running the full-ensemble comparison

[Full FaIR validation](../../.github/workflows/validation.yml) runs weekly
and on request. It first rebuilds the committed reference files and compares
them byte for byte. Then it runs both sets of experiments for each Python version
and compares both the native and WebAssembly builds with each dump. The
[limits below](#other-platforms-and-webassembly) apply. The full WebAssembly
comparison for 2.2.5 reports the size of the errors without a pass limit.
A separate job fetches the pinned Zenodo inputs and compares a fresh scenario
pack with every committed file. A download failure leaves the calculations
with the committed inputs independent.

For local checks use the environments in [the rebuild instructions](#recreating-everything-from-scratch).
Making a reference needs x86-64 Linux and a processor with AVX-512
([why](#reproducibility-of-the-reference-itself)). `--allow-other-blas-kernel`
runs without AVX-512, and the comparison below can then fail in the last bits.
The full reference is 300 MB per FaIR version and is not committed. Use an
absolute path for the native test because Cargo runs it from the crate directory.

```sh
# about 10 minutes per version on four cores; add --no-stochastic-summary to halve it
.venv-2.3.0/bin/python validation/fair/make_golden.py --full validation/fair/full-2.3.0
.venv-2.2.5/bin/python validation/fair/make_golden.py --full validation/fair/full-2.2.5

WDM_FAIR_FULL_REFERENCE="$PWD/validation/fair/full-2.3.0" \
  cargo test -p wdm-fair --release --test ensemble -- --ignored --nocapture
WDM_FAIR_FULL_REFERENCE="$PWD/validation/fair/full-2.2.5" \
  cargo test -p wdm-fair --release --test ensemble -- --ignored --nocapture

# the WebAssembly build against the same dump
cargo build -p wdm-fair --release --target wasm32-unknown-unknown
node crates/wdm-fair/js/bench.mjs --check --full validation/fair/full-2.3.0
node crates/wdm-fair/js/bench.mjs --check --full validation/fair/full-2.2.5
```

With `--rcmip` before `--full`, `make_golden.py` runs the RCMIP experiments
instead: 120 MB and two to five minutes per version. The two commands that
compare are the same.

`make_golden.py --full` also writes `warming_summary.json`: the 5th, 50th and
95th percentiles of warming in several periods, for deterministic and (seeded)
stochastic runs.

## The RCMIP experiments

The eight scenarios of the pack are the SSPs re-harmonised to a history of
observed emissions. As a second set of inputs, the emissions that RCMIP published for
five experiments of its protocol v5.1.0 (Nicholls et al. 2020,
<https://doi.org/10.5194/gmd-13-5175-2020>) are run. Two of them follow the
protocol's setup, apart from the inputs listed under
[What is done to the numbers](#what-is-done-to-the-numbers). The three
idealised runs use [the emission rows only](#which-experiments). The five
runs cover cases outside the pack, including starts in 1765 or 1850, a year
that removes 100 Gt of carbon, gases and aerosols that stop altogether, and a
CMIP5 history.

**This tests the port, not the climate.** The calibration was made for the emissions
in the pack, and [the pack's README](../../packs/scenarios/README.md) says that
others are outside what it is for. Some of these runs are plainly unphysical: with
every aerosol at zero, member 92 warms by 27 K in `esm-bell-1000PgC`. Nothing here is
shown to users, and the inputs are kept out of `packs/` for that reason.

### Result

Full run of 2027-01-01: all 841 members × 5 experiments, 15,070,720 values for each
of Python FaIR 2.3.0 and 2.2.5 (package versions in the requirements files, Python
3.13; Rust 1.100.1, x86-64 Linux with glibc 2.39, Intel Xeon). At the tolerance of
1e-10 on every value, both pass, and the largest error is **0**: the port is identical
to the reference to the last bit. So are the committed members, and the forcing and
concentration of all 61 species at the snapshot years.

Each full RCMIP dump has NaN in the same places as the native build.

* **CO2 airborne fraction** is undefined while cumulative CO2 emissions are
  zero. This accounts for 21,025 values across all 841 members. It covers
  the first 11 years of each pulse run and the first year of the bell curve,
  RCP8.5 and SSP3-7.0-lowNTCF.
* **Methane concentration** accounts for 271 values. In three experiments
  one or two members warm by more than 21.6 K. The methane lifetime of
  Thornhill et al. (2021), linear in temperature, falls below zero and
  methane has no value from then on. The crate reports the first such
  year in `nonphysical_from`. The test in `rcmip.rs` checks that year
  for the bell curve and `esm-pi-CO2pulse`.

The WebAssembly build, compared with the same full dumps under Node 22:

| Output | FaIR 2.3 mode, max relative error | relative to series range | FaIR 2.2 mode, max relative error | relative to series range |
| --- | --- | --- | --- | --- |
| temperature | 8.6e-11 | 7.7e-16 | 7.0e-5 | 1.9e-9 |
| total forcing | 2.5e-11 | 8.1e-16 | 7.6e-5 | 2.1e-9 |
| CO2, CH4, N2O concentration | 2.2e-15 | 9.4e-16 | 1.0e-8 | 2.2e-9 |
| ocean heat content change | 5.0e-11 | 8.2e-16 | 2.1e-5 | 1.5e-9 |
| top-of-atmosphere imbalance | 4.4e-10 | 5.0e-14 | 5.1e-5 | 9.9e-10 |
| CO2 airborne fraction | 3.1e-15 | 9.1e-16 | 3.0e-8 | 8.0e-9 |

The full WebAssembly run in FaIR 2.3 mode, the default, passes the limits
under [Other platforms](#other-platforms-and-webassembly). In FaIR 2.2 mode
`bench.mjs` reports the full run without applying a limit. The largest
value-by-value relative temperature error (7.0e-5) occurs in
`esm-ssp370-lowNTCF-gidden-allGHG`, member 280, in 1859. The surface
temperature anomaly is then −7.3e-7 K. Relative to the largest magnitude in each
temperature array, the largest error over all five runs is 1.9e-9. For the
committed members, CI checks temperature value by value against 5e-5.
Their largest relative temperature error is 1.4e-9.

### Which experiments

`wdm-fair` takes yearly emissions of every gas. It cannot prescribe
concentrations, so most of the protocol is out of reach. The table uses the
names in the [submission template](https://zenodo.org/records/4589756).
In the emissions file the six idealised scenarios keep `esm-`, as in
`esm-pi-CO2pulse`. The histories are `historical` and `historical-cmip5`.
RCP and SSP rows omit `esm-` and `-allGHG`, as in `rcp85`.

The template holds greenhouse gases other than CO2 at pre-industrial
concentrations in `esm-piControl`. Both pulses follow that control apart
from CO2. For the bell curves we infer the same condition. The template
does not specify it. Section 4.2 of the
[Phase 1 paper](https://doi.org/10.5194/gmd-13-5175-2020) covers only
experiments with prescribed CO2 concentrations.
[CMIP6](https://github.com/WCRP-CMIP/CMIP6_CVs) starts the bell curves from
`esm-piControl`, and RCMIP gives the same zero emissions for the other gases.

"Emissions only" means that both implementations use the emission rows,
zeros included, and let concentrations change. In `esm-pi-CO2pulse`, member
420, methane falls from 729 ppb in 1850 to 514 ppb in 1900. Temperature has
already changed by 0.037 K in 1859, before the pulse. For experiments with
real histories (`esm-hist`, `esm-ssp585` and so on), running their emission
rows alone gives the `-allGHG` experiment.

Of the template's 92 experiments, 2 are run, 3 are run as emissions only, 16 are possible
but not run, 3 are possible as emissions only but not run, and 68 are not possible.

| Experiment | Here | Why |
| --- | --- | --- |
| `esm-bell-1000PgC` | **run, emissions only** | Idealised: 1000 Gt of carbon as a bell curve. Other gases at zero emissions, not at fixed concentrations. 1850–2050 |
| `esm-pi-CO2pulse` | **run, emissions only** | Idealised: 100 Gt of carbon added in 1860. Other gases as above. 1850–2101 |
| `esm-pi-cdr-pulse` | **run, emissions only** | Idealised: 100 Gt of carbon removed in 1860. Other gases as above. 1850–2101 |
| `esm-rcp85-allGHG` | **run** | History and future of CMIP5. 1765–2300 |
| `esm-ssp370-lowNTCF-gidden-allGHG` | **run** | History and future of CMIP6, with low methane and aerosols. The only one of the five runs for which RCMIP gives all 51 species. 1750–2300 |
| `esm-bell-750PgC`, `esm-bell-2000PgC` | emissions only, not run | The same curve in another size |
| `esm-piControl` | emissions only, not run | The pulse runs without the pulse |
| `esm-piControl-allGHG` | possible, not run | Every gas at constant pre-industrial emissions, which each group diagnoses for its own model; RCMIP's file gives only the zero perturbation |
| `esm-hist-allGHG`, `esm-hist-cmip5-allGHG` | possible, not run | The histories of the two runs above (for CMIP5, apart from four years of two HCFCs) |
| `esm-rcp26-allGHG`, `esm-rcp45-allGHG`, `esm-rcp60-allGHG` | possible, not run | The same species as `esm-rcp85-allGHG` |
| `esm-ssp370-lowNTCF-aerchemmip-allGHG`, and its old name `esm-ssp370-lowNTCF-allGHG` | possible, not run | The same species as the Gidden version |
| `esm-ssp119-allGHG`, `esm-ssp126-allGHG`, `esm-ssp245-allGHG`, `esm-ssp370-allGHG`, `esm-ssp434-allGHG`, `esm-ssp460-allGHG`, `esm-ssp534-over-allGHG`, `esm-ssp585-allGHG` | possible, not run | The eight scenarios of the pack, before they were re-harmonised |
| `piControl`, `1pctCO2`, `1pctCO2-4xext`, `1pctCO2-cdr`, `abrupt-4xCO2`, `abrupt-2xCO2`, `abrupt-0p5xCO2`, `hist-CO2`, `hist-GHG`, `ssp245-GHG` | not possible | CO2, or all greenhouse gases, are prescribed as concentrations |
| `historical`, `historical-cmip5`, `ssp119`, `ssp126`, `ssp245`, `ssp370`, `ssp370-lowNTCF-aerchemmip`, `ssp370-lowNTCF`, `ssp370-lowNTCF-gidden`, `ssp434`, `ssp460`, `ssp534-over`, `ssp585`, `rcp26`, `rcp45`, `rcp60`, `rcp85` | not possible | All greenhouse gases are prescribed as concentrations |
| `esm-hist`, `esm-hist-cmip5`, `esm-ssp119`, `esm-ssp126`, `esm-ssp245`, `esm-ssp370`, `esm-ssp370-lowNTCF-aerchemmip`, `esm-ssp370-lowNTCF`, `esm-ssp370-lowNTCF-gidden`, `esm-ssp434`, `esm-ssp460`, `esm-ssp534-over`, `esm-ssp585`, `esm-rcp26`, `esm-rcp45`, `esm-rcp60`, `esm-rcp85` | not possible | CO2 is given as emissions, the other greenhouse gases as concentrations that change with time |
| `hist-aer`, `ssp245-aer`, `hist-nat`, `hist-sol`, `hist-volc`, `ssp245-nat` | not possible | Greenhouse gases are held at pre-industrial concentrations; the emissions file has no rows for them |
| `hist-stratO3`, `ssp245-stratO3` | not possible | Ozone is prescribed; the model computes it |
| `1pctCO2-bgc`, `1pctCO2-rad`, `hist-bgc`, `ssp534-over-bgc`, `ssp585-bgc` | not possible | Concentrations are prescribed, and the carbon cycle or the climate is cut off from CO2, for which the model has no switch |
| `esm-1pctCO2`, `esm-1pct-brch-750PgC`, `esm-1pct-brch-1000PgC`, `esm-1pct-brch-2000PgC` | not possible | Each model has to derive the emissions from its own concentration-driven `1pctCO2` run |
| `esm-yr2010CO2-noemit`, `esm-yr2010CO2-cdr-pulse`, `esm-yr2010CO2-CO2pulse`, `CDR-yr2010-pulse` | not possible | They branch from a run whose emissions are diagnosed at the CO2 concentration of 2010 |
| `hist-all-aer2`, `hist-all-nat2`, `esm-ssp585-ssp126Lu` | not possible | The protocol file gives no emissions for them |

### What is done to the numbers

`rcmip_inputs.py` holds one table with the RCMIP name, the RCMIP unit and the pack's
unit of each of the 51 species. The factors follow from the units: 1/1000 for CO2
(Mt to Gt) and N2O (kt to Mt), 1 for the rest. `rcmip_inputs.py --cross-check`
compares the files with `fill_from_rcmip`, the reader of Python FaIR, which has a
table of its own; they agree to 2e-16 of each series' largest value. Beyond names
and units:

* **Years.** RCMIP gives future emissions every ten years or so, and zeros in the
  idealised runs for some years only. Years between are interpolated linearly, and a
  series that stops early keeps its last value, as in `fill_from_rcmip`. Runs stop in
  2300, where the pack's solar and volcanic forcing ends.
* **Gases that RCMIP does not give.** The idealised runs and the RCPs lack 13 species:
  CHCl3, CH2Cl2, C3F8, c-C4F8, C4F10, C5F12, C7F16, C8F18, NF3, SO2F2, HFC-152a,
  HFC-236fa and HFC-365mfc. They take the pack's values, which are CC BY-SA 4.0 like
  RCMIP's and come with the pack's own credits (among them the CMIP6 greenhouse gas
  concentrations of Meinshausen et al. 2017, behind the early emissions of CH2Cl2 and
  others): in the idealised runs that of
  1750, kept constant; in `esm-rcp85-allGHG` the history and ssp585. RCMIP's
  Halon-1202 is left out, because the calibration has no such species.
* **Zeros mean zeros.** In the idealised runs RCMIP gives zero for everything
  but CO2. FaIR reads zero as no emissions at all, natural ones included, so
  methane, nitrous oxide, CH3Cl and others fall below their 1750 levels. The
  RCPs have the same zeros in 1765.
* **NOx from burning.** RCMIP v5.1.0 gives it as NO and not as NO2, according to the
  documentation of `fill_from_rcmip`; fair-calibrate corrects that. It is left as published.
* **Natural forcing.** Solar and volcanic forcing are the pack's for the years of the
  run in the two historical ones, and zero in the idealised ones. RCMIP's own
  forcing file is not used.

## Recreating everything from scratch

Python 3.13 and [`uv`](https://docs.astral.sh/uv/) (or `python -m venv` and
`pip`). From the repository root:

```sh
# 1. one environment per FaIR version
uv venv --python 3.13.18 .venv-2.2.5
uv pip install --python .venv-2.2.5/bin/python -r validation/fair/requirements-fair-2.2.5.txt
uv venv --python 3.13.18 .venv-2.3.0
uv pip install --python .venv-2.3.0/bin/python -r validation/fair/requirements-fair-2.3.0.txt

# 2. upstream inputs: about 52 MB in a dozen requests to zenodo.org, 48 MB of it
#    the RCMIP emissions
.venv-2.2.5/bin/python validation/fair/fetch_sources.py --calibration 1.4.1

# 3. the scenario pack (use the 2.2.5 environment: see below)
.venv-2.2.5/bin/python validation/fair/build_pack.py --calibration 1.4.1

#    the RCMIP inputs, and a check of them against FaIR's own RCMIP reader
.venv-2.3.0/bin/python validation/fair/rcmip_inputs.py
.venv-2.3.0/bin/python validation/fair/rcmip_inputs.py --cross-check

# 4. reference outputs, two sets per FaIR version
.venv-2.2.5/bin/python validation/fair/make_golden.py --calibration 1.4.1
.venv-2.2.5/bin/python validation/fair/make_golden.py --rcmip --calibration 1.4.1
.venv-2.3.0/bin/python validation/fair/make_golden.py --calibration 1.4.1
.venv-2.3.0/bin/python validation/fair/make_golden.py --rcmip --calibration 1.4.1

# 5. compare the new outputs with the checkout and exercise the port
git diff --exit-code -- packs/scenarios validation/fair/golden validation/fair/rcmip
python3 validation/fair/verify_checksums.py
python3 validation/fair/test_verify_checksums.py
python3 validation/fair/test_calibration.py
.venv-2.2.5/bin/python validation/fair/test_build_pack.py
.venv-2.2.5/bin/python validation/fair/test_golden_calibration.py
.venv-2.3.0/bin/python validation/fair/test_golden_calibration.py
.venv-2.3.0/bin/python validation/fair/test_compare_calibrations.py
cargo test -p wdm-fair --release
cargo build -p wdm-fair --release --locked --target wasm32-unknown-unknown
node crates/wdm-fair/js/bench.mjs --check
node validation/check.mjs
```

Steps 2 and 3 reproduce `packs/scenarios/` and `rcmip/` byte for byte (the hashes
are in their `manifest.json`); step 4 reproduces `golden/` byte for byte on the
machine class described below. The indexes record the exact Python version.
Use 3.13.18 for a byte comparison. The pack test uses offline fixtures
reconstructed from the existing data. Only a run of steps 2 and 3 checks
the actual source files and all of the manifest against a fresh download.

`fetch_sources.py` does not download the 3.8 GB `fair_calibrate.zip`: it reads
the archive's directory and then only the four members it needs, with HTTP
range requests.

`build_pack.py` takes FaIR's default species table from the installed `fair`
package. Use FaIR 2.2.5 for this step. FaIR 2.3.0 changed one cell (the
molecular weight of HFC-23, from 78.014 to 70.014, which is the correct
value); the pack keeps the table the calibration was made with, and both
reference versions are run on the same pack.

## Adding a calibration

All three commands in steps 2–4 default to `--calibration 1.4.1`. A release
name selects a description in `calibrations/`. An unknown name is an error.
The original release keeps `.sources/`, `packs/scenarios/` and `golden/`.
Give each new release a separate pack and golden directory. Its source
cache is `.sources/<version>/`.

1. Read the release record and its projection script. Check the terms,
   citations and lineage of each upstream dataset before adding any data.
   Record the hashes of all inputs and the default species table. Review
   `upstreams.py` against the actual inputs, including credit for any values
   passed through from earlier sources. Its release and record list applies
   only to sources with that exact lineage. A change of terms or inputs needs
   a separate provenance profile. Specify the last year of observations used
   to constrain the posterior separately from the first year of SSP emissions.
2. Add the description. Specify the exact forcing and emissions recipe,
   years, member positions and calibration constraints. Only the harmonised
   SSP recipe is implemented. A new recipe needs its own checks and model
   equations before it can be selected. The existing RCMIP experiments
   take fills and credits from the original pack.
3. Use the release name in steps 2–4, omitting the RCMIP commands for a new
   release. Check the hashes, model dimensions and per-file terms. Repeat in
   a clean directory and compare every file. Include the description and
   reference hashes in `validation.json`. Add tests for the new inputs,
   including all species, energy balance and the complete ensemble in
   native Rust and WebAssembly. Keep the existing tolerances. Measure the
   run time on an otherwise idle machine, state the machine and report the
   sizes of the pack and golden sets.

### Pending comparison in #39

The app uses v1.4.1 for the SSPs. No v1.6.1 inputs or results are included.
The latter needs the original record and the licences of the underlying
datasets, the historical emissions and the recipe for land use and irrigation.
Its record names Python FaIR 2.2.4. Check that version against the release’s
own run before selecting reference versions and testing the port.

The comparison code uses the same Python FaIR 2.3.0 for both posteriors so
that changing the solver does not confound the comparison. This requires
validation of the second recipe with 2.3.0. The code requires a separate
pack with a single `historical` run for v1.6.1. It stops before writing a
report if that release is unavailable. Once both recipes are validated, run

```sh
.venv-2.3.0/bin/python validation/fair/compare_calibrations.py
.venv-2.3.0/bin/python validation/fair/compare_calibrations.py --check
```

The report uses all members of each posterior. Its 2003–2022 window includes
one year beyond the shared v1.4.1 emissions file. Each SSP supplies its own
2022 input. The other window, aerosol forcing in 1995–2014 and heat gain
from 1750 to the end of 2021 use only the shared history. The report also
gives equilibrium climate sensitivity and transient climate response.
The test compares temperature and ocean heat calculations with the committed
reference and checks that a stale report fails verification.

### Adding a Python FaIR release

Keep the original environments. Install the new version in a separate one,
freeze the versions of its dependencies and read its release notes. For
example, after setting `version` to the version under test, run

```sh
uv venv --python 3.13.18 .venv-candidate
uv pip install --python .venv-candidate/bin/python "fair==$version" pandas xarray scipy
uv pip freeze --python .venv-candidate/bin/python > "validation/fair/requirements-fair-$version.txt"
.venv-candidate/bin/python validation/fair/make_golden.py --calibration 1.4.1 --out validation/fair/full-candidate-subset
.venv-candidate/bin/python validation/fair/make_golden.py --calibration 1.4.1 --full validation/fair/full-candidate
```

For a new minor series, first add its reference subset and the appropriate
solver mode and comparisons. For a patch release, keep the old subset until
the differences have been checked. Repeat the full-ensemble checks above,
including the RCMIP runs, with the candidate environment and directory.
Record changed assumptions, update the validation record and run step 5.
Replacing the app’s calibration needs a separate decision.

## How the reference is run

`make_golden.py` follows the upstream recipe for the fair-calibrate v1.4.1
constrained projections (`05_constrained-ssp-projections.py` in the Zenodo
archive): emissions-driven, 1750–2300 in annual steps, three ocean layers,
the Thornhill (2021) methane lifetime, the Meinshausen (2020) greenhouse gas
forcing, the Smith (2021) aerosol–cloud interaction, 61 species, 841 members.
Deterministic runs set `stochastic_run=False`. The stochastic runs keep
FaIR's seeded NumPy generator and record the noise it drew, which the Rust
test feeds back in: the port's own generator is a different one and is not
expected to match NumPy's draws.

## Reproducibility of the reference itself

Agreement to the last bit needs more care than one would expect, because the
reference's own last bits depend on how it is run. Three things matter.

1. **NumPy's vectorised `exp`, `log` and `expm1`.** On CPUs with AVX-512
   NumPy uses its own kernels, which differ from the C library's in the last
   bit in roughly one call in ten. FaIR 2.2 computes `1 - exp(-x)` for CO2's
   gas box with a lifetime of 1e9 years, where one unit in the last place of
   `exp` is a relative change of 1e-7 in the result. FaIR 2.2.5 therefore
   differs *from itself*, between the two code paths on the same machine, by
   5e-8 in CO2 concentration, 1.7e-6 in temperature and 8e-6 in ocean heat
   content. FaIR 2.3.0 uses `expm1` there and is stable to 2e-13 in
   temperature. `make_golden.py` sets `NPY_DISABLE_CPU_FEATURES` before
   importing NumPy so that the C library's functions are used, checks that
   this worked, and stops if it did not. Each golden set also records 2000
   values of `exp` (`libm.bin`); the Rust tests use them to tell whether the
   platform's `exp` is the reference's.
2. **The BLAS behind SciPy.** `scipy.linalg.expm` computes the energy
   balance model's one-year propagator with matrix products and a linear
   solve from OpenBLAS, whose x86-64 kernels use fused multiply-add. The port
   reproduces that arithmetic (`linalg.rs`), which is what makes the matrices
   identical rather than equal to 1e-15. OpenBLAS picks its kernel by the
   processor, and its kernels differ in the last bits. Measured on GitHub's
   runners on 2 January 2027, with FaIR 2.3.0 and all 841 members of eight
   scenarios: with the kernel `SkylakeX` the port equals the reference to the
   last bit, on Intel and on AMD. With `Haswell` two outputs fail the limit of
   1e-10, at values next to a zero crossing: the top-of-atmosphere imbalance,
   by up to 3.5e-6 (at 8.2e-9 W m⁻²), and ocean heat content, by up to 1.4e-9
   (at 1.2e17 J). Temperature differs by up to 8.7e-11. Relative to the series
   range no output differs by more than 1.3e-13. `make_golden.py` therefore asks
   for `SkylakeX` and stops if SciPy did not load it, which needs a processor
   with AVX-512. Some GitHub runners have none: then the weekly run says so
   and fails, and its failed job has to be run again.
3. **The shape of the run.** NumPy adds up a contiguous array in blocks of
   eight and a non-contiguous one left to right. In FaIR the sums over
   subsets of species (stratospheric chlorine, ozone, the methane lifetime)
   take one path when a single member and scenario is run and the other
   otherwise. The port follows the multi-member order, and every reference
   run here has at least two members.

The committed golden files were made on x86-64 Linux (Intel Xeon with AVX-512,
glibc 2.39) with the package versions in the requirements files, which
installs NumPy and SciPy wheels with their bundled OpenBLAS.

### Other platforms, and WebAssembly

Where `exp`, `expm1` and `log` are not glibc's (macOS, Windows, musl,
WebAssembly), results differ in the last bits. Measured for the WebAssembly
build under Node 22, all 841 members × 8 scenarios × 551 timebounds:

| Output | FaIR 2.3 mode, max relative error | relative to series range | FaIR 2.2 mode, max relative error | relative to series range |
| --- | --- | --- | --- | --- |
| temperature | 1.4e-11 | 1.6e-15 | 4.0e-6 | 1.7e-9 |
| total forcing | 1.9e-10 | 9.5e-16 | 6.9e-6 | 3.5e-9 |
| CO2, CH4, N2O concentration | 1.8e-15 | 8.7e-16 | 8.4e-9 | 3.3e-9 |
| ocean heat content change | 9.6e-12 | 1.3e-15 | 2.9e-6 | 1.8e-9 |
| top-of-atmosphere imbalance | 2.2e-7 | 6.9e-14 | 5.9e-4 | 2.7e-9 |
| CO2 airborne fraction | 3.1e-15 | 7.6e-16 | 1.2e-8 | 8.0e-9 |

The larger relative errors are at values next to zero (forcing in years with
a large eruption, the energy imbalance when it changes sign), where a
difference of 1e-16 W m⁻² is a large fraction of the value; "relative to
series range" divides by the largest magnitude in the array instead. The
FaIR 2.2 column is the cancellation described in point 1 and is no worse
than the reference's disagreement with itself. This is why the port follows
FaIR 2.3 by default.

On platforms whose `exp` fails the probe, the Rust tests of the committed
members check total forcing, the energy imbalance and stochastic forcing
relative to the series range. The limit is 1e-10 in FaIR 2.3 mode and 5e-5
in FaIR 2.2 mode.

`crates/wdm-fair/js/bench.mjs --check` compares the WebAssembly build with
the committed deterministic runs, including RCMIP. In FaIR 2.3 mode it
checks each value against 1e-10, including the energy imbalance and the
forcing and concentration of all 61 species at the snapshot years. The one
exception is CH2Cl2 concentration, which ends at −1.6e-5 ppt after
cancellation. The script checks it against 1e-10 of its own range. In FaIR
2.2 mode the limit is 5e-5 value by value, with total forcing and the energy
imbalance relative to the series range. The stochastic golden runs are not
compared, because the module's interface does not take noise from outside.

With `--full DIR`, the script also compares all 841 members in the supplied
dump. For FaIR 2.3 it checks each array against 1e-10 relative to its
largest magnitude. It also checks each value against 1e-10 except for total
forcing and the energy imbalance. For FaIR 2.2 it reports the full results
without applying a limit. In that case only the committed members determine
whether `--check` passes.

## Golden file format

Each `golden/fair-X.Y/` has an `index.json` and raw files of little-endian
64-bit floats. An entry of `index.json["arrays"]` gives the array's `name`,
`file`, `offset` (in values, not bytes), `shape`, `dims`, and the `members`,
`scenarios`, `species` and `years` along its axes. Arrays are in C order.
`index.json` also records the versions of everything the reference was made
with, the SHA-256 of the scenario pack it read (`pack_sha256`) and that of the
raw files (`files_sha256`).

In `golden/rcmip-fair-X.Y/` every experiment has arrays of its own, because the
years differ; each gives its `start_year`. The index adds the SHA-256 of the inputs
in `rcmip/` (`inputs_sha256`), the licence, the attribution and the source.

## Sources and licences

* Python FaIR: Leach et al. (2021), <https://doi.org/10.5194/gmd-14-3007-2021>;
  Smith et al. (2024), <https://doi.org/10.5194/gmd-17-8569-2024>;
  <https://github.com/OMS-NetZero/FAIR>, Apache-2.0.
* Calibration and scenarios: Smith, C. (2024), *FaIR calibration data*
  (v1.4.1), Zenodo, <https://doi.org/10.5281/zenodo.10566813>, which states
  CC BY 4.0. The emissions, the forcing and part of the species table hold
  values from datasets under CC BY-SA 4.0 (RCMIP v5.1.0,
  <https://doi.org/10.5281/zenodo.4589756>, and three CMIP6 forcing datasets) and
  carry that label. Per-file details are in `packs/scenarios/manifest.json`.
* RCMIP inputs (`rcmip/`) and the golden files made from them
  (`golden/rcmip-fair-*`): CC BY-SA 4.0, adapted from Nicholls, Z. and Lewis, J.
  (2021), *RCMIP protocol* v5.1.0, <https://doi.org/10.5281/zenodo.4589756>. Cite
  Nicholls et al. (2020), <https://doi.org/10.5194/gmd-13-5175-2020>. Source address,
  version and SHA-256 of each file are in `rcmip/manifest.json` and in the
  `index.json` of each golden set.
* The other golden files are outputs of FaIR run on the scenario pack.
