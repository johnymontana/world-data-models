# The knowledge format, and the contract of the local library

How entries become the `knowledge` store, and what the two importers (GitHub
Actions and the browser) can rely on. How to write an entry is in
[knowledge/README.md](../../knowledge/README.md); why it works this way is in
[the plan](../PLAN.md), sections 5.1 and 11.

## From files to a store

```
knowledge/entries/**.json
   -> validateEntries        every rule, as a pure function
   -> toGraph, buildPack     app/static/packs/knowledge/   format-1 pack
   -> build_bundle.py        app/static/bundles/knowledge.rl
```

- **JSON, one entry per file.** Both hosts parse and write it without a
  dependency, a browser can export it, and `formatEntry` gives one entry
  exactly one spelling, so a diff shows only what changed.
- **Same entries, same bytes.** Order comes from ids, not from files. `built` in
  the manifest is the newest `as_of` date of a source, not the time of the build.
  Continuous integration rebuilds the pack, the schema and the bundle and fails
  if they differ from what is committed.
- **Node properties.** `key` is the entry's id. Fields keep their names. Relate
  has no nested property values, so a claim's quantity is flat: `quantity_text`
  for display, `value`, `low`, `high`, `range_meaning` (of the first range),
  `unit`, `baseline`, `period`, `conditions`, and `quantity_json` for code that
  needs every range. Computed: `kind_label` on sources; `basis_label`, `status`,
  `locator` and `evidence_basis` on claims; `family` (by name) on models.
- **Relationships.** Named after the fields: `SUPPORTED_BY` (with `locator` and
  `evidence_basis`), `ABOUT`, `UPDATES`, `CONTRASTS_WITH`, `SUPPORTS`,
  `DESCRIBED_IN`, `IN_FAMILY`, `TAKES`, `COMPUTES`, `IN_SET`, `SUCCEEDS`,
  `PROVIDES`, `IS_VERSION_OF`, `IS_PREPRINT_OF`, `SUPERSEDES`.

## For the importers

From `knowledge/core/index.mjs`:

| Need | Function |
| --- | --- |
| A DOI in any spelling to its normal form, or null | `normaliseDoi` |
| Is it known; search terms | `knownItems` |
| Check new entries against the graph they join | `validateEntries(items, { reference })` |
| One entry as a file | `entryPath`, `formatEntry` |
| What an addition changes | `compareEntries`, `impactMarkdown` |
| Is a change additive | `classifyChange` |
| Labels | `sourceLabel`, `basisLabel`, `quantityText` |

The intake in GitHub Actions should require exit code 0 from
`validate.mjs --against origin/main`. That means only new entry files, and no
link that would change how an assessed value is shown: a new file can do that
with `updates`, so the command looks at links as well as at files. It lists
changed files outside `knowledge/` as `change.other_files` (with `--json`)
without judging them; the intake decides which it expects.

Automation that pushes a branch starts the checks itself, with
`gh workflow run knowledge.yml --ref <branch>`, because a pull request opened
with a workflow's own token does not trigger them.

Text in entries is refused if it holds markup, and `impactMarkdown` escapes
what is left, so text from a paper cannot become a link or a mention in a pull
request.

## The local library

The store is **not built yet**. This is its contract, and the functions that
produce its rows exist and are tested.

A user's import in the browser goes into a store of its own:

- Name `library`, writable, in OPFS, created on the first import, with one owner
  held by a Web Lock like every durable store.
- `knowledge` is never written. Deleting the library removes everything a user
  imported and nothing else.

**Nodes** have the labels and properties of the shared pack, and on top:

| Property | Holds |
| --- | --- |
| `origin` | always `local-import` |
| `label` | "Imported by you, not reviewed by the project", then the label of its kind |
| `imported_at` | UTC time |
| `provider`, `model` | `anthropic` or `openai`, and the id of the model that was called |
| `tool_version` | version of the import tool |
| `evidence_basis` | `full-text` or `abstract`; a claim states its own |
| `text_sha256` | SHA-256 of the exact text that was used |
| `check_result` | `passed`, `failed` or `not-run`: the independent check of the entry against that text |
| `user_confirmed` | whether the user confirmed this entry |
| `entry_json` | the entry in the source format, so an export loses nothing |
| `ref_<relationship>` | ids of entries in the shared graph this one links to, for example `ref_about`, `ref_supports`, `ref_supported_by` |

**Relationships** exist only between two local nodes. Relate has no
relationships across stores, so a link to the shared graph is a list of ids in a
`ref_` property, and the coordinator joins: read the ids in `library`, pass them
as parameters to a query on `knowledge`.

**Ids.** A local entry may not use the id or the DOI of an entry in the shared
graph. A paper that is already there is referenced by its id. When a later
version of the shared graph contains a paper the user imported, both exist; the
app should compare DOIs after an update and say so.

**Rules.** A local import passes the same validation, with the shared graph as
`reference`. Assessed values are as protected here as in the repository. The
`dataset-manifest` rule is left out, since a browser has no repository.

**Writing.** `toLibraryRows(entries, provenance, { reference, each })` returns
`{ nodes, relationships }` in the shape of a pack's parts. It throws on
incomplete provenance. Write all of one import in one transaction, `MERGE` nodes
on `key`, and remove a re-imported entry's relationships before creating them
again: they have no key of their own.

**The key for the model provider** is not part of the library and must never be
written to any store. Where it is kept is for the import page to specify.

**Before keeping an import**, show the user `compareEntries(shared, [...shared,
...local])`, the same comparison the owner sees on an intake pull request.

## What is checked, and where

`.github/workflows/knowledge.yml` validates the entries, runs the unit tests,
compares the committed pack, schema and bundle with a fresh build, runs the core
in headless Chromium (where it must build the same pack, byte for byte), and
opens the bundle with the app's engine. On a pull request or a manual run it
also writes the impact report to the run's summary.

Measured on 2027-01-01, on 4 shared Linux cores with Node 22.24 and headless
Chromium 159: 53 entries give 53 nodes and 82 relationships, 27,775 bytes of
pack and a 69,632-byte bundle.

## Limits

- Peer review, licence and open-access status are statements by whoever wrote
  the entry. The rules ask how peer review is known but cannot check the answer.
- The rules see that a claim names a place in its source. They do not read the
  source. That is the importer's check and the reviewer's.
- Two open pull requests that add entries conflict in the generated manifest.
  The fix is mechanical: merge main and rebuild.
- A range does not carry a separate confidence for each end. Where a source
  gives one, as the IPCC does for the very likely range of climate sensitivity,
  the statement says it.
