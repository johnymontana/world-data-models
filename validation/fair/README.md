# Validation of `wdm-fair` against Python FaIR

`crates/wdm-fair` is a Rust port of the FaIR climate model. This directory
holds what is needed to check it against the Python package
[`fair`](https://pypi.org/project/fair/) (Apache-2.0), which is the reference:

| File | What it does |
| --- | --- |
| `fetch_sources.py` | Downloads the upstream inputs (fair-calibrate v1.4.1, Zenodo) into `.sources/`, checking pinned SHA-256 hashes |
| `build_pack.py` | Builds `packs/scenarios/` from them: the inputs both implementations read |
| `upstreams.py` | The datasets behind fair-calibrate, their licences and which pack file holds their values; `build_pack.py` writes them into the manifest |
| `test_provenance.py` | Checks the pack's checksums and licence labels, the sources the docs call usable, and the spike write-ups against their results files |
| `validation.json` | The comparisons below as data, checked by `node validation/check.mjs` ([format](../README.md)) |
| `make_golden.py` | Runs Python FaIR on the pack and writes reference outputs |
| `verify_checksums.py` | Checks every file of the pack and of the golden sets against its recorded SHA-256; `test_verify_checksums.py` tests it |
| `golden/fair-2.2/`, `golden/fair-2.3/` | Committed reference outputs for a subset of the ensemble (1.9 MB) |
| `requirements-fair-*.txt` | The exact package versions the committed outputs were made with |

The Rust tests read the pack and the golden files and need no Python:

```sh
cargo test -p wdm-fair --release
```

They check values for a few members and scenarios only, so a damaged value elsewhere in
the pack would pass them. This checks every byte, and that the golden files
were made from the pack that is here (Python standard library only):

```sh
python3 validation/fair/verify_checksums.py
```

CI runs both, and the WebAssembly check below.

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
| `nonphysical.rs`, FaIR 2.3.0 | member 420, ssp245 with CO2, CH4, SF6, CFC-12, HFC-134a or sulfur emissions edited far below zero | temperature in 2100, against numbers in the test |
| `ensemble.rs` AR6 check | all 841 members × 5 scenarios | warming in 2081–2100 against the IPCC AR6 assessed ranges (a loose sanity check, not a tolerance) |
| `ensemble.rs` full ensemble (ignored by default) | all 841 members × 8 scenarios × 551 timebounds | the deterministic outputs and the warming percentiles |

On Linux with glibc the port reproduces both versions of the reference **bit
for bit** on all of the above (maximum error 0), apart from ECS and TCR
(4e-15, computed by a different eigenvalue method) and the noise covariance
(5e-16).

### Running the full-ensemble comparison

The full reference is 300 MB per FaIR version and is not committed.

```sh
# about 10 minutes per version on four cores; add --no-stochastic-summary to halve it
.venv-2.3.0/bin/python validation/fair/make_golden.py --full validation/fair/full-2.3.0
.venv-2.2.5/bin/python validation/fair/make_golden.py --full validation/fair/full-2.2.5

WDM_FAIR_FULL_REFERENCE=validation/fair/full-2.3.0 \
  cargo test -p wdm-fair --release --test ensemble -- --ignored --nocapture
WDM_FAIR_FULL_REFERENCE=validation/fair/full-2.2.5 \
  cargo test -p wdm-fair --release --test ensemble -- --ignored --nocapture

# the WebAssembly build against the same dump
cargo build -p wdm-fair --release --target wasm32-unknown-unknown
node crates/wdm-fair/js/bench.mjs --full validation/fair/full-2.3.0
```

`make_golden.py --full` also writes `warming_summary.json`: the 5th, 50th and
95th percentiles of warming in several periods, for deterministic and (seeded)
stochastic runs.

## Recreating everything from scratch

Python 3.13 and [`uv`](https://docs.astral.sh/uv/) (or `python -m venv` and
`pip`). From the repository root:

```sh
# 1. one environment per FaIR version
uv venv --python 3.13 .venv-2.2.5
uv pip install --python .venv-2.2.5/bin/python -r validation/fair/requirements-fair-2.2.5.txt
uv venv --python 3.13 .venv-2.3.0
uv pip install --python .venv-2.3.0/bin/python -r validation/fair/requirements-fair-2.3.0.txt

# 2. upstream inputs: about 3.7 MB in a dozen requests to zenodo.org
.venv-2.2.5/bin/python validation/fair/fetch_sources.py

# 3. the scenario pack (use the 2.2.5 environment: see below)
.venv-2.2.5/bin/python validation/fair/build_pack.py

# 4. reference outputs, one set per FaIR version
.venv-2.2.5/bin/python validation/fair/make_golden.py
.venv-2.3.0/bin/python validation/fair/make_golden.py

# 5. compare
cargo test -p wdm-fair --release
```

Steps 2 and 3 reproduce `packs/scenarios/` byte for byte (the hashes are in
its `manifest.json`); steps 4 reproduce `golden/` byte for byte on the
machine class described below.

`fetch_sources.py` does not download the 3.8 GB `fair_calibrate.zip`: it reads
the archive's directory and then only the four members it needs, with HTTP
range requests.

`build_pack.py` takes FaIR's default species table from the installed `fair`
package. Use FaIR 2.2.5 for this step. FaIR 2.3.0 changed one cell (the
molecular weight of HFC-23, from 78.014 to 70.014, which is the correct
value); the pack keeps the table the calibration was made with, and both
reference versions are run on the same pack.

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
   identical rather than equal to 1e-15. A BLAS without fused multiply-add
   would give a reference that differs in the last bits; temperatures would
   then agree to about 1e-10 rather than exactly.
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
| CO2 airborne fraction | 3.1e-15 | 6.9e-16 | 1.2e-8 | 7.3e-9 |

The larger relative errors are at values next to zero (forcing in years with
a large eruption, the energy imbalance when it changes sign), where a
difference of 1e-16 W m⁻² is a large fraction of the value; "relative to
series range" divides by the largest magnitude in the array instead. The
FaIR 2.2 column is the cancellation described in point 1 and is no worse
than the reference's disagreement with itself. This is why the port follows
FaIR 2.3 by default.

For that reason the tests make one allowance, and only on a platform whose
`exp` fails the probe: total forcing, the energy imbalance and the stochastic
forcing are held to 1e-10 relative to the series range instead of element by
element, and FaIR 2.2 mode is held to 5e-5.

`crates/wdm-fair/js/bench.mjs --check` compares the WebAssembly build with
the deterministic golden runs. FaIR 2.3 mode is held to 1e-10 value by value,
the energy imbalance included, and so are the forcing and concentration of
all 61 species at the snapshot years, with one exception: the concentration of
CH2Cl2, which ends at −1.6e-5 ppt, what is left of a cancellation, is held to
1e-10 of its own range. FaIR 2.2 mode gets the allowance above: 5e-5, with
total forcing and the energy imbalance relative to the series range. The
stochastic golden runs are not compared, because the module's interface does
not take noise from outside.

## Golden file format

Each `golden/fair-X.Y/` has an `index.json` and raw files of little-endian
64-bit floats. An entry of `index.json["arrays"]` gives the array's `name`,
`file`, `offset` (in values, not bytes), `shape`, `dims`, and the `members`,
`scenarios`, `species` and `years` along its axes. Arrays are in C order.
`index.json` also records the versions of everything the reference was made
with, the SHA-256 of the scenario pack it read (`pack_sha256`) and that of the
raw files (`files_sha256`).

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
* The golden files are outputs of FaIR run on those inputs.
