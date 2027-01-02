// Use the actual worker code and module. Only the transport is local, with
// structured cloning and transfer of the result buffer.
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { instantiate } from '../../../../../crates/wdm-sd/js/wdm-sd.mjs';
import { sha256Hex } from '../../packs/verified';
import { compile } from './compiler';
import { SdService, type FromWorker, type ToWorker } from './service';
import { readGraph } from './testing';

const wasm = readFileSync('src/lib/models/wasm/wdm-sd.wasm');
const graph = readGraph();

class LocalWorker {
	onmessage?: (event: { data: FromWorker }) => void;
	terminated = false;
	runs = 0;
	private readonly scope: {
		onmessage?: (event: { data: ToWorker }) => void;
		postMessage: (message: FromWorker, transfer: Transferable[]) => void;
	};
	private readonly ready: Promise<unknown>;

	constructor() {
		this.scope = {
			postMessage: (message, transfer) => {
				const data = structuredClone(message, { transfer });
				queueMicrotask(() => this.terminated || this.onmessage?.({ data }));
			}
		};
		vi.stubGlobal('self', this.scope);
		vi.resetModules();
		this.ready = import('./worker');
	}

	postMessage(message: ToWorker, transfer: Transferable[] = []) {
		const data = structuredClone(message, { transfer });
		if (message.type === 'run') this.runs++;
		void this.ready.then(() => this.terminated || this.scope.onmessage!({ data }));
	}

	terminate() {
		this.terminated = true;
	}
}

let service: SdService;
let workers: LocalWorker[];

beforeEach(async () => {
	workers = [];
	vi.stubGlobal('fetch', vi.fn(async () => new Response(wasm)));
	const sha256 = await sha256Hex(wasm);
	service = new SdService(
		() => {
			const worker = new LocalWorker();
			workers.push(worker);
			return worker as unknown as Worker;
		},
		() => ({ url: 'https://app.test/wdm-sd.wasm', sha256 })
	);
});

afterEach(() => {
	service.dispose();
	vi.unstubAllGlobals();
});

test('the worker returns all the same World3 series as the wrapper', async () => {
	const wrapper = await instantiate(wasm);
	const { program, names } = compile(graph);
	const output = await service.run(graph);
	expect(output.names).toEqual(names);
	expect(output.values).toHaveLength(names.length * 401);
	expect(Buffer.from(output.values.buffer).equals(Buffer.from(wrapper.run(program).buffer))).toBe(true);
});

test('a newer run replaces both an active run and one still waiting', async () => {
	const first = service.run(graph);
	const second = service.run(graph);
	const levers = { nri: 2e12 };
	const third = service.run(graph, levers);
	levers.nri = 1e12;
	await expect(first).rejects.toMatchObject({ name: 'AbortError' });
	await expect(second).rejects.toMatchObject({ name: 'AbortError' });
	const { names, values } = await third;
	expect(values[names.indexOf('nr')]).toBe(2e12);
	expect(workers[0]!.runs).toBe(2);
	expect(fetch).toHaveBeenCalledTimes(1);
});

test('a refused lever does not stop the worker', async () => {
	await expect(service.run(graph, { nri: -1 })).rejects.toThrow('nri');
	await service.run(graph);
	expect(workers).toHaveLength(1);
});

test('a worker load error also rejects the latest request still waiting to run', async () => {
	const failed = { postMessage() {}, terminate: vi.fn() } as unknown as Worker;
	const broken = new SdService(() => failed, () => ({ url: 'https://app.test/broken.wasm', sha256: '' }));
	const first = broken.run(graph);
	const latest = broken.run(graph);
	failed.onerror!({ message: 'worker load error', preventDefault() {} } as ErrorEvent);
	await expect(first).rejects.toMatchObject({ name: 'AbortError' });
	await expect(latest).rejects.toThrow('worker load error');
	expect(failed.terminate).toHaveBeenCalledOnce();
});

test('a module that fails verification stops the worker and rejects pending work', async () => {
	vi.stubGlobal('fetch', async () => new Response('different bytes'));
	await expect(service.run(graph)).rejects.toThrow('checksum');
	expect(workers[0]!.terminated).toBe(true);
	vi.stubGlobal('fetch', async () => new Response(wasm));
	await service.run(graph);
	expect(workers).toHaveLength(2);
});
