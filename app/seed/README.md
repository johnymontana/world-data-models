# Seed sources

Inputs to `npm run packs`, which writes `static/packs/atlas/`. The same command
builds `static/packs/knowledge/` from `knowledge/entries/` at the root of the
repository; see [knowledge/README.md](../../knowledge/README.md).

- `atlas/IPCC-WGI-reference-regions-v4_coordinates.csv`: copied unchanged from
  the [IPCC-WG1/Atlas](https://github.com/IPCC-WG1/Atlas) repository at commit
  `ed29da33d38ae767d19caafd4cde06042cbe00f4`, licensed CC BY 4.0. Cite:
  Iturbide, M., Fernández, J., Gutiérrez, J.M. et al. Implementation of FAIR
  principles in the IPCC: the WGI AR6 Atlas repository. Scientific Data 9, 629
  (2022). https://doi.org/10.1038/s41597-022-01739-y
- `atlas/meta.json`: the pack's title, licence and attribution.

The atlas pack is a placeholder for the real one the pipeline will build.
