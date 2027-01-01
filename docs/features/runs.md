# Recorded runs: `/runs`

Every page that runs a model records the runs a visitor settles on. This page lists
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
  files, sources, DOIs and licences that the manifest names.
- If another tab owns the `workspace` store, the page says so and lists the runs of this
  tab that still wait to be stored.

## Limits

- Runs stay in the browser profile that made them. There is no import.
- A licence and a source come from the manifest on the site today. If the pack has
  changed since the run, the trace says so and shows both checksums.
- The knowledge graph's entry says what a model is in general. The version and the
  checksum say which code ran.
- Time series are not stored. The inputs are enough to make them again:
  `npm test -- recorded-runs` repeats runs of all three models from their records and
  compares every number bit for bit.

## Checks

`npm run e2e -- lineage` compares the panel with the built files, counts what each page
records, and uses the list, the panel and the dialog by keyboard.
