# Data licences: what may be used and how it is labelled

Decided by the repository owner on 2027-01-01 ([plan, section 11](../PLAN.md#11-decisions)).
This page is the detail behind rule 2 of [AGENTS.md](../../AGENTS.md).

## The policy

| Data | Commit in a pack | Read live | Label |
| --- | --- | --- | --- |
| Open licence (CC BY, CC0, public domain, OGL and the like) | yes | yes | the licence |
| Share-alike (CC BY-SA, ODbL) | yes; adapted files keep the licence | yes | share-alike |
| Non-commercial (CC BY-NC, CC BY-NC-SA), redistribution allowed | yes | yes | non-commercial use only |
| A service whose terms limit its use to non-commercial purposes | by the licence of the data | yes, within its limits | non-commercial, and that it is the service |
| US Government work with no licence statement | yes for the named series NOAAGlobalTemp and NASA GISTEMP, with the requested citations. Ask about any other. | yes | US Government work, no licence statement |
| NOAA GML greenhouse gas records | yes with the requested citations, subject to the [disclaimer](https://gml.noaa.gov/about/disclaimer.html) and the Scripps terms below | yes | US Government work, public domain. Add CC BY 4.0 for Mauna Loa. |
| No named licence found, and nothing found that forbids redistribution | only by decision of the owner: so far inputs of the scenario pack, the CMIP7 marker emissions (#40) and the IBTrACS storm tracks (#105) | yes | unresolved |
| Cited numbers from a copyrighted report with no open licence (IPCC AR6, in `packs/ar6-budgets` and `packs/emissions-by-gas`) | the numbers only, each with its report and table; no text, table layout or figure | – | the publisher's terms, no open licence |
| Redistribution allowed only inside a larger product, on the publisher's conditions (HydroSHEDS) | only by decision of the owner: so far HydroSHEDS inside the atlas (#106), not as a dataset of its own | only if its terms allow that use | the publisher's terms, with their conditions |
| Redistribution not allowed (GADM, WorldClim) | **never** | only if its terms allow that use | the publisher's terms |
| Paid | **never** | **never** | |

A licence that forbids adapted versions (the ND family) allows a verbatim copy
only. Regridding, averaging or converting units makes an adapted version, so
such data is rarely of use in a pack.

The label goes in three places: the manifest, the interface wherever the data is
shown, and the docs. The [README](../../README.md#licences) warns anyone who
wants to use the packs or run the site commercially.

## AR6 scenario pathways

The [AR6 Scenarios Database, version 1.1](https://doi.org/10.5281/zenodo.7197970)
record allows scientific research and science communication, with restrictions
on redistributing substantial parts of the database. Access to the files is
restricted. This is the record summary read on 1 January 2027
([#49](https://github.com/johnymontana/world-data-models/issues/49)).
The full legal terms were not reviewed.

The owner dropped the planned subset on that date. The explorer links to
the database and ships none of its files. The emissions inputs in
`packs/scenarios` and the report figure data in `packs/ar6-warming`
have separate sources and terms.

## Writing it in a manifest

Every manifest gives a licence for what the pack holds, and one for each source.
Use [SPDX identifiers](https://spdx.org/licenses/), as
`packs/scenarios/manifest.json` does:

```json
"licence": { "spdx": "CC-BY-NC-4.0", "url": "https://creativecommons.org/licenses/by-nc/4.0/" }
```

The committed graph and array packs in `app/static/packs/` use a plain
string, for example `"licence": "CC-BY-NC-4.0"`, with the address in
`licence_url`. The loaders accept this form and an object with an `spdx`
string. Both go through `licenceString`. New manifests should use the
identifier even where older ones spell it "CC BY 4.0".

One licence on the manifest covers everything in the pack. Without it, every file
needs its own. Every entry under `sources` or `upstreams` needs one too. A file's
`source` (singular) is the address the file was made from, and is under the file's
licence. `npm test` fails on anything left out.

| Case | Write |
| --- | --- |
| Parts under different licences | an expression, every part of which applies: `Apache-2.0 AND CC-BY-SA-4.0` |
| US Government work, no licence statement | `LicenseRef-US-Government-no-statement`, and the requested citation in `attribution` |
| US Government work its publisher calls public domain | `LicenseRef-US-public-domain` |
| NOAA STAR's own terms: free use with credit, without the words "public domain" | `LicenseRef-NOAA-STAR`, and the credit in `citation` or `attribution` |
| Japan's Public Data License 1.0: any use, commercial too, with the source cited and edits stated | `LicenseRef-Japan-PDL-1.0`. It is not an SPDX identifier; its text says it is compatible with CC BY 4.0 |
| Cited numbers from an IPCC report | `LicenseRef-IPCC`, with the copyright notice found and where; `LicenseRef-IPCC AND CC-BY-4.0` if the file also holds open data |
| A paper the knowledge pack cites, with no open licence | `publisher terms`; `publisher terms (accepted manuscript: CC-BY)` if that version alone is open; `arXiv non-exclusive distribution licence` for a preprint under it; `unknown` if its terms were not found |
| No licence named | `NOASSERTION`, with the wording found, where and when |
| The file's licence is known, an input's is not | the file's licence, and beside it `"licence_status": "unresolved"` |
| The service restricts use, not the data | the data's licence, and beside it `"service_terms": "non-commercial"` and `"service_terms_url"` |

The last case is Open-Meteo: its data is CC BY 4.0, and its free API is for
non-commercial use. Both statements are true, so both are recorded.

`licence_status` and `service_terms` take only the values shown. Any other value is
an error, because it would hide a restriction.

If sources disagree, use the stricter reading and say so in `licence_note`.
For the existing CMIP6 pattern pack, the modelling centres have since
relaxed the terms. The pack uses the later terms where the current controlled
vocabulary and the dataset DOI record agree. Its source entries preserve
both the older file text and the current licence. This is the working
assumption in [#177](https://github.com/johnymontana/world-data-models/issues/177)
pending the owner’s decision.
Do not write a licence nobody has read. A share-alike or non-commercial input sets
the licence of anything adapted from it, so look one level up from the file you
downloaded.

## Showing it on a page

`describeLicence` in `app/src/lib/packs/licence.ts` turns a manifest entry into a class
and a label, and `LicenceLabel.svelte` beside it shows the label; see
[app foundation](../architecture/app-foundation.md#licences-srclibpackslicence).
The classes, strictest first for a reuser: `non-commercial`, `restricted` (the
publisher's own terms, or no adapted versions), `unresolved`, `share-alike`,
`no-statement`, `open`. A string it does not know is an error, and a test fails:
read the terms, then add it.

The Data and licences section follows the packs each page opens in this
tab, including data from a shared worker. The terms for the knowledge
pack and those of the sources it cites appear separately. Unknown terms
stay visible with the warning “not recognised, check its terms”.

CSV files carry the source, licence and credit in columns. Observations
include source URLs and the citation for each series. The warming map
includes the pattern pack's attribution and, for a model run, the credits
for its scenario inputs. The gas table includes the PRIMAP citation and
its restrictions. Exported run records include terms for the files and
their upstream sources when the relevant manifests are available.

## What is in the repository

`npm test` compares both tables with the manifests and with the list in
`pipeline/live-data-probe.mjs`, and fails if either is out of date. After adding
a pack, run `UPDATE_LICENCES=1 npm test` in `app/` to rewrite the first. Edit the
second by hand.

### Packs

In `packs/observations`, the annual global land and ocean series of
[NOAAGlobalTemp 6.1.0](https://www.ncei.noaa.gov/products/land-based-station/noaa-global-temp)
and [NASA GISTEMP v4](https://data.giss.nasa.gov/gistemp/) are US Government
works with no licence statement. The publisher pages checked on 2027-01-02
ask for citations, recorded in the manifest. This exception does not
cover NCEI ocean heat. [Berkeley Earth](https://berkeleyearth.org/data/)
states the non-commercial terms on the same date.

"Contents" is what the pack holds. "Sources" are the datasets and inputs its
manifest names; for the knowledge pack they are the papers and software it cites
and quotes briefly, which it does not redistribute.

<!-- packs:start -->
| Pack | Of its | In the manifest | Class | Label |
| --- | --- | --- | --- | --- |
| `app/static/basemap` | contents | `Public domain` | open | Public domain |
| `app/static/basemap` | sources | `Public domain (https://www.naturalearthdata.com/about/terms-of-use/)` | open | Public domain |
| `app/static/packs/atlas` | contents | `CC BY 4.0` | open | CC BY 4.0 |
| `app/static/packs/atlas` | sources | `CC BY 4.0` | open | CC BY 4.0 |
| `app/static/packs/cities` | contents | `Public domain` | open | Public domain |
| `app/static/packs/cities` | sources | `Public domain (https://www.naturalearthdata.com/about/terms-of-use/)` | open | Public domain |
| `app/static/packs/knowledge` | contents | `CC-BY-4.0` | open | CC BY 4.0 |
| `app/static/packs/knowledge` | sources | `Apache-2.0` | open | Apache-2.0 |
| `app/static/packs/knowledge` | sources | `BSD-3-Clause` | open | BSD 3-Clause |
| `app/static/packs/knowledge` | sources | `CC-BY-3.0` | open | CC BY 3.0 |
| `app/static/packs/knowledge` | sources | `CC-BY-4.0` | open | CC BY 4.0 |
| `app/static/packs/knowledge` | sources | `CC-BY-NC-4.0` | non-commercial | CC BY-NC 4.0 · non-commercial use only |
| `app/static/packs/knowledge` | sources | `CC-BY-NC-ND-4.0` | non-commercial, restricted | CC BY-NC-ND 4.0 · non-commercial use only, no adapted versions |
| `app/static/packs/knowledge` | sources | `CECILL-2.1` | share-alike | CeCILL 2.1 · share-alike |
| `app/static/packs/knowledge` | sources | `MIT` | open | MIT |
| `app/static/packs/knowledge` | sources | `arXiv non-exclusive distribution licence` | restricted | arXiv distribution licence · no open licence |
| `app/static/packs/knowledge` | sources | `publisher terms (accepted manuscript: CC-BY)` | restricted | Publisher’s terms, accepted manuscript CC BY · no open licence |
| `app/static/packs/knowledge` | sources | `publisher terms` | restricted | Publisher’s terms · no open licence |
| `app/static/packs/knowledge` | sources | `unknown` | unresolved | Licence unknown · unresolved |
| `app/static/packs/patterns` | contents | `CC-BY-4.0` | open | CC BY 4.0 |
| `app/static/packs/patterns` | sources | `CC-BY-4.0` | open | CC BY 4.0 |
| `app/static/packs/patterns` | sources | `CC0-1.0` | open | CC0 1.0 |
| `app/static/packs/systems-world3` | contents | `MIT` | open | MIT |
| `app/static/packs/systems-world3` | sources | `CECILL-2.1` | share-alike | CeCILL 2.1 · share-alike |
| `app/static/packs/systems-world3` | sources | `MIT` | open | MIT |
| `packs/ar6-budgets` | contents | `LicenseRef-IPCC AND CC-BY-4.0` | restricted | IPCC terms and CC BY 4.0 · no open licence |
| `packs/ar6-budgets` | sources | `CC-BY-4.0` | open | CC BY 4.0 |
| `packs/ar6-budgets` | sources | `LicenseRef-IPCC` | restricted | IPCC terms · no open licence |
| `packs/ar6-warming` | contents | `CC-BY-4.0` | open | CC BY 4.0 |
| `packs/coast-charleston` | contents | `CC-BY-4.0` | open | CC BY 4.0 |
| `packs/coast-charleston` | contents | `LicenseRef-US-public-domain` | open | US Government work, public domain |
| `packs/coast-charleston` | sources | `CC-BY-4.0` | open | CC BY 4.0 |
| `packs/coast-charleston` | sources | `LicenseRef-US-public-domain` | open | US Government work, public domain |
| `packs/emissions-by-gas` | contents | `CC-BY-NC-SA-4.0` | non-commercial, share-alike | CC BY-NC-SA 4.0 · non-commercial use only, share-alike |
| `packs/emissions-by-gas` | contents | `LicenseRef-IPCC AND CC-BY-4.0 AND CC-BY-3.0` | restricted | IPCC terms and CC BY 4.0 and CC BY 3.0 · no open licence |
| `packs/emissions-by-gas` | sources | `CC-BY-3.0` | open | CC BY 3.0 |
| `packs/emissions-by-gas` | sources | `CC-BY-4.0` | open | CC BY 4.0 |
| `packs/emissions-by-gas` | sources | `LicenseRef-IPCC` | restricted | IPCC terms · no open licence |
| `packs/emissions-history` | contents | `CC-BY-4.0 AND CC-BY-3.0-IGO AND LicenseRef-US-public-domain` | open | CC BY 4.0 and CC BY 3.0 IGO and US Government work, public domain |
| `packs/emissions-history` | contents | `CC-BY-4.0` | open | CC BY 4.0 |
| `packs/emissions-history` | contents | `LicenseRef-US-public-domain` | open | US Government work, public domain |
| `packs/emissions-history` | sources | `CC-BY-3.0-IGO` | open | CC BY 3.0 IGO |
| `packs/emissions-history` | sources | `CC-BY-4.0` | open | CC BY 4.0 |
| `packs/emissions-history` | sources | `LicenseRef-US-public-domain` | open | US Government work, public domain |
| `packs/observations` | contents | `CC-BY-4.0` | open | CC BY 4.0 |
| `packs/observations` | contents | `CC-BY-NC-4.0` | non-commercial | CC BY-NC 4.0 · non-commercial use only |
| `packs/observations` | contents | `LicenseRef-Japan-PDL-1.0` | open | Public Data License 1.0 (Japan) |
| `packs/observations` | contents | `LicenseRef-NOAA-STAR` | open | NOAA STAR terms, free use with credit |
| `packs/observations` | contents | `LicenseRef-US-Government-no-statement` | no-statement | US Government work, no licence statement |
| `packs/observations` | contents | `LicenseRef-US-public-domain AND CC-BY-4.0` | open | US Government work, public domain and CC BY 4.0 |
| `packs/observations` | contents | `LicenseRef-US-public-domain` | open | US Government work, public domain |
| `packs/observations` | contents | `OGL-UK-3.0` | open | Open Government Licence 3.0 (UK) |
| `packs/scenarios` | contents | `Apache-2.0 AND CC-BY-SA-4.0` | share-alike | Apache-2.0 and CC BY-SA 4.0 · share-alike |
| `packs/scenarios` | contents | `CC-BY-4.0` | open | CC BY 4.0 |
| `packs/scenarios` | contents | `CC-BY-SA-4.0` | unresolved, share-alike | CC BY-SA 4.0 · share-alike, some inputs have no named licence |
| `packs/scenarios` | sources | `Apache-2.0` | open | Apache-2.0 |
| `packs/scenarios` | sources | `CC-BY-4.0` | open | CC BY 4.0 |
| `packs/scenarios` | sources | `CC-BY-SA-4.0` | share-alike | CC BY-SA 4.0 · share-alike |
| `packs/scenarios` | sources | `NOASSERTION` | unresolved | No named licence · unresolved |
| `packs/stock-turnover` | contents | `CC-BY-4.0` | open | CC BY 4.0 |
| `packs/stock-turnover` | sources | `CC-BY-4.0` | open | CC BY 4.0 |
| `packs/stock-turnover` | sources | `LicenseRef-US-public-domain` | open | US Government work, public domain |
<!-- packs:end -->

NOAA's greenhouse gas records in `packs/observations` retain the public-domain
label pending the owner's answer to #167. On 2027-01-01 the laboratory's
disclaimer described information on government servers as public domain
unless annotated otherwise. Cite the data separately, do not claim authorship
or imply endorsement, and identify edits.
Its Mauna Loa record is `LicenseRef-US-public-domain AND CC-BY-4.0`, because its
header says the values to April 1974 come from the Scripps website, whose data is
CC BY 4.0.

The table lists packs, not the bundles in `app/static/bundles/`; their build reports
give the licences. One has other data than the packs: `coast-charleston.rl` is
`ODbL-1.0 AND CDLA-Permissive-2.0 AND CC-BY-4.0`. Its streets come from OpenStreetMap,
so it is share-alike. [Coastal flooding](coast.md) at `/coast` credits
© OpenStreetMap contributors and Overture Maps Foundation on the map.
The hospitals are under CDLA Permissive 2.0 and the ground heights under CC BY 4.0.

Two committed data files are limited to non-commercial use.
`packs/observations/data/temperature-berkeley.csv` is CC BY-NC 4.0.
Credit [Berkeley Earth](https://www.berkeleyearth.org/) and the BEST-HR
preprint named in the manifest. The other file is
`packs/emissions-by-gas/emissions.csv`, from PRIMAP-hist 2.8, which is also share-alike. It has a
pack of its own so that `packs/emissions-history` stays under open terms.
The knowledge pack's `non-commercial` rows are papers it cites, not files in it.
Two committed data files are marked `restricted`, `packs/ar6-budgets/budgets.json` and
`packs/emissions-by-gas/context.json`: they hold numbers cited from the IPCC's AR6 report beside open data. Of the
twelve data files in `packs/scenarios`, eleven are share-alike and ten contain
values from inputs with no named licence;
[its README](../../packs/scenarios/README.md) says which.

Outside the packs, `validation/fair/rcmip` and `validation/fair/golden/rcmip-fair-*`
are share-alike too: CC BY-SA 4.0, adapted from the RCMIP protocol v5.1.0
(doi:10.5281/zenodo.4589756), with 13 species in four of the five files from
`packs/scenarios`, whose credits their manifest repeats. They are test data that the app does not serve.

The World3 graph transcribes the equations and tables in WorldDynamics.jl
under MIT. Its manifest includes the notice. The CeCILL 2.1 entry applies
to PyWorld3, the offline reference. The repository contains numerical
outputs of that software. It contains neither its code nor its table file.

### Live sources

Every source the [live-data probe](../spikes/05-live-data.md) reads, including two
routes a browser refuses. No page reads any of them yet. "In a manifest" is what
to write if data from it is baked into a pack.

<!-- live:start -->
| Source | In a manifest | Service terms | Class | Basis |
| --- | --- | --- | --- | --- |
| ERA5 Zarr, storage API route | `CC-BY-4.0` | – | open | Climate Data Store entry doi:10.24381/cds.adbb2d47; credit Copernicus |
| ERA5 Zarr, plain bucket URL | `CC-BY-4.0` | – | open | The same data; the browser refuses this route |
| CMIP6 Zarr catalogue (Google) | `NOASSERTION` | – | unresolved | Terms are set per model. Read those of each model used |
| CMIP6 Zarr catalogue (AWS) | `NOASSERTION` | – | unresolved | As above |
| AR6 sea-level Zarr, storage API route | `CC-BY-4.0` | – | open | doi:10.5281/zenodo.5914710 |
| Overture places GeoParquet | `CDLA-Permissive-2.0` | – | open | Overture's attribution page, read 2027-01-01, for most providers of this theme; check the `sources` column of the rows used. Other themes include ODbL |
| geoBoundaries API | `CC-BY-4.0 AND ODbL-1.0` | – | share-alike | Stated per boundary, compatible with one or the other; recorded as the stricter. Check each file |
| IPCC reference regions (GitHub raw) | `CC-BY-4.0` | – | open | The Atlas repository |
| Terrarium elevation tile | `NOASSERTION` | – | unresolved | A mosaic of national datasets under their own terms, with no licence for the whole; the attribution list is in tilezen/joerd, `docs/attribution.md` |
| Planet PMTiles (Source Cooperative) | `ODbL-1.0` | – | share-alike | OpenStreetMap data |
| NOAAGlobalTemp listing | `LicenseRef-US-Government-no-statement` | – | no-statement | No licence found. The survey used version 6.0.0 (10.25921/rzxg-p717). The pack uses 6.1.0 (10.25921/vvaa-wq11) with the named global subset |
| Berkeley Earth summary | `CC-BY-NC-4.0` | – | non-commercial | berkeleyearth.org/data, read 2027-01-01; credit Berkeley Earth with a reference to its site |
| NASA GISTEMP table | `LicenseRef-US-Government-no-statement` | – | no-statement | No licence found; asks for citation. The browser refuses this route |
| Our World in Data CO2 (GitHub raw) | `CC-BY-4.0` | – | open | For its own work. Third-party series keep their terms: check each column used |
| Climate indicators repo (GitHub raw) | `CC-BY-4.0` | – | open | The repository's licence |
| PRIMAP-hist 2.8 (Zenodo) | `CC-BY-NC-SA-4.0` | – | non-commercial, share-alike | doi:10.5281/zenodo.22876287, read 2027-01-01. Version 2.6.1 is CC BY 4.0 |
| Climate TRACE API | `CC-BY-4.0` | – | open | Except the external datasets it lists |
| Open-Meteo climate API | `CC-BY-4.0` | `non-commercial` | non-commercial | open-meteo.com/en/terms, read 2027-01-01: the free API is for non-commercial use, under 10,000 calls a day, 5,000 an hour and 600 a minute |
| Earth Search STAC | `NOASSERTION` | – | unresolved | A catalogue; each collection states its own licence |
<!-- live:end -->

Unless a row says otherwise, the basis is the licence column of
[research/05](../research/05-data-and-browser-stack.md).

## If you want to use this commercially

Leave out every pack file whose class above includes `non-commercial`, and do not
read live from any source marked so (delete `packs/emissions-by-gas` before the
build, and the gas section of `/kaya` says that it could not be loaded); for Open-Meteo, its paid plan is the
alternative. Then settle the `unresolved` and `restricted` rows with their
publishers, keep `share-alike` files under their licence, and give the attribution
in each manifest. `no-statement` rows are US Government works whose publisher states
no licence: give the citation it asks for, and check what applies where you are.
This page is a record of what was read, not legal advice.
