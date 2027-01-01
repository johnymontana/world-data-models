// Checks, in a real browser, which public data sources a page can read directly.
//
// For each source the page does a cross-origin fetch with a Range header and
// reports whether it succeeded, whether the range was honoured, and which
// response headers JavaScript could see. A header check with curl cannot show
// this: it sends no preflight and applies no browser rules.
//
// Usage: node pipeline/live-data-probe.mjs [--json out.json]
// Needs Playwright with Chromium. Honours HTTPS_PROXY.

import http from "node:http";
import { writeFileSync } from "node:fs";
import { createRequire } from "node:module";

// Resolve Playwright from this file, then from the machine's global install.
const { chromium } = (() => {
  const require = createRequire(import.meta.url);
  try {
    return require("playwright");
  } catch {
    return createRequire("/")("playwright");
  }
})();

const gcsApi = (bucket, object) =>
  `https://storage.googleapis.com/download/storage/v1/b/${bucket}/o/${encodeURIComponent(object)}?alt=media`;

const ERA5 = "ar/full_37-1h-0p25deg-chunk-1.zarr-v3/.zattrs";
const OVERTURE =
  "release/2026-12-16.0/theme=places/type=place/part-00000-38f6937b-ac4b-59f2-ac5e-47ee3b5a3374-c000.zstd.parquet";

// range: true sends "Range: bytes=0-99". Sources are grouped by what the app
// would use them for. nonCommercial marks a source limited to non-commercial
// use, by its data licence (Berkeley Earth, PRIMAP-hist) or its service terms
// (Open-Meteo); docs/features/data-licences.md says what that means here.
const SOURCES = [
  { group: "reanalysis", name: "ERA5 Zarr, storage API route", url: gcsApi("gcp-public-data-arco-era5", ERA5), range: true },
  { group: "reanalysis", name: "ERA5 Zarr, plain bucket URL", url: `https://storage.googleapis.com/gcp-public-data-arco-era5/${ERA5}`, range: true },
  { group: "model output", name: "CMIP6 Zarr catalogue (Google)", url: "https://storage.googleapis.com/cmip6/pangeo-cmip6.csv", range: true },
  { group: "model output", name: "CMIP6 Zarr catalogue (AWS)", url: "https://cmip6-pds.s3.amazonaws.com/pangeo-cmip6.csv", range: true },
  { group: "model output", name: "AR6 sea-level Zarr, storage API route", url: gcsApi("ar6-lsl-simulations-public-standard", "tide-gauges/full_sample_workflows/wf_1e/ssp245/total-workflow.zarr/.zattrs"), range: true },
  { group: "places", name: "Overture places GeoParquet", url: `https://overturemaps-us-west-2.s3.amazonaws.com/${OVERTURE}`, range: true },
  { group: "places", name: "geoBoundaries API", url: "https://www.geoboundaries.org/api/current/gbOpen/KEN/ADM0/", range: false },
  { group: "places", name: "IPCC reference regions (GitHub raw)", url: "https://raw.githubusercontent.com/IPCC-WG1/Atlas/main/reference-regions/IPCC-WGI-reference-regions-v4.geojson", range: true },
  { group: "terrain", name: "Terrarium elevation tile", url: "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/5/9/12.png", range: false },
  { group: "basemap", name: "Planet PMTiles (Source Cooperative)", url: "https://data.source.coop/protomaps/openstreetmap/v4.pmtiles", range: true },
  { group: "indicators", name: "NOAAGlobalTemp listing", url: "https://www.ncei.noaa.gov/data/noaa-global-surface-temperature/v6/access/", range: false },
  { group: "indicators", name: "Berkeley Earth summary", url: "https://berkeley-earth-temperature.s3.us-west-1.amazonaws.com/Global/Land_and_Ocean_summary.txt", range: true, nonCommercial: true },
  { group: "indicators", name: "NASA GISTEMP table", url: "https://data.giss.nasa.gov/gistemp/tabledata_v4/GLB.Ts+dSST.csv", range: false },
  { group: "indicators", name: "Our World in Data CO2 (GitHub raw)", url: "https://raw.githubusercontent.com/owid/co2-data/master/owid-co2-data.csv", range: true },
  { group: "indicators", name: "Climate indicators repo (GitHub raw)", url: "https://raw.githubusercontent.com/ClimateIndicator/data/main/README.md", range: true },
  { group: "emissions", name: "PRIMAP-hist 2.8 (Zenodo)", url: "https://zenodo.org/api/records/22876287/files/Guetschow_et_al_2026-PRIMAP-hist_v2.8_final_22-Sep-2026.yaml/content", range: true, nonCommercial: true },
  { group: "emissions", name: "Climate TRACE API", url: "https://api.climatetrace.org/v6/definitions/sectors", range: false },
  { group: "local series", name: "Open-Meteo climate API", url: "https://climate-api.open-meteo.com/v1/climate?latitude=0&longitude=0&start_date=2040-01-01&end_date=2040-01-03&models=MRI_AGCM3_2_S&daily=temperature_2m_max", range: false, nonCommercial: true },
  { group: "catalogue", name: "Earth Search STAC", url: "https://earth-search.aws.element84.com/v1/collections", range: false },
];

// A local page gives the fetches a real http origin, so the browser applies
// its cross-origin rules as it would for the deployed app.
const server = http.createServer((_, res) => {
  res.writeHead(200, { "content-type": "text/html" });
  res.end("<!doctype html><title>probe</title>");
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const origin = `http://127.0.0.1:${server.address().port}`;

const proxy = process.env.HTTPS_PROXY ? { server: process.env.HTTPS_PROXY } : undefined;
const browser = await chromium.launch({ proxy });
const page = await browser.newPage();
await page.goto(origin);

const results = [];
for (const source of SOURCES) {
  const result = await page.evaluate(async ({ url, range }) => {
    const started = performance.now();
    try {
      const response = await fetch(url, {
        headers: range ? { Range: "bytes=0-99" } : {},
        signal: AbortSignal.timeout(30000),
      });
      const body = await response.arrayBuffer();
      return {
        ok: response.ok,
        status: response.status,
        bytes: body.byteLength,
        contentRange: response.headers.get("content-range"),
        etag: response.headers.get("etag"),
        ms: Math.round(performance.now() - started),
      };
    } catch (error) {
      // A cross-origin refusal surfaces as a TypeError with no detail.
      return { ok: false, error: String(error), ms: Math.round(performance.now() - started) };
    }
  }, source);
  results.push({ ...source, ...result });
}

await browser.close();
server.close();

const verdict = (r) => {
  // A status the page could read means the browser allowed it and the server declined.
  if (!r.ok) return r.status ? "not determined" : "blocked";
  if (!r.range) return "readable";
  if (r.status !== 206) return "readable, range ignored";
  return r.contentRange && r.etag ? "readable, range + cache headers" : "readable, range";
};
for (const r of results) {
  console.log(`${verdict(r).padEnd(32)} ${String(r.status ?? "-").padEnd(4)} ${r.group.padEnd(13)} ${r.name}${r.nonCommercial ? " [non-commercial]" : ""}${r.error ? `  (${r.error})` : ""}`);
}

const out = process.argv.indexOf("--json");
if (out > 0) {
  writeFileSync(process.argv[out + 1], JSON.stringify(results.map((r) => ({ ...r, verdict: verdict(r) })), null, 2));
}
