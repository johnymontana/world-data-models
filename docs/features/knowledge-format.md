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
  `PROVIDES`, `IS_VERSION_OF`, `IS_PREPRINT_OF`, `SUPERSEDES`, and from an
  experiment `ADDRESSES`, `USES` (models, scenarios and datasets alike) and `SHOWS`.

## For the importers

From `knowledge/core/index.mjs`:

| Need | Function |
| --- | --- |
| A DOI in any spelling to its normal form, or null | `normaliseDoi` |
| Is it known; search terms | `knownItems` |
| Check new entries against the graph they join | `validateEntries(items, { reference, today })`; without `today` dates in the future pass |
| One entry as a file | `entryPath`, `formatEntry` |
| What an addition changes | `compareEntries`, `impactMarkdown` |
| Is a change to entries additive | `classifyChange` (entries only; `validate.mjs --against` also looks at every other file) |
| Labels | `sourceLabel`, `basisLabel`, `quantityText`, `quantityInContext` |

The intake in GitHub Actions should require exit code 0 from
`validate.mjs --against origin/main`. **Exit code 0 guarantees**, for the
working tree (uncommitted and untracked files included) compared with the commit
where the branch left `origin/main`:

- every entry is valid, those that were there before included, and nothing is
  dated in the future;
- no existing entry is changed or removed and no id is retired;
- no new or existing link changes how a value from an assessment report is shown;
- no new claim is `assessed` or rests on assessment reports alone, and no new
  source is of kind `assessment-report`. So a rival to an assessed value gets 11
  even if it cites the real report and links to nothing;
- no other file of the repository differs, except the pack and the bundle under
  `app/static/`.

**It does not guarantee** that

- the pack and the bundle match the entries: their paths are allowed, their
  content is not looked at. `build.mjs --check --python ...` does that;
- there is anything new at all: 0 is also the code for no change;
- a statement is true, a quotation is in the source, or a source is what its
  `kind` says. A paper's kind is decided by the intake from registry records
  ([paper-intake.md](paper-intake.md)), and by whoever reviews it;
- files that git ignores are harmless: they are not listed.

Any other changed or new file, a workflow or a script included, gives exit code
10. Protected claims or sources that are touched or added give 11. An assessment
report therefore always needs a person, also when the intake read it. With
`--json` the other files are listed as `change.format_files` and
`change.other_files`. An intake that also adds a data pack will get 10 and has
to compare that list with exactly the files it meant to write. `impact.mjs`
names the same files in the owner's report.

The impact report counts a value as changed when its baseline, period or
conditions change, since the same number then says something else.

Automation that pushes a branch starts the checks itself, with one shared script,
because a pull request opened with a workflow's own token does not trigger them:
[architecture/automation.md](../architecture/automation.md).

Text in entries is refused if it holds markup, and `impactMarkdown` escapes
what is left, so text from a paper cannot become a link or a mention in a pull
request.

## The local library

This is the contract of the store. `app/src/lib/library/` implements it, and a
page uses it through `library()`
([app-foundation.md](../architecture/app-foundation.md#library-srcliblibrary)).
[Import a paper](paper-intake.md#browser-import) writes to it. [The knowledge page](knowledge-page.md) shows what
is in the store.

A user's import in the browser goes into a store of its own:

- Name `library`, writable, in OPFS, created on the first import, with one owner
  held by a Web Lock like every durable store.
- `knowledge` is never written. Deleting the library removes everything a user
  imported and nothing else, its files in private storage included.
- **One import** is all the entries with one `source_id`. It is listed, replaced
  and removed as a whole. Removing one is refused while another import links to
  one of its entries; a claim that a removed one had superseded stands again.

**Nodes** have the labels and properties of the shared pack, and on top:

| Property | Holds |
| --- | --- |
| `origin` | always `local-import` |
| `label` | "Imported by you, not reviewed by the project", then the label of its kind |
| `source_id` | id of the source whose text was read, in the library or in the shared graph |
| `imported_at` | UTC time |
| `provider`, `model` | `anthropic` or `openai`, and the id of the model that was called |
| `check_provider`, `check_model` | the other provider and its model, only if at least one claim passed that provider's check. Both are absent if one provider did both steps, nothing was checked, or the other provider rejected every claim |
| `tool_version` | version of the import tool |
| `evidence_basis` | `full-text` or `abstract`; a claim states its own |
| `text_sha256` | SHA-256 of the exact text that was used |
| `check_result` | `passed`, `failed` or `not-run`: the independent check of the entry against that text |
| `user_confirmed` | whether the user confirmed this entry |
| `entry_json` | the entry in the source format, so an export loses nothing |
| `ref_<relationship>` | ids of entries in the shared graph this one links to, for example `ref_about`, `ref_supports`, `ref_supported_by` |

**Relationships** exist only between two local nodes, whether they come from one
import or from two. Relate has no
relationships across stores, so a link to the shared graph is a list of ids in a
`ref_` property, and the coordinator joins: read the ids in `library`, pass them
as parameters to a query on `knowledge`.

**Ids.** A local entry may not use the id or the DOI of an entry in the shared
graph. A paper that is already there is referenced by its id. When a later
version of the shared graph contains a paper the user imported, both exist; the
app should compare DOIs after an update and say so.

**Rules.** A local import passes the same validation, as
`validateEntries(items, { reference, local: { source, library, replaces } })`:
`reference` is the shared graph, `source` the id of the source whose text was
read, `library` every entry already in the store (parse their `entry_json`), and
`replaces` is explained below. Nobody reviews a local import, so it is held to
more than a pull request is:

- Every claim is supported by `source` and by nothing else. A claim cannot cite
  the shared IPCC report for what another paper says.
- No local entry updates or supersedes a claim of the shared graph that comes
  from an assessment report, or such a report, even if the import calls itself
  an assessment report. It can stand beside it.
- An id or DOI that is already in the library is refused, as one in the shared
  graph is. A different paper never overwrites an earlier one.

The `dataset-manifest` rule is left out, since a browser has no repository. The
library also passes the retired ids and today's date, so those rules apply too.
It refuses an entry whose file would exceed `MAX_ENTRY_BYTES` (rule `size`),
since `parseEntry` could not read it back.

Before creating a store, the library also checks a claim's `quantity.value` and
the first range's `low` and `high`. These become numeric properties. Relate
reads whole numbers in JSON as signed 64-bit integers. JavaScript writes
numbers with absolute values from 2⁶³ up to but excluding 10²¹ as integers
outside that range, even writing −2⁶³ as −9223372036854776000. The import
refuses them with `integer-range` and suggests another unit. At 10²¹ and
above, JavaScript uses an exponent and Relate reads a floating-point number.
Later ranges are kept only in text. Export preserves the source format.

`reference` needs the shared graph as entries, and the pack holds flattened rows.
`app/scripts/sync-knowledge.mjs` therefore writes every entry, without its
`quote`, and the retired ids into `static/knowledge-entries/entries.json`, with a
manifest. It runs before `dev`, `check`, `test` and `build`, and its output is
not committed. The file is downloaded on the first import in a tab, checked
against its SHA-256, and refused if a byte differs. On 2027-01-02,
`npm run knowledge-entries` with Node 22.24.0 wrote 277 entries and no
retired ids in 159,749 bytes (35,745 with gzip 1.13, `gzip -n -6 -c`).
The manifest was another 29,680 bytes.

**Importing a paper again.** Pass the ids of the entries whose `source_id` is
that paper as `replaces`. They no longer count as existing, and if another
import links to one that does not come back, validation says so.

**Writing.** `toLibraryRows(entries, provenance, { reference, library, replaces,
each })` runs that validation itself and throws on any problem or on incomplete
provenance; `reference` and `library` are required, `[]` for an empty store. It
returns `{ nodes, relationships, statuses, remove }`, the first two in the shape
of a pack's parts. Write all of one import in one transaction:

1. For every id in `replaces`, delete its outgoing relationships: they have no
   key of their own. Leave the incoming ones, which belong to other imports.
2. Delete the nodes in `remove`. Nothing links to them any more.
3. `MERGE` the nodes on `key`, replacing all their properties, then create the
   relationships.
4. Set `status` on the claims in `statuses`: a new local claim can supersede an
   earlier local one.

An id that comes back as another type of entry is a new node: the old one is
deleted in step 2, and the import is refused if another one links to it. The
same holds for an id that does not come back because the shared graph has it by
now: remove the import that links to it, import the paper, then import the other
again, and both link to the shared entry.

If the worker stops on the way, the store holds the whole import or none of it.
Measured with an import of 401 entries (a write of about 0.8 s) in headless
Chromium 159: with the tab killed at seven moments during the write, none of it
was there each time; with the worker only terminated, Chromium let it finish and
all of it was there.

**The key for the model provider** is not part of the library and must never be
written to any store. The import worker holds it only for that import.

**Before keeping an import**, show the user `compareEntries(before, [...before,
...local])` with `before` the shared graph and the library together (without what
is replaced): the same comparison the owner sees on an intake pull request.

## What is checked, and where

`.github/workflows/knowledge.yml` validates the entries, runs the unit tests,
compares the committed pack, schema and bundle with a fresh build, runs the core
in headless Chromium (where it must build the same pack, byte for byte), and
opens the bundle with the app's engine. On a pull request or a manual run it
also writes the impact report to the run's summary.

Measured on 2027-01-01, on 4 shared Linux cores with Node 22.24 and headless
Chromium 159: 53 entries give 53 nodes and 81 relationships, 27,727 bytes of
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
