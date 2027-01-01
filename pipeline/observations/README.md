# Observations mirror

Fetches published climate indicators, turns each into a small tidy CSV, checks
it, and writes [`packs/observations`](../../packs/observations/README.md).
Python 3.11 or later, standard library only.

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
  marked `stale`. The command fails only if every source failed.
- **A file that looks wrong is not used**: a different start year, a gap, a value
  outside the plausible range, or a mean over its own baseline that is not zero.
- **Raw downloads are not kept.** Their checksums are in the manifest.
- Some NOAA servers reset connections now and then. A fetch is tried six times;
  a refusal (4xx) is final.

To add a dataset: read its terms, add a `Source` with the licence wording and the
page it is on, a parser and a fixture. If the terms do not clearly allow
redistribution, add it to `EXCLUDED` with the reason. The IGCC files
have the release in their URL and need an edit when a new one appears.

## The weekly run

[`observations.yml`](../../.github/workflows/observations.yml) runs every Monday
and on demand. If a data file changed, it opens one pull request, or updates the
one that is open, from `automation/observations-refresh`. It never pushes to
main. If nothing but the `check` state changed, no pull request is made; the run
summary shows the failure.

- The repository must allow GitHub Actions to create pull requests.
- Pull requests opened with the built-in token do not start other workflows:
  close and reopen one to run its checks.
- The branch is rebuilt from main by each run, so a commit added by hand is lost.
