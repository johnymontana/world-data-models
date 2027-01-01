// What the page is told of the library, against the real coordinator and engine
// with several tabs (runtime/testing/rig.ts). A browser's own locks and private
// storage are in e2e/knowledge.mjs.

import { RelateDb } from '@relate/relate-wasm';
import { beforeEach, expect, test, vi } from 'vitest';
import type { StoreSpec } from '../runtime';
import { storeOpener } from '../runtime/opener';
import { onDisk, reset, status, tab, until, worker, workers } from '../runtime/testing/rig';
import { watchLibrary, type LibraryState } from './library-state';

// The slowest takes 1.2 to 1.6 s at a load average of 17 to 33 on 4 cores, and 2 to 14 s at 27 to 55.
// Three runs on otherwise idle Linux (5 logical CPUs, 4-CPU quota), 320 to 604 ms at a one-minute load of 1.24 to 1.40.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
beforeEach(reset);

/** As `LIBRARY` in runtime/shared.ts, which needs the app around it. */
const LIBRARY: StoreSpec = { name: 'library', kind: 'opfs', worker: 'workspace', create: 'never' };

/** A tab with the page open: what it was told, in order. */
function visitor() {
	const runtime = tab();
	const openStore = storeOpener(runtime);
	const told: LibraryState[] = [];
	const watch = watchLibrary(runtime, () => openStore(LIBRARY), (state) => told.push(state));
	return { runtime, openStore, told, watch, last: () => told.at(-1)?.status };
}

/** A tab that imported something, and has the library open. */
async function importer() {
	const owner = visitor();
	await owner.openStore({ ...LIBRARY, create: 'now' });
	await owner.runtime.execute('library', 'CREATE (:Concept {key: "mine"})');
	return owner;
}

test('without a library nothing is made, and no engine is loaded', async () => {
	const { runtime, told, watch } = visitor();
	await watch.look();
	await watch.look();
	expect(told).toEqual([{ status: 'none' }]);
	expect([onDisk(), workers.length, runtime.has('library')]).toEqual([[], 0, false]);
});

test('a library is opened with what is in it, and made by an import it is found by the next look', async () => {
	const { runtime, openStore, told, watch } = visitor();
	await watch.look();
	await openStore({ ...LIBRARY, create: 'now' });
	await runtime.execute('library', 'CREATE (:Concept {key: "mine"})');
	await watch.look();
	expect(told).toEqual([{ status: 'none' }, { status: 'ready' }]);
	expect((await runtime.query('library', 'MATCH (n) RETURN n.key AS key')).rows).toEqual([{ key: 'mine' }]);
});

test('a library of another tab is said to be there, also on a second look, and comes when that tab lets go of it', async () => {
	const owner = await importer();
	const { runtime, told, watch, last } = visitor();
	await watch.look();
	await watch.look();
	expect(told).toEqual([{ status: 'elsewhere' }]);
	expect(status(owner.runtime, 'library')).toBe('ready');
	await owner.runtime.removeStore('library');
	await until(() => last() === 'ready');
	expect((await runtime.query('library', 'MATCH (n) RETURN n.key AS key')).rows).toEqual([{ key: 'mine' }]);
});

test('a library that its owner deletes does not come back in the tab that waited', async () => {
	const owner = await importer();
	const { told, watch, last } = visitor();
	await watch.look();
	await owner.runtime.deleteStore('library');
	await until(() => last() === 'none');
	await watch.look();
	expect(told).toEqual([{ status: 'elsewhere' }, { status: 'none' }]);
	expect(onDisk()).toEqual([]);
});

test('a library handed over to another tab is no longer this tab’s', async () => {
	const owner = await importer();
	await owner.watch.look();
	const other = visitor();
	await other.watch.look();
	other.runtime.takeOver('library');
	await until(() => other.last() === 'ready');
	expect(owner.told).toEqual([{ status: 'ready' }, { status: 'elsewhere' }]);
});

test('a library that failed to open frees its name for another tab, and the next look opens it anew', async () => {
	await (await importer()).runtime.removeStore('library');
	const { runtime, told, watch } = visitor();
	vi.mocked(RelateDb.open).mockRejectedValueOnce(new Error('damaged'));
	await watch.look();
	expect(told).toEqual([{ status: 'failed', detail: expect.stringContaining('damaged') }]);
	expect(runtime.has('library')).toBe(false);
	const other = visitor();
	await other.watch.look();
	expect(other.told).toEqual([{ status: 'ready' }]);
	await other.runtime.removeStore('library');
	await watch.look();
	expect(told[1]).toEqual({ status: 'ready' });
});

test('a library in a worker that was given up on comes back with a new worker', async () => {
	const { runtime, watch, last } = await importer();
	await watch.look();
	const given = () => runtime.snapshot().workers.find((w) => w.id === 'workspace')?.status;
	while (given() !== 'failed') {
		const broken = worker('workspace');
		broken.crash();
		await until(() => given() === 'failed' || (status(runtime, 'library') === 'ready' && worker('workspace') !== broken));
	}
	expect(last()).toBe('failed');
	await watch.look();
	expect([last(), given()]).toEqual(['ready', 'ready']);
});

test('once the page is left it is told nothing more', async () => {
	const owner = await importer();
	const { runtime, told, watch } = visitor();
	await watch.look();
	watch.stop();
	await owner.runtime.removeStore('library');
	await until(() => status(runtime, 'library') === 'ready');
	expect(told).toEqual([{ status: 'elsewhere' }]);
});
