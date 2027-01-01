// Opening the library, against a coordinator that fails on request.

import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { Constellation, StoreInfo } from '../runtime';
import { openLibrary } from './library-store';

/** A coordinator with the part of its behaviour the library depends on: a failed store keeps its name until it is removed. */
function coordinator(outcomes: [status: StoreInfo['status'], detail?: string][]) {
	const stores = new Map<string, StoreInfo>();
	const worker = { id: 'workspace', status: 'ready' };
	const calls: string[] = [];
	const runtime = {
		snapshot: () => ({ stores: [...stores.values()], workers: [worker] }),
		addStore: async (spec: { name: string }) => {
			calls.push('add');
			if (stores.has(spec.name)) throw new Error('already exists');
			const [status, detail = ''] = outcomes.shift()!;
			const info = { ...spec, status, detail } as StoreInfo;
			stores.set(spec.name, info);
			return info;
		},
		removeStore: async (name: string) => {
			calls.push('remove');
			stores.delete(name);
		},
		restartWorker: async () => {
			calls.push('restart');
			if (outcomes[0]?.[0] === 'lost') throw new Error('no engine');
			worker.status = 'ready';
		}
	};
	return { runtime: runtime as unknown as Constellation, stores, worker, calls };
}

beforeEach(() => {
	const directory = { getDirectoryHandle: async () => directory };
	vi.stubGlobal('navigator', { storage: { getDirectory: async () => directory } });
});
afterEach(() => vi.unstubAllGlobals());

test('a library that failed to open is not kept, and the next look opens it anew', async () => {
	const { runtime, stores, calls } = coordinator([['failed', 'storage locked'], ['ready']]);
	expect(await openLibrary(runtime)).toEqual({ status: 'failed', detail: 'storage locked' });
	expect(stores.size).toBe(0);
	expect(await openLibrary(runtime)).toEqual({ status: 'ready' });
	expect(await openLibrary(runtime)).toEqual({ status: 'ready' });
	expect(calls).toEqual(['add', 'remove', 'add']);
});

test('a library that failed later, in a worker that was given up on, comes back with a new worker', async () => {
	const { runtime, stores, worker, calls } = coordinator([['ready'], ['ready']]);
	await openLibrary(runtime);
	stores.get('library')!.status = 'failed';
	worker.status = 'failed';
	expect(await openLibrary(runtime)).toEqual({ status: 'ready' });
	expect(calls).toEqual(['add', 'remove', 'restart', 'add']);
});

test('a worker that does not come back is the library’s failure, not an error of the page', async () => {
	const { runtime, worker } = coordinator([['lost']]);
	worker.status = 'failed';
	expect(await openLibrary(runtime)).toEqual({ status: 'failed', detail: 'no engine' });
});

test('without a library nothing is opened', async () => {
	vi.stubGlobal('navigator', { storage: { getDirectory: async () => Promise.reject(new Error('none')) } });
	const { runtime, calls } = coordinator([]);
	expect(await openLibrary(runtime)).toEqual({ status: 'none' });
	expect(calls).toEqual([]);
});
