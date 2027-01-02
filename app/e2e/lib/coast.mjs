// An independent answer for the Charleston page, computed in a Node worker
// from the committed pack and read-only bundle. No code from the app.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Worker, parentPort, workerData } from 'node:worker_threads';
import { gunzipSync } from 'node:zlib';

export function coastReference(appDir, levelsMm) {
	return new Promise((resolve, reject) => {
		const worker = new Worker(new URL(import.meta.url), { workerData: { appDir, levelsMm } });
		let answer;
		worker.once('message', (result) => { answer = result; });
		worker.once('error', reject);
		worker.once('exit', (code) => {
			if (code || !answer) reject(new Error(`Charleston reference worker exited ${code} without completing`));
			else resolve(answer);
		});
	});
}

const radians = Math.PI / 180;

// Integrate the WGS 84 area element across each one-arcsecond strip with
// Simpson's rule. The model uses a power series for the integral instead.
function cellArea(latitude) {
	const f = 1 / 298.257223563;
	const b = 6378137 * (1 - f);
	const e2 = f * (2 - f);
	const width = radians / 3600;
	const density = (phi) => b ** 2 * Math.cos(phi) / (1 - e2 * Math.sin(phi) ** 2) ** 2;
	const centre = latitude * radians;
	return width ** 2 / 6 * (density(centre - width / 2) + 4 * density(centre) + density(centre + width / 2));
}

function readGrid(appDir) {
	const dir = join(appDir, '..', 'packs', 'coast-charleston');
	const json = (path) => JSON.parse(readFileSync(join(dir, path), 'utf8'));
	const manifest = json('manifest.json');
	for (const { file, sha256 } of manifest.files) {
		const contents = readFileSync(join(dir, file));
		assert.equal(createHash('sha256').update(contents).digest('hex'), sha256, file);
	}
	const { nlat, nlon, centres } = manifest.grid;
	const raw = (name) => gunzipSync(readFileSync(join(dir, 'grid.zarr', name, 'c/0/0')));
	const bytes = raw('elevation');
	const sea = raw('sea');
	assert.equal(sea.length, nlat * nlon);
	assert.equal(bytes.length, 2 * sea.length);
	const ground = new Int16Array(sea.length);
	for (let i = 0; i < ground.length; ++i) ground[i] = bytes.readInt16LE(2 * i);
	const missing = json('grid.zarr/elevation/zarr.json').fill_value;
	const areas = Array.from({ length: nlat }, (_, row) => cellArea(centres[3] - row / 3600));
	return { manifest, sea, ground, missing, areas };
}

// Start afresh at each level. Follow eight-neighbour paths from the sea
// through cells low enough, comparing integer millimetres throughout.
function flood({ manifest, sea, ground, missing, areas }, riseMm) {
	assert(Number.isSafeInteger(riseMm), 'expected the rise in whole millimetres');
	const { nlat, nlon } = manifest.grid;
	const water = Math.round(manifest.mean_sea_level.value_m * 1000) + riseMm;
	const wet = new Uint8Array(sea.length);
	const queue = new Uint32Array(sea.length);
	let end = 0;
	function visit(i) {
		if (wet[i] || (ground[i] === missing ? !sea[i] : ground[i] * 10 > water)) return;
		wet[i] = 1;
		queue[end++] = i;
	}
	for (let i = 0; i < sea.length; ++i) if (sea[i]) visit(i);
	const counts = new Uint32Array(nlat);
	for (let head = 0; head < end; ++head) {
		const i = queue[head], y = Math.floor(i / nlon), x = i % nlon;
		if (!sea[i]) counts[y]++;
		for (let row = Math.max(0, y - 1); row <= Math.min(nlat - 1, y + 1); ++row) {
			for (let col = Math.max(0, x - 1); col <= Math.min(nlon - 1, x + 1); ++col) visit(row * nlon + col);
		}
	}
	const floodedCells = counts.reduce((sum, count) => sum + count, 0);
	const areaM2 = counts.reduce((sum, count, row) => sum + count * areas[row], 0);
	return { wet, floodedCells, areaM2 };
}

function roads(segments, wet) {
	const forward = new Map(), reverse = new Map(), closedKeys = [];
	function add(graph, a, b, length) {
		if (!graph.has(a)) graph.set(a, []);
		graph.get(a).push([b, length]);
	}
	for (const { a, b, key, length, car, cells } of segments) {
		// Count every closed directed piece, even if cars cannot use it.
		// Bridge and tunnel stretches contribute no samples to the bundle.
		if (wet && cells?.some((i) => wet[i])) closedKeys.push(key);
		else if (car !== false) {
			assert(length > 0);
			add(forward, a, b, length);
			add(reverse, b, a, length);
		}
	}
	return { forward, reverse, closedKeys };
}

// Queue-based Bellman–Ford. Reconsider every neighbour of every improved
// junction until no distance can be reduced. All weights are positive.
function distances(graph, starts) {
	const best = new Map(starts.map((key) => [key, 0]));
	const queue = new Set(starts);
	for (const a of queue) {
		queue.delete(a);
		for (const [b, length] of graph.get(a) ?? []) {
			const improved = best.get(a) + length;
			if (improved >= (best.get(b) ?? Infinity)) continue;
			best.set(b, improved);
			queue.add(b);
		}
	}
	return best;
}

function nearest(points, lon, lat) {
	const scale = Math.cos(lat * radians);
	const distance = (p) => Math.hypot((p.lon - lon) * scale, p.lat - lat);
	return points.reduce((a, b) => {
		const d = distance(a) - distance(b);
		return d < 0 || (d === 0 && a.key < b.key) ? a : b;
	});
}

function endpoints(junctions, places, [west, south, east, north], dry) {
	const outside = junctions.filter((p) => p.lon < west || p.lon > east || p.lat < south || p.lat > north);
	const reachable = distances(dry.forward, outside.map((p) => p.key));
	const options = junctions.filter((p) => reachable.has(p.key));
	const hospitals = places.map(({ key, name, lon, lat }) => {
		const door = nearest(options, lon, lat);
		const x = (lon - door.lon) * Math.cos(lat * radians);
		const y = lat - door.lat;
		return { key, name, door: door.key, offset: 111195 * Math.sqrt(x * x + y * y) };
	});
	// A single exterior origin, chosen only once, able to reach all doors dry.
	let candidates = outside;
	for (const { door } of hospitals) {
		const toDoor = distances(dry.reverse, [door]);
		candidates = candidates.filter((p) => toDoor.has(p.key));
	}
	assert(candidates.length > 0, 'no exterior junction can reach all hospitals');
	return { start: nearest(candidates, west, north), hospitals };
}

function routes({ forward, reverse }, start, hospitals) {
	const from = distances(forward, [start.key]), to = distances(reverse, [start.key]);
	return {
		inbound: hospitals.map(({ door }) => from.get(door) ?? null),
		outbound: hospitals.map(({ door }) => to.get(door) ?? null)
	};
}

async function checkDry(db, start, hospitals, expected) {
	const { openSpatial } = await import('@johnymontana/spatially-relate');
	const spatialWasm = readFileSync(new URL(import.meta.resolve('@johnymontana/spatially-relate/spatial.wasm')));
	const graph = await openSpatial({ db, ontology: false, spatialWasm });
	const router = await graph.router({ profile: 'car', weight: 'distance' });
	try {
		function compare(pair, length) {
			const route = router.waypoints(pair);
			if (length === null) return assert.equal(route.reason, 'unreachable');
			assert(route.ok, route.reason);
			// The reverse graph sums lengths in the opposite order.
			assert(Math.abs(route.lengthM - length) < 1e-7, `${pair.join(' → ')}: ${length} m, router ${route.lengthM} m`);
		}
		hospitals.forEach(({ door }, i) => {
			compare([start.key, door], expected.inbound[i]);
			compare([door, start.key], expected.outbound[i]);
		});
	} finally {
		router.free();
		await graph.close();
	}
}

async function reference({ appDir, levelsMm }) {
	const grid = readGrid(appDir);
	const bundle = join(appDir, 'static/bundles/coast-charleston');
	const report = JSON.parse(readFileSync(bundle + '.json', 'utf8'));
	const bytes = readFileSync(bundle + '.rl');
	assert.equal(createHash('sha256').update(bytes).digest('hex'), report.sha256);
	assert.deepEqual(report.build.place.box, grid.manifest.place.box);
	const { default: init, RelateDb } = await import('@relate/relate-wasm');
	await init({ module_or_path: readFileSync(new URL(import.meta.resolve('@relate/relate-wasm/relate_bg.wasm'))) });
	const db = RelateDb.openBundle(bytes, 'ontology');
	function rows(statement) {
		const result = JSON.parse(db.execute(statement, '{}'));
		if (result.error) throw new Error(JSON.stringify(result.error));
		return result.rows;
	}
	try {
		const junctions = rows('MATCH (j:Junction) RETURN j.key AS key, j.loc.longitude AS lon, j.loc.latitude AS lat');
		const places = rows('MATCH (h:Hospital) RETURN h.key AS key, h.name AS name, h.loc.longitude AS lon, h.loc.latitude AS lat ORDER BY key');
		const segments = rows('MATCH (a:Junction)-[s:SEGMENT]->(b:Junction) RETURN s.key AS key, a.key AS a, b.key AS b, s.lengthM AS length, s.car AS car, s.sampleCells AS cells');
		assert.equal(junctions.length, report.labels.Junction);
		assert.equal(places.length, report.labels.Hospital);
		assert.equal(segments.length, report.relationship_types.SEGMENT);
		assert.equal(new Set(segments.map((s) => s.key)).size, segments.length);
		const dry = roads(segments);
		const { start, hospitals } = endpoints(junctions, places, grid.manifest.place.box, dry);
		await checkDry(db, start, hospitals, routes(dry, start, hospitals));
		const cases = levelsMm.map((riseMm) => {
			const { wet, floodedCells, areaM2 } = flood(grid, riseMm);
			const graph = roads(segments, wet);
			const { closedKeys } = graph;
			return { riseMm, floodedCells, areaM2, closed: closedKeys.length, closedKeys, ...routes(graph, start, hospitals) };
		});
		return { start, hospitals, cases };
	} finally {
		db.free();
	}
}

if (parentPort) parentPort.postMessage(await reference(workerData));
