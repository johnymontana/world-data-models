# Monthly temperature and relative humidity for heat stress

The pack needs a real Climate Data Store run. Until the owner starts it and
the output passes review, there is no baseline, graph entry or measured pack
size to ship. Never add fixture output to the app.

## Build for review

The owner accepts the [ERA5 monthly product terms](https://cds.climate.copernicus.eu/datasets/reanalysis-era5-single-levels-monthly-means),
sets the repository Actions secret `CDS_API_KEY` and runs **Heat climatology**
manually on `main`. Only the ERA5 client step receives that setting. Leave
the workflow off on branches. Use the version of the pinned patterns manifest
from the input commit. Do not run the patterns builder concurrently.

[The workflow](../.github/workflows/heat-climatology.yml) gives the exact
commands. It uses Ubuntu 24.04, Python 3.12.14, [pinned wheels](requirements-heat.txt),
Node 22 with the app lockfile, and a separate environment with relate-db 1.7.0.
From the repository root, run the offline fixtures on Linux with

```sh
python3.12 -m venv .heat
.heat/bin/python -m pip install --only-binary :all: -r pipeline/requirements-heat.txt
export OPENBLAS_NUM_THREADS=1
.heat/bin/python -m unittest discover -s pipeline -p 'test_*heat*.py'
node --test pipeline/test_heat_knowledge.mjs
```

The workflow first checks the public catalogue and the Climate Pulse series.
The official CDS client requests one NetCDF file per year, in order. It polls
accepted jobs and stops on errors. The next step checks terms and fetches
CMIP6. A refusal or rate limit needs an issue note and investigation. Never
retry in a loop. Keep the raw inputs on the runner. Given these same inputs
and their acquisition indexes, the offline commands are

```sh
inputs="$RUNNER_TEMP/inputs"
pack=app/static/packs/heat-climatology
python pipeline/build_heat_pack.py build "$inputs" "$pack"
python pipeline/build_heat_pack.py build "$inputs" "$RUNNER_TEMP/second"
diff --recursive --brief "$pack" "$RUNNER_TEMP/second"
node pipeline/heat_knowledge.mjs
node pipeline/knowledge/validate.mjs
node pipeline/knowledge/build.mjs --python "$RUNNER_TEMP/relate/bin/python"
node pipeline/knowledge/build.mjs --check --python "$RUNNER_TEMP/relate/bin/python"
node validation/check.mjs
cd app
UPDATE_LICENCES=1 npx --no-install vitest run src/lib/packs/licence.test.ts
npx --no-install vitest run src/lib/packs/licence.test.ts
```

Each destination must be new. The manifest uses the saved acquisition date,
so reproducing a snapshot does not change the date. Every chunk is decoded
independently as little-endian gzip-compressed int16 and checked against the
rounded input. The six arrays each have twelve chunks, one per calendar month.
The 120,000,000 byte limit includes the README and manifest. The workflow
summary gives the input commit, manifest SHA-256 and disk usage. The manifest
counts data bytes separately.

The read-only workflow saves the derived pack, three graph entries and updated
licence table as the `heat-climatology` artifact for 30 days. In the pack pull
request verify the input commit, manifest hash, attributions, all omissions
and all numerical checks. Copy the reviewed pack into the path above. Generate
the entries, graph bundle and licence table against current main using the
same commands and versions. Check them against the artifact, allowing for
intervening graph and table changes. Run the repository checks and get two
reviews before merging. Never commit raw inputs, client logs or result URLs.

## Baseline and independent comparison

Use [ERA5 monthly means](https://doi.org/10.24381/cds.f17050d7) for 1995–2014,
the same twenty years as the warming map. The public hourly route would take
about 1.2 TB for two variables over thirty years at the issue's estimate of
2.35 MB per field. The six-hourly 64 × 32 archive is too coarse. Published
monthly means provide full coverage without an hourly subsample.

Use relative humidity, the quantity the wet-bulb approximation needs and
CMIP6 supplies as `hurs`. For each native 0.25° cell in each of the 240 months
compute 100 × eₛ(Td) / eₛ(T) from monthly mean 2 m dew point and temperature
in kelvins. Use saturation over liquid water, including below freezing
([Murphy and Koop, 2005, equation 10](https://doi.org/10.1256/qj.04.94)).
A dew point above temperature by up to one output step (0.01 K) gives 100%.
Record the count and largest excess. Stop on larger excesses. Weight each
calendar month by days across years, then remap conservatively to 1.25° × 1°.
Store temperature in °C and humidity in percent, both in steps of 0.01.
Check the unpacked humidity lies in [0, 100]. The nonlinear calculation from
monthly means cannot recover mean hourly humidity, the joint distribution
of heat and humidity or extremes.

Compare each area-weighted monthly global temperature, before and after
packing, to the mean of all final absolute daily 2 m temperatures in that
calendar month from [Climate Pulse](https://sites.ecmwf.int/data/climatepulse/data/series/era5_daily_series_2t_global.csv).
The pin covers all 7,305 date and temperature pairs including leap days.
The 0.05 °C maximum absolute error per month fixed in #29 allows for gridding
and rounding. Record all errors and stop if any exceed the limit.

## Patterns

Reuse the warming map's ten members, native grids, calendar ordering,
licence checks and first-order conservative remapping. Verify all full
temperature hashes against `patterns`. For humidity use the same member
and grid for both historical and SSP5-8.5. Each variable has its own release.
On 2027-01-02 I checked all twenty humidity paths against the
[CMIP6 Zarr catalogue](https://storage.googleapis.com/cmip6/pangeo-cmip6.csv)
(SHA-256 `a19a343d57f3137d11ce89e07e4c66586ed02e3d396361bf209eb7a324328b89`).
The Amon hurs records for MPI-ESM1-2-LR use v20190815 for both experiments.
The temperature versions are v20190710. The other eighteen releases match.
The separate pins in `heat_sources.py` determine both URLs and citations.
A missing
consolidated humidity store (HTTP 404) omits that model from humidity alone
and records the reason. Stop on missing chunks, changed terms, bad calendars
or an empty humidity ensemble. The model centres' newer terms are recorded
in the CMIP6 vocabulary and DOI records. Keep the embedded statement too.

Let B and F be day-weighted monthly means for 1995–2014 and 2081–2100.
For each member let G be its area-weighted global annual temperature change
on the native grid. Divide the humidity difference F − B by G to get
percentage points per degree. For temperature let b and f be the twelve
fractions of days in the baseline and future periods. Gregorian 2100 is
a common year, so the future period has one fewer leap day. Add the same
cellwise correction C = Σ(f − b)B to every monthly temperature difference
before dividing by G. Then Σf(F − B + C) = ΣfF − ΣbB. The correction vanishes
for identical calendars. The manifest gives each member's largest correction.

Remap and round each slope to steps of 0.001. For every member, compare the
future-day-weighted temperature slopes in all 51,840 cells with the checked
annual chunk in `patterns`. Allow half each packing step, 0.001 °C/°C in
total. Do the comparison in integer steps. Take the equal-weight mean of
the rounded slopes and round to the same step for storage. Sign agreement
is the larger of the positive and negative counts divided by the number of
contributing models, stored in steps of 0.0001. Zeros count in the denominator
only. These shares describe the sample. They do not give probabilities.
