# Emissions by gas

**CC BY-NC-SA 4.0: not for commercial use, and anything adapted from it must carry the
same licence.** Never merge it into `packs/emissions-history`, which is under open terms.

| File | Contents |
| --- | --- |
| `emissions.csv` | CO₂, CH₄, N₂O and the fluorinated gases for the world, the EU-27 and 206 countries and territories, 1750–2025 |
| `context.json` | The IPCC's weights for CH₄ and N₂O, and the uncertainty of emissions by gas, for the page's text |

3.17 MB, of which `emissions.csv` is 3.16 MB (1.09 MB with gzip). The plan allows
10–25 MB for national emissions and energy. Columns, units, sources and checksums are
in `manifest.json`.

`emissions.csv` is from PRIMAP-hist 2.8 (Gütschow and Pflüger 2026,
[10.5281/zenodo.22876287](https://doi.org/10.5281/zenodo.22876287)). The choices made, after reading
its data description:

| Choice | Made | Why |
| --- | --- | --- |
| File | the main one, three significant digits | The authors say the uncertainty does not justify the version with eleven |
| Source priority | country reports first (`HISTCR`) | The authors no longer maintain the third-party one and ask not to use it unchecked |
| Category | `M.0.EL`, national total without land use | It is the total of the main file |
| Land use | left out | The authors give it only in another file, not harmonised |
| CO₂ equivalents | GWP100 of the IPCC's AR6 | The latest assessment, and the one the rest of the app uses. The dataset also has SAR, AR4 and AR5 |
| Years | all | The whole range fits the budget. The page's chart starts in 1980 |

Things to know:

- `co2_kt` + `ch4_kt_co2e` + `n2o_kt_co2e` + `fgases_kt_co2e` = `total_kt_co2e` within the
  rounding of the source, for all 57,408 rows. The build and `npm test` both check it.
- HFCs and PFCs are baskets, given only as CO₂ equivalents. SF₆ and NF₃ are in kt of the gas, and
  their CO₂ equivalents are inside `fgases_kt_co2e`, as the dataset computed it.
- An empty cell means that the dataset has no series. It is not a zero.
- The dataset does not say which weights it uses for CH₄ and N₂O. AR6's 27.9 and 273 reproduce every
  total; the separate AR6 value of 27.0 for methane that is not fossil does not.
- The source file has no uncertainties. `context.json` has the indicative ranges of the dataset's paper
  ([Gütschow et al. 2016](https://doi.org/10.5194/essd-8-571-2016), Table 10, row 0EL: world totals, first version), which the page's
  table shows, and those of a review of other inventories (Minx et al. 2021).
- International flights and ships are in no row, the world's included. Antarctica and six groups
  of countries are left out. The Netherlands Antilles have a row, as in the source.
- The authors ask users to tell them about the use; the address is in the Zenodo record.

Version 2.6.1 (10.5281/zenodo.15016289) is CC BY 4.0, should the licence become a problem.

Rebuild with `python3 -I pipeline/build_gases_pack.py --cache DIR`; with `--check` it compares a
rebuild with the committed files byte for byte. Sources are pinned by SHA-256.
