// The grid, read-only graph and routing snapshot live only for this visit.
import { asset } from '$app/paths';
import spatialUrl from '@johnymontana/spatially-relate/spatial.wasm?url';
import { packFacts } from '../lineage/pack-facts';
import type { LicenceEntry } from '../packs/licence';
import { pageReader } from '../packs/usage';
import { sharedConstellation } from '../runtime/shared';
import { connectCoast, depthMetres, waitForTerrain, waterMm, type CoastGrid } from './grid';
import type { Access, Endpoints, Hospital, Junction, NetworkInput, Segment } from './network';

interface Report {
	sha256: string;
	labels: { Hospital: number; Junction: number };
	relationship_types: { SEGMENT: number };
	build: LicenceEntry & {
		built: string;
		name: string;
		attribution: string;
		place: { id: string; box: number[] };
		sources: (LicenceEntry & { name: string; version: string; attribution: string; licence_url: string })[];
	};
}

const STORE = 'coast-charleston';
const WORKER = 'place-charleston';
const MANIFEST = 'model-packs/coast-charleston/manifest.json';
const REPORT = 'bundles/coast-charleston.json';

export const studyUrls = () => ({ pack: asset(MANIFEST), bundle: asset(REPORT) });

// Page transitions can overlap a store's asynchronous close. Keep the name
// reserved until the previous worker has actually been released.
let previous = Promise.resolve();

export function openStudy(failed: (detail: string) => void) {
	const runtime = sharedConstellation();
	const credit = pageReader();
	let disposed = false;
	let registered = false;
	let peakBytes = 0;
	let terrain: CoastGrid | undefined;
	const worker = new Worker(new URL('./access.worker.ts', import.meta.url), { type: 'module', name: 'coast-access' });
	const waiting: { resolve: (value: unknown) => void; reject: (error: Error) => void }[] = [];
	const stop = runtime.subscribe(({ workers, stores }) => {
		const host = workers.find((w) => w.id === WORKER);
		if (host) peakBytes = Math.max(peakBytes, host.wasmBytes);
		const info = stores.find((s) => s.name === STORE);
		if (registered && info?.status === 'failed') failed(info.detail);
	});

	function assertLive() {
		if (disposed) throw new DOMException('Study closed', 'AbortError');
	}
	worker.onmessage = ({ data }) => {
		const call = waiting.shift();
		if (data.error) call?.reject(new Error(data.error));
		else call?.resolve(data);
	};
	function roadFailure() {
		worker.terminate();
		const error = new Error('The road calculation stopped.');
		for (const call of waiting.splice(0)) call.reject(error);
		failed(error.message);
	}
	worker.onerror = roadFailure;
	worker.onmessageerror = roadFailure;
	function ask<T>(message: NetworkInput | { start: number; water: number }) {
		// Terminating a Worker need not send any message or error to its client.
		let deadline: ReturnType<typeof setTimeout>;
		return new Promise<T>((resolve, reject) => {
			assertLive();
			worker.postMessage(message);
			waiting.push({ resolve: (value) => resolve(value as T), reject });
			deadline = setTimeout(roadFailure, 60_000);
		}).finally(() => clearTimeout(deadline));
	}

	async function open() {
		const urls = studyUrls();
		const [grid, report] = await Promise.all([
			connectCoast(urls.pack).then((loaded) => {
				if (disposed) void loaded.window.release();
				else terrain = loaded;
				return loaded;
			}),
			fetch(urls.bundle).then(async (r): Promise<Report> => {
				if (!r.ok) throw new Error(`Bundle report returned HTTP ${r.status}`);
				return r.json();
			}),
			previous
		]);
		assertLive();
		const { manifest } = grid;
		if (report.build.name !== manifest.name || report.build.place.id !== manifest.place.id ||
			JSON.stringify(report.build.place.box) !== JSON.stringify(manifest.place.box) || !report.build.licence || !report.build.sources.length) {
			throw new Error('The street bundle does not match this study area.');
		}
		if (runtime.has(STORE)) throw new Error('The place is already open.');
		registered = true;
		const opened = { url: urls.bundle, sha256: report.sha256, manifest: report.build };
		const info = await runtime.addStore({
			name: STORE, worker: WORKER, kind: 'bundle-readonly', preview: 'ontology',
			source: { type: 'bundle', url: asset('bundles/coast-charleston.rl'), sha256: report.sha256, placeholder: false, report: opened }
		});
		assertLive();
		if (info.status !== 'ready') throw new Error(info.detail);
		// The streets are share-alike. The page's licence section must name them too.
		credit(packFacts(opened.manifest, opened));
		const query = async <T>(statement: string): Promise<T[]> => {
			assertLive();
			return (await runtime.query(STORE, statement)).rows as T[];
		};
		const nodes = await query<Junction>('MATCH (j:Junction) RETURN j.key AS key, j.loc.longitude AS lon, j.loc.latitude AS lat');
		const hospitals = await query<Hospital>('MATCH (h:Hospital) RETURN h.key AS key, h.name AS name, h.loc.longitude AS lon, h.loc.latitude AS lat ORDER BY key');
		// Cap the size of each result in the host's linear memory. The snapshot
		// is immutable. Check both total count and distinct keys across pages.
		const arcs: Segment[] = [];
		const count = report.relationship_types.SEGMENT;
		for (let start = 0; start < count; start += 10000) {
			const page = await query<Segment>(`MATCH (a:Junction)-[s:SEGMENT]->(b:Junction)
				RETURN a.key AS a, b.key AS b, s.key AS key, s.roadFlags AS flags, s.lengthM AS length,
				       s.geom AS geom, s.sampleCells AS cells, s.car AS car, s.unsampled AS missing, s.name AS name
				SKIP ${start} LIMIT 10000`);
			if (!page.length) break;
			arcs.push(...page);
		}
		if (arcs.length !== count || nodes.length !== report.labels.Junction || hospitals.length !== report.labels.Hospital || !hospitals.length) {
			throw new Error('The junctions, streets or hospitals differ from the bundle report.');
		}
		const site = await ask<Endpoints>({ nodes, hospitals, arcs, box: manifest.place.box, levels: grid.window.levels });
		assertLive();
		const approaches = site.starts.flatMap(({ key }) => site.hospitals.flatMap(({ door }) => [[key, door], [door, key]] as const));
		const dry = await runtime.routeDistances(STORE, approaches, spatialUrl);
		const options = await Promise.all(site.starts.map(async (_, start) => {
			const routed = dry.slice(2 * start * hospitals.length, 2 * (start + 1) * hospitals.length);
			const dryIn = routed.filter((_, i) => i % 2 === 0);
			const dryOut = routed.filter((_, i) => i % 2 === 1);
			const check = await ask<Access>({ start, water: -Infinity });
			// A discrepancy in reachability or even a micrometre in dry route
			// length means the two representations of the graph disagree.
			function agrees(values: (number | null)[], i: number, route: number | null) {
				const distance = values[i];
				return distance === route || (distance != null && route != null && Math.abs(distance - route) < 1e-6);
			}
			if (dryIn.some((d, i) => !agrees(check.inbound, i, d)) || dryOut.some((d, i) => !agrees(check.outbound, i, d))) {
				throw new Error('The dry roads disagree with the spatial router.');
			}
			const baseline = await ask<Access>({ start, water: waterMm(manifest, 0) });
			return { dryIn, dryOut, baseline };
		}));
		return { grid, report, site, options };
	}

	async function display(study: Awaited<ReturnType<typeof open>>, start: number, riseMm: number) {
		const { grid, options } = study;
		const water = waterMm(grid.manifest, riseMm);
		const [flood, access] = await Promise.all([
			waitForTerrain(grid.window.flood(water, { depth: true })), ask<Access>({ water, start })
		]);
		assertLive();
		if (!flood.depth) throw new Error('The inundation model returned no depths.');
		const choice = options[start]!;
		return {
			start, riseMm, water, access, ...choice, areaM2: flood.area, floodedCells: flood.landCells,
			depth: depthMetres(flood.depth), queueRuns: flood.queueRuns
		};
	}

	function close() {
		if (disposed) return;
		disposed = true;
		stop();
		worker.terminate();
		for (const call of waiting.splice(0)) call.reject(new DOMException('Study closed', 'AbortError'));
		void terrain?.window.release();
		if (registered) {
			previous = runtime.removeStore(STORE).finally(() => runtime.releaseWorker(WORKER));
		}
	}

	return { runtime, open, display, close, peak: () => peakBytes };
}

export type Study = Awaited<ReturnType<ReturnType<typeof openStudy>['open']>>;
export type Reading = Awaited<ReturnType<ReturnType<typeof openStudy>['display']>>;
