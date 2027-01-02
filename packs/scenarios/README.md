# Scenario pack

Inputs for the FaIR climate model (`crates/wdm-fair`): one calibrated ensemble
and the eight SSP emissions scenarios it is meant to be run with. 2.8 MB.

| File | Contents |
| --- | --- |
| `calibrated_constrained_parameters.csv` | 841 ensemble members, one per row: the fair-calibrate v1.4.1 constrained posterior, unmodified |
| `species_configs_properties.csv` | The 61 species and their default parameters, with the calibration-wide values of v1.4.1 applied |
| `emissions_historical.csv` | Annual emissions of 51 species, 1750–2021 (shared by all scenarios) |
| `emissions_<scenario>.csv` | Annual emissions 2022–2299 for ssp119, ssp126, ssp245, ssp370, ssp434, ssp460, ssp534-over, ssp585 |
| `forcing_solar_volcanic.csv` | Solar and volcanic effective radiative forcing, 1750–2300 |
| `manifest.json` | For every file: source URL, version and DOI, licence, the datasets behind it, attribution, SHA-256 |

Emissions are on mid-year timepoints (1750.5 is the year 1750) in FaIR's
units: Gt CO2/yr for CO2, Mt/yr for CH4, N2O (as N2O) and the short-lived
forcers, kt/yr for the halogenated gases. Forcing is on year boundaries.

## Things to know before using it

* The calibration is constrained to observations up to 2022 and was made with
  the emissions in this pack, which are the SSPs re-harmonised to a history
  of observed emissions that runs to 2021. Running it with other emissions histories (the
  original RCMIP SSPs, say) is outside what it was calibrated for. The model port
  is tested on such runs (`validation/fair/README.md`), but no page shows them.
* It is not the calibration behind the IPCC AR6 figures, though it follows
  the same method with later data. Its median warming for 2081–2100 lies
  inside the AR6 very likely range for every scenario, and below the AR6 best
  estimate for the high-emission ones (3.1 K against 3.6 K for SSP3-7.0).
* The species table keeps the values the calibration was made with, including
  a molecular weight of 78.014 for HFC-23 that later FaIR releases correct to
  70.014.

## Licence and attribution

| File | Licence |
| --- | --- |
| `emissions_historical.csv`, `emissions_<scenario>.csv`, `forcing_solar_volcanic.csv` | CC BY-SA 4.0 (share-alike) |
| `species_configs_properties.csv` | Structure and defaults Apache-2.0; calibrated values CC BY-SA 4.0 |
| `calibrated_constrained_parameters.csv` | CC BY 4.0 |

The direct source of all the data is

> Smith, C. (2024). FaIR calibration data (v1.4.1) [Data set]. Zenodo.
> <https://doi.org/10.5281/zenodo.10566813>

which states CC BY 4.0. That record contains values adapted from four datasets
that state CC BY-SA 4.0, so the files that hold those values are labelled here
with the stricter licence. Which licence finally applies has not been
settled with the authors.

| Dataset under CC BY-SA 4.0 | What it supplies |
| --- | --- |
| RCMIP protocol v5.1.0, <https://doi.org/10.5281/zenodo.4589756> | The eight scenarios, and the split of historical HFC and PFC totals into 20 species |
| Historical greenhouse gas concentrations for CMIP6 v1.2.0, <https://doi.org/10.22033/ESGF/input4MIPs.1118> | The early concentrations (mostly to about 1980) from which 16 halogenated gases in the historical emissions were inverted, and four 1750 baselines in the species table |
| Biomass burning emissions for CMIP6 v1.2, <https://doi.org/10.22033/ESGF/input4MIPs.1117> | Burning emissions before 1997, and with them nine other 1750 baselines in the species table |
| SOLARIS-HEPPA solar forcing for CMIP6 v3.2, <https://doi.org/10.22033/ESGF/input4MIPs.1122> | Solar forcing, by way of IPCC AR6 |

**Unresolved.** No named licence was found for five inputs: GFED4.1s and the
Global Carbon Budget 2023 (both ask to be cited), the PMIP4 solar
reconstruction, and two stratospheric aerosol records behind the volcanic
series. None was found to forbid redistribution. The files that contain them
have `"licence_status": "unresolved"` in the manifest.

**Decided.** On 2027-01-01 the repository owner decided to keep these labels: CC
BY-SA 4.0 on every file that holds share-alike values, as the conservative
reading, and the files built on inputs with no named licence kept in the pack
and marked unresolved.

**The historical emissions are not the published inventories.** fair-calibrate
multiplies every gas except CO2, CH4 and the short-lived species by a factor of
its own, fitted so that the emissions reproduce the observed 2019
concentration: N2O by 1.08, CF4 by 1.34, HFC-32 by 1.90, NF3 by 7.45. The
scenarios start from the rescaled 2022 level.

`manifest.json` lists every dataset under `upstreams`, with its version, DOI,
licence wording and the date it was read, and says for each file what was taken
from where, or which datasets its parameters were fitted to. The parameter file
was fitted to emissions and forcing built from all of these datasets.
[#195](https://github.com/johnymontana/world-data-models/issues/195)
asks whether the fitted parameters inherit those terms. The owner decision
is open in [#250](https://github.com/johnymontana/world-data-models/issues/250).
Pending that decision the file keeps the publisher’s CC BY 4.0 label and
the manifest identifies the inputs as `fitted`.
The other datasets (PRIMAP-hist v2.5, CEDS, IGCC 2022 and the rest)
state CC BY 4.0. The structure and default values of
`species_configs_properties.csv` come from the FaIR Python package
(<https://github.com/OMS-NetZero/FAIR>).

If you use the pack, cite the Zenodo record, Smith et al. (2024),
<https://doi.org/10.5194/gmd-17-8569-2024>, and for the scenarios Nicholls et
al. (2020), <https://doi.org/10.5194/gmd-13-5175-2020>. If you share an adapted
version of a share-alike file, share it under CC BY-SA 4.0.

The pack is rebuilt byte for byte by `validation/fair/fetch_sources.py` and
`validation/fair/build_pack.py`; see `validation/fair/README.md`.

The app serves a copy of these files, made and checked at build time by
`app/scripts/sync-packs.mjs`. Edit them here only.
