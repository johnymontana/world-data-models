# Spike 5: live data in a real browser

First run on 2026-12-31 and again on 2027-01-01 with
`node pipeline/live-data-probe.mjs`, in headless Chromium, from a page served on
a local http origin. On 2027-01-01 it ran three times (03:14, 03:19 and 03:27
UTC), with Berkeley Earth back and, from the second run, PRIMAP-hist added. The
runs agree on every source except Open-Meteo.

## Question

The data research tested each source with a header check only. Does a real
browser, with its cross-origin rules, agree?

## Result

Yes. Every source the header check called readable was readable from a page,
and both sources it called blocked were blocked. Sources marked
**non-commercial** may be read live, and are labelled so wherever they are used
([data licences](../features/data-licences.md)).

| Use | Source | Result | Status | Note |
| --- | --- | --- | --- | --- |
| reanalysis | ERA5 Zarr, storage API route | readable, range + cache headers | 206 |  |
| reanalysis | ERA5 Zarr, plain bucket URL | blocked | – | Refused by the browser: no cross-origin headers |
| model output | CMIP6 Zarr catalogue (Google) | readable, range | 206 |  |
| model output | CMIP6 Zarr catalogue (AWS) | readable, range | 206 |  |
| model output | AR6 sea-level Zarr, storage API route | readable, range + cache headers | 206 |  |
| places | Overture places GeoParquet | readable, range + cache headers | 206 |  |
| places | geoBoundaries API | readable | 200 |  |
| places | IPCC reference regions (GitHub raw) | readable, range | 206 |  |
| terrain | Terrarium elevation tile | readable | 200 |  |
| basemap | Planet PMTiles (Source Cooperative) | readable, range + cache headers | 206 |  |
| indicators | NOAAGlobalTemp listing | readable | 200 |  |
| indicators | Berkeley Earth summary | readable, range | 206 | **Non-commercial**: the data is CC BY-NC 4.0 |
| indicators | NASA GISTEMP table | blocked | – | Refused by the browser: no cross-origin headers |
| indicators | Our World in Data CO2 (GitHub raw) | readable, range | 206 |  |
| indicators | Climate indicators repo (GitHub raw) | readable, range | 206 |  |
| emissions | PRIMAP-hist 2.8 (Zenodo) | readable, range | 206 | **Non-commercial**: the data is CC BY-NC-SA 4.0. A 641-byte file was read; the data files are 30 to 137 MB and Zenodo limits request rates, so bake it |
| emissions | Climate TRACE API | readable | 200 |  |
| local series | Open-Meteo climate API | readable, not every time | 200, 429, – | **Non-commercial**: the data is CC BY 4.0, the free API is for non-commercial use only. Three runs: data at 03:14 UTC, its rate limit at 03:19, and a failed fetch with no detail at 03:27 |
| catalogue | Earth Search STAC | readable | 200 |  |

"Range" means the server answered a byte-range request with a partial
response. "Cache headers" means the page could also read `Content-Range` and
`ETag`, which spatially-relate's range cache needs.

"Readable" says what the browser allows, not what the licence allows. Licences
are in [data licences](../features/data-licences.md), which lists every source
here with its class. Until 2027-01-01 the project took no non-commercial data, and
Berkeley Earth and Open-Meteo were struck from this list for that reason alone.

### The request of the degree days page

On 2027-01-01 at 09:48 UTC the request that `/degree-days` sends (four models,
daily mean temperature 1995 to 2049, 574 calls in the service's count) was made once
from a page on `http://127.0.0.1:35773`, in headless Chromium 159 through this build
machine's shared address. It was made before the page existed, from an empty page with
the same address and parameters. Result: **HTTP 429** after 0.6 s, "Daily API request limit
exceeded. Please try again tomorrow.", with `Retry-After: 51122` (14 hours). The page's
script could read the status, the body and that header, so the app can say when to come back.
That browser request was not repeated.

On 2027-01-01 at 21:00 UTC a separate request with curl for Charleston (32.79, −79.99)
returned HTTP 200 in 3.22 s. It contained 20,089 days for each of four models, 653,792 bytes
in all. The full response and the earlier short ones are in
[`validation/degree-days/recorded`](../../validation/degree-days/README.md).

## What this settles

- **ERA5 reanalysis is readable only through the storage API route.** The plain
  bucket URL is refused. The app needs a small reader that rewrites URLs, as
  proposed for spatially-relate in SR-23.
- **Overture GeoParquet works with range requests and cache headers,** so
  importing a study area in the tab is viable.
- **The CMIP6 catalogues are readable,** but the research found the data itself
  is chunked so one map costs about 100 MB. It stays on the baked list.
- **NASA GISTEMP is blocked,** as predicted. Agency files like it go through
  the scheduled mirror job.
- **The planet basemap archive supports range requests with cache headers,** so
  it can serve development before a smaller extract is self-hosted.

## Limits of this test

- One browser engine, Chromium. Safari and Firefox were not tested.
- Requests went through this build machine's network proxy.
- The per-location climate API served data to the browser in one run of three.
  The others met its rate limit (HTTP 429) and a failed fetch whose cause the
  browser does not give. This address is shared, so a user's own may fare better;
  a page that uses the API has to handle both. Its historical weather API,
  `archive-api`, was not probed.
- One small request per source. It does not test throughput or sustained use.

## Browser paper import

The [import decision](../PLAN.md#11-decisions) allows the following
live requests. The evidence is in [the intake tests of 2027-01-01](../features/paper-intake.md#what-was-tried-and-what-was-not).
Those tests used a real browser and no provider credentials.

| When | HTTPS host | What the browser could read |
| --- | --- | --- |
| On DOI lookup | `api.crossref.org` | One registry record |
| On DOI lookup if needed | `api.datacite.org` | One registry record |
| On DOI lookup | `api.openalex.org` | One registry record |
| After confirmation, if chosen | `api.anthropic.com` | A 401 response and support for the request headers |
| After confirmation, if chosen | `api.openai.com` | A 401 response and support for the request headers |

This does not establish that an account can call a particular model. Requests
go directly to the selected service. The importer declines redirects, never
fetches a publisher's page and only saves entries in the visitor's library.
The provider's terms apply to any supplied text and to retention.
