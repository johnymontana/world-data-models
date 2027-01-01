# Emissions history

| File | Contents |
| --- | --- |
| `global.csv` | World CO₂, GtCO₂ a year, 1850–2025, fossil and land use; 2026 is a projection and marked so |
| `warming.csv` | Human-induced warming, °C above 1850–1900, 1850–2025: three attribution methods and their mean |
| `countries.csv` | Population, GDP, energy and CO₂ for the world, the EU-27 and 164 countries by ISO3, 1980–2025 |
| `names.csv` | Their names |

326 kB, of which `countries.csv` is 314 kB (142 kB with gzip). Units, source
columns, licences and checksums are in `manifest.json`.

Things to know:

- GDP (Maddison Project Database 2023) ends in 2022. World GDP is given for
  1980, 1990, 2000, 2010 and from 2015 on.
- Energy comes from the U.S. EIA and not from the Our World in Data table. That
  table's column is largely the Energy Institute's, whose terms could not be
  read, so its redistribution could not be confirmed.
- Country CO₂ leaves out land use and international aviation and shipping. The
  world's includes the latter.
- The 2026 projection takes off the CO₂ that cement absorbs (about 0.7 GtCO₂ a
  year). Earlier years do not.
- A country is included if it has ten years with all four quantities.

Rebuild both budget packs with `pipeline/build_budget_packs.py`. It pins every
source by SHA-256 and stops if one has changed.
