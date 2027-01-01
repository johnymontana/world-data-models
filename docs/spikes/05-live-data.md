# Spike 5: live data in a real browser

Run on 2026-12-31 with `node pipeline/live-data-probe.mjs`, in headless
Chromium, from a page served on a local http origin.

## Question

The data research tested each source with a header check only. Does a real
browser, with its cross-origin rules, agree?

## Result

Yes. Every source the header check called readable was readable from a page,
and both sources it called blocked were blocked.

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
| indicators | Berkeley Earth summary | readable, range | 206 | Not usable: CC BY-NC 4.0, non-commercial. Since removed from the probe |
| indicators | NASA GISTEMP table | blocked | – | Refused by the browser: no cross-origin headers |
| indicators | Our World in Data CO2 (GitHub raw) | readable, range | 206 |  |
| indicators | Climate indicators repo (GitHub raw) | readable, range | 206 |  |
| emissions | Climate TRACE API | readable | 200 |  |
| local series | Open-Meteo climate API | not determined | 429 | Rate limited from this shared address; not a cross-origin refusal. The free API is for non-commercial use only |
| catalogue | Earth Search STAC | readable | 200 |  |

"Range" means the server answered a byte-range request with a partial
response. "Cache headers" means the page could also read `Content-Range` and
`ETag`, which spatially-relate's range cache needs.

"Readable" says what the browser allows, not what the licence allows. Licences
are in [research/05](../research/05-data-and-browser-stack.md); two sources
here fail on that ground, as noted in the table.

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
- The per-location climate API returned a rate-limit response, so its
  browser behaviour is still undetermined.
- One small request per source. It does not test throughput or sustained use.
