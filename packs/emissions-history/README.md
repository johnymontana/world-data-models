# Emissions history

| File | Contents |
| --- | --- |
| `global.csv` | World CO₂, GtCO₂ a year, 1850–2025, fossil and land use; 2026 is a projection and marked so |
| `warming.csv` | Human-induced warming, °C above 1850–1900, 1850–2025: three attribution methods and their mean |
| `countries.csv` | Population, GDP, energy and CO₂ for the world, the EU-27 and 164 countries by ISO3, 1980–2025 |
| `names.csv` | Their names |
| `coal.csv` | CO₂ per unit of heat for four types of coal (EIA) |

326 kB, of which `countries.csv` is 314 kB (142 kB with gzip). Units, source
columns, licences and checksums are in `manifest.json`.

Things to know:

- GDP (Maddison Project Database 2023) ends in 2022. World GDP is given for
  1980, 1990, 2000, 2010 and from 2015 on.
- Energy comes from the U.S. EIA and not from the Our World in Data table. That
  table's column is largely the Energy Institute's, whose terms could not be
  read, so its redistribution could not be confirmed.
- Energy and CO₂ do not always cover the same things. CO₂ includes gas flaring and
  cement; the EIA's energy can miss fuels. In 325 of the 6727 rows with all four
  quantities, CO₂ per energy is above that of any coal.
- Population is the United Nations' World Population Prospects 2024, by way of Our
  World in Data, and is CC BY 3.0 IGO. 2024 and 2025 are projections.
- Country CO₂ leaves out land use and international aviation and shipping. The
  world's includes the latter.
- The 2026 projection takes off the CO₂ that cement absorbs (about 0.7 GtCO₂ a
  year). Earlier years do not.
- A country is included if it has ten years with all four quantities.

Rebuild both budget packs with `pipeline/build_budget_packs.py`. It pins every
source by SHA-256 and stops if one has changed.
