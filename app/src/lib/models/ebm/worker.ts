// The energy balance worker: loads the verified module once, then answers
// calls in the order they come.

import { instantiate, type Ebm } from '../../../../../crates/wdm-ebm/js/wdm-ebm.mjs';
import { fetchVerified } from '../../packs/verified';
import type { FromWorker, Ops, ToWorker } from './protocol';

// Typed by hand: the page's `dom` lib and the `webworker` lib cannot both be loaded.
const scope = self as unknown as {
	onmessage: ((event: MessageEvent<ToWorker>) => void) | null;
	postMessage(message: FromWorker): void;
};

let model: Promise<Ebm> | undefined;

const run: { [K in keyof Ops]: (ebm: Ebm, args: Ops[K]['args']) => Ops[K]['result'] } = {
	defaults: (ebm) => ({ ...ebm.defaults }),
	equilibrium: (ebm, args) => ebm.equilibrium(args),
	transient: (ebm, args) => ebm.transient(args),
	sweep: (ebm, args) => ebm.sweep(args),
	twoLayer: (ebm, args) => ebm.twoLayer(args)
};

scope.onmessage = async ({ data }) => {
	if (data.type === 'init') {
		model = instantiate(fetchVerified(data.url, data.sha256));
		// Reported to whoever asks next.
		model.catch(() => {});
		return;
	}
	let loaded = false;
	try {
		if (!model) throw new Error('the worker was not initialised');
		const ebm = await model;
		loaded = true;
		const call = run[data.op] as (ebm: Ebm, args: unknown) => unknown;
		scope.postMessage({ id: data.id, ok: true, result: call(ebm, data.args) });
	} catch (err) {
		const message = err instanceof Error ? err.message : String(err);
		scope.postMessage({ id: data.id, ok: false, message, fatal: !loaded || err instanceof WebAssembly.RuntimeError });
	}
};
