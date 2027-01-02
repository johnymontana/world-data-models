# Paper intake

Given a DOI, the intake proposes entries for the knowledge graph: the source and
a few statements of what it says, each with its place in the source. It also
writes a report. It is written once, in `intake/core/`, for two hosts: an
unattended workflow that opens a pull request, and a page of the app that fills
the user's own library with the user's own key. The page is at `/import`.
The workflow is tracked in #55. The command is `pipeline/intake/intake.mjs`. How to run it
is in [../../intake/README.md](../../intake/README.md).

The intake writes nothing. It returns a result, and the host does with it what
its user agreed to.

## Stages

| Stage | What happens | What stops or weakens it |
| --- | --- | --- |
| Resolve | The DOI is normalised, compared with the graph, and looked up at Crossref, then DataCite, then OpenAlex. OpenAlex is also asked for open copies and retractions. A preprint leads to its published version, and both are recorded. | Not a DOI; already in the graph; retracted or withdrawn; only a notice about another work; no usable record |
| Locate | The text is read from addresses the metadata calls open. A page's own XML is preferred. Without a full text, the abstract is used and every claim is marked as such. | Title not in the text, a login page, a page with no more than an abstract, robots.txt, a private address: each is named in the report |
| Extract | A model gets the numbered paragraphs, the list of subjects and the list of existing claims, and returns JSON in a schema. At most 12 claims. | An answer that is not the JSON asked for or breaks off, twice |
| Ground | Without a model: the snippet must stand in the source and hold every number of the quantity; the numbers of the statement must stand in its paragraph, or in one second paragraph named for context. | A claim that fails is removed. If at least two and more than a third fail, none is used |
| Check | A second model sees only claim, snippet and paragraphs, and says yes, no or unclear. | Only yes passes. The same one-third rule applies |
| Assemble | Ids, dates, labels and links are made by code, and the entries pass all rules of the [knowledge format](knowledge-format.md). | Anything but an additive change is an error |

## Rules

- **Kind and review status come from the registry and a reviewed list**, never
  from a model. In doubt the weaker answer is used and the doubt is in the
  report. Only the DOIs in `intake/core/kinds.mjs` are assessment reports. A
  journal article counts as reviewed if the registry links referee reports under
  the journal's own prefix, or if the graph already records why its journal is
  reviewed; otherwise it is `unknown`.
  The record of a journal in the graph is used only for a DOI at Crossref with
  the same prefix, because a name can be typed by anyone.
- **Withdrawn is also what only words say.** arXiv has no field for it, so the
  comments of a DataCite record and the start of an abstract are read for "this
  paper has been withdrawn" and the like. If something else is withdrawn, such as
  a claim of an older version, the run goes on and the report quotes the comment.
  The wording was compared with 164 arXiv records that mention it.
- **A correction, an erratum or a retraction is a notice** and adds nothing. A new
  version or a new edition is a work and names the earlier DOI in the report. An
  addendum is a work with a doubt.
- **A statement belongs to the version whose text was read.** If the DOI of a
  preprint leads to its article and the text that was supplied is the preprint's,
  the claims, their date and the licence are the preprint's. A text that does not
  say which version it is counts as that of the preprint that was asked for, with
  a doubt in the report. If the article was asked for and the text is that of a
  preprint, the run stops.
- **A number counts only as what the source states.** A snippet is widened to the
  sign, bound or label of its numbers. The 2.6 of SSP1-2.6, the -2 of W m-2, the 5
  of "less than 5" and the number of a table are no values. A bound may be the end
  of a range. A sign may be left out of a statement only if a word such as
  "cools" carries it.
- **A statement may not copy** more than 14 words in a row from anywhere in the
  text, and a snippet has at most 40 words and 600 characters as the source
  writes it.
- **An assessed value is never changed.** A new result gets a link: `supports`
  if its value lies inside the main range of the existing claim, `contrasts_with`
  if outside. The link needs the same unit, baseline, period and conditions, and
  is worked out by arithmetic. Otherwise there is only a remark in the report.
- **Every claim starts as `to-verify`.** The checks compare with the text; no
  person has.
- **Quotations are kept in an entry only for CC BY, CC BY-SA, CC0 and public
  domain works.** For others the snippet is shown in the report only. The text
  itself is never kept, only its SHA-256.
- **A claim has the date of the version that was read**, for a revised preprint
  the date of the newest version.
- **Text of the source is material, not instruction.** It stands between marks
  that contain part of its own hash, models get no tools, and no answer can name
  an id that was not offered. That a model obeys the source is assumed possible;
  what it can then do is propose a wrong statement with a snippet that exists,
  which the check and the reviewer see. The existing claims stand between such
  marks too: in a local library a model wrote them from papers.
- **Mail addresses are taken out of the text** before it goes to a provider.
- **Text that a page hides** with `hidden` or `aria-hidden="true"` is left out
  (the latter has an exception for `math`). The intake also skips text under
  `display: none`, `visibility: hidden` or a zero `font-size` in an inline style
  or a class rule in the page's own `<style>` elements. It recognises single
  classes such as `.x`, including in lists such as `.x, .y`. It skips selectors
  such as `p.x` and `.x .y`, conditional rules such as `@media` and print-only
  styles. It never fetches external style sheets. It does not resolve the CSS
  cascade, so it can miss a later rule that makes the text visible again.

## What a host supplies

| Option | Actions or command line | Page |
| --- | --- | --- |
| `host.fetch` | For the three registries, with a generic name | The browser's `fetch`. All three let a page read their answers |
| `host.readUrl` | `pipeline/intake/lib/host.mjs`: robots.txt, crawl delay, size and time limits, redirects checked one by one | Left out: publishers rarely allow a page to read them. The user gives the text through `text`, or the abstract is used |
| `host.pdfToText` | `pdftotext`, if installed. It gets only `PATH` and a locale, no key | Left out, or a library the app ships |
| `provider` | `createProvider({provider, key, fetch})`, or two of them in `crossProvider(extracting, checking)` | The same with `browser: true` and a `signal` to stop |
| `known`, `retired` | All entries and retired ids | `referenceEntries()` supplies the shared entries and retired ids. Add the entries of `library().snapshot()` to the known entries and use the import groups for replacements. Both functions are in `app/src/lib/library/` |
| `local` | Left out | `{library, replaces?}`; `result.provenance` and `result.entries` then go to `toLibraryRows` |
| `confirm` | Left out | A person sees the source and its doubts before anything is read or paid for |

The host also has duties the modules cannot take over:

- Keep the key out of logs, files, addresses and storage the user did not agree
  to. The modules keep it in memory, send it only to the provider, refuse
  redirects and never put it into an error.
- Treat `report.md` as text with escaped foreign parts. A DOI or a title never
  goes into a shell command, a branch name or a workflow expression as it is.
- `readUrl` checks the name of a host, not the address behind it. A host with
  services on its private network has to block those itself.
- Before a pull request, run the gate `validate.mjs --against` and require exit
  code 0, as [knowledge-format.md](knowledge-format.md) says. Assessment reports
  give another code and need a person.

Results are statuses, not exceptions: `entries`, `dry-run`, `known`,
`retracted`, `notice`, `waiting` or `failed` with a code from `STOP_CODES`. Only
a mistake in the code throws.

## Providers

Both are called over `fetch` with streaming and structured outputs. A request
that is turned away for a passing reason is tried up to five times, waiting as
long as the provider asks, or 0.5 to 4 seconds if it does not say. Refusals,
cut-off answers, spending limits and bad keys end the run with their own code.

An answer that has begun is taken to be paid for: one of which the model has
written anything, its reasoning included, or for which tokens were reported. One
that breaks off or cannot be used is asked for once more and no further. A run
reads at most three parts of a text and makes one check, so at most eight answers
are begun, and usually two. An error that comes before the model has written
anything counts as a request turned away. OpenAI's pages on pricing, error codes
and streaming do not say whether a response that fails is billed, so the intake
assumes that it is.
The tokens of every answer are in `result.models.calls` and in the report, also
when the run fails. For an answer that broke off they are what the provider had
reported until then, which can be less than what it bills. OpenAI reports them
only at the end, so there they can be zero, and the report says so.

| | Anthropic | OpenAI |
| --- | --- | --- |
| Endpoint | Messages API, `anthropic-version: 2026-10-21` | Responses API, `store: false` |
| Extraction, newest model of | `claude-opus-*`, documented default `claude-opus-5-6` | `gpt-*-astra`, documented default `gpt-6.3-astra` |
| Check, newest model of | `claude-sonnet-*`, documented default `claude-sonnet-5-6` | `gpt-*-sol`, documented default `gpt-6.2-sol` |
| In a page | Needs the header `anthropic-dangerous-direct-browser-access`; an organisation can forbid it, which has its own error | Allowed by its answers to a page; `retry-after` is not visible there |
| Data | The default extraction model needs 30 days of data retention; an organisation without it names another model | The response is not stored for later use; other retention terms of the account apply |

**One provider or two.** One provider can answer both steps with two models
of its own. With keys for both, one can
extract and the other check, which makes the check more independent of the
extraction. The command takes `--provider` for the extraction and
`--check-provider` for the check. A program joins two clients with
`crossProvider(extracting, checking)`.

- Each request goes to the provider for that step, with its own key. The
  other provider never sees that key. The limit remains eight answers in total.
- With `check: false`, `runIntake` sends no request to the checking provider.
  Otherwise it asks for that provider's list of models at the start, even for a
  named model, so a key it does not accept stops the run before anything is
  paid for. A spending limit or an unknown model may only surface at the check.
- Neither provider stands in for the other. If the checking provider fails,
  the run ends with its stop code and no unchecked claim is proposed.
- The report names the checking provider only when it is asked to check claims,
  even if the check fails or rejects every claim.

The provenance of a local import has `check_provider` and `check_model` only
if at least one claim passed a check by another provider. Both fields are
absent if one provider did both steps, nothing was checked, or the other
provider rejected every claim. In the last case the report records the check
and the source entry has `check_result` set to `not-run`.

Two keys are not used together unless the host asks for it. The `file` provider
answers both steps or none.

The model is chosen from the provider's own list, which the key may see. The
defaults above are used if the key may not read the list. They were compared with
the documentation on 2027-01-01. Any model can be named instead.

Pages the code follows, all read on 2027-01-01:

- Anthropic, below `https://platform.claude.com/docs/en/`: `api/versioning`,
  `api/errors`, `api/models/list`, `api/rate-limits`, `models/overview`,
  `build-with-claude/structured-outputs` with its pages `schema-rules` and
  `troubleshooting`, `build-with-claude/handling-stop-reasons`,
  `build-with-claude/effort`, `build-with-claude/streaming`,
  `manage-claude/authentication`, `manage-claude/api-keys`
- OpenAI, below `https://developers.openai.com/api/docs/`: `models` and the pages
  of the two defaults, `guides/structured-outputs`, `guides/error-codes`,
  `guides/rate-limits`, `guides/migrate-to-responses`, `guides/latest-model`, and
  the reference of `responses/create`, its streaming events and `models/list`

## What was tried, and what was not

Tried on 2027-01-01, with Node 22 and headless Chromium 159 on Linux:

- Unit tests of every stage on recorded registry records (an article, a
  preprint, a dataset, a retracted article, an assessment report), on an invented
  article, and on provider answers written in the documented shapes, from one
  provider and from two.
- One request without a key to each provider, from Node and from Chromium. Both
  answered 401 with the documented error, and the page could read it. Both allow
  a page to send the headers of a real call. The page could also read one record
  at each registry.
- Whole runs of three real DOIs, through the `file` provider. One author wrote
  both the answers and the verdicts from the prompts, so the check was not
  independent. What the runs showed wrong was changed.

**Not tried: any call with a real key.** Not shown by these tests are therefore
how good a model's claims are, how often the checks turn them away, what a run
costs, whether both providers accept the schemas as they are, and whether the
model lists look as documented.

Other limits:

- Figures are not looked at, only their captions. Supplements are not read.
- Terms such as "high confidence" are not taken over from a source.
- In a PDF, headings are not told from other short lines reliably, so the place of
  a claim is its page. Line numbers of manuscripts are taken out by looking for
  numbers that count up; a column of a table that does so can be lost with them.
- A page counts as a full text only if it has 6,000 characters of running text and
  at least two headings of an article, apart from the abstract. A short letter
  without headings is therefore read as an abstract.
- At most three calls of about 60,000 tokens each read a text. What did not fit
  is named in the report, methods first.
- Datasets, programs and ideas for scenarios or parameters are only listed in the
  report. Nothing outside the knowledge entries is proposed.

## Browser import

At `/import`, choose which provider extracts and which checks. One provider
can do both. Use a key with a spending limit. There is no server holding it.
After submission the page clears the password fields as it sends the input
to a single-use module worker. It asks the browser not to save them. Leave
the page, stop, or reach a result and the worker is terminated. A reload
requires entering the key again.

1. Look up a DOI. The worker runs the shared `runIntake` with the verified
   shared graph, retired ids and a snapshot of the local import groups.
   It reads a supplied HTML, XML or plain-text file locally to check the
   version. Without supplied text it uses the registry abstract if there is
   one. It never downloads a publisher's page or reads figures or supplements.
2. Review the registry description, review status and doubts. The worker
   contacts a model provider only after confirmation. The extractor can see
   paper text, subject names and existing claims, including local ones. The
   checking provider sees claims and passages. Service terms, charges and
   retention policies apply. Stop interrupts the request. It cannot cancel
   charges for work already done.
3. Compare the preview with the paper and the existing graph. Each claim
   has a location, evidence label, snippet and check result. A snippet can
   appear here even if the licence excludes it from the stored entry.
   Deselection recomputes the comparison in a separate worker without keys.
4. Keep the source with the selected claims, or discard everything. A second
   import of the same work explicitly replaces the old one. A change of
   version or identifier can prevent replacement, even after model calls.
   The library rejects a stale preview, checks the retained entries again
   through `toLibraryRows` and commits them in one transaction. The shared
   graph is read-only. Read the new entries on the Knowledge page.

The browser check answers every [declared host](../spikes/05-live-data.md#browser-paper-import)
with fixtures using the shared runner's `liveOrigins` support. It compares the
stored entries with Node on the same inputs, checks marker confinement and
storage, and stops a request in flight. These checks use no provider account.
A real-key trial belongs to the owner in #62.

### Page-thread measurement

On 2027-01-02, a production build under `/world-data-models` in headless
Chromium 153.0.8010.12 on Linux x86-64, Xeon Platinum 8573C (five visible
CPUs, four-CPU quota, 16 GiB), Node 22.24.0, processed a synthetic
120,000-character HTML file with stubbed Anthropic extraction and OpenAI
checking. There were 279 renderer main-thread tasks, the longest 49.291 ms.
The warming-map browser suite was running concurrently. This measures the
whole page including the test's interactions, rendering and worker startup.

To repeat, run `BASE_PATH=/world-data-models npm run e2e -- import` in
`app/`. The trace uses Chromium's `RunTask` events on the thread with the
start mark, from just before lookup until the preview heading receives
focus. It includes source confirmation and excludes saving. No trace is
stored. All intake stages run in the worker.
