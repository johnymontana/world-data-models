// The service with the real worker code and module. The worker runs in this
// thread; messages are cloned and buffers transferred as between threads.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { readGolden } from '../../../../../crates/wdm-inundation/js/golden.mjs';
import { InundationError } from '../../../../../crates/wdm-inundation/js/wdm-inundation.mjs';
import { isAbort } from '../fair/service';
import type { FromWorker, ToWorker } from './protocol';
import { InundationService } from './service';

const wasm = readFileSync(join(process.cwd(), 'src/lib/models/wasm/wdm-inundation.wasm'));
const golden = (name: string) => readGolden(readFileSync(join(process.cwd(), '../validation/inundation/golden', name)));
const real = golden('real.bin')[0]!;
const gap = golden('made-up.bin').find((g) => g.name === 'one-cell-gap')!;
const bytes = (a: Float32Array) => new Uint8Array(a.buffer, a.byteOffset, a.byteLength);

/** A worker whose global scope is this one's, one at a time. */
class LocalWorker {
	onmessage: ((event: { data: FromWorker }) => void) | null = null;
	onerror: ((event: { message: string; preventDefault(): void }) => void) | null = null;
	sent: ToWorker[] = [];
	terminated = false;
	private readonly scope: { onmessage?: (event: { data: ToWorker }) => void; postMessage: (message: FromWorker, transfer: Transferable[]) => void };
	private readonly ready: Promise<unknown>;
	constructor() {
		this.scope = {
			postMessage: (message, transfer) => {
				const data = structuredClone(message, { transfer });
				setTimeout(() => this.terminated || this.onmessage?.({ data }));
			}
		};
		vi.stubGlobal('self', this.scope);
		vi.resetModules();
		this.ready = import('./worker');
	}
	postMessage(message: ToWorker, transfer: Transferable[] = []) {
		const data = structuredClone(message, { transfer });
		this.sent.push(data);
		void this.ready.then(() => this.terminated || this.scope.onmessage!({ data }));
	}
	terminate() {
		this.terminated = true;
	}
	floods() {
		return this.sent.flatMap((m) => (m.type === 'call' && m.op === 'flood' ? [m.args.seaLevel] : []));
	}
}

let workers: LocalWorker[];
let service: InundationService;
beforeEach(() => {
	workers = [];
	vi.stubGlobal('fetch', async () => new Response(new Uint8Array(wasm)));
	service = new InundationService(
		() => {
			workers.push(new LocalWorker());
			return workers.at(-1) as unknown as Worker;
		},
		() => ({ url: 'http://app.test/inundation.wasm', sha256: createHash('sha256').update(wasm).digest('hex') })
	);
});
afterEach(() => vi.unstubAllGlobals());

const request = (grid: typeof real, neighbours: 4 | 8 = 8) => ({
	rows: grid.rows,
	cols: grid.cols,
	bounds: grid.bounds,
	elevation: grid.elevation.slice(),
	noData: grid.noData.slice(),
	sea: grid.sea.slice(),
	neighbours
});

test('levels equal the reference, and the arrays are handed over, not copied', async () => {
	for (const neighbours of [4, 8] as const) {
		const args = request(real, neighbours);
		const window = await service.connect(args);
		// tolerance inundation/levels: 0
		expect(bytes(window.levels)).toEqual(bytes(real.levels[neighbours]));
		expect([args.elevation.length, args.noData.length, args.sea.length]).toEqual([0, 0, 0]);
	}
	// A view of part of a buffer is copied: the rest of the buffer is not ours to take.
	const buffer = new ArrayBuffer(4 + gap.elevation.byteLength);
	const elevation = new Float32Array(buffer, 4);
	elevation.set(gap.elevation);
	const window = await service.connect({ ...request(gap), elevation });
	expect(elevation).toHaveLength(gap.elevation.length);
	// tolerance inundation/levels: 0
	expect(bytes(window.levels)).toEqual(bytes(gap.levels[8]));
});

test('connecting a second time needs fresh arrays, and transfers nothing on a detached input', async () => {
	const args = request(gap, 4);
	await service.connect(args);
	args.neighbours = 8;
	const repeated = service.connect(args);
	await expect(repeated).rejects.toBeInstanceOf(InundationError);
	await expect(repeated).rejects.toMatchObject({ code: 'wrong-length', message: expect.stringContaining('connect empties its arrays') });
	const fresh = request(gap);
	await expect(service.connect({ ...fresh, noData: args.noData })).rejects.toMatchObject({ code: 'wrong-length' });
	const window = await service.connect(fresh);
	expect((await window.flood(0)).queueRuns).toBe(2);
	expect(workers).toHaveLength(1);
});

test('a new sea level does not run the priority queue again', async () => {
	const window = await service.connect(request(real));
	const areas: number[] = [];
	for (let seaLevel = -1; seaLevel <= 8; seaLevel += 0.25) {
		const reply = await window.flood(seaLevel, { depth: true });
		expect(reply.queueRuns).toBe(1);
		// The comparison a page makes gives the worker's count.
		const land = window.levels.filter((level, i) => real.sea[i] === 0 && level <= seaLevel).length;
		expect(reply.landCells).toBe(land);
		expect(reply.depth!.filter((d) => !Number.isNaN(d))).toHaveLength(window.levels.filter((level) => level <= seaLevel).length);
		areas.push(reply.area);
	}
	expect(areas).toEqual([...areas].sort((a, b) => a - b));
	expect(areas.at(-1)).toBeGreaterThan(0);
	const other = await service.connect(request(gap));
	expect((await other.flood(0)).queueRuns).toBe(2);
	expect((await window.flood(0)).queueRuns).toBe(2);
});

test('a height of 1.1 in single precision is above a sea level of 1.1, for the worker as for the page', async () => {
	const window = await service.connect({ rows: 1, cols: 2, bounds: gap.bounds, elevation: Float32Array.of(0, 1.1), sea: Uint8Array.of(1, 0), neighbours: 4 });
	for (const [seaLevel, cells] of [[1.1, 0], [Math.fround(1.1), 1]] as const) {
		const reply = await window.flood(seaLevel, { depth: true });
		expect(reply.landCells).toBe(cells);
		expect(Number(window.levels[1]! <= seaLevel)).toBe(cells);
		expect(reply.depth![1]).toBe(cells ? 0 : NaN);
	}
});

test('of the sea levels that wait, only the latest is computed', async () => {
	const window = await service.connect(request(gap));
	const outcomes = await Promise.all([1, 2, 3, 4].map((s) => window.flood(s).then((r) => r.landCells, (e: unknown) => (isAbort(e) ? 'aborted' : e))));
	expect(outcomes.slice(1, 3)).toEqual(['aborted', 'aborted']);
	expect(workers[0]!.floods()).toEqual([1, 4]);
	const land = (s: number) => gap.levels[8].filter((level, i) => gap.sea[i] === 0 && level <= s).length;
	expect([outcomes[0], outcomes[3]]).toEqual([land(1), land(4)]);
});

test('release lets the current flood finish and aborts the waiting one', async () => {
	const window = await service.connect(request(gap));
	const first = window.flood(1);
	const second = window.flood(2).catch(isAbort);
	const released = window.release();
	expect((await first).landCells).toBe(gap.levels[8].filter((level, i) => gap.sea[i] === 0 && level <= 1).length);
	expect(await second).toBe(true);
	await released;
	expect(workers[0]!.floods()).toEqual([1]);
});

test('release has nothing to free after disposal or a fatal worker error', async () => {
	const disposed = await service.connect(request(gap));
	service.dispose();
	await disposed.release();
	const lost = await service.connect(request(gap));
	workers[1]!.onerror!({ message: 'worker failed', preventDefault() {} });
	await lost.release();
	expect(workers.map((w) => w.terminated)).toEqual([true, true]);
});

test.each(['dispose', 'worker error'])('release also succeeds if a %s stops the worker before it answers', async (reason) => {
	const window = await service.connect(request(gap));
	const pending = window.release();
	const worker = workers[0]!;
	expect(worker.sent.at(-1)).toMatchObject({ op: 'release' });
	if (reason === 'dispose') service.dispose();
	else worker.onerror!({ message: 'worker failed', preventDefault() {} });
	await pending;
	expect(worker.terminated).toBe(true);
});

test('release still reports a failure to send to a live worker', async () => {
	const window = await service.connect(request(gap));
	vi.spyOn(workers[0]!, 'postMessage').mockImplementationOnce(() => { throw new Error('release was not sent'); });
	await expect(window.release()).rejects.toThrow('release was not sent');
	await window.release();
});

test('bad input rejects with its named error, and the worker lives on', async () => {
	const args = request(gap);
	await expect(service.connect({ ...args, sea: new Uint8Array(args.sea.length) })).rejects.toMatchObject({ name: 'InundationError', code: 'no-sea' });
	await expect(service.connect({ ...request(gap), rows: 2 })).rejects.toMatchObject({ code: 'wrong-length' });
	await expect(service.connect({ ...request(gap), bounds: { ...gap.bounds, longitudeSpan: 0 } })).rejects.toMatchObject({ code: 'bad-bounds' });
	const window = await service.connect(request(gap));
	await expect(window.flood(NaN)).rejects.toMatchObject({ code: 'bad-level' });
	expect((await window.flood(0)).landCells).toBe(0);
	expect(workers).toHaveLength(1);
});

test('a released grid and a stopped worker say so, and the next grid starts a new worker', async () => {
	const window = await service.connect(request(gap));
	await window.release();
	await expect(window.flood(1)).rejects.toThrow('released');
	const lost = await service.connect(request(gap));
	const waiting = lost.flood(1);
	service.dispose();
	await expect(waiting).rejects.toThrow('stopped');
	await expect(lost.flood(1)).rejects.toThrow('connect the grid again');
	await service.connect(request(gap));
	expect(workers.map((w) => w.terminated)).toEqual([true, false]);
});

test('a module that does not match its checksum is never run', async () => {
	vi.stubGlobal('fetch', async () => new Response('something else'));
	await expect(service.connect(request(gap))).rejects.toThrow('checksum');
	expect(workers[0]!.terminated).toBe(true);
});
