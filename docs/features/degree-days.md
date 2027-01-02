# Degree days, and the reader for Open-Meteo

Status: in place, 2027-01-01. Page `/degree-days`. **The data is CC BY 4.0; the free service it
is read from is for non-commercial use only**, and the page says so beside the numbers.

| Path | What it is |
| --- | --- |
| `app/src/lib/live/open-meteo.ts` | The reader: request, limits, errors, units, label |
| `app/src/lib/degree-days/` | Yearly degree days, period means, spread; the list of cities |
| `app/src/routes/degree-days/` | The page |
| `app/static/packs/cities/` | 11 cities from Natural Earth, built by `pipeline/build_cities_pack.py` |
| `validation/degree-days/` | Reference from xclim, recorded answers of the service, and the [validation record](../../validation/README.md) that CI checks |
| `app/e2e/degree-days.mjs` | Browser check; it answers the page itself and never calls the service |

## The page

A visitor chooses a city or coordinates and the climate models, and presses a button that names the
service. Until then nothing is sent, because the request tells a third party the coordinates. After a
failure, "Try again" names the service too and asks for what the form says at that press.
Changing the base temperature computes again from the answer in memory.

“Where does this come from?” identifies the service, its documentation and
terms, the requested coordinates, the daily period and each model's receipt
time in UTC. Models added from the cache can have different receipt times.
The panel uses the answer on screen, even if the form has changed. Opening
it sends no request. The tab sums live temperatures without running a climate
model, so the calculation has no entry in [Runs](runs.md).

`HDD = Σ max(0, base − T)` and `CDD = Σ max(0, T − base)` over the daily means of a calendar year,
in °C days, with days in UTC. The base starts at 18 °C and is the same for both. A year with a missing day
is left out, never filled, and a period with such a year has no mean.

The periods are 1995–2014, the recent past of IPCC AR6, and 2030–2049. The second ends in 2049 because
EC-Earth3P-HR does, and so both have twenty years in every model. The table gives each model's two means and
their difference, then the lowest, middle and highest model, each model counted once. Two charts have one line per model.

### What it leaves out

- Degree days are not energy use.
- The models' grids are 20 to 51 km wide. The service brings them to 10 km and adjusts them month by month
  to ERA5-Land. A city's own heat is in neither.
- The service then shifts every day's temperature from the height of the grid cell to the height of the
  point, at 6.5 °C per km. Two points in one cell can therefore differ. The page says so, and gives the
  point's height; the answer does not hold the cell's, so the size of the shift is not known.
- One run per model, unweighted; the range is not a probability range.
- One emissions path, "as close to RCP8.5 as possible within CMIP6" in the service's words: a stress test.
- Nothing after 2050, which the service does not offer. Runs are not written to the run registry.

## The reader

```ts
import { openMeteo, OpenMeteoError, OPEN_METEO } from '../../lib/live/open-meteo';

const series = await openMeteo().daily({
	latitude: 32.79, longitude: -79.99, variable: 'temperature_2m_mean',
	models: ['MRI_AGCM3_2_S', 'EC_Earth3P_HR'], from: '1995-01-01', to: '2049-12-31'
});
series.models[0].values; // Float64Array aligned with series.time, NaN for a missing value
```

- **One request per call at most**, for the models not held yet. Answers stay in memory until the tab closes.
  `missing(request)` says what would be asked for.
- **Coordinates are rounded to two decimals**, about 1 km. No cookies and no referrer are sent.
- **No retries.** An `OpenMeteoError` has a `problem`: `invalid` or `paced` (nothing was sent), `limited` (HTTP 429),
  `refused`, `unreachable` or `malformed`, and `retryAfterSeconds` where it is known.
- **An answer is checked**: every day asked for, in order, one number or null per day and model, and the unit.
  Anything else is `malformed`.
- **`elevation` is the height of the point, not of `cell`**, and the temperatures are already shifted to it; see below.
- It reads daily mean, highest and lowest temperature. For another variable, add its unit to `UNITS`.
- Show `<LicenceLabel licence={OPEN_METEO.licence} source="Open-Meteo" />` and name the models: the service
  asks for credit to CMIP6 and to itself.

## The service

From its [documentation](https://open-meteo.com/en/docs/climate-api) and
[terms](https://open-meteo.com/en/terms), read 2027-01-01:

- Daily data from 1950 to 2050 for seven CMIP6 HighResMIP models, all with temperature: MRI-AGCM3-2-S (20 km),
  HiRAM-SIT-HR (25), FGOALS-f3-H (28), EC-Earth3P-HR (29), CMCC-CM2-VHR4 (30), NICAM16-8S (31) and MPI-ESM1-2-XR (51).
- Under 600 calls a minute, 5,000 an hour and 10,000 a day for one address.
- "Temperature is downscaled using a 90-meter digital elevation model." By the service's
  [general documentation](https://open-meteo.com/en/docs), the answer's `elevation` is the height in that model.
- Errors are JSON with a `reason`. Logs may hold coordinates and are deleted after 90 days.

From the service's [source code](https://github.com/open-meteo/open-meteo/blob/main/Sources/App/Cmip6/CmipDownloader.swift), read the same day:

- EC-Earth3P-HR ends on 31 December 2049.
- CMCC-CM2-VHR4 and FGOALS-f3-H have no 29 February; the service repeats the 28th.
- The [elevation step](https://github.com/open-meteo/open-meteo/blob/main/Sources/App/Cmip6/CmipReader.swift) adds
  (height of the ERA5-Land cell − height of the point) × 0.0065 °C per m to daily mean, highest and lowest temperature, after the
  monthly adjustment. Where ERA5-Land has no land, the cell is one of ERA5.

Measured the same day, in the answers in `validation/degree-days/recorded`:

- **A long request counts as many calls**: days ÷ 14 × series ÷ 10, at least 1. One model for one leap year cost 2.61
  by the `X-RateLimit-Cost` header. All seven for the page's 55 years would be 1,005, above the limit for a minute.
  That is why four models are ticked at first (574 calls) and the others are a second request a minute later. The reader
  counts for its own tab and refuses before the service does; it cannot see other tabs or people behind the same address.
- With one model the answer's column is `temperature_2m_mean`; with several it is `temperature_2m_mean_<model>`.
- HTTP 429 comes with `Retry-After`, which a page can read.

## Full-length replay

On 1 January 2027 a request for Charleston returned all 20,089 days from 1995 through 2049
for the first four models. The [recording and its checksum](../../validation/degree-days/README.md#the-recorded-answers)
let the browser check compare every number in the summary and chart tables with a separate calculation.
The other cases still use synthetic temperatures. CI makes no call to Open-Meteo.
[Spike 5](../spikes/05-live-data.md#the-request-of-the-degree-days-page) records the earlier refusal.
