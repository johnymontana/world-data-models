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
| `manifest.json` | For every file: source URL, version and DOI, licence, attribution, SHA-256 |

Emissions are on mid-year timepoints (1750.5 is the year 1750) in FaIR's
units: Gt CO2/yr for CO2, Mt/yr for CH4, N2O (as N2O) and the short-lived
forcers, kt/yr for the halogenated gases. Forcing is on year boundaries.

## Things to know before using it

* The calibration is constrained to observations up to 2022 and was made with
  the emissions in this pack, which are the SSPs re-harmonised to a history
  of observed emissions that runs to 2021. Running it with other emissions histories (the
  original RCMIP SSPs, say) is outside what it was calibrated for.
* It is not the calibration behind the IPCC AR6 figures, though it follows
  the same method with later data. Its median warming for 2081–2100 lies
  inside the AR6 very likely range for every scenario, and below the AR6 best
  estimate for the high-emission ones (3.1 K against 3.6 K for SSP3-7.0).
* The species table keeps the values the calibration was made with, including
  a molecular weight of 78.014 for HFC-23 that later FaIR releases correct to
  70.014.

## Licence and attribution

Everything here is redistributable. The data are from

> Smith, C. (2024). FaIR calibration data (v1.4.1) [Data set]. Zenodo.
> <https://doi.org/10.5281/zenodo.10566813>

under the Creative Commons Attribution 4.0 International licence (CC BY 4.0),
described in Smith et al. (2024), <https://doi.org/10.5194/gmd-17-8569-2024>.
The structure and default values of `species_configs_properties.csv` come
from the FaIR Python package (<https://github.com/OMS-NetZero/FAIR>,
Apache-2.0). The emissions are the CMIP6 SSP scenarios of the RCMIP protocol
(Nicholls et al. 2020, <https://doi.org/10.5194/gmd-13-5175-2020>) and
historical inventories (Global Carbon Project, PRIMAP-hist, GFED, CEDS) as
compiled and harmonised by fair-calibrate. `manifest.json` has the details
per file. If you use the pack, cite the Zenodo record and Smith et al.
(2024).

The pack is rebuilt byte for byte by `validation/fair/fetch_sources.py` and
`validation/fair/build_pack.py`; see `validation/fair/README.md`.

The app serves a copy of these files, made and checked at build time by
`app/scripts/sync-packs.mjs`. Edit them here only.
