# Observations mirror

Fetches published climate indicators, turns each into a small tidy CSV, checks
it, and writes [`packs/observations`](../../packs/observations/README.md).
Python 3.11 or later, standard library only. The offline workflow tests also
use Bash, Git and tar to read a local proposal without contacting GitHub.

```sh
python3 pipeline/observations/mirror.py                 # refresh everything
python3 pipeline/observations/mirror.py --only co2      # ids that contain "co2"
python3 pipeline/observations/mirror.py --check         # offline: files against the manifest
python3 -m unittest discover -s pipeline/observations   # offline self-test
```

| File | Holds |
| --- | --- |
| `sources.py` | The datasets, their licences as found, citations, and what is left out and why |
| `parsers.py` | One parser per published format, and the checks a series must pass |
| `mirror.py` | Fetching, writing, the manifest |
| `fixtures/` | Short excerpts of the published files, for the tests |

- **One source failing does not stop the others.** Its previous file stays and is
  marked `stale`, whatever went wrong. Nothing is written until every source was
  tried. The command fails only if every source failed.
- **A file that looks wrong is not used**: a different start year, a gap, a value
  outside the plausible range, a file that ends before its baseline period does,
  or a mean over its own baseline that is not zero. For the same final year
  fewer months is a shorter series. If either month count is absent, compare
  years only.
- **A file that stopped being updated is not called current.** If its newest full
  year is too long ago (`max_lag` in `sources.py`, two years unless stated), the
  source counts as failed. Only the AR6 tide-gauge series, which has ended, is exempt.
- **Citations follow the release.** Release numbers, DOIs and years that change with a
  release are filled in from what was fetched and from the publisher's own page. If
  that page does not say how to cite the release, the source counts as failed.
- **Raw downloads are not kept.** Their checksums are in the manifest.
- Some NOAA servers reset connections now and then. A fetch is tried six times,
  also when the body is cut off; a refusal (4xx) is final.

To add a dataset: read its terms, add a `Source` with the licence wording and the
page it is on, a parser and a fixture. [Data licences](../../docs/features/data-licences.md)
says what may be committed and how to write the licence (`spdx`). If the dataset
stays out, add it to `EXCLUDED` with the reason.

New releases: HadCRUT5 and WGMS are followed from the publisher's page. The IGCC
files have the release in their URL (`IGCC_TAG`, the citation and the name of the
headlines file) and need an edit when a new one appears, and so do the OSI SAF
sea-ice files (`v3p0`). Both turn `stale` if nobody
does it.

## The weekly run

[`observations.yml`](../../.github/workflows/observations.yml) runs every Monday
and on demand. If a data file changed, it opens one pull request, or updates the
one that is open, from `automation/observations-refresh`. It never pushes to
main. If nothing but the `check` state changed, no pull request is made; the run
summary shows the failure. The self-test runs on the new pack first; if it
fails, nothing is pushed.

- The repository must allow GitHub Actions to create pull requests.
- The workflow starts the checks of its pull request itself:
  [automation.md](../../docs/architecture/automation.md).
- The branch is rebuilt from main by each run, so a commit added by hand is lost.
- With an open proposal from this repository the workflow takes just its pack
  at the recorded head. The mirror accepts it as `--previous-pack DIR`, with
  `manifest.json` and `data/` in that directory. On a failed source it keeps
  a newer retrieval from that pack together with its metadata, marked stale.
  For retrievals on the same date, the proposal takes precedence only if it
  has a later year or more months in the last year. Otherwise main wins.
  A shorter download is also a failure. Without a proposal it uses main alone.
- A newer entry must match its expected path, publisher, terms, source,
  byte count and checksum. A failed check stops the run before writing.
  A changed pull request or branch tip stops the update. An unchanged set
  of data files needs no further push.
