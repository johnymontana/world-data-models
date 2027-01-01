// The inundation worker: loads the verified module once and keeps the
// connected grids, so that a new sea level needs no new search.

import { InundationError, instantiate, type GridBounds, type Inundation, type Model } from '../../../../../crates/wdm-inundation/js/wdm-inundation.mjs';
import { fetchVerified } from '../../packs/verified';
import type { Call, ConnectReply, FloodReply, FromWorker, ToWorker } from './protocol';

// Typed by hand: the page's `dom` lib and the `webworker` lib cannot both be loaded.
const scope = self as unknown as {
	onmessage: ((event: MessageEvent<ToWorker>) => void) | null;
	postMessage(message: FromWorker, transfer: Transferable[]): void;
};

let loading: Promise<Inundation> | undefined;
const windows = new Map<number, { model: Model; bounds: GridBounds }>();

function answer(inundation: Inundation, call: Call): { result: ConnectReply | FloodReply | null; transfer: Transferable[] } {
	if (call.op === 'connect') {
		const { bounds, ...grid } = call.args;
		const start = performance.now();
		const model = inundation.connect(grid);
		try {
			model.flooded(0, bounds); // refuses bad bounds now, not at the first sea level
			const levels = model.levels();
			const result = { levels, missingLandCells: model.missingLandCells, milliseconds: performance.now() - start };
			windows.set(call.window, { model, bounds });
			return { result, transfer: [levels.buffer] };
		} catch (err) {
			model.free();
			throw err;
		}
	}
	const window = windows.get(call.window);
	if (call.op === 'release') {
		window?.model.free();
		windows.delete(call.window);
		return { result: null, transfer: [] };
	}
	if (!window) throw new Error('this grid was released');
	const { model, bounds } = window;
	const flooded = model.flooded(call.args.seaLevel, bounds);
	const depth = call.args.depth ? model.depth(call.args.seaLevel) : null;
	const { queueRuns, memoryBytes } = inundation;
	return { result: { ...flooded, depth, queueRuns, memoryBytes }, transfer: depth ? [depth.buffer] : [] };
}

scope.onmessage = async ({ data }) => {
	if (data.type === 'init') {
		loading = instantiate(fetchVerified(data.url, data.sha256));
		// Reported to whoever asks next.
		loading.catch(() => {});
		return;
	}
	let loaded = false;
	try {
		if (!loading) throw new Error('the worker was not initialised');
		const inundation = await loading;
		loaded = true;
		const { result, transfer } = answer(inundation, data);
		scope.postMessage({ id: data.id, ok: true, result }, transfer);
	} catch (err) {
		const message = err instanceof Error ? err.message : String(err);
		const code = err instanceof InundationError ? err.code : undefined;
		scope.postMessage({ id: data.id, ok: false, message, code, fatal: !loaded || err instanceof WebAssembly.RuntimeError }, []);
	}
};
