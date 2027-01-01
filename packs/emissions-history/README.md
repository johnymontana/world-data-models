# Emissions history

| File | Contents |
| --- | --- |
| `global.csv` | World CO₂, GtCO₂ a year, 1850–2025, fossil and land use; 2026 is a projection and marked so |
| `warming.csv` | Human-induced warming, °C above 1850–1900, 1850–2025: three attribution methods and their mean |
| `warming-headline.json` | The authors' headline for 2025, 1.37 °C (likely range 1.1 to 1.7), with its definition |
| `countries.csv` | Population, GDP, energy and CO₂ for the world, the EU-27 and 164 countries by ISO3, 1980–2025 |
| `names.csv` | Their names |
| `coal.csv` | CO₂ per unit of heat for four types of coal and for coke (EIA) |

326 kB, of which `countries.csv` is 314 kB (142 kB with gzip). Units, source
columns, licences and checksums are in `manifest.json`.

Things to know:

- The mean in `warming.csv` is 1.380 °C for 2025. It is that calendar year's own mean;
  the headline is the trend's present value (SR1.5 definition). The carbon budget
  page draws the yearly series, starts its estimate from the last value, and quotes the headline beside it.
- GDP (Maddison Project Database 2023) ends in 2022. World GDP is given for
  1980, 1990, 2000, 2010 and from 2015 on.
- Energy comes from the U.S. EIA and not from the Our World in Data table. That
  table's column is largely the Energy Institute's, whose terms could not be
  read, so its redistribution could not be confirmed.
- Energy and CO₂ do not always cover the same things. CO₂ includes gas flaring and
  cement; the EIA's energy can miss fuels. In 250 of the 6727 rows with all four
  quantities, in 34 countries, CO₂ per energy is above 107.7 g/MJ, the value for coke,
  the highest of any fuel in the EIA's table.
- Population is the United Nations' World Population Prospects 2024, by way of Our
  World in Data, and is CC BY 3.0 IGO. 2024 and 2025 are projections.
- Country CO₂ leaves out land use and international aviation and shipping. The
  world's includes the latter.
- The 2026 projection takes off the CO₂ that cement absorbs (about 0.7 GtCO₂ a
  year). Earlier years do not.
- A country is included if it has ten years with all four quantities.

Rebuild both budget packs with `pipeline/build_budget_packs.py`. It pins every
source by SHA-256 and stops if one has changed.
