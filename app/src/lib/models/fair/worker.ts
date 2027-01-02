// The FaIR worker: loads the module and the pack once, then serves requests.
//
// Every request starts as soon as it arrives and gives way between chunks of
// members, so a cancellation is seen within a chunk and concurrent runs (a
// scenario comparison) share the thread instead of queueing.

import { fetchVerified, VerifiedPack } from '../../packs/verified';
import { FairEngine, type ScenarioManifest } from './engine';
import type { FromWorker, Ops, ToWorker, WorkerConfig } from './protocol';
import type { FairRun } from './types';

// Typed by hand: the page's `dom` lib and the `webworker` lib cannot both be loaded.
const scope = self as unknown as {
	onmessage: ((event: MessageEvent<ToWorker>) => void) | null;
	postMessage(message: FromWorker, transfer?: Transferable[]): void;
};

let engine: Promise<FairEngine> | undefined;
let loaded = false;
const cancelled = new Set<number>();
const running = new Set<number>();

class Cancelled extends Error {}

async function load(config: WorkerConfig): Promise<FairEngine> {
	const [module, pack] = await Promise.all([fetchVerified(config.wasmUrl, config.sha256), VerifiedPack.open<ScenarioManifest>(config.manifestUrl)]);
	const loadedEngine = await FairEngine.load(module, { crate: config.crate, version: config.version, sha256: config.sha256 }, pack);
	// Send the manifest once, before any answer. A cached run can outlive the worker.
	scope.postMessage({ opened: { url: pack.url, manifest: pack.manifest, sha256: pack.sha256 } });
	loaded = true;
	return loadedEngine;
}

/** Let messages that arrived meanwhile be handled. A timer would be clamped to 4 ms. */
const breathe = () =>
	new Promise<void>((resolve) => {
		const { port1, port2 } = new MessageChannel();
		port1.onmessage = () => {
			port1.close();
			resolve();
		};
		port2.postMessage(null);
	});

const buffers = (run: FairRun): Transferable[] => [
	run.years.buffer,
	run.ecs.buffer,
	run.tcr.buffer,
	...Object.values(run.series).flatMap((s) => (s ? [...s.bands, ...(s.members ? [s.members] : [])].map((a) => a.buffer) : []))
];

async function serve(id: number, op: keyof Ops, args: unknown): Promise<void> {
	running.add(id);
	try {
		if (!engine) throw new Error('the worker was not initialised');
		const fair = await engine;
		if (op === 'info') return scope.postMessage({ id, ok: true, result: fair.info() });
		if (op === 'emissions') return scope.postMessage({ id, ok: true, result: await fair.emissions(args as Ops['emissions']['args']) });
		const run = await fair.run(args as Ops['run']['args'], async () => {
			await breathe();
			if (cancelled.has(id)) throw new Cancelled();
		});
		scope.postMessage({ id, ok: true, result: run }, buffers(run));
	} catch (err) {
		// Nobody is waiting for a cancelled request.
		if (err instanceof Cancelled) return;
		const message = err instanceof Error ? err.message : String(err);
		// After a trap nothing in the module's memory can be trusted.
		scope.postMessage({ id, ok: false, message, fatal: !loaded || err instanceof WebAssembly.RuntimeError });
	} finally {
		running.delete(id);
		cancelled.delete(id);
	}
}

scope.onmessage = ({ data }) => {
	if (data.type === 'init') {
		engine = load(data.config);
		// Reported to whoever asks next.
		engine.catch(() => {});
	} else if (data.type === 'cancel') {
		if (running.has(data.id)) cancelled.add(data.id);
	} else {
		void serve(data.id, data.op, data.args);
	}
};
