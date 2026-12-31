# Seed sources

Inputs to `npm run packs`, which writes `static/packs/`.

- `knowledge.json`: hand-written sample graph. Every fact comes from
  `docs/research/01-climate-science-briefing.md` (section 4) and
  `docs/research/04-browser-runnable-models.md`.
- `atlas/IPCC-WGI-reference-regions-v4_coordinates.csv`: copied unchanged from
  the [IPCC-WG1/Atlas](https://github.com/IPCC-WG1/Atlas) repository at commit
  `ed29da33d38ae767d19caafd4cde06042cbe00f4`, licensed CC BY 4.0. Cite:
  Iturbide, M., Fernández, J., Gutiérrez, J.M. et al. Implementation of FAIR
  principles in the IPCC: the WGI AR6 Atlas repository. Scientific Data 9, 629
  (2022). https://doi.org/10.1038/s41597-022-01739-y
- `atlas/meta.json`: the pack's title, licence and attribution.

Both packs are placeholders for the real ones the pipeline will build.
