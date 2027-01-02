# Source watch

A weekly job that notices new knowledge and raises it as GitHub issues: new
versions of sources the app is built from, annual flagship updates, and a
literature digest. It never changes repository content. What is watched, what is
not, and a real run are in
[docs/features/source-watch.md](../../docs/features/source-watch.md).

Plain ES modules for Node 22, no dependencies.

| File | What it is |
| --- | --- |
| `watchlist.json` | The watched sources and the ones only a person can check |
| `radar.json` | Topics, seed works, venues and limits of the literature radar |
| `watch.mjs` | Entry point: files, environment, the `gh` tool |
| `lib/run.mjs` | One run, with every outside effect passed in |
| `lib/checkers.mjs` | One checker per kind of channel, as pure parsers plus a request |
| `lib/manifests.mjs` | Finds the sources named in the packs' manifests |
| `lib/radar.mjs` | Queries, scoring and ranking |
| `lib/render.mjs`, `lib/text.mjs` | Issue bodies and the escaping of text written by strangers |
| `lib/github.mjs`, `lib/http.mjs` | GitHub calls; the HTTP client with retries and spacing |
| `test/` | Offline tests. Files under `fixtures/` are trimmed responses fetched on 2027-01-01. The Relate tests use synthetic registry responses |

## Run it

```sh
node --test pipeline/watch/test/*.test.mjs             # offline
node --test pipeline/watch/test/relate.test.mjs         # offline dry runs for just the three packages

node pipeline/watch/watch.mjs --dry-run --no-github    # live sources, writes nothing
GITHUB_REPOSITORY=owner/name node pipeline/watch/watch.mjs --dry-run   # also reads earlier issues, needs gh
node pipeline/watch/watch.mjs --dry-run --no-github --only watch       # or: --only radar
```

A full dry run takes about a minute, most of it waiting between requests to the
same host. Outside GitHub Actions the tool refuses to run without `--dry-run`.

The offline Relate tests use the same dry-run logic with a local client. They
check the watch list against `app/package.json` and supply the pins as the newest
final releases. Expect zero new items at the pins, one after lowering the browser
baseline in memory and three after lowering all three baselines.

| Variable | Meaning |
| --- | --- |
| `DRY_RUN` | `true` is the same as `--dry-run` |
| `MAX_AUTO_INTAKES` | Paper intakes one run may start. Default 3 |
| `WATCH_CONTACT` | Optional contact text for the User-Agent header. Empty by default |
| `OPENALEX_API_KEY` | Optional and not wired into the workflow. See "Radar" in the feature page |

## Add a source

Any source a pack's `manifest.json` names with a `doi`, a doi.org address or a
Zenodo record is watched without an entry. (Manifests under `pipeline/` are not
scanned.) Write an entry in `watchlist.json` when the source has no DOI, when it
is a series, or to say what depends on it:

- `id`, `title`, `class` (`used` or `flagship`), `licence` if known
- `usedBy`: what in the repository depends on it
- `nextStep`: what a person should do about a new version
- `covers`: optional address prefixes, so a manifest source without a DOI counts
  as watched
- `baseline`: what the repository uses, or the newest item known, with its date
  and identifier
- `check`: one of the types below

| `check.type` | Settings | Baseline needs |
| --- | --- | --- |
| `zenodo` | `concept` (the number shared by all versions) | `record`, `version`, `doi` |
| `crossref-series` | `query`, `filter`, `titlePattern` whose first group is the year and optional second group the volume, `doiPattern` to accept one journal only | `edition`; `stage: "preprint"` if only the preprint is out; `volumes` (lower case) if the pattern has a volume |
| `crossref-prefix` | `prefix`, `doiPattern`, `excludeTitle` | `date`, and the `doi` of a registration that must be in the list |
| `datacite-series` | `query`, `titlePattern` | `edition` |
| `doi-status` | `doi`. Finds corrections, retractions and successors | none; `known` lists notices to ignore, as `{ "doi", "type" }` |
| `pypi-feed` | `project` | `version` |
| `npm` | `package` including its scope, if any | `version` listed in the registry as a final `x.y.z` release |
| `news-feed` | `url`, `include`, `exclude` | `date`, and `newest`: the date of the newest entry seen |
| `git-tags` | `repository`, whose release tags look like `v1.2.3` | `version` |
| `file-digest`, `file-etag` | `url` | `value` |
| `year-page` | `url` with `{year}`, `titlePattern` | `edition` |

Then run a dry run with the baseline set one version back and check that the
item is found. If a source offers no channel a program can rely on, add it to
`manual` with the reason. Do not scrape a page whose layout may change.

If anyone can publish under the title and prefix a `crossref-series` entry looks
for, give it a `doiPattern`: a match can start a paper intake by itself.

After adopting a new version, move the baseline. For a series with volumes, list
in `volumes` the ones of the baseline year that are known; the others still count
as new. For a Zenodo series the pack's
own manifest does this.
