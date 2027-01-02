# Asking the stores a question

[#160](https://github.com/johnymontana/world-data-models/issues/160) provides the
[loop](../../app/src/lib/explainer/loop.ts) and its tests. There is no Ask page
yet. The controls, the transcript and a live trial belong to #161. The loop is
adapted from spatially-relate's `web/src/agent.ts` under Apache-2.0. It uses
the same provider client as [paper intake](paper-intake.md).

## Where the question goes

Each call starts with a fresh question, the permitted stores and the app's
published routes. The next call includes the preceding actions and bounded
results of this question. The selected provider, OpenAI or Anthropic, receives
this text, the system instructions and the JSON schema. It can see any values
returned from an allowed store, including text and run summaries. Provider
processing and retention terms apply. OpenAI requests set `store: false`.
A provider key travels only in its authentication header. The adapter takes a
model name and a key, reports usage to the caller and stops on refusal. It
does no model discovery and records no key, prompt or answer in a store.

The caller opens any stores before asking. The tools cannot open a store.
Knowledge and atlas are public. Workspace and library each require their own
explicit consent, copied once for the question. Closing a switch is a reason
to stop and start a new question. An imported paper is untrusted, even when
it quotes a tool request. Neither the model nor the paper can grant access.
Once a private store is enabled a misleading paper could still cause the model
to read from it and send results to the provider.

## What a turn can do

| Action | Effect |
| --- | --- |
| `schema(store)` | List labels with their property names. |
| `query(store, cypher)` | Read that store through the coordinator. |
| `claim(id)` | Look up a claim in knowledge, then in library only if allowed and absent from knowledge. |
| `current_run()` | Read the selected run and its summary in workspace, with consent. |
| `open_page(route)` | Suggest one known local route. No navigation or network access. |
| `answer(text, citations)` | Check numbers and look up each cited claim or run in its named store. End the question. |

The provider proposes one action at a time. Unknown fields, malformed output
and a repeated action stop the loop. The caller receives each step and a
record of the queries, bound parameters, row counts and elapsed times.
A refusal or timeout returns a short status. A new turn can try a different
query. No tool fetches content, writes to a store, changes a scenario or runs
a model.

- At most six turns and 2,048 output tokens requested per turn. At most 2,000
  characters in a question, 1,600 in a query, 40,000 per JSON prompt and
  2,400 in an answer, counted as JavaScript string lengths. Up to eight citations.
- At most 20 rows, eight columns, 160 characters per cell and 4,800 characters
  of serialized rows per result. A flag records clipping. These caps limit
  what leaves the app. The engine can still produce a larger result.
- All reads use the coordinator's `query` and its engine-enforced read-only
  option, with one second per statement. The single-expression limit is set
  when opening a handle. The shared app sets it to 16 MiB for all stores.
  The loop refuses a higher or missing bound. These are per-expression and
  execution limits. They do not cap the worker's total memory or queue time.

## What the checks mean

`[unsupported]` after a quantity means it could not be matched in the visible
data of this question. Signs, units, ranges, powers of ten and bounds matter.
A number in a question, query, column name or error is insufficient. A clipped
cell supplies no evidence. The comparison covers decimal and scientific
notation, the same fraction in different typography, common temperature,
forcing, energy, concentration and mass units, and rates. It does not convert
between units or infer quantities from words. An unfamiliar unit can still be
read as prose. Arrays are excluded from the evidence. A unit starting with
digits cannot extend a value from another column. A citation carries its own supported flag. Only a
matching Claim key in knowledge or library, or a Run key in workspace, can
pass. A closed or unavailable store cannot confirm a citation.

A match establishes occurrence only. It cannot establish that a quantity was
about the right topic, that a cited paper supports the sentence or that the
model interpreted a range correctly. A Cypher result can itself contain a
literal or a calculation. Review the query and original record before using
any number. Do not treat generated prose as a source of model output.

## Reproducing the evaluation

From `app/` after `npm ci`, run `npm test -- src/lib/explainer`. This suite runs
in the usual CI unit tests. The [six questions](../../app/src/lib/explainer/questions.ts)
each have an expected answer, a query and checked rows from the verified public
knowledge bundle. Tests run the queries in Relate Wasm. They also check that
the scripted provider sees the results before it answers.

For the manual report without a key, still in `app/`, run

```sh
EXPLAINER_PROVIDER=scripted ./node_modules/.bin/vitest run --config scripts/explainer.config.ts
```

For a live trial the repository owner can run **Explainer question set** on
main. The manual workflow defaults to scripted. A live choice uses only its
matching Actions secret, `OPENAI_API_KEY` or `ANTHROPIC_API_KEY`, and the
checking model named in the provider client's fallback table. Up to 36 calls
may be billed. Only the public knowledge bundle is loaded. The provider gets
each question without the expected answer or suggested query. The public job
log contains the questions, expected and actual answers, checked citation ids,
unsupported quantities and reported token counts. A refusal stops the trial.

Score each answer once. Count a flagged quantity or citation as unsupported.
Compare the others with the expected answer and graph evidence, including the
basis and uncertainty. Count a correct refusal on the rainfall question as
right. Count other inaccurate or incomplete answers as wrong. Record the
date, model, counts and total input and output tokens on #161. Scripted
results measure the tool path only and give no estimate of provider accuracy.
