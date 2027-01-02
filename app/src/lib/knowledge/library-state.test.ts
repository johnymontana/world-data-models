// What the page is told of the library, against the real coordinator and engine
// with several tabs (runtime/testing/rig.ts). A browser's own locks and private
// storage are in e2e/knowledge.mjs.

import { RelateDb } from '@relate/relate-wasm';
import { beforeEach, expect, test, vi } from 'vitest';
import { announceImport } from '../library/import-notices';
import type { StoreSpec } from '../runtime';
import { storeOpener } from '../runtime/opener';
import { hold, onDisk, reset, status, tab, until, worker, workers } from '../runtime/testing/rig';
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

test('another tab makes the first import while a look that found nothing is still finishing', async () => {
	const runtime = tab();
	const openStore = storeOpener(runtime);
	const told: LibraryState[] = [];
	const watch = watchLibrary(runtime, async () => {
		const info = await openStore(LIBRARY);
		if (info.status === 'absent') {
			await importer();
			// The rig delivers the notice in a microtask, before this look returns.
			announceImport();
		}
		return info;
	}, (state) => told.push(state));
	await watch.look();
	await until(() => told.at(-1)?.status === 'elsewhere');
	expect(told).toEqual([{ status: 'none' }, { status: 'elsewhere' }]);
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

test('a waiting tab that cannot open the library keeps the reason and frees the name for a third tab', async () => {
	const first = await importer();
	const second = visitor();
	await second.watch.look();
	expect(second.last()).toBe('elsewhere');
	vi.mocked(RelateDb.open).mockRejectedValueOnce(new Error('damaged'));
	await first.runtime.removeStore('library');
	await until(() => second.last() === 'failed');
	expect(second.runtime.has('library')).toBe(false);
	const third = visitor();
	await third.watch.look();
	expect(third.last()).toBe('ready');
	expect(second.told).toEqual([{ status: 'elsewhere' }, { status: 'failed', detail: expect.stringContaining('damaged') }]);
});

test('a grant can fail before the earlier owned-elsewhere result has been shown', async () => {
	const owner = await importer();
	const runtime = tab();
	const open = storeOpener(runtime);
	const told: LibraryState[] = [];
	const watch = watchLibrary(runtime, async () => {
		const earlier = { ...await open(LIBRARY) };
		expect(earlier.status).toBe('owned-elsewhere');
		vi.mocked(RelateDb.open).mockRejectedValueOnce(new Error('damaged'));
		await owner.runtime.removeStore('library');
		await until(() => status(runtime, 'library') === 'failed');
		return earlier;
	}, (state) => told.push(state));
	await watch.look();
	expect(told).toEqual([{ status: 'failed', detail: expect.stringContaining('damaged') }]);
	expect(runtime.has('library')).toBe(false);
});

test('a grant still opening when a look finishes releases the library if it fails', async () => {
	const owner = await importer();
	const runtime = tab();
	const open = storeOpener(runtime);
	const told: LibraryState[] = [];
	const opening = hold((request) => request.op === 'open');
	const watch = watchLibrary(runtime, async () => {
		const earlier = { ...await open(LIBRARY) };
		await owner.runtime.removeStore('library');
		await opening.reached;
		return earlier;
	}, (state) => told.push(state));
	await watch.look();
	expect(status(runtime, 'library')).toBe('opening');
	vi.mocked(RelateDb.open).mockRejectedValueOnce(new Error('damaged'));
	opening.release();
	await until(() => told.at(-1)?.status === 'failed');
	expect(runtime.has('library')).toBe(false);
	expect(told.at(-1)).toEqual({ status: 'failed', detail: expect.stringContaining('damaged') });
	const third = visitor();
	await third.watch.look();
	expect(third.last()).toBe('ready');
});

test('a worker crash while opening a library after a wait leaves it for the replacement worker', async () => {
	const owner = await importer();
	const { runtime, watch, last } = visitor();
	await watch.look();
	expect(last()).toBe('elsewhere');
	const opening = hold((request) => request.op === 'open');
	await owner.runtime.removeStore('library');
	await opening.reached;
	const broken = worker('workspace');
	broken.crash();
	opening.release();
	await until(() => last() === 'ready');
	expect(worker('workspace')).not.toBe(broken);
	expect((await runtime.query('library', 'MATCH (n) RETURN n.key AS key')).rows).toEqual([{ key: 'mine' }]);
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
