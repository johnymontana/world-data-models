# Remaining carbon budgets

`budgets.json`: remaining carbon budgets for 1.5, 1.7 and 2.0 °C, and the AR6
range of the TCRE (warming per 1000 GtCO₂). Three sources, each named in
`manifest.json` with its licence:

- IPCC AR6 WGI, Table SPM.2 and paragraph D.1.1: from the start of 2020, at
  17, 33, 50, 67 and 83 %.
- Forster et al. (2026), Table 8: the update, from the start of 2026. CC BY 4.0.
- Global Carbon Budget 2026 (preprint): both carried to 2027, and their mean, at
  50 % only. CC BY 4.0.

The numbers are transcribed by hand in `pipeline/build_budget_packs.py`, which
compares them with the published documents before it writes the pack.

The IPCC report states copyright and no open licence. The notice is in the report's
Front Matter; the Summary for Policymakers has none of its own. The IPCC's copyright
page could not be read when this was built. The pack therefore holds only numbers,
as cited facts: no text or figure.
