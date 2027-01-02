# Audits

Records of audits: what was tried, what was found, and what a second reviewer
made of each finding. An audit tries to break what the code and the documents
claim. It is not a review of a change: it looks at what is already on main.

| File | What it is |
| --- | --- |
| `<date>-<topic>.json` | A record: written once, kept as it was |
| `<date>-<topic>.status.md` | Its status list: what became of each confirmed finding |
| [open-items.md](open-items.md) | What the first pull requests left undone, and what no issue of its own records. It names the issues that hold the rest |
| [check.mjs](check.mjs) | Checks the form of all three, and counts |

## Records

| Record | What was audited | Result |
| --- | --- | --- |
| [2027-01-01-phase-0.json](2027-01-01-phase-0.json) | The code and documents of Phase 0 and the spatially-relate features it relies on, in six areas: global grids; area weights and typed results (both in spatially-relate); the FaIR crate; the multi-store runtime; the globe; documents and data | 86 findings. A second reviewer confirmed 80 (26 medium, 54 low) and refuted 6 |

What became of them: [2027-01-01-phase-0.status.md](2027-01-01-phase-0.status.md).

## The method

This is how the first audit was done, and how the next ones are.

1. **Areas.** The subject is cut into areas that one person can hold in their head,
   for example one crate, or one page with its data. Each area has one auditor, who
   did not write it.
2. **A fixed state.** The auditor works in a clean checkout at a recorded commit.
   Nothing is fixed on the way, and scripts written for the audit are not committed.
3. **Trying to break it.** The auditor lists what the code, its comments and the
   documents claim, and looks for an input, an order of events or a source that
   makes a claim false: odd values, edges of the range, failures half way, a second
   implementation, the cited paper. A suspicion that cannot be shown is not a
   finding.
4. **Findings.** Each has the fields below. The reproduction is exact enough that
   someone else gets the same result from a clean checkout.
5. **The second reviewer** did not write the finding. They repeat the reproduction,
   look for a reason why it is not a defect, and write `confirmed` or `refuted` with
   what they saw and the severity they find right. Only confirmed findings count. A
   refuted one stays in the record, so that nobody reports it again.
6. **What was not found.** The area ends with what was tried without finding a
   defect, and with what was not covered and why. The next audit starts there.

## Severity

Severity is about the effect on someone who uses the app or the code, not about how
hard the fix is. The reviewer's severity is the one that counts.

| Severity | Meaning | Example |
| --- | --- | --- |
| high | In normal use, a user is shown a wrong number, or loses data, without a sign of it | A page shows one run's numbers under another run's name |
| medium | The same, but only in unusual use or for callers of the code; or a feature stops working; or a rule of [AGENTS.md](../../AGENTS.md) or a documented guarantee is broken in a way that matters to a reader | `context-loss-drops-field`: the map loses its colours and still says it is ready |
| low | A small or unlikely effect, an unclear message, or a document that is wrong without misleading anyone about a result | `grid-step-float-noise-shown` |

The first audit gave severities before this table was written. Its auditors called
three findings high, and the second reviewer lowered all three to medium.

## Where results go

- An audit's pull request adds the record, its status list and changes to
  [open-items.md](open-items.md). It fixes nothing.
- Each confirmed high or medium finding gets an issue of its own, with the
  reproduction in it. The low ones share one issue per area.
- **A defect that could be exploited is not written here or in a public issue.** It
  goes to the owner through a private security advisory on GitHub, and joins the
  record when it is fixed.

## What a record holds

A record is a JSON array with one object per area:

- `area`: a short name.
- `commit`: the full hash of the audited commit. The first record does not have this
  field; later ones must.
- `findings`: each with `id`, `severity` as the auditor gave it, `file`, `line`
  (left out if not about one line), `summary`, `failure_scenario`, `reproduction`,
  `suggested_fix`, and `verification`, written by a reviewer who did not make
  the finding: the finding's `id` again, `verdict` (`confirmed` or `refuted`),
  the `severity` after the check (missing from some refuted findings),
  `evidence` and usually a `note`.
- `tried`: what was tried without finding a defect.
- `not_covered`: what the audit did not look at.

A record is kept as it was written. It does not say what happened afterwards.
The one change to the first record: a path to a reviewer's working script,
which was never committed, was replaced by the words "not committed".

Records and lists hold no path of the machine they were made on. Write paths from
the root of the repository.

## Status lists

A status list has one row for each confirmed finding of its record, in tables with
the columns Finding, Severity, State and What shows it. The state is one of:

- `Fixed: ` and a link to the pull request;
- `Open: ` and a link to the issue;
- `Accepted: ` and the reason why nothing will be done.

"What shows it" names the test or the code that proves the state. Compare the
finding with the code for this, and not only with the description of a pull request.
The text above the tables states the three counts. Change the list in the pull
request that changes the state.

## Open items

[open-items.md](open-items.md) has a row for each thing left undone, in one of two states:
`Open: ` with a link to its issue, or `Accepted: ` with the reason. Link an issue
only if its text covers the item, so that closing the issue settles it. If none does,
open one, or accept the item and say that no issue plans it. Add a row when a pull
request leaves something undone that nobody would find otherwise. When it is
done, move the row to "Closed" and say how.

## The check

```sh
node docs/audits/check.mjs
node --test docs/audits/*.test.mjs
```

Both run in CI. The check covers this directory and all its subdirectories. Each
record needs its status list beside it. There is one [list of open items](open-items.md)
at the top level.

The check looks in every file for paths of the machine it was made on. It flags
an absolute path whose first directory is `tmp`, `root`, `home` or `Users`. The
first slash must start the text or follow whitespace, a quote, a backtick, an
opening bracket, a colon, an equals sign or a table pipe. A directory further
along a path, as in `app/src/routes/home/+page.svelte` or
`https://example.org/home/page`, is fine.

The check also fails if a record lacks a field, if a confirmed finding is missing
from the status list or has a state without its link or reason, or if an open item
has neither an issue nor a reason. In both kinds of list, a row starts and ends
with `|` at the margin, and a blank line follows each table. The check reports
anything else that could be a row. It cannot tell whether a statement is true.

## The first record

The fixes are in one pull request per area, and each description names the
findings it deals with and the ones it leaves: documents and data in #5, the
FaIR crate in #7, both spatially-relate areas in
johnymontana/spatially-relate#295, the multi-store runtime in #9, and the
globe in #15. A few findings were fixed in another area's pull request; the
[status list](2027-01-01-phase-0.status.md) says which.
