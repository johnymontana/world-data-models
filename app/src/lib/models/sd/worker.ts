// Compile the graph in TypeScript in this worker. Only the program crosses
// into WebAssembly. The page takes ownership of the resulting array.
import { instantiate, type Sd } from '../../../../../crates/wdm-sd/js/wdm-sd.mjs';
import { fetchVerified } from '../../packs/verified';
import { compile } from './compiler';
import type { FromWorker, ToWorker } from './service';

const scope = self as unknown as {
	onmessage: (event: MessageEvent<ToWorker>) => void;
	onmessageerror: () => void;
	postMessage(message: FromWorker, transfer: Transferable[]): void;
};

let model: Promise<Sd> | undefined;

scope.onmessageerror = () => {
	scope.postMessage({ ok: false, message: 'could not read the system dynamics request', fatal: true }, []);
};

scope.onmessage = async ({ data }) => {
	if (data.type === 'init') {
		model = instantiate(fetchVerified(data.url, data.sha256));
		// The first run receives a load error.
		model.catch(() => {});
		return;
	}
	let loaded = false;
	try {
		if (!model) throw new Error('the worker was not initialised');
		const sd = await model;
		loaded = true;
		const { names, program } = compile(data.graph, data.levers);
		const values = sd.run(program);
		scope.postMessage({ ok: true, result: { names, values } }, [values.buffer]);
	} catch (err) {
		const message = err instanceof Error ? err.message : String(err);
		scope.postMessage({ ok: false, message, fatal: !loaded || err instanceof WebAssembly.RuntimeError }, []);
	}
};
