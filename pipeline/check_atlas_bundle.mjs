#!/usr/bin/env node
// Check that the natively built atlas bundle opens in the browser engine and
// answers a region lookup and spatial queries.
//
//     node pipeline/check_atlas_bundle.mjs [app/static/bundles/atlas-native.rl] [--json out.json]
//
// Runs in Node against the packages the app installs (app/node_modules):
// @relate/relate-wasm, the engine the tab runs, and @johnymontana/spatially-relate,
// the browser build of the spatial commands. Run `npm ci` in app/ first.
//
// What it checks
//   a  the bundle matches the sha256 in its build report
//   b  RelateDb.openBundle(bytes) opens it; counts match the report
//   c  the region lookup the app makes (Region by key, its group)
//   d  the indexes travelled with the bundle (RANGE on key, POINT on loc)
//   e  adjacency written by geo-enrich: (:Region)-[:TOUCHES]-(:Region)
//   f  a spatial query in Cypher on the stored point: nearest regions by point.distance(loc)
//   g  which region contains a lon/lat: a Cypher pre-filter on the stored
//      bbox, then an exact test on the stored WKT (parsed with the spatial
//      package's fromWkt; the test itself is a planar ring test in this file)
//   h  the regions tile the globe: random points each fall in at least one region
//   i  the spatial package's read-only commands run on the read-only bundle
//      (geo-describe; a geo-enrich touches dry run recomputed from the stored WKT
//      for the regions narrower than 180 degrees)
//   j  the same containment through the spatial package's own `within` join,
//      on a writable in-memory copy (a bundle is read-only, and the join
//      needs the query points stored as features)

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const jsonAt = args.indexOf('--json');
const jsonOut = jsonAt >= 0 ? args.splice(jsonAt, 2)[1] : null;
const bundlePath = resolve(args[0] ?? join(here, '..', 'app', 'static', 'bundles', 'atlas-native.rl'));
const modules = join(here, '..', 'app', 'node_modules');
const load = (path) => import(pathToFileURL(join(modules, path)).href);
const asset = (path) => readFileSync(join(modules, path));
const version = (name) => JSON.parse(readFileSync(join(modules, name, 'package.json'), 'utf8')).version;

const results = { bundle: relative(join(here, '..'), bundlePath), packages: {}, sizes: {}, timings: {}, memory: {}, checks: [] };
const mib = (bytes) => Math.round((bytes / 2 ** 20) * 100) / 100;
const ms = (value) => Math.round(value * 10) / 10;
let failed = 0;
async function check(id, title, body) {
	try {
		const detail = await body();
		results.checks.push({ id, title, ok: true, detail });
		console.log(`ok   ${id}  ${title}${detail === undefined ? '' : '\n       ' + JSON.stringify(detail)}`);
	} catch (error) {
		failed += 1;
		results.checks.push({ id, title, ok: false, error: String(error?.message ?? error) });
		console.log(`FAIL ${id}  ${title}\n       ${String(error?.message ?? error)}`);
	}
}
const expect = (condition, message) => {
	if (!condition) throw new Error(message);
};

results.packages['@relate/relate-wasm'] = version('@relate/relate-wasm');
results.packages['@johnymontana/spatially-relate'] = version('@johnymontana/spatially-relate');
results.node = process.version;

const bytes = readFileSync(bundlePath);
const reportPath = bundlePath.replace(/\.rl$/, '.json');
const report = existsSync(reportPath) ? JSON.parse(readFileSync(reportPath, 'utf8')) : null;
results.sizes = { bytes: bytes.length, gzip9: gzipSync(bytes, { level: 9 }).length };

const relate = await load('@relate/relate-wasm/relate.js');
let started = performance.now();
const engine = await relate.default({ module_or_path: asset('@relate/relate-wasm/relate_bg.wasm') });
results.timings.engineInitMs = ms(performance.now() - started);
const wasmBytes = () => engine.memory.buffer.byteLength;
results.memory.afterEngineInitMiB = mib(wasmBytes());

// The engine returns its envelope as a JSON string and takes parameters as one.
function rows(db, statement, params = {}) {
	const raw = db.execute(statement, JSON.stringify(params));
	const envelope = typeof raw === 'string' ? JSON.parse(raw) : raw;
	if (envelope.error) throw new Error(typeof envelope.error === 'string' ? envelope.error : JSON.stringify(envelope.error));
	return envelope.rows;
}

await check('a', 'the bundle matches its build report', () => {
	expect(report, `no report at ${reportPath}`);
	const sha256 = createHash('sha256').update(bytes).digest('hex');
	expect(sha256 === report.sha256 && bytes.length === report.bytes, `sha256 ${sha256}, ${bytes.length} bytes`);
	return { sha256 };
});

// The `ontology` preview is what the spatial package asks of a database it borrows.
started = performance.now();
const db = relate.RelateDb.openBundle(bytes, 'ontology');
results.timings.openBundleMs = ms(performance.now() - started);
started = performance.now();
const firstCount = rows(db, 'MATCH (n) RETURN count(n) AS n')[0].n;
results.timings.firstQueryMs = ms(performance.now() - started);
results.memory.afterOpenMiB = mib(wasmBytes());

await check('b', 'openBundle opens it read-only; counts match the report', () => {
	const relationships = rows(db, 'MATCH ()-[r]->() RETURN count(r) AS n')[0].n;
	if (report) expect(firstCount === report.nodes && relationships === report.relationships, `${firstCount} nodes, ${relationships} relationships`);
	let refused = '';
	try {
		rows(db, 'CREATE (:Probe)');
	} catch (error) {
		refused = String(error.message);
	}
	expect(refused, 'a write was accepted');
	return { nodes: firstCount, relationships, writeRefused: refused.slice(0, 80) };
});

await check('c', 'region lookup: MED and its group', () => {
	const found = rows(db, 'MATCH (r:Region {key: $key})-[:IN_GROUP]->(g) RETURN r.name AS name, g.name AS grp, r.surface AS surface, r.geomType AS geomType, round(r.areaM2 / 1e9) / 1000 AS areaMkm2', { key: 'MED' });
	expect(found.length === 1 && found[0].name === 'Mediterranean' && found[0].grp === 'Europe-Africa', JSON.stringify(found));
	return found[0];
});

await check('d', 'the key and point indexes travelled with the bundle', () => {
	const indexes = rows(db, 'SHOW INDEXES YIELD name, type RETURN name, type').filter((index) => index.type !== 'LOOKUP');
	const names = indexes.map((index) => `${index.name} ${index.type}`).sort();
	expect(names.includes('Region_key RANGE') && names.includes('Region_loc POINT'), names.join(', '));
	return names;
});

await check('e', 'adjacency: the regions that touch MED', () => {
	const found = rows(db, 'MATCH (:Region {key: "MED"})-[t:TOUCHES]-(b:Region) RETURN b.key AS key, round(t.sharedBoundaryM / 1000) AS km ORDER BY km DESC, key');
	const keys = found.map((row) => row.key);
	expect(['SAH', 'WCE', 'NAO', 'WCA', 'ARP', 'EEU'].every((key) => keys.includes(key)) && keys.length === 6, JSON.stringify(found));
	return found.map((row) => `${row.key} ${row.km} km`);
});

await check('f', 'Cypher on the stored point: the three regions nearest Rome by point.distance(loc)', () => {
	const found = rows(db, 'MATCH (r:Region) WITH r, point.distance(r.loc, point({longitude: $lon, latitude: $lat})) AS d ORDER BY d LIMIT 3 RETURN r.key AS key, round(d / 1000) AS km', { lon: 12.5, lat: 41.9 });
	expect(found.length === 3 && found[0].key === 'MED', JSON.stringify(found));
	return found.map((row) => `${row.key} ${row.km} km`);
});

// --- which region contains a point -----------------------------------------

// The stored bbox is [west, south, east, north]; west > east when the feature
// crosses the antimeridian. For a feature that goes all the way round a pole
// the stored west and east are a fraction of a degree apart across longitude
// 0 (the seam is put in the widest gap between vertices), so a longitude test
// on it would miss that sliver: a bbox that wraps and is at least 180 degrees
// wide is treated as covering every longitude.
const CANDIDATES = `
	MATCH (r:Region)
	WHERE r.bbox[1] <= $lat AND $lat <= r.bbox[3] AND
	  CASE
	    WHEN r.bbox[0] <= r.bbox[2] THEN r.bbox[0] <= $lon AND $lon <= r.bbox[2]
	    WHEN 360.0 + r.bbox[2] - r.bbox[0] >= 180.0 THEN true
	    ELSE $lon >= r.bbox[0] OR $lon <= r.bbox[2]
	  END
	RETURN r.key AS key, r.geom AS geom ORDER BY key`;

const { fromWkt } = await load('@johnymontana/spatially-relate/local.js');
const parsed = new Map();
function polygons(key, wkt) {
	if (!parsed.has(key)) {
		const geometry = fromWkt(wkt);
		parsed.set(key, geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates);
	}
	return parsed.get(key);
}
// Even-odd ring test in the longitude-latitude plane. That plane is where the
// regions are defined: their edges are straight lines in it, and the source
// already splits a region at the antimeridian into parts.
function inRing(ring, lon, lat) {
	let inside = false;
	for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
		const [xi, yi] = ring[i];
		const [xj, yj] = ring[j];
		if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
	}
	return inside;
}
const inPolygons = (parts, lon, lat) => parts.some(([outer, ...holes]) => inRing(outer, lon, lat) && !holes.some((hole) => inRing(hole, lon, lat)));
function regionsAt(lon, lat) {
	const candidates = rows(db, CANDIDATES, { lon, lat });
	return { candidates: candidates.length, keys: candidates.filter((c) => inPolygons(polygons(c.key, c.geom), lon, lat)).map((c) => c.key) };
}

const PROBES = [
	['Rome', 12.5, 41.9, 'MED'],
	['London', -0.1, 51.5, 'NEU'],
	['Tokyo', 139.7, 35.7, 'EAS'],
	['Sao Paulo', -46.6, -23.5, 'SES'],
	['Mid North Pacific', -150, 20, 'NPO'],
	['West of the antimeridian', 179.5, -20, 'SPO'],
	['Kamchatka', 160, 56, 'RFE'],
	['Chukotka, east of the antimeridian', -175, 67, 'RAR'],
	['Antarctica at longitude 0', 0, -80, 'EAN'],
	['Antarctica at longitude 100', 100, -85, 'EAN'],
	['Near the North Pole', 0, 88, 'ARO'],
	['Southern Ocean at longitude 0', 0, -50, 'SOO']
];

await check('g', 'which region contains a point: bbox pre-filter in Cypher, exact test on the stored WKT', () => {
	const started = performance.now();
	const found = PROBES.map(([name, lon, lat, want]) => ({ name, lon, lat, want, ...regionsAt(lon, lat) }));
	results.timings.pointInRegionMsPerProbe = ms((performance.now() - started) / PROBES.length);
	const wrong = found.filter((probe) => probe.keys.length !== 1 || probe.keys[0] !== probe.want);
	expect(wrong.length === 0, JSON.stringify(wrong));
	return found.map((probe) => `${probe.name} (${probe.lon}, ${probe.lat}) → ${probe.keys.join(',')} [${probe.candidates} candidate${probe.candidates === 1 ? '' : 's'}]`);
});

await check('h', 'the regions tile the globe: 5,000 random points each fall in one region', () => {
	let seed = 20261231;
	const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
	const tally = { none: 0, one: 0, several: 0 };
	const misses = [];
	const started = performance.now();
	for (let i = 0; i < 5000; i++) {
		const lon = Math.round((random() * 360 - 180) * 1e4) / 1e4;
		const lat = Math.round(((Math.asin(random() * 2 - 1) * 180) / Math.PI) * 1e4) / 1e4;
		const { keys } = regionsAt(lon, lat);
		if (keys.length === 0) {
			tally.none += 1;
			if (misses.length < 5) misses.push([lon, lat]);
		} else if (keys.length === 1) tally.one += 1;
		else tally.several += 1;
	}
	results.timings.randomPointMs = ms((performance.now() - started) / 5000);
	expect(tally.none === 0, `${tally.none} points in no region, e.g. ${JSON.stringify(misses)}`);
	return tally;
});

// --- the spatial package on the bundle --------------------------------------

const { openSpatial } = await load('@johnymontana/spatially-relate/index.js');
const spatialWasm = asset('@johnymontana/spatially-relate/generated/relate_geo_web_bg.wasm');
// In the version of the package the app pins, a feature at least 180 degrees wide stops a pair join.
// The native build is newer and joins all regions, so the comparison is over the narrower ones,
// without the pairs the build adds because their outlines overlap.
const NARROW = '(CASE WHEN n.bbox[0] > n.bbox[2] THEN 360.0 + n.bbox[2] - n.bbox[0] ELSE n.bbox[2] - n.bbox[0] END) < 180.0';

await check('i', 'the spatial package reads the read-only bundle: geo-describe, and a touches dry run from the stored WKT', async () => {
	// ontology: false, because writing the ontology would be a write.
	const store = await openSpatial({ db, ontology: false, spatialWasm });
	const described = await store.run('geo-describe');
	const region = described.details.labels.find((label) => label.label === 'Region');
	expect(region?.followsConvention && region.withGeom === 58 && region.withLoc === 58, JSON.stringify(region));
	const started = performance.now();
	const touches = await store.run('geo-enrich', { from: 'Region', predicate: 'touches', 'from-where': NARROW, 'to-where': NARROW, 'dry-run': true });
	results.timings.touchesDryRunMs = ms(performance.now() - started);
	const narrow = (n) => NARROW.replaceAll('n.bbox', `${n}.bbox`);
	const stored = rows(db, `MATCH (a:Region)-[t:TOUCHES]->(b:Region) WHERE ${narrow('a')} AND ${narrow('b')} AND t.overlapAreaM2 IS NULL RETURN count(t) AS n`)[0].n;
	expect(touches.details.pairs === stored, `${touches.details.pairs} pairs recomputed in the tab, ${stored} stored by the native build`);
	return { followsConvention: region.followsConvention, extent: region.extent, touchesRecomputed: touches.details.pairs, touchesStored: stored, search: touches.details.search.method };
});
results.memory.afterSpatialOnBundleMiB = mib(wasmBytes());

await check('j', "the spatial package's own `within` join on a writable in-memory copy", async () => {
	const started = performance.now();
	const copy = new relate.RelateDb(false, 'ontology');
	const features = rows(db, 'MATCH (r:Region) RETURN r.key AS key, r.loc.longitude AS lon, r.loc.latitude AS lat, r.geom AS geom, r.geomType AS geomType, r.bbox AS bbox, r.srid AS srid');
	rows(copy, 'UNWIND $rows AS row MERGE (r:Region {key: row.key}) SET r.loc = point({longitude: row.lon, latitude: row.lat}), r.geom = row.geom, r.geomType = row.geomType, r.bbox = row.bbox, r.srid = row.srid', { rows: features });
	const store = await openSpatial({ db: copy, ontology: false, spatialWasm });
	const csv = 'name,lon,lat\n' + PROBES.map(([name, lon, lat]) => `"${name}",${lon},${lat}`).join('\n') + '\n';
	await store.run('geo-import', { label: 'Probe', key: 'name' }, { name: 'probes.csv', bytes: new TextEncoder().encode(csv) });
	const copied = performance.now();
	let refused = '';
	try {
		await store.run('geo-enrich', { from: 'Probe', to: 'Region', predicate: 'within', 'dry-run': true });
	} catch (error) {
		refused = String(error.message ?? error);
	}
	const join = await store.run('geo-enrich', { from: 'Probe', to: 'Region', predicate: 'within', 'to-where': NARROW, 'dry-run': true });
	results.timings.copyAndImportProbesMs = ms(copied - started);
	results.timings.withinJoinMs = ms(performance.now() - copied);
	const pairs = new Map(join.details.samplePairs);
	const narrow = PROBES.filter(([, , , want]) => !['EAN', 'ARO', 'SOO'].includes(want));
	const wrong = narrow.filter(([name, , , want]) => pairs.get(name) !== want).map(([name]) => name);
	expect(wrong.length === 0 && pairs.size === narrow.length, `wrong: ${JSON.stringify(wrong)}; pairs: ${JSON.stringify(join.details.samplePairs)}`);
	expect(refused, 'the join over all regions was expected to be refused');
	copy.free();
	return { answered: pairs.size, of: PROBES.length, notAnswered: 'points in EAN, ARO and SOO', overAllRegions: refused.slice(0, 120), search: join.details.search.method };
});
results.memory.atEndMiB = mib(wasmBytes());
// The engine's linear memory above; the whole Node process, with both WebAssembly modules, here.
results.memory.processRssMiB = mib(process.memoryUsage().rss);

// Open time again, several times, now that the engine is warm.
const opens = [];
for (let i = 0; i < 20; i++) {
	const started = performance.now();
	const again = relate.RelateDb.openBundle(bytes);
	rows(again, 'MATCH (r:Region {key: "MED"}) RETURN r.name');
	opens.push(performance.now() - started);
	again.free();
}
opens.sort((a, b) => a - b);
results.timings.warmOpenAndLookupMs = { min: ms(opens[0]), median: ms(opens[10]), max: ms(opens[19]) };

console.log('\n' + JSON.stringify({ packages: results.packages, sizes: results.sizes, timings: results.timings, memory: results.memory }, null, '\t'));
if (jsonOut) writeFileSync(jsonOut, JSON.stringify(results, null, '\t') + '\n');
process.exit(failed ? 1 : 0);
