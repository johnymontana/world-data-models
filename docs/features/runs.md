# Recorded runs: `/runs`

Pages that run a model record the run a visitor settles on: `/fair`, `/globe`,
`/observations`, `/carbon-budget`, `/energy-balance`, `/two-layer`, `/stock-turnover`
and the [experiments](experiments.md). Repeating an identical run reuses its record. This page lists
them, and the panel "Where does this come from?" on the other pages leads here. The
contract for pages is in [app-foundation.md](../architecture/app-foundation.md), under
Lineage.

## What it does

- Newest first, 50 at a time, filtered by scenario and by model. The main result of a run
  is its first median, or its first number if it has none.
- **Open** shows all results and the whole trace. The address holds the run's id, so a
  link to `/runs#<id>` opens it in the same browser.
- **Remove** deletes the run and its results from the store. A pinned run asks first,
  because it also leaves the comparison on the FaIR page.
- **Export** saves one run as JSON: the record with every digit, and for each pack the
  files, sources, upstream sources, DOIs and licences that the manifest names. A licence
  keeps its `licence_status` and `service_terms`, which can restrict it further, and
  `licence_label` has the words that the panel shows.
- If another tab owns the `workspace` store, the page says so and lists the runs of this
  tab that still wait to be stored. It lists all of them as soon as the other tab closes,
  or hands the store over, which a button asks it to do.

## Limits

- [Degree days](degree-days.md) sums daily values from a live response. Its
  panel gives the source and receipt times. There is no local model run to save.
  The extra calculations behind the FaIR page's warming comparison, unedited
  reference and aerosol sensitivity view also stay out of the registry.
- A two-layer run driven by FaIR gives 2081–2100 warming relative to the
  1850–1900 mean. Final surface and deep-ocean changes are relative to the
  start of the run, year 1750 for FaIR forcing and year 0 for a step or ramp.
  Earlier records lack those labels. The next matching run adds one record
  with the explicit labels and the same input hash. Older records are kept.

- Runs stay in the browser profile that made them. There is no import.
- A licence and a source come from the manifest on the site today. If the pack has
  changed since the run, the trace says so and shows both checksums.
- The knowledge graph's entry says what a model is in general. The version and the
  checksum say which code ran. The entry for the latitude model describes Budyko's of 1969;
  the panel says first what the module does differently, and from which sources.
- A run that was removed is recorded again when its page is opened again with the same
  settings, because its numbers are on screen again.
- Time series are not stored. The inputs are enough to make them again:
  `npm test -- recorded-runs` repeats runs of all three models from their records and
  compares every number bit for bit.

## Checks

`npm run e2e -- lineage` compares the panel with the built files, counts what each page
records, and uses the list, the panel and the dialog by keyboard.
