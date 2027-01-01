#!/usr/bin/env node
// Check a coastal study area's bundle with the packages the app installs, and
// record its memory and which hospitals keep road access as the sea rises.
//
//     node pipeline/check_coast_bundle.mjs charleston [--json out.json]
//
// Run `npm ci` in app/ first. The work runs in a worker thread, as it does in
// the app.
//
// What it checks
//   a  the bundle matches its build report, and the pack its manifest
//   b  the engine opens it read-only, and the counts match the report
//   c  every street has heights or a reason why not, and the heights are the pack's
//   d  the hospitals are those of pipeline/places.json, without contact details
//   e  spatially-relate's router finds a route between two named hospitals
//   f  the memory added by the engine with the store open is at most 554 MB, the figure
//      docs/PLAN.md gives for a store of 157,000 nodes
//   g  road access differs between the lowest and the highest sea level in the pack
//
// Check g uses a rough rule to choose and check the place. A cell floods if its
// ground is at or below the water height and it joins the sea through such cells
// (8 neighbours). A directed street piece closes if any sampled cell floods.
// Bridge and tunnel stretches, water cells and stretches outside the grid are
// ignored. Pieces with no samples never close, including the 16 Charleston pieces
// marked only water and 34 marked only outside. Another 180 have water and samples.
// cutOff is the drive in from outside the box, cutOffOut the drive out from the
// same door. Mean sea level only, without tides, surge, rain or defences.

import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Worker, isMainThread } from 'node:worker_threads';
import { gunzipSync } from 'node:zlib';
import { hospitalDoors, roadAccess } from './coast_access.mjs';

const MEMORY_LIMIT_MB = 554;
const here = dirname(fileURLToPath(import.meta.url));

if (isMainThread) {
	new Worker(new URL(import.meta.url), { argv: process.argv.slice(2) }).on('exit', (code) => (process.exitCode = code));
} else {
	await main();
}

async function main() {
	const args = process.argv.slice(2);
	const jsonAt = args.indexOf('--json');
	const jsonOut = jsonAt >= 0 ? args.splice(jsonAt, 2)[1] : null;
	const place = JSON.parse(readFileSync(join(here, 'places.json'), 'utf8')).places.find((p) => p.id === args[0]);
	if (!place) throw new Error(`name a place of pipeline/places.json, not ${args[0]}`);

	const modules = join(here, '..', 'app', 'node_modules');
	const load = (path) => import(pathToFileURL(join(modules, path)).href);
	const sha256 = (data) => createHash('sha256').update(data).digest('hex');
	const mb = (bytes) => Math.round(bytes / 1e5) / 10;
	const results = { place: place.id, node: process.version, packages: {}, memory: {}, timings: {}, checks: [] };
	for (const name of ['@relate/relate-wasm', '@johnymontana/spatially-relate']) {
		results.packages[name] = JSON.parse(readFileSync(join(modules, name, 'package.json'), 'utf8')).version;
	}
	let failed = false;
	const check = async (id, title, body) => {
		try {
			const detail = await body();
			results.checks.push({ id, title, ok: true, detail });
			console.log(`ok   ${id}  ${title}\n       ${JSON.stringify(detail)}`);
		} catch (error) {
			failed = true;
			results.checks.push({ id, title, ok: false, error: String(error?.message ?? error) });
			console.log(`FAIL ${id}  ${title}\n       ${error?.stack ?? error}`);
		}
	};
	const expect = (condition, message) => {
		if (!condition) throw new Error(message);
	};

	const bundlePath = join(here, '..', 'app', 'static', 'bundles', `coast-${place.id}.rl`);
	const bytes = readFileSync(bundlePath);
	const report = JSON.parse(readFileSync(bundlePath.replace(/\.rl$/, '.json'), 'utf8'));
	const packDir = join(here, '..', 'packs', `coast-${place.id}`);
	const manifest = JSON.parse(readFileSync(join(packDir, 'manifest.json'), 'utf8'));

	await check('a', 'the bundle matches its report, and the pack its manifest', () => {
		expect(sha256(bytes) === report.sha256 && bytes.length === report.bytes, 'bundle and report differ');
		for (const file of manifest.files) expect(sha256(readFileSync(join(packDir, file.file))) === file.sha256, `${file.file} differs`);
		expect(JSON.stringify(manifest.place.box) === JSON.stringify(place.box) && JSON.stringify(report.build.place.box) === JSON.stringify(place.box), 'another box');
		return { bundle: bytes.length, gzip: report.gzip_bytes, pack: manifest.files.reduce((sum, file) => sum + file.bytes, 0) };
	});

	const before = process.memoryUsage().rss;
	const relate = await load('@relate/relate-wasm/relate.js');
	const engine = await relate.default({ module_or_path: readFileSync(join(modules, '@relate/relate-wasm/relate_bg.wasm')) });
	const rows = (statement) => {
		const envelope = JSON.parse(db.execute(statement, '{}'));
		if (envelope.error) throw new Error(JSON.stringify(envelope.error));
		return envelope.rows;
	};
	let started = performance.now();
	const db = relate.RelateDb.openBundle(bytes, 'ontology');
	const nodes = rows('MATCH (n) RETURN count(n) AS n')[0].n;
	results.timings.openMs = Math.round(performance.now() - started);
	results.memory.engineWithStoreOpenMB = mb(engine.memory.buffer.byteLength);
	// The whole worker's share: engine code, its memory and what the process added to open the store.
	results.memory.processGrowthOnOpenMB = mb(process.memoryUsage().rss - before);

	await check('b', 'opens read-only, with the counts of its report', () => {
		const relationships = rows('MATCH ()-[r]->() RETURN count(r) AS n')[0].n;
		expect(nodes === report.nodes && relationships === report.relationships, `${nodes} nodes, ${relationships} relationships`);
		let refused = false;
		try {
			rows('CREATE (:Probe)');
		} catch {
			refused = true;
		}
		expect(refused, 'a write was accepted');
		return { nodes, relationships, writeRefused: refused };
	});

	const { nlat, nlon } = manifest.grid;
	const array = (name) => gunzipSync(readFileSync(join(packDir, `grid.zarr/${name}/c/0/0`)));
	const raw = array('elevation');
	const ground = new Int16Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length));
	const sea = array('sea');
	const NO_GROUND = JSON.parse(readFileSync(join(packDir, 'grid.zarr/elevation/zarr.json'), 'utf8')).fill_value;

	const arcs = [];
	await check('c', 'every street has heights or a reason why not, and the heights are the pack\'s', () => {
		const counts = { heights: 0, heightsInPart: 0, reasonOnly: 0, samples: 0, waterOnly: 0, outsideOnly: 0, waterWithSamples: 0 };
		for (let skip = 0; ; skip += 5000) {
			const page = rows(
				`MATCH (a:Junction)-[s:SEGMENT]->(b:Junction) RETURN s.key AS key, a.key AS a, b.key AS b, s.car AS car, s.sampleCells AS cells, s.sampleCm AS cm, s.unsampled AS why ORDER BY key SKIP ${skip} LIMIT 5000`
			);
			arcs.push(...page);
			if (page.length < 5000) break;
		}
		expect(arcs.length === report.relationship_types.SEGMENT, `${arcs.length} streets read`);
		const reasons = new Set(['bridge', 'tunnel', 'water', 'outside']);
		for (const { key, cells, cm, why } of arcs) {
			expect(cells?.length || why?.length, `${key} has neither heights nor a reason`);
			expect((cells?.length ?? 0) === (cm?.length ?? 0), `${key}: cells and heights do not pair up`);
			for (const reason of why ?? []) expect(reasons.has(reason), `${key}: ${reason}`);
			cells?.forEach((cell, i) => expect(cell >= 0 && cell < nlat * nlon && ground[cell] === cm[i] && cm[i] !== NO_GROUND, `${key}: cell ${cell} is not ${cm[i]} cm`));
			counts.samples += cells?.length ?? 0;
			if (!cells?.length) {
				counts.reasonOnly += 1;
				if (why.length === 1 && why[0] === 'water') counts.waterOnly += 1;
				if (why.length === 1 && why[0] === 'outside') counts.outsideOnly += 1;
			} else if (why?.length) {
				counts.heightsInPart += 1;
				if (why.includes('water')) counts.waterWithSamples += 1;
			} else counts.heights += 1;
		}
		return counts;
	});

	const hospitals = rows('MATCH (h:Hospital) RETURN h.key AS key, h.name AS name, h.loc.longitude AS lon, h.loc.latitude AS lat, keys(h) AS keys ORDER BY key');
	await check('d', 'the hospitals are those of places.json, and carry no contact details', () => {
		const wanted = new Map(place.hospitals.map((h) => [h.key, h.name]));
		expect(hospitals.length === wanted.size && hospitals.every((h) => wanted.get(h.key) === h.name), JSON.stringify(hospitals));
		for (const h of hospitals) expect(!h.keys.some((key) => /phone|mail|website|social/i.test(key)), h.keys.join(', '));
		return hospitals.map((h) => h.name);
	});

	await check('e', 'a route between two named hospitals', async () => {
		const { openSpatial } = await load('@johnymontana/spatially-relate/index.js');
		const store = await openSpatial({ db, ontology: false, spatialWasm: readFileSync(join(modules, '@johnymontana/spatially-relate/generated/relate_geo_web_bg.wasm')) });
		started = performance.now();
		const router = await store.router({ profile: 'car', 'max-snap-m': 500 });
		results.timings.routerMs = Math.round(performance.now() - started);
		const [from, to] = [/MUSC/, /St\. Francis/].map((name) => hospitals.find((h) => name.test(h.name)));
		const route = router.waypoints([[from.lon, from.lat], [to.lon, to.lat]]);
		expect(route.ok, JSON.stringify(route));
		const straight = 111195 * Math.hypot((to.lon - from.lon) * Math.cos((from.lat * Math.PI) / 180), to.lat - from.lat);
		expect(route.lengthM > straight && route.lengthM < 3 * straight, `${route.lengthM} m, ${straight} m in a straight line`);
		const leg = route.legs[0];
		expect(leg.segments.length > 1 && leg.segments.every((s) => s.key), 'the route names no streets');
		router.free?.();
		return { from: from.name, to: to.name, lengthM: Math.round(route.lengthM), straightM: Math.round(straight), streets: leg.segments.length };
	});

	results.memory.engineAfterRouterMB = mb(engine.memory.buffer.byteLength);
	await check('f', `the memory of a worker with the store open is at most ${MEMORY_LIMIT_MB} MB`, () => {
		expect(Math.max(...Object.values(results.memory)) <= MEMORY_LIMIT_MB, JSON.stringify(results.memory));
		return results.memory;
	});

	await check('g', 'road access differs between the lowest and the highest sea level of the pack', () => {
		const level = floodLevels(ground, sea, nlat, nlon, NO_GROUND);
		const where = new Map(rows('MATCH (j:Junction) RETURN j.key AS key, j.loc.longitude AS lon, j.loc.latitude AS lat').map((j) => [j.key, j]));
		const [west, south, east, north] = place.box;
		const exits = [...where.values()].filter((j) => j.lon < west || j.lon > east || j.lat < south || j.lat > north).map((j) => j.key);
		const access = roadAccess(arcs, level, exits);
		const doors = hospitalDoors(hospitals, where, access(-Infinity).driveIn);
		const table = readFileSync(join(packDir, 'sea-level.csv'), 'utf8').trim().split('\n').slice(1).map((line) => line.split(','));
		const quantiles = Object.keys(manifest.sea_level.quantiles);
		const cases = table.flatMap(([scenario, year, ...values]) => values.map((mm, i) => ({ scenario, year: +year, quantile: quantiles[i], riseM: +mm / 1000 })));
		const evaluate = (c, datumShiftM = 0) => {
			const water = Math.round((manifest.mean_sea_level.value_m + c.riseM + datumShiftM) * 1000) / 10;
			const { driveIn, driveOut, closedStreets } = access(water);
			const cut = (reached) => doors.filter(({ door }) => !reached.has(door.key)).map((d) => d.name);
			return { ...c, waterM: +(water / 100).toFixed(3), closedStreets, cutOff: cut(driveIn), cutOffOut: cut(driveOut) };
		};
		const byRise = cases.sort((a, b) => a.riseM - b.riseM).map((c) => evaluate(c));
		const pick = (scenario, year, quantile) => {
			const row = byRise.find((c) => c.scenario === scenario && c.year === year && c.quantile === quantile);
			expect(row, `missing ${scenario} ${year} ${quantile}`);
			return row;
		};
		const highestTo2100 = byRise.filter((c) => c.year <= 2100).at(-1);
		results.access = [
			evaluate({ scenario: 'none', year: 2005, quantile: 'baseline', riseM: 0 }),
			byRise[0],
			pick('ssp245', 2100, 'p50'),
			pick('ssp585', 2100, 'p50'),
			highestTo2100,
			byRise.at(-1)
		];
		for (const row of results.access) console.log('      ', JSON.stringify(row));
		const [low, high] = [results.access[1], results.access.at(-1)];
		expect(high.cutOff.length > low.cutOff.length, 'no hospital loses access');
		const firstIn = byRise.find((c) => c.cutOff.length);
		const firstOut = byRise.find((c) => c.cutOffOut.length);
		const datumUncertaintyM = manifest.mean_sea_level.navd88_to_egm2008_uncertainty_m;
		const doorsAt = (row) => {
			const { driveIn, driveOut } = access(Math.round(row.waterM * 1000) / 10);
			const describe = ({ key, distance }) => ({ key, distanceM: Math.round(distance), driveIn: driveIn.has(key), driveOut: driveOut.has(key) });
			return doors.filter((d) => row.cutOffOut.includes(d.name)).map(({ name, door, alternate }) => ({
				name, door: describe(door), alternate: alternate && describe(alternate)
			}));
		};
		return {
			exits: exits.length, lowest: low.cutOff, highest: high.cutOff,
			lowestRiseThatCutsOne: firstIn,
			earliestYear: Math.min(...byRise.filter((c) => c.cutOff.length).map((c) => c.year)),
			lowestRiseThatCutsOneOut: firstOut ?? null,
			doorsAtFirstCutOut: firstOut ? doorsAt(firstOut) : [],
			marginAbove2100M: +(firstIn.riseM - highestTo2100.riseM).toFixed(3),
			datumUncertaintyM, elevationMeanAbsoluteErrorM: manifest.elevation.error.mean_absolute_m,
			highestTo2100PlusDatumUncertainty: evaluate(highestTo2100, datumUncertaintyM)
		};
	});

	console.log('\n' + JSON.stringify({ node: results.node, packages: results.packages, memory: results.memory, timings: results.timings }, null, '\t'));
	if (jsonOut) writeFileSync(jsonOut, JSON.stringify(results, null, '\t') + '\n');
	process.exit(failed ? 1 : 0);
}

// For each cell, the lowest water height (cm) at which the sea reaches it: the
// least, over all paths from the sea, of the highest ground on the path.
// Cells are taken in order of height from one bucket per centimetre.
function floodLevels(ground, sea, nlat, nlon, noGround) {
	const level = new Float64Array(ground.length).fill(Infinity);
	let lowest = Infinity;
	let highest = -Infinity;
	for (const cm of ground) {
		if (cm === noGround) continue;
		lowest = Math.min(lowest, cm);
		highest = Math.max(highest, cm);
	}
	const buckets = Array.from({ length: highest - lowest + 1 }, () => []);
	const visit = (cell, from) => {
		const row = Math.floor(cell / nlon);
		const col = cell % nlon;
		for (let r = Math.max(0, row - 1); r <= Math.min(nlat - 1, row + 1); r++) {
			for (let c = Math.max(0, col - 1); c <= Math.min(nlon - 1, col + 1); c++) {
				const next = r * nlon + c;
				if (ground[next] === noGround) continue;
				const reached = Math.max(from, ground[next]);
				if (reached < level[next]) {
					level[next] = reached;
					buckets[reached - lowest].push(next);
				}
			}
		}
	};
	for (let cell = 0; cell < sea.length; cell++) if (sea[cell]) visit(cell, lowest);
	for (let at = 0; at < buckets.length; at++) {
		for (const cell of buckets[at]) if (level[cell] === at + lowest) visit(cell, level[cell]);
	}
	return level;
}
