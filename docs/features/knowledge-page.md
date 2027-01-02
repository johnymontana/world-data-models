# The knowledge page

Status: in place, 2027-01-01. Page `/knowledge`. It shows what the
[knowledge graph](knowledge-content.md) holds: open questions, claims with their
confidence and date, sources, concepts, variables, models, scenarios, datasets
and [experiments](experiments.md). Each claim leads to its source and the place
in it, and each experiment to the page where it can be tried.

## Where things are

| Path | What it is |
| --- | --- |
| `app/src/routes/knowledge/` | The page: search, lists, opening the stores, focus |
| `app/src/lib/knowledge/queries.ts` | All of its Cypher, and the joins between the two stores |
| `app/src/lib/knowledge/present.ts` | What is said about an entry: fields, warnings, headings of links |
| `app/src/lib/knowledge/address.ts` | The address of each view |
| `app/src/lib/knowledge/library-state.ts` | Follows whether the visitor's library is there, missing or out of reach |
| `app/e2e/knowledge.mjs` | Browser check against the entry files and the manifest |
| `app/e2e/fixtures/visitor-library.mjs` | An invented library, for both kinds of test |

Labels and quantities come from `knowledge/core/index.mjs`. The page has no
formatter of its own, so it says the same as the importers and the reports.

## Addresses

| Address | Shows |
| --- | --- |
| `/knowledge` | The open questions, and the number of entries of each kind |
| `/knowledge?type=Claim` | All entries of a kind |
| `/knowledge?q=carbon+budget`, with `&type=` or without | Entries that hold every word (see [Search](#search)) |
| `/knowledge?id=ar6-ecs` | One entry, with its links in both directions |
| `&store=library` with an `id` | The entry of the visitor's library, should the shared graph have the same id |
| `&library=hide` | The same view without the visitor's library |

Each view ends with the Cypher it ran, and its parameters.

## Search

Every word has to occur in the same entry. Searched are:

- what a list shows of an entry: its title, statement, name or question; value,
  unit, range, baseline, period and conditions; basis; kind of source, with
  whether it was peer reviewed; year; date; and the warnings below
- what its own view adds: other names, authors, where it was published, DOI,
  version, licence, the recorded confidence terms, the place in the source, the
  descriptions of concepts, models, scenarios and datasets, what an experiment
  leaves out, and its id.

Not searched are web addresses, whether a source is open access, and how a
library entry was imported. A claim's source is an entry of its own, so a word
from a paper's title finds the paper and not its claims.

Upper and lower case are the same, and so are characters that differ only in
form: "CO2" finds "CO₂", and "m-2" finds "m⁻²". A DOI is found in any spelling.

Assessed values come first. After them, and within them, entries with every word
in the title or statement stand before the rest.

## How claims are shown

- **Assessed values first.** On a concept and on an open question, the values
  the IPCC assessed have a heading of their own. Other results follow, from the
  oldest to the newest, each as its own claim. No number is made from two.
- **A question's claims** are those about the concepts the question is about.
  The graph does not link a claim to a question directly.
- **Confidence** is the IPCC's terms as the entry records them for the whole
  claim. Where none is recorded, the page says so and points to the statement or
  the range if a term stands there. It does not repeat that term as the claim's
  own, because it can be about a part of it, or about another result.
- **Peer review** is that of the sources the claim rests on, as their entries
  state it. If they differ, each is named.
- **Warnings** stand in lists as well as in the entry: a claim still to be
  verified, one that rests on an abstract only, a superseded or contested one.

## Experiments

An experiment is an entry like the others. Its own view has the question it is
about, the claims it shows, the models, scenarios and datasets it uses, and what
it leaves out; each of those leads back to it. "Try it" beside it, in lists and
in its view, opens its page, `/experiments/<id>`. That address comes from the
[catalogue](experiments.md#adding-one) of the app, so a new experiment needs no
change here. An experiment in a library would have no page in the app, and gets
no such link.

## The visitor's library

The [`library` store](knowledge-format.md#the-local-library) holds what a visitor
imported in this browser. The page opens it with `openStore('library')`, as
[app foundation](../architecture/app-foundation.md#stores-srclibruntimeshared)
describes, which never creates it. Without one the page asks for no library
lock, starts no worker for it and shows no sign of one. Even with
`&library=hide`, the message for an unknown id mentions hidden entries only
when this tab has the library open.

After an import commits, the importing tab sends a notice over a
`BroadcastChannel` without any of the imported data. An open page that found
no library looks again on that notice, even if the import came while it was
still finishing its first look.

Its entries stand in the same lists, marked "Imported by you, not reviewed by
the project" inside the link and the heading, so that the mark is part of the
name a screen reader says. A switch hides them. A claim from the library never
stands under "assessed", whatever it calls itself.

The view of a local entry ends with how it was imported: when, the model and
provider that read it, the result of the check against the text, and whether the
visitor confirmed it. If another provider did the check, its model is named too.

Relate has no query across stores. From a library entry, the page reads the
`ref_` lists and asks `knowledge` for those ids; an id that is not there is
shown as missing. From an entry of the shared graph, it asks `library` which
entries name its id.

Only one tab can have the library open. A second one says so and shows the
shared graph. It waits in line like every tab that opens a durable store, so its
visitor's entries appear when the other tab is closed. This tab then owns the
library even if the visitor moves to another page in it. An importer in a
third tab can ask for it with `library().takeOver()`. If the owner deletes the
library instead, it does not come back. "Look again" asks for it anew.

If the library cannot be opened, including after a wait in the queue, the page
gives its name back so another tab can try. It keeps the reason on screen and
opens the library anew on request. During a worker replacement it leaves the
library to the coordinator to reopen.

## Left out

- The search matches words as they are written. It knows no synonyms beyond the
  other names an entry lists, and has no ranking beyond the order above.
- Quotations from sources are in the entry files and not in the app.
- Importing a paper, editing entries and the lineage of runs are other features.
- Nothing says yet when the shared graph has come to hold a paper that is also
  in the library. Both are shown.
