# App foundation: the contracts feature branches follow

Status: in place, 2027-01-01. This is what a page can rely on and what it must
leave alone. Paths are relative to `app/`. Import by relative path, without an
extension (`../../lib/charts` from `src/routes/<page>/+page.svelte`).

## What a feature may edit

| Freely | Its own new files | Only in a pull request of its own |
| --- | --- | --- |
| `src/routes/<page>/`, `src/lib/<feature>/` | `e2e/<feature>.mjs`, `static/packs/<pack>/` or `../packs/<pack>/`, `../crates/wdm-<model>/`, `src/lib/models/<model>/` | everything else listed in this document |

Three shared files will still be touched, in one place each: a new crate adds
itself to `members` in `../Cargo.toml` (and `Cargo.lock`), and a feature adds
its lines to `README.md`. Merge main if they conflict. If a shared module
lacks something, prefer a wrapper in your own directory and say so in the pull
request.

`package.json` already holds Observable Plot and Vitest. Do not add a
dependency without saying why in the pull request.

## Pages

`src/routes/<page>/page.meta.ts`, beside `+page.svelte`, is the whole
registration. The layout builds the navigation, `<title>` and meta description
from it, so a page sets no `<title>`.

```ts
import type { PageMeta } from '../../lib/shell/pages';
export const meta: PageMeta = { title: 'Budget', order: 30, description: 'One sentence.' };
```

The navigation and the directory on Start share `src/routes/pages.ts`.
It reads the metadata and resolves links under the site's base path. Start
at `/` uses the experiment catalogue and the same observation series and
headline functions as `/observations`. It must stay below 5 MB on a fresh
visit without requesting the graph engine. See `e2e/start.mjs`.

Order in use: Start 0, Observations 5, FaIR 10, Warming map 20, Experiments 30, Carbon budget
and Energy balance 40, Kaya 41, Stock turnover 42, Two-layer 50, Coastal flooding 55, Degree days 60,
Knowledge 70, Runs 80, Stores 90. Each page has one `<main>` and one
`<h1>`. Pages are never rendered on a server (`ssr = false`), and stay within
one document, so module state outlives a page: undo what you subscribe to.

A page below a listed one, such as `/experiments/[id]`, has no `page.meta.ts`. The
navigation marks the listed page above it, and the page names itself by returning
`title` and `description` from the `load` in its `+page.ts`.

## Styles

`src/lib/styles/app.css` is the only global stylesheet. It styles plain
elements and the classes `controls`, `field`, `hint`, `status`, `error`,
`badge`, `num`, `scroll`, `primary` (button) and `visually-hidden`. Take every
colour, gap and font size from its custom properties; never write a hex colour
or a `:global` rule in a page. Do not remove focus outlines.

## FaIR: `src/lib/models/fair`

```ts
import { bandAt, fairService, isAbort, periodSummary, valueAt, type FairRequest, type FairRun } from '../../lib/models/fair';

const run = await fairService().run(
	{
		scenario: 'ssp245',
		edits: [{ kind: 'scale', species: 'CO2 FFI', from: 2030, to: 2299, factor: 0.5 }],
		outputs: ['warming', 'forcing', 'speciesForcing:CH4+N2O', 'concentration:CO2']
	},
	{ supersede: 'my-page' }
);
bandAt(run, 'warming', 50);                    // Float64Array aligned with run.years
valueAt(run, 'warming', 2050, 95);             // one number; 2050.5 is halfway to 2051
periodSummary(run, 'warming', 2081, 2100)(50); // median of the members' period means
```

- One worker serves the app. `info()` gives scenarios, species, units and
  ensemble size; `emissions()` gives the series behind a path, edits applied.
  All types and defaults are documented in `fair/types.ts`.
- **Edits** are `scale` (a factor over a range of years) or `replace` (one
  value per year). Edit `CO2 FFI` and `CO2 AFOLU`; `CO2` is their sum. Years
  run from 1750 to 2299. The calibration was constrained with the unedited
  history, so an edit before 2022 leaves what it was calibrated for.
- **Time.** Values are at the *start* of each year in `run.years`. `valueAt`
  interpolates linearly within a year, and gives NaN before the first year start
  and after the last. A period mean takes whole years and weights its first and
  last point by half, as fair-calibrate does.
- **Percentiles** are taken across members, separately for each year and
  output. Medians of parts do not add up to the median of the whole; to show a
  group, ask for the sum (`speciesForcing:A+B`), which is added per member.
- **Physical range.** Show `DomainWarning.svelte` from `lib/models/fair`
  beside each edited result, including comparisons and other models using
  its forcing. Pass the run on screen. The alert belongs to that run, so
  changing a year or a percentile should leave it in place. Affected
  members remain in all percentiles. Their results lose physical meaning
  from their individual first flagged year.
  `run.domain.count` counts these members over the full run and
  `firstYear` is the earliest such year or null. `changes` gives the
  cumulative count each time it changes. Call `affectedBy(run, year)`
  for the count at the start of a particular year. A request for
  `memberSeries` also returns `domain.memberYears` in member order,
  with null for members in range throughout. `describeFairRun` records
  the count and, if any member left the range, the first year and total
  ensemble size. The Runs page shows this warning with the saved result.
- **Superseding.** With the same `supersede` key the latest run wins, and the
  older promise rejects with an abort; test for it with `isAbort(err)` and show
  nothing. Runs with different keys, or none, share the worker in slices of 64
  members: compare scenarios with one key each.
- `memberSeries` returns every member (3.7 MB per output for the full
  ensemble). `run.ecs` and `run.tcr` are always there, in member order.
- Pass plain objects. A Svelte `$state` proxy cannot be sent to a worker; use
  `$state.raw` or `$state.snapshot`.

## Session: `src/lib/session`

```ts
import { describeFairRun, runRegistry, session } from '../../lib/session';
```

`session().current` is a store holding `{ path, status, run, error }`, readable
as `$current`. It is the one place that says which scenario is on screen.

- **Writing** (the explorer): `await session().select(path, options)` makes
  `path` current and runs it. The latest call wins. It resolves to null if the
  run was overtaken or failed.
- **Reading** (the map and others): subscribe to `current`, and call
  `session().ensureRun()` once so there is a run when the page is opened first.
  Do not call `select` from a page that only reads.
- `run` always has `warming` relative to 1850–1900, unless the writer chose
  another baseline: check `run.inputs.baseline`. Other outputs are there only
  if the writer asked for them.
- While `status` is `running` or `failed`, `run` is the *previous* path's
  result. Label numbers with `run.scenario` and `run.inputs`, never `path`.
- Runs that are not the current scenario (comparisons, sensitivity views) go to
  `fairService()` directly.

### Calendar year and place

The tab starts at 2050 with no place selected. These are two separate
readable stores on the same session. A change to either leaves `current`
alone. Read a finished run at the chosen year without asking the worker
for another run. Keep elapsed time, such as years after a step in forcing,
and scenario inputs such as the year emissions reach zero separate.

```svelte
<script lang="ts">
    import { clampYear, session } from '../../lib/session';
    import TimeScrubber from '../../lib/session/TimeScrubber.svelte';

    const { year, place } = session();
    const shown = $derived(clampYear($year, first, last));
</script>

<TimeScrubber {first} {last} />
```

Supply the first and last calendar years available in the view. The
scrubber tells the visitor when it shows a nearer year. Keep the original
selection so a wider view can show it again. Only a deliberate choice,
such as the visitor pressing an arrow, calls `session().setYear(year)`.
Use `valueText` to announce the year with a measurement and its unit.
The number field commits on Enter or leaving the field. Page Up and Page
Down move ten years. Playback stops on leaving the page, on disabling
the control, at the last year or when the range changes. With reduced
motion it advances one year per second.

Pass `markerYear={$year}` to a PlumeChart or SeriesChart with calendar
years. Its line and text follow the nearest visible sample and show the
corresponding median or series values. The warming map and the FaIR
explorer read from the same selection. The two-layer page uses it when
driven by a FaIR scenario.

Read `$place` and use `session().setPlace(place)` to retain a deliberate
choice. Hover stays on the page. A region, country or city has a `kind`,
a stable `key` and a display `name`. A point has `kind: 'point'`, `name`,
`lat` and `lon` in degrees, longitude from −180 to 180. Use `null` to
clear. The setters reject invalid inputs with the explanation from
`yearProblem` or `placeProblem`. Neither choice is persisted.

Run `npm run e2e -- time-scrubber` in `app/` to check the round trip, chart
values and absence of new model calls. For a hardware check, allow the
warming map to finish drawing. In Chromium Performance, record a drag from
2025 to 2100. Examine main-thread tasks longer than 50 ms between the
first and last input. Record the revision, renderer, browser version,
viewport and pixel ratio with the result. Software rendering cannot settle
the hardware target in #43.

### Run registry

`await runRegistry().recordOnce(describeFairRun(run))` writes a run into the
`workspace` store, or uses the record of the same run if there is one: equal inputs and
all of its results. `record` writes in any case; no page uses it.
A page does not call them itself but uses a recorder, see [Lineage](#lineage-srcliblineage).
The one exception is the FaIR explorer, whose state outlives its page: it calls `recordOnce`.
`list(filter)`, `get(id)` and `kinds()` (what there is to filter by) read back, and
`remove(id)` deletes a run with its results. Model versions, packs and scenarios stay:
other runs use them. `/runs` shows all of it.

- If another tab owns the workspace, `record` resolves with `stored: false` and
  the run is written when this tab gets the store; it is lost if the tab closes
  first. If the store is there but the write fails, it is retried after 1 s,
  then at doubling intervals up to a minute. While another tab owns the store,
  `list` has `available: false` and a `reason`. `revision` is a store that
  changes when it is worth listing again, also when this tab gets the store or loses it.
- A run from `recordOnce` that had to wait is dropped if the store turns out to have the
  same run, unless it was pinned. Its id then leads to that run: `get(id)` returns a
  record with another `id`, and a page that shows ids takes over the new one, as a
  recorder does.
- `setPin(id, { label, state })` keeps a recorded run at hand and `setPin(id, null)`
  lets go of it; `list({ pinned: true })` finds them. `state` is the page's own JSON,
  such as what its editor needs to open the run again. `RecordedRun.pin` holds both.
- `inputsHash` covers model, scenario, inputs and packs: equal hashes mean
  equal numbers. `model.name`, the key of the model in `knowledge`, is not covered,
  so a crate with several models says in `inputs` which one ran.
- Graph: `(:Run)-[:USED_MODEL]->(:ModelVersion)`, `-[:USED_PACK]->(:PackVersion)`,
  `-[:OF_SCENARIO]->(:ScenarioRef)`, `-[:PRODUCED]->(:RunResult)`. Every node
  has a unique `key`; `ScenarioRef.key` equals `Scenario.key` in `knowledge`.
  `files` on `USED_PACK` lists the files the run read, if it is not the whole pack.
  All Cypher for these labels stays in `session/run-registry.ts`.

## Lineage: `src/lib/lineage`

Show "Where does this come from?" beside the numbers a page shows, including
[experiments](../features/experiments.md). The source determines what the panel needs.

1. **A number from a model run is recorded, once the visitor has settled**: 1.5 s
   after the last change, or at once for a button or a run that nothing on the page
   changes. Never for each step of a slider. What a page shows on first view counts
   too. A page that repeats its run on every visit records it once, because the
   registry looks for the same run first. Runs that only serve a comparison or a
   sensitivity view beside the page's run are not recorded.
2. **A number worked out from packs without a model shows the packs**, not a run.
3. **For live calculations, pass the response details in `live`.** The
   [degree-days panel](../features/degree-days.md) displays the service,
   licence, place, dates and each model's receipt time. Opening it sends
   nothing. There is no local model run for the registry.

```svelte
<script lang="ts">
	import { LineagePanel, recorder } from '../../lib/lineage';
	import { describeTwoLayerRun, ebmModule } from '../../lib/models/ebm';

	const runs = recorder();           // one for each result on the page
	const { recording } = runs;
	// an input has changed:           runs.hold();
	// its result is on screen:        runs.settle(describeTwoLayerRun(ebmModule(), asked, run));
	// asked for with a button:        runs.settle(described, 0);
	// the page goes (onMount return): runs.hold();
</script>

<LineagePanel of="this run" recording={$recording} />
<LineagePanel of="the budget" packs={[{ url: asset('model-packs/ar6-budgets/manifest.json') }]} />
```

`of` tells two panels on a page apart, also to a screen reader. `files`, `scenario`,
`dois` and `variables` in an entry of `packs` narrow it to what was used. The panel is a `details`
element that reads nothing until it is opened. For a run it shows scenario, inputs,
crate version, module checksum, the model's entry in `knowledge`, and for each pack the
files that the run read with source, version, DOI, licence and checksum. It says so if
the module or a pack has changed since.

A new model:

- adds one `describe…Run` in `src/lib/models/<model>/describe.ts`. A composite
  experiment can describe its grid in `src/lib/experiments/<id>/describe.ts`.
  `inputs` must be
  enough to run it again and get the same numbers bit for bit. `summary` holds the main
  results, never a time series. `scenario` is null for a model that takes none. Inputs that
  a page made from another pack name that pack in `packs`, with the `files` it read, as
  `describeSketchRun` in `src/lib/budget/describe.ts` does.
- adds its crate and its key in `knowledge` to `RUN_MODELS` in `src/lib/lineage/models.ts`.
  If the entry describes a published model that the module departs from, `differs` says
  how, with sources; the panel and the export show it first.
- is run again from its record in `src/lib/lineage/recorded-runs.test.ts`, which fails
  for a `describe…Run` that is missing there or names a model without a `Model` entry.
- may put its parameters into words in `src/lib/lineage/inputs.ts`; without that the panel
  shows its field names.

`trace.ts` is the trace itself, a pure function over the run from `workspace` and the
entries from `knowledge`; `load.ts` does the reading. Recording opens `workspace`, so a page
that records loads the 17 MB engine, after its result is on screen.

## Stores: `src/lib/runtime/shared`

Stores at `/stores` opens the default stores. Use `/stores?knowledge=bundle`
in a fresh tab to start from the knowledge bundle.

`sharedConstellation()` is the app's only coordinator. Never construct a
`Constellation` in a page: a second one finds `workspace` locked by the first.
`await openStore('knowledge' | 'atlas' | 'workspace' | 'library')` opens a store
once per tab; check `status` on the result. Opening the first store loads the
17 MB engine, so open only what the page needs. Open the atlas with outlines and
borders with `openStore('atlas', await atlasSpec())` from `src/lib/globe/regions`:
the first opener decides for the tab, and the standard `atlas` has neither.

| Store | Kind | Worker | Exists |
| --- | --- | --- | --- |
| `knowledge`, `atlas` | read-only reference data, in memory | `reference` | always |
| `workspace` | durable, one owner per browser | `workspace` | from its first opening |
| `library` | durable, one owner per browser | `workspace` | from the first import until it is deleted |
| `coast-charleston` | read-only street bundle | `place-charleston` | while visiting `/coast` |

`library` is not among `defaultStores`, which the Stores page opens. If nothing
was imported, `openStore('library')` gives the status `absent`, creates nothing
and loads no engine. A look checks for files before asking for the lock, so
another tab can still make its first import. The owner checks again under the
lock in case a deletion finished in between. If a waiting tab discovers that
the previous owner deleted the store, it gives up the name. An explicit
import that arrives in that tab during the release waits for it to finish
before creating a new library. Waiting alone never re-creates a library.

On the coordinator: `transaction(store, statements)` writes several statements or
none. `deleteStore(store)` closes a durable store, removes its files and frees its
name, and rejects if another tab owns it; `removeStore` keeps the files. In a
`StoreSpec`, `create: 'never'` opens a durable store only if it has files, and
`create: 'now'` makes it only if this tab gets the name at once, so a tab that
waited for a store does not bring it back after its owner deleted it.

### Routing in a place worker

Give the study its own host. Register it with `sharedConstellation().addStore`
when the page needs it. Use a read-only street bundle, the SHA-256 from its
build report and the `ontology` preview. In `src/lib/coast/study.ts` the
Charleston bundle contains real data, so `placeholder` is false. Vite resolves
the imported URL under the site's base path. Only the worker loads the spatial code.

```ts
import spatialUrl from '@johnymontana/spatially-relate/spatial.wasm?url';
import { sharedConstellation } from '../runtime/shared';

const runtime = sharedConstellation();
const info = await runtime.addStore({
	name, worker, kind: 'bundle-readonly', preview: 'ontology',
	source: { type: 'bundle', url, sha256: report.sha256, placeholder: false }
});
if (info.status !== 'ready') throw new Error(info.detail);
const [there, back] = await runtime.routeDistances(name, [[a, b], [b, a]], spatialUrl);
```

Here `a` and `b` are junction keys. The result gives shortest car distances
in metres, in request order, with `null` for an unreachable destination.
An unknown key rejects the call. The host queues routing with its other
operations. At the first call it uses `openSpatial({ db, ontology: false, … })`
to borrow the open handle without writing an ontology, then keeps a router
snapshot for that handle. A writable store is refused. After worker recovery
the next route request builds a fresh snapshot.

On leaving, await `runtime.removeStore(name)`, which frees the router before
the handle. Then await `runtime.releaseWorker(worker)` to terminate the empty
host and return its linear memory. It leaves a host with other stores alone.
Wait for cleanup before using the same names on a new visit, even if the
previous opening was interrupted. See [the study lifecycle](../../app/src/lib/coast/study.ts).
`WorkerInfo.wasmBytes` includes both Relate and spatial linear memory.
JavaScript objects and memory in other workers are outside that figure.

## Library: `src/lib/library`

What the user imported in this browser, never reviewed by the project. The
contract is in [knowledge-format.md](../features/knowledge-format.md#the-local-library).

```ts
import { ImportRefused, library, referenceEntries } from '../../lib/library';

await library().exists();                       // no engine, creates nothing
await library().import(entries, provenance, { each }); // all or nothing; the first one creates the store
const { imports, exists, available, reason } = await library().list();
await library().entries(sourceId);              // in the source format, for an export
await library().sharedLinks();                  // links to the shared graph, looked up in `knowledge`
await library().remove(sourceId);
await library().delete();                       // the store and its files
```

- `import` and `remove` reject with `ImportRefused`, whose `problems` name the
  rule, the entry and the field. Importing a work again replaces its entries.
- If another tab owns the library, `list` has `available: false` and a `reason`,
  and everything else rejects with that reason. `takeOver()` asks for it.
- In one tab, `list` waits behind imports, removals and deletions so the store
  cannot disappear halfway through the read. A page can keep its previous list
  visible during a long import. When the promise resolves it gets the committed
  list, even if the import failed.
- `referenceEntries()` downloads the shared graph as entries. On 2027-01-02,
  [the file](../features/knowledge-format.md#the-local-library) held 277 entries
  in 159,749 bytes (35,745 with gzip), plus a 29,680-byte manifest. Call it
  only on a page that imports. `import` calls it by itself.
- Show `label` with every local entry. Never pass a provider's key: only the
  named provenance fields are kept, but text inside an entry is stored as it is.
- All Cypher that writes the store stays in `library/library.ts`. The knowledge
  page lists its entries beside those of the shared graph, with the same
  statements for both, in `knowledge/queries.ts`. They only read.
- A page that stays open while the library changes hands follows its status with
  `watchLibrary` from `knowledge/library-state.ts`. This also listens for an
  import in another tab in case there was no library yet. Call `stop()` when
  leaving the page.

## Packs: `src/lib/packs/verified`

`VerifiedPack.open(manifestUrl)` then `.text(path)` or `.bytes(path)`. Graph,
array and model packs list files by plain relative path inside the manifest's
directory. Use the file names as stored, without URL encoding or dot segments.
Opening a pack checks every path before requesting any listed file.
Every read is checked against the manifest's SHA-256. Use this loader for all
pack files. Packs the app alone uses live in `static/packs/`. Packs a Rust crate
also reads live in `../packs/` and are served at `asset('model-packs/<pack>/…')`.

## Live sources: `src/lib/live`

`openMeteo().daily(request)` gives daily series at one point from the Open-Meteo
climate API. A request sends the coordinates to a third party. Require a button
press and name the service when the press would send a request. For an answer
already in memory, say that the tab will reuse it. The reader never retries, stays
under the service's limits, and rejects with an `OpenMeteoError` whose `problem`
says what happened. See [degree days](../features/degree-days.md#the-reader).

## Licences: `src/lib/packs/licence`

New pages use the shared `DataLicences` section in the layout. Open
the pack through `VerifiedPack` and read the files through it. Its
`usedFiles` lists each verified file once. The section follows these
reads, grouped by the page that opened the pack, for the life of this tab.
It opens with the keyboard and lists each file's terms, citations and
upstream sources where the manifest gives them.

For data already in a worker or store, capture `const add = pageReader()`
from `lib/packs/usage` before starting the request. Pass `add` the
`PackFacts` of the files used, from the same manifest as the result.
Use `narrow` from `lib/lineage/pack-facts` if only some files apply.
The FaIR service and `openStore` do this for their callers. A page
displaying a cached FaIR run can use `usedBy(run)`. Attach the licence,
source and attribution to downloads too. Run `npm run e2e -- licences`
to check a new page. If a control starts a read, exercise it in that check.

Wherever a page shows third-party data, it shows the licence, with the one shared
label. Pass the whole manifest entry (the file, source or manifest that has the
`licence` key), and do not write your own wording:

```svelte
<LicenceLabel licence={manifest.sources[0]} source="Berkeley Earth" />  <!-- CC BY-NC 4.0 · non-commercial use only -->
<LicenceLabel licence={{ licence: 'CC-BY-4.0', service_terms: 'non-commercial' }} source="Open-Meteo" />
```

The entry matters because `licence_status` and `service_terms` beside the licence
can restrict it further; the licence string alone would lose that. Pass a bare
string only where there is no entry. `describeLicence(entry)` returns
`{ class, classes, label }` for a table or a filter, and throws on a licence or a
field value it does not know. A new pack needs its rows
in [data-licences.md](../features/data-licences.md): run
`UPDATE_LICENCES=1 npm test`. The policy is on that page too.

## Models: a new crate

1. `crates/wdm-<model>/` with `crate-type = ["cdylib", "rlib"]`, a C interface,
   and `js/wdm-<model>.mjs` with `js/wdm-<model>.d.mts` (not `.d.ts`:
   TypeScript would not find it). Add it to the workspace members.
2. `npm run wasm` finds it. `modelModule('wdm-<model>')` from
   `src/lib/models/wasm` gives its URL, version and checksum.
3. Put the page side in `src/lib/models/<model>/`. Import the wrapper from
   `../../../../../crates/…`, never copy it. Fetch the module with
   `fetchVerified(url, sha256)`. Work over about 20 ms belongs in a worker;
   `models/fair/` is the pattern.
4. Ensemble statistics are in `src/lib/models/percentiles`.

The whole route, from the issue to the docs, is in
[Adding a model](../features/adding-a-model.md). CI refuses a crate or a directory
under `src/lib/models/` without a validation record:
[validation/README.md](../../validation/README.md).

## Charts: `src/lib/charts`

`PlumeChart` (median, up to two bands, reference series and assessed ranges; a
third band is an error)
and `SeriesChart` (lines, stacked areas, stacked bars). Each has an example at
the top of its file. Both bring a legend, a text description, a readout under
the pointer and a data table; reference series, each on its own x, are in all
of them. Stacked bars keep the order of `x`. Give a thing the same `colour` in
every chart (`seriesColour(n)`), and use `REFERENCE` for assessed or observed
values.

Both charts include zero on the vertical axis and draw a line there by
default. For a line or plume far from zero, such as CO₂ concentration, use
`zero={false}` to omit the line and let the data set the axis range. That
range can still include zero. Keep the default for stacked areas and bars.

For a chart of another kind, draw a `PlotArea` inside a `ChartFrame`: they bring
the caption, legend, description, table and resizing (`lib/fair-explorer/RangeChart.svelte`
is an example).
Dense daily or hourly series go through `PlotArea` too. If one is measured to be
too slow, bring a canvas library in that page's own pull request, with the
measurement, the same tokens, a description and a table.

## Accessibility

Install `axe-core@4.14.1` globally beside Playwright. It is MPL-2.0
test tooling. The app ships neither dependency. Run
`npm run e2e -- accessibility` in `app/` to visit every link in the
Pages navigation and every experiment in both light and dark themes.
The simulated colour checks are in `npm test`. CI runs both, and the
fixtures that show what the checks catch (`node --test e2e/lib/*.test.mjs`).

For a new page, add a wait for its first result to `ready` in
`e2e/sizes.mjs`. Size and accessibility checks share this wait. In
`e2e/lib/access-views.mjs` give the number of charts the page opens with,
and a step for each chart it draws only after a choice, such as a tab or a
button. The check repeats WCAG, focus, chart and width checks in each view.

- Give controls accessible names and keep their keyboard order in reading
  order. Include a visible focus ring. The test presses Tab until it has
  left the last control. It checks the selected tab of a tab list and the
  selected radio in a group. Test arrow-key behaviour in the feature check.
- Keep the page within 320 CSS pixels. Put a wide table in a labelled,
  keyboard-scrollable `.scroll` container. With reduced motion requested,
  wait for user action to start motion. The check watches CSS animation and
  transition starts, media, running animations, range values and the globe
  camera. It cannot detect every animation drawn by JavaScript.
- Use a named chart with a description and a table. When using `ChartFrame`
  directly, give `sample` a finite value of the chart's input and
  the corresponding row and column labels, independent of table generation.
  The test opens the table and checks a displayed cell at its printed
  precision. This catches a wrong table, not a wrong value given to the
  chart: compare that with the model or pack in the feature's own check.
  Keep feature-specific comparisons for other views and edits.
- Give maps a keyboard alternative with the same numbers. Extend the
  canvas check with a reading verified against the pack, as for the globe
  and for Charleston's flood map. A canvas without one fails the check.
- The checker runs WCAG 2.0, 2.1 and 2.2 A and AA tags in axe-core.
  Any exception needs the rule, element, reason and tracking issue.
  There are no rule exemptions. What axe-core leaves undecided is printed.
  Automation covers the page as it opens, the views listed in
  `access-views.mjs` and the interactions named above. It walks forwards
  with Tab only. It cannot judge the quality of a text
  alternative or replace the screen-reader pass in #158.

Keep series colours in token order. Give each series a visible label and a
table. Filters can bring colours together that are far apart in the palette:
series 3 and 5 look the same under simulated deuteranopia.
Put a new map ramp in `src/lib/globe/ramp.ts` and export it as a `Ramp` so
the palette check includes it.

`src/lib/styles/tokens.test.ts` checks each adjacent pair of the eight
series colours in both themes and each adjacent pair of named ramp stops.
It simulates protanopia and deuteranopia with the severity 1.0 matrices of
[Machado et al. 2009](https://doi.org/10.1109/TVCG.2009.113), and tritanopia,
which that paper does not model, with
[Brettel et al. 1997](https://doi.org/10.1364/JOSAA.14.002647) as
implemented in [libDaltonLens](https://github.com/DaltonLens/libDaltonLens).
It works in linear sRGB, clips to the display gamut and compares distances in
[Oklab](https://bottosson.github.io/posts/oklab/).
[CSS Color 4](https://www.w3.org/TR/css-color-4/#pseudo-binsearch) uses 0.02 ΔEOK
for a just noticeable difference, in gamut mapping. We require 0.04 for adjacent ramp stops
and 0.10 for adjacent series, allowing extra separation for thin lines.
These are project thresholds. A continuous gradient still needs a legend
and a way to read its values without relying on colour.

## Tests

- `src/**/*.test.ts`: `npm test` (Vitest, Node, no DOM). The FaIR tests use
  the real module and the golden files.
- `e2e/<feature>.mjs`: `npm run e2e -- <feature>`. The default export gets
  `{ check, expect, open, newContext, … }`; see `scripts/e2e.mjs`. The runner
  fails the file on a page error or a request to an undeclared external origin.
  For a live source, export `liveOrigins` from the check file and answer
  every request there with a fixture or simulated failure. The runner stops
  unhandled requests to those sources and fails the file. Calling
  `route.continue()` or `route.fetch()` could reach the service even in a
  passing check. Compare numbers with the model or pack independently of
  the page's calculation.
- `e2e/charts.mjs` mounts the shared charts with made-up numbers, without a page.

**When a unit test sets its own time limit.** When it takes more than about half
a second on an idle machine: in practice, when it runs all 841 members, drives
several stores, or waits on a real timer. The first test of a file that asks the
Relate engine something also waits for the engine to start, so a file that loads
it sets a limit whatever its tests do. Vitest's default of 5 s stays for every
other test, so that a hang shows soon. Give the limit to the test (`test(name,
fn, 30_000)`), or to the file if all of it is heavy (`vi.setConfig`, with
`hookTimeout` too if a `beforeAll` loads a model or an engine: hooks have a
limit of 10 s). If a test loops over cases that are each slow, make each case a
test (`test.each`), so that the limit covers one. Time the test idle and at a
load average of 25 or more, write both figures beside the limit, and choose at
least three times the loaded one. Start the busy loops in the same session as
the tests: Linux may share the processor out by session first, and loops in
sessions of their own then press less at the same load average. A longer limit
is for a slow machine, never for a wrong answer: do not raise the global limit,
loosen a comparison or add retries.

**How tests wait.** In both a unit test and a browser check, first wait for the
state that proves the action has taken effect. Then wait a fixed time only to
show that nothing more happens. For example, after a read fails, check that
there is no second read. Timers can also pace input, sample a state partway
through an interaction or stop a worker during a write. Those times define
the action under test. Never use elapsed time as evidence that a result is ready.

In a unit test, `vi.waitFor` gives up after 1 s unless given a `timeout`.
In a browser check, use `locator.waitFor` or `page.waitForFunction` on a title,
text or attribute that only the awaited state has. What was already true before
the action proves nothing. Clicking the link of the page already open is the trap:
SvelteKit still navigates, but waits for a frame first, and only then takes the
focus away, with nothing on the page to tell when. Go to another page and wait
for its title, which changes after the focus is dropped, before pressing a key
that moves it. There are no retries here either.

Keep the callback to `page.waitForFunction` synchronous. Playwright 1.63.0
checks its return value for truthiness before awaiting it. A promise passes
even if it resolves to false. For an asynchronous read such as a lock query,
use `waitForState` in `app/e2e/lib/wait.mjs`. It awaits each result, checks
again on the next frame only after a false result, and lets errors through.
One deadline covers the entire wait, including any read that never finishes.

## Measured

Chromium 159 headless, Linux x64, 4 virtual cores (Xeon, 2.1 GHz) shared with
other work, SSP2-4.5, all 841 members, 551 points, median of 20 runs in the
worker:

| Request | Round trip | of which model | of which percentiles |
| --- | --- | --- | --- |
| `warming` (default) | 309 ms (243 to 485) | 270 ms | 35 ms |
| the same with an edit | 349 ms | 307 ms | 34 ms |
| warming, forcing, imbalance, ocean heat | 468 ms | 326 ms | 132 ms |
| warming, five forcing groups, CO2 concentration | 648 ms | 407 ms | 221 ms |

A run that supersedes another 100 ms after it started took 315 ms, the same as
on an idle worker. From navigation to the first numbers on `/fair`, with an
empty cache and a local server: 961 ms (one load).

Run `npm run perf` in `app/` for the four requests above and the two
store workers' memory. The [performance table](../performance.md) separates
the laptop measurements still needed from shared-machine timings.
