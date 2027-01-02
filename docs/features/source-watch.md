# Source watch and literature radar

Once a week a GitHub Actions job asks the sources this lab depends on what is
new, and opens issues. It pushes nothing, opens no pull request and merges
nothing. New knowledge still enters only through a pull request the owner
reviews. The code is in [pipeline/watch/](../../pipeline/watch/README.md), the
workflow in `.github/workflows/watch.yml`.

**Status on 2027-01-01:** it has run live from a development machine as a dry
run. It has never run on GitHub: see [First run](#first-run).

## What a hit does

| Found | Raised as | Paper intake |
| --- | --- | --- |
| New version of a source the app uses | One issue, labels `watch`, `watch:used` | Started, if the item has a DOI |
| Flagship update | One issue, labels `watch`, `watch:flagship` | Started, if the item has a DOI and is the only work with that title and edition |
| Correction or retraction of a paper the app relies on | One issue, labels `watch`, `watch:used` | Never: a person reads the notice |
| Literature | One digest a week, "Literature radar: 2026-W53", labels `watch`, `watch:radar` | Never. Comment `/intake <DOI>` on the digest |

An issue gives the old and new version, dates, links, licence where known, what
in the repository depends on the source, and a next step. One source gets at
most five issues per run, retractions first; the rest follow in later runs.

Intake means starting `.github/workflows/paper-intake.yml` with the inputs
`doi`, `issue` and `reason`. That workflow is separate work. While the file is
absent nothing is started and the issue says so; the `/intake` comment also only
works once it exists. One run starts at most three intakes, sources the app uses
first. The repository variable `MAX_AUTO_INTAKES` changes the limit, and 0 turns
automatic starts off. An item left waiting is not started by a later run.

Two kinds of item are raised with the `/intake` line but wait for a person,
because anyone could have produced them:

- Several works with the title and year of one annual paper. The search for the
  two annual papers accepts only DOIs of *Earth System Science Data* and its
  preprint series, but a stranger could still submit a preprint there.
- A successor that only the other work claims. Crossref copies such a claim onto
  our source's record whoever registered it. It is trusted when our source's own
  publisher states it, or the two DOIs share a prefix.

## What is watched

The live run on 2027-01-01 covered the checks below except the three Relate
packages. Their dry runs use local npm and PyPI responses in
[`relate.test.mjs`](../../pipeline/watch/test/relate.test.mjs).

### Sources the app uses

| Source | Checked by | Baseline |
| --- | --- | --- |
| FaIR calibration (fair-calibrate) | Newest version of the Zenodo series | 1.4.1 |
| FaIR climate model (Python package fair) | PyPI release feed | 2.3.0 |
| Relate browser engine (`@relate/relate-wasm`) | Highest final x.y.z version on npm | 1.7.0 |
| Relate wheel (`relate-db`) | PyPI release feed | 1.7.0 |
| `@johnymontana/spatially-relate` | Highest final x.y.z version on npm | 0.6.0 |
| FaIR calibration paper (corrections, retraction) | Crossref notices on the DOI | as published |
| FaIR model description paper (corrections, retraction) | Crossref notices on the DOI | as published |
| RCMIP protocol (SSP emissions) | Newest version of the Zenodo series | v5.1.0 |
| IPCC WGI reference regions (version 4 coordinates) | SHA-256 of the upstream file | v4, revision ed29da3 |
| IPCC WGI Atlas repository (archived release) | Newest version of the Zenodo series | v2.0-final |
| Natural Earth vector data | Release tags of the upstream repository; pre-releases are ignored | 5.1.2 |
| Natural Earth 1:110m land (published download) | ETag of the published download | file of 2021-09-04 |
| Natural Earth 1:110m coastline (published download) | ETag of the published download | file of 2021-09-04 |
| CMIP7 ScenarioMIP scenario data (IIASA release) | Newest version of the Zenodo series | v0.1 |
| CMIP7 ScenarioMIP greenhouse gas concentrations | Newest version of the Zenodo series | 1.1.0 |
| CMIP7 ScenarioMIP design paper (corrections, retraction) | Crossref notices on the DOI | as published |

The browser engine and the wheel can appear on their registries at different
times. Each gets its own notice. Follow the [Relate upgrade
steps](../architecture/relate-upgrade.md) to change them together and check
compatibility with spatially-relate. The watch list dates come from the
[Relate release record](../research/03-relate-engine.md) and, for
spatially-relate, the [date its version was observed](../research/02-spatially-relate-audit.md).

Every `manifest.json` outside `pipeline/` is also read on each run. Any source
there with a DOI or a Zenodo record is watched without an entry. On 2027-01-01
that added 24, such as PRIMAP-hist and CEDS behind the scenario pack and the two
GFDL-ESM4 datasets behind the warming pattern. A manifest source with
neither a DOI nor an entry is listed in the job summary as not watched. A paper
named in a manifest is checked for corrections and retractions even if an entry
below looks for its newer editions, which is a different question.

### Flagship updates

| Source | Checked by | Baseline |
| --- | --- | --- |
| Indicators of Global Climate Change (annual paper) | Crossref, by publisher, title and year | 2025 |
| Indicators of Global Climate Change (data) | Newest version of the Zenodo series | IGCC-2025a |
| Global Carbon Budget (annual paper) | Crossref, by publisher, title and year | 2026 (preprint) |
| Global Carbon Budget (data) | DataCite, by title and year | 2026 |
| WMO State of the Global Climate | Crossref, by publisher, title and year | 2025 |
| UNEP Emissions Gap Report | Crossref, by publisher, title and year | 2026 |
| IPCC reports with an IPCC DOI | New DOIs registered by the IPCC at Crossref | registrations up to 2026-12-31 |
| IPCC assessment volumes (Cambridge University Press) | Crossref, by publisher, title, year and volume | 2022 (impacts, mitigation) |
| IPCC announcements of approved reports | News feed, by title | announcements up to 2026-12-31 |
| Copernicus Global Climate Highlights | Whether the page for the next year exists | 2025 |
| Copernicus European State of the Climate | Whether the page for the next year exists | 2025 |
| BAMS State of the Climate | Crossref, by publisher, title and year | 2025 |

For the annual papers the preprint and the published paper are separate items,
because the numbers can change between them.

### Not watched automatically

- **CMIP7 forcing delivery on ESGF (input4MIPs).** The CMIP office site answers automated clients with a browser challenge. The two Zenodo entries cover the scenario data and the greenhouse gas files; gridded emissions have no entry.
- **IIASA ScenarioMIP Explorer.** A web application with no versioned public listing found. Its data release is watched through its Zenodo record.
- **IPCC report pages.** The page tried here refused automated clients (403). Reports are watched through DOI registrations and the IPCC news feed.
- **New CMIP6 dataset versions on ESGF.** The DOI of a CMIP6 dataset stays the same when files are replaced, and its version field dates the record and not the data. Only a registered successor DOI is noticed.
- **Fire emissions behind the historical emissions (GFED).** The scenario pack's manifest names it by its site only, with no DOI to check. PRIMAP-hist and CEDS are named there by DOI, so the manifest scan watches them.

## The radar

It asks [OpenAlex](https://openalex.org) for works published in the last 35
days, for each topic in `pipeline/watch/radar.json`: works whose title or
abstract has one of the topic's terms, and works that cite one of its seed
papers. The score is a sum, printed with each work:

| Reason | Points |
| --- | --- |
| A topic's term in the title | 3 |
| Otherwise, a topic's term in the abstract | 1 |
| Matches another topic as well | 1 |
| Cites a seed work | 2, and 1 for each further one, at most 4 |
| Venue on the list in `radar.json` | 2 |
| Peer-reviewed article, inferred as described below | 1 |
| Article deposited in a repository without a journal | −2 |

Works below 3 points are dropped. So are works without a DOI, retracted works,
works already in the knowledge graph or an earlier digest, and works the watch
has raised as an issue, now or earlier. When several works share a title, the one
in a peer-reviewed or listed journal represents them and the others are named
under it. The top 15 are listed. Known DOIs come from the pack files and from
`node pipeline/knowledge/query.mjs dois`.

**Peer review is inferred.** The index calls comments and news in journals
articles too. So "peer-reviewed article" is claimed only for a journal on the
index's core list and a work with at least 20 references that is not titled as a
comment, reply or correction. Anything else in such a journal is labelled
"Journal item, possibly a comment or news (peer review not confirmed)" and gets
no point. The limit comes from 29 recent items in *Nature* and *Nature Climate
Change* whose page states a type (2027-01-01): 18 news and comment items had 0 to
10 references, nine Articles and a Perspective 37 to 104, and a Brief
Communication 14. So a short research paper can go unconfirmed, and a comment
with a long reference list can still be called peer-reviewed.

**Limits.** The score measures closeness to the lab's topics, not quality. Each
query reads the first 100 results only, and the digest says where that cut
something off. Works indexed more than 35 days after publication are missed.

**Access to OpenAlex.** Its
[rules](https://help.openalex.org/api/authentication/), read on 2027-01-01,
allow basic use without a key: $0.10 of calls a day for each network address. By
its price list a run costs about $0.011. GitHub's runners share addresses, so
that allowance may already be spent. The radar then falls back to Crossref,
matches titles only, has no citation signal, and says so in the digest. If that
happens often, a free key can be passed to the job as `OPENALEX_API_KEY`; the
workflow does not do this today and uses no secret of its own.

## No repeats

Each issue carries a hidden marker with the item's DOI, or the entry and
version when there is no DOI. For a notice about a paper it also holds the type,
because one notice DOI can first be a correction and later a retraction. Before
raising anything the job reads its own issues, open and closed, and skips items
already marked. There is no state file.

- Closing an issue dismisses the item for good. Deleting it, or taking off its
  `watch` label, brings it back.
- Only markers in issues opened by `github-actions[bot]` with the `watch` label
  count. Anyone can open an issue here, and a stranger must not be able to hide
  an item. Pull requests never count, because paper intake will write theirs with
  the same account from the text of papers.
- If the earlier issues cannot be read, a real run stops without raising
  anything.

## When something fails

A source that fails is reported in the job summary and the rest carries on. The
job turns red only if every source fails or GitHub refuses a write.

So that a changed page or API is not mistaken for "nothing new", each check also
looks for something it already knows, and fails without it:

| Check | Fails when |
| --- | --- |
| Editions and volumes at Crossref or DataCite, yearly pages | The baseline edition, or one of its volumes, is not found |
| IPCC registrations | The newest report known today is not in the list, or an IPCC entry has no date |
| Python package | The newest release listed is older than the baseline |
| npm package | The registry answers for another package or omits the baseline version |
| Repository tags | The baseline tag is not listed |
| Zenodo series | The newest record belongs to another series |
| Notices on a DOI | The answer is about another DOI. If the registry renamed the field that holds notices, this would not notice |
| IPCC news feed | An entry has no date, or none is as recent as the newest known today. Old entries drop out of the feed, so an announcement missed while the job was off is not noticed |
| File digest and ETag | Nothing to confirm: any change, also an error page, is raised |

Titles, names and versions from outside are treated as untrusted: they are
escaped so they cannot mention people, add links or formatting, forge a marker
or pass for a command. Characters a reader cannot see are removed, because they
could carry text meant for a program that reads the issue later. A DOI with `.`
or `..` as a path segment is refused: its link would open another work.

## First run

These steps need the owner. Nothing in them has been tried on GitHub.

1. Merge the pull request. Scheduled and manual runs need the workflow on the
   default branch.
2. In **Actions → Source watch → Run workflow**, leave `dry_run` ticked and run
   it. Read the job summary: every source should show a result, and the "New
   items" table is what a real run would raise.
3. If `paper-intake.yml` exists and you do not want it started yet, add the
   repository variable `MAX_AUTO_INTAKES` with the value `0`.
4. Run it again with `dry_run` unticked. Expect the issues from step 2, one
   digest and four labels.
5. Run it a third time, unticked. It should open nothing.

After that it runs on Tuesdays at 04:41 UTC. A scheduled run is never a dry run,
so the first Tuesday after the merge is a real one: do steps 2 to 4 before it,
or disable the workflow in the Actions tab until you have. GitHub switches off
schedules in public repositories after 60 days without activity; the Actions tab
offers to switch them on again.

`WATCH_CONTACT` is an optional repository variable. Its text is added to the
User-Agent header, which some services ask for. It is empty by default.

## A real dry run

2027-01-01, 03:52 UTC, from a development machine, with earlier issues read from
this repository (there were none from the watch). 49 sources checked, none
failed.

**Used: 3 items.**

- FaIR calibration 1.6.1 (2026-10-07,
  <https://doi.org/10.5281/zenodo.23208444>). The pack uses 1.4.1. It was released
  before today; it is reported because a `used` baseline is the version the
  repository uses, not the newest one. Staying on 1.4.1 is a recorded decision, so
  closing the issue is a fine answer.
- PRIMAP-hist 2.8 (2026-09-29, <https://doi.org/10.5281/zenodo.22876287>). The
  manifest names 2.5. Its record states CC BY-NC-SA 4.0, which the rules here do
  not allow in a pack.
- COVID-19 emissions reductions 5.1 (2021-03-15,
  <https://doi.org/10.5281/zenodo.4603979>). The manifest names an earlier record
  of the same Zenodo series.

The last two reach the lab through the FaIR calibration, so they change nothing
here unless the scenario pack is rebuilt from them.

**Named in a manifest but not watched: 6 addresses** without a DOI or an entry:
GFED, and five behind the carbon budget and emissions history packs (a table of
the annual indicators paper, Our World in Data, the UN population prospects and
two from the US Energy Information Administration).

**Flagship: nothing.** All baselines are the newest editions found.

**Radar: 15 of 440 works** that scored 3 or more, published 2026-11-27 to
2027-01-01.

| Score | Work | Kind | Why |
| --- | --- | --- | --- |
| 9 | Earth system model ARTS-ESM-L: climate sensitivity, present-day climatology and historical climate changes. Evgeny M. Volodin et al., *Climate Dynamics*, 2026-12-10. <https://doi.org/10.1007/s00382-026-08486-5> | Peer-reviewed article, open access | abstract matches climate sensitivity (+1); also matches emissions scenarios (+1); cites AR6 WG1 chapter 5; AR6 WG1 chapter 9; AR6 WG1 chapter 4 (+4); venue on the watch list (+2); peer-reviewed journal (+1) |
| 8 | Emulating absent land processes reduces carbon budgets in CMIP6 models. Spencer K. Liddicoat et al., *Communications Earth & Environment*, 2026-12-30. <https://doi.org/10.1038/s43247-026-04111-9> | Peer-reviewed article, open access | abstract matches climate sensitivity (+1); also matches carbon budget (+1); cites Lamboll et al. 2023; Global Carbon Budget 2025 (+3); venue on the watch list (+2); peer-reviewed journal (+1) |
| 8 | Co-development of interdisciplinary insights on overshoot pathways. Inga Menke et al., *Environmental Research Letters*, 2026-12-24. <https://doi.org/10.1088/1748-9326/aec895> | Peer-reviewed article, open access | title matches emissions scenarios (+3); cites CMIP7 ScenarioMIP design (+2); venue on the watch list (+2); peer-reviewed journal (+1) |
| 8 | Fast energy transitions can reduce climate tipping risks. Hauke Schlesier et al., *Environmental Research Letters*, 2026-12-24. <https://doi.org/10.1088/1748-9326/aed313> | Peer-reviewed article, open access | abstract matches tipping elements (+1); cites Lenton et al. 2008; Wunderling et al. 2021; FaIR model paper; Armstrong McKay et al. 2022; FaIR calibration paper (+4); venue on the watch list (+2); peer-reviewed journal (+1) |
| 8 | Drawing New Boundaries: A Global Warming Level Ramp for Infrastructure Design. Robert Lepage et al., *ASCE OPEN: Multidisciplinary Journal of Civil Engineering*, 2026-12-17. <https://doi.org/10.1061/aomjah.aoeng-0109> | Peer-reviewed article, open access | title matches regional change and warming levels (+3); cites Sherwood et al. 2020; FaIR model paper; CMIP7 ScenarioMIP design (+4); peer-reviewed journal (+1) |
| 8 | Accelerated nature-based mitigation could re-open the window to 1.5 °C with reduced overshoot. Michael S. Wolosin et al., *Nature Communications*, 2026-12-16. <https://doi.org/10.1038/s41467-026-79964-x> | Peer-reviewed article, open access | abstract matches carbon budget (+1); cites Armstrong McKay et al. 2022; Lamboll et al. 2023; Global Carbon Budget 2025 (+4); venue on the watch list (+2); peer-reviewed journal (+1) |
| 8 | Physical limits of dry-air lid regulation on extreme humid heat at marine-desert interfaces. Yiling Zheng et al., *Science Advances*, 2026-12-11. <https://doi.org/10.1126/sciadv.ael0100> | Peer-reviewed article, open access | title matches heat and extremes (+3); cites Raymond et al. 2020 (+2); venue on the watch list (+2); peer-reviewed journal (+1) |
| 8 | Unpacking the social cost of carbon. James A. Rising et al., *Nature Climate Change*, 2026-11-30. <https://doi.org/10.1038/s41558-026-02810-x> | Peer-reviewed article, not open access | title matches climate economics (+3); cites Sherwood et al. 2020 (+2); venue on the watch list (+2); peer-reviewed journal (+1) |
| 8 | Observation‐Constrained Projections Reveal Reduced Intensification of Humid Heat Extremes Under Climate Change. Lei Yao et al., *Earth's Future*, 2026-11-29. <https://doi.org/10.1029/2026ef008337> | Peer-reviewed article, open access | title matches heat and extremes (+3); cites Raymond et al. 2020 (+2); venue on the watch list (+2); peer-reviewed journal (+1) |
| 7 | Inferring stratospheric aerosol injection climate response inequality. Adam Michael Bauer et al., *Environmental Research Letters*, 2026-12-29. <https://doi.org/10.1088/1748-9326/aed175> | Peer-reviewed article, open access | cites Tebaldi and Arblaster 2014; Sherwood et al. 2020; FaIR model paper; FaIR calibration paper; CMIP7 ScenarioMIP design (+4); venue on the watch list (+2); peer-reviewed journal (+1) |
| 7 | Uncertainty in Relative Sea-Level Projections Propagates through Coastal Flood-Exposure Assessment: Implications for Infrastructure Adaptation in Canada. Félix-Arnaud Laflamme Desjardins et al., *Environmental Research Communications*, 2026-12-22. <https://doi.org/10.1088/2515-7620/aed293> | Peer-reviewed article, open access | title matches sea-level projections (+3); cites AR6 WG1 chapter 9; FACTS sea-level framework (+3); peer-reviewed journal (+1) |
| 7 | TOAD v1.0: A Python framework for detecting abrupt shifts and coherent spatial domains in Earth-system data. Jakob S. Harteg et al., *Geoscientific model development*, 2026-12-17. <https://doi.org/10.5194/gmd-19-12029-2026> | Peer-reviewed article, open access | cites Lenton et al. 2008; Armstrong McKay et al. 2022; AR6 WG1 chapter 9; AR6 WG1 chapter 4 (+4); venue on the watch list (+2); peer-reviewed journal (+1) |
| 7 | New perspectives on old carbon: geological carbon dynamics inform climate urgency and inspire decarbonization solutions. Hong Yang, *Technology Review for Carbon Neutrality*, 2026-12-14. <https://doi.org/10.26599/trcn.2026.9550028> | Peer-reviewed article, open access | abstract matches climate sensitivity (+1); also matches carbon budget (+1); cites Armstrong McKay et al. 2022; CMIP7 ScenarioMIP design; Global Carbon Budget 2025 (+4); peer-reviewed journal (+1) |
| 7 | UKCM2-LL: a new low-resolution GC5 configuration with constrained climate sensitivity – methodology and development. John W. Rostron et al., *Geoscientific model development*, 2026-12-09. <https://doi.org/10.5194/gmd-19-11697-2026> | Peer-reviewed article, open access | abstract matches climate sensitivity (+1); also matches emissions scenarios (+1); cites AR6 WG1 chapter 7 (+2); venue on the watch list (+2); peer-reviewed journal (+1) |
| 7 | Greenhouse gases overtake aerosols in driving moist heat variability in India during the summer monsoon. Akshay Deoras et al., *Communications Earth & Environment*, 2026-12-08. <https://doi.org/10.1038/s43247-026-04182-8> | Peer-reviewed article, open access | abstract matches heat and extremes (+1); cites Raymond et al. 2020; AR6 WG1 chapter 7 (+3); venue on the watch list (+2); peer-reviewed journal (+1) |

**Hosts.** All hosts the watch list and the radar use answered. In one of eight
live runs that day a single source failed and then worked on the next run; which
one was not recorded. GitHub's own release feeds and API for other projects are
refused on this machine, so no check relies on them. Natural Earth's tags are read
the way `git fetch` reads them, which worked here. The CMIP office site and
one IPCC report page refused automated clients. OpenAlex reported a larger
allowance here than it documents for use without a key, so the keyless limit was
not tested. The Crossref fallback was tried live by blocking OpenAlex, and
returned 48 works.
