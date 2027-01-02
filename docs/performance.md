# Performance on the measuring machine

## Acceptance conditions

Set before the first run for [#150](https://github.com/johnymontana/world-data-models/issues/150)
on 2 January 2027. Use an otherwise idle laptop on mains power, with a visible
Chromium window in the foreground. Record the one-minute load average before
and after each timed suite. Both must be **at most one per available CPU**.
Use Node's available parallelism capped by the CPU quota on Linux where
available. For example, a quota of four CPUs gives a limit of 4.0 at each end.
If either reading is missing or above the limit, classify the run as
shared/inconclusive. Keep the timings for diagnosis only. A headless run or a
shared runner cannot establish a hardware result even at low load.

Use an integrated GPU for the laptop row. Record discrete GPUs separately.
Software rasterisers cannot establish globe frame times. On a phone, where a
web page cannot read the system load average, record that limitation and take
the reading in the foreground with other apps idle.

## Budgets

[Plan section 8](PLAN.md) sets two targets. Run the full FaIR ensemble in
under 500 ms and sustain 60 frames per second while dragging the globe. For
the latter compare the median and 95th percentile separately with 16.7 ms.
Worker round trips, edits and memory are diagnostic measurements.

## Results by device

The hardware readings for [#150](https://github.com/johnymontana/world-data-models/issues/150)
are still outstanding. No shared run fills these rows.

| Machine and revision | FaIR module, ms | Warming / edit / energy / groups in worker, ms | Edit to paint, ms | Reference / workspace, MiB |
| --- | --- | --- | --- | --- |
| Integrated-graphics laptop | not measured | not measured | not measured | not measured |

| Device, revision and renderer | Slider, median / p95 in ms | Rotate, median / p95 in ms | Both, median / p95 in ms |
| --- | --- | --- | --- |
| Integrated-graphics laptop | not measured | not measured | not measured |
| Phone | not measured | not measured | not measured |

## Laptop procedure

Use a clean checkout and record the commit. From the repository root, with
the [app prerequisites](../app/README.md#run) installed, run the following
once in the same session. Let the machine go idle between builds and tests.
Keep the console output of the native run. A module budget miss sets a
non-zero exit status but still writes JSON. Continue with the browser run.

```sh
cargo build --locked -p wdm-fair --release --target wasm32-unknown-unknown
cargo run -p wdm-fair --release --example bench
node crates/wdm-fair/js/bench.mjs > fair-module.json
cd app
npm ci
npm run perf
```

The last command builds and serves the static site locally, opens Chromium,
then writes `app/perf-<UTC date and time>.json`. Keep the window in front.
Leave its size and the controls alone. The report records the browser version,
window size in CSS pixels, device pixel ratio and renderer during the globe
measurement. Both reports include the commit, processor, OS, system memory
in bytes and load averages for 1, 5 and 15 minutes where available. Windows
lacks those readings. On a shared machine keep the report for diagnosis and
record the conditions. Neither command sends results anywhere.

- **Module.** The existing WebAssembly benchmark checks the Python reference
  first. Use the 20-run median with per-species outputs, SSP2-4.5, 841 members
  over 550 annual steps. A median of 500 ms or more misses the budget. Use
  `--limit-ms 1` only to exercise the failure report. The option cannot raise
  the budget. The native and stochastic timings provide context.
- **Worker.** On a settled [FaIR explorer](features/fair-explorer.md) the
  command times 20 sequential calls per request through the page's FaIR
  service. Each returns all 841 members' statistics for 551 time points.
  The [four requests](architecture/app-foundation.md#measured) are warming,
  warming with fossil CO₂ halved from 2030 to 2299, warming with forcing,
  top-of-atmosphere imbalance and ocean heat change, and warming with
  five forcing groups and CO₂ concentration. For this benchmark the five
  groups are CO₂, CH₄, N₂O, both aerosol terms together and solar plus
  volcanic. The report separates model, statistics and round-trip times.
- **Edit.** The explorer browser check and this command share the same 20
  changes between 0.5 and 1.5 times methane emissions, including the wait
  for the new numbers and the next rendered frame. This includes the UI.
- **Stores.** Three fresh browser profiles each open knowledge, atlas and
  workspace on Stores. The report gives the two workers' WebAssembly linear
  memory in bytes after refreshing counts. This leaves out the JavaScript
  heap and graphics memory. Divide by 1,048,576 for MiB.
- For each sample set report the minimum, upper middle and maximum. The
  existing module and editor checks use the 11th of 20 sorted times.

## Globe and phone procedure

On the phone, open the deployed
[measurement page](https://johnymontana.github.io/world-data-models/globe?perf)
fresh. Note the device, OS, browser and deployed commit. Press **Measure
frame intervals** after the field appears. Keep the map visible and untouched
until the table appears. Record its six readings, verdicts and renderer.
Interrupting a run discards it. No Node installation is needed.

The same panel runs on the laptop. Like the animation-frame test in
[spike 3](spikes/03-globe-field.md) at `2faa6df`, it measures browser
animation timestamps. These describe the browser's cadence and cannot
confirm when the display presents each pixel. Wait for the field and
basemap, discard ten warm-up intervals per motion and record 600. The real
slider goes from 0 to 5 °C and back in steps of 0.1 °C. The camera rotates
1.5° per frame. The third motion combines both. For sorted intervals use
zero-based indices 300 and 570. The panel refuses frame timing on software
or unidentified renderers. `npm run perf -- --headless` exercises the
command for diagnosis only.

Attach the two reports and the native and phone readings to #150. Include
the device class and load conditions. For each missed budget on a qualifying
machine, record a profile and open a separate issue with the measurement and
largest cost. Add the results to both tables and the corresponding older
measurement sections linked here, retaining the earlier conditions. If a
phone is unavailable, leave that row as “not measured” and track it separately.
