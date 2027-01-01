# AR6 warming pack

Global warming above 1850–1900 as assessed by IPCC AR6 Working Group I, for
SSP1-1.9, SSP1-2.6, SSP2-4.5, SSP3-7.0 and SSP5-8.5. The FaIR explorer draws it
beside the model's own result. 32 kB, unmodified copies.

| File | Contents |
| --- | --- |
| `ts_warming_ranges_1850-1900_base_panel_b.csv` | Data of Figure SPM.4b. Its `total` rows are the best estimate and very likely range for 2081–2100 |
| `tas_global_SSP*.csv` | Data of Figure SPM.8a: assessed mean and very likely range for each year, 2015–2099 |
| `manifest.json` | For every file: source URL, version and DOI, licence, attribution, SHA-256 |

## How it relates to Table SPM.1

* **2081–2100:** the `total` rows are the long-term column of Table SPM.1,
  value for value (checked against the report's PDF on 2027-01-01; a unit test
  in `app/src/lib/fair-explorer/` holds the numbers).
* **2021–2040 and 2041–2060:** the archive has no file of these two columns.
  The app averages the annual series of Figure SPM.8a over the 20 years. The
  result is not what AR6 assessed for the period, and the app labels it so. It
  is within 0.1 °C of the table, but the range is narrower at both ends in all
  ten cases, as a mean of annual ranges is not the range of a 20-year mean. For SSP1-1.9 in 2021–2040 it gives 1.43 (1.22–1.67) °C where the
  table prints 1.5 (1.2–1.7) °C.

The printed table is not part of this pack because no open licence for the
report itself was found (ipcc.ch/copyright answered 403 on 2027-01-01), and
packs only hold data that may be redistributed. The unit test quotes the
table's numbers, with their source, to check the pack against; the app does not
ship them. The data behind the figures is archived under CC BY 4.0.

## Licence and attribution

CC BY 4.0. Cite both the data and the report:

* Rogelj et al. (2021), data for Figure SPM.4, <https://doi.org/10.5285/bd65331b1d344ccca44852e495d3a049>
* Fyfe et al. (2021), data for Figure SPM.8, <https://doi.org/10.5285/98af2184e13e4b91893ab72f301790db>
* IPCC (2021), Summary for Policymakers, <https://doi.org/10.1017/9781009157896.001>

Rebuild with `python3 pipeline/build_ar6_warming_pack.py`.
