import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { loadEngine, staticFetch } from '../../fair-explorer/testing';
import { sha256Hex } from '../../packs/verified';
import { describeFairRun } from './describe';
import { FairEngine } from './engine';
import { affectedBy, valueAt } from './read';
import { FairService, isAbort } from './service';
import type { FairRequest, FairRun } from './types';

// Linux, 4-CPU quota. Individual cases took 421–1,002 ms at low load
// and 2,907–32,739 ms at load 20–25. The slowest ran two full ensembles.
// Allow for busier machines as in engine.test.ts.
vi.setConfig({ testTimeout: 450_000, hookTimeout: 210_000 });

// The real worker, in this thread. MessageChannel clones or transfers the
// same data as a Worker, including cancellation messages between slices.
const { port1, port2 } = new MessageChannel();
let service: FairService;
beforeAll(async () => {
	const wasm = readFileSync('src/lib/models/wasm/wdm-fair.wasm');
	const wasmUrl = 'http://app.test/wdm-fair.wasm';
	const sha256 = await sha256Hex(wasm);
	const manifestUrl = 'http://app.test/model-packs/scenarios/manifest.json';
	vi.stubGlobal('fetch', async (url: string | URL) => String(url) === wasmUrl ? new Response(wasm) : staticFetch(url));
	vi.stubGlobal('self', port2);
	await import('./worker');
	const worker = Object.assign(port1, { terminate: () => port1.close() });
	service = new FairService(() => worker as unknown as Worker, () => ({ wasmUrl, sha256, manifestUrl, crate: 'wdm-fair', version: '0.1.0' }));
});
afterAll(() => {
	port1.close();
	port2.close();
	vi.unstubAllGlobals();
});

const edited = (rate: number): FairRequest => ({
	scenario: 'ssp245',
	edits: [{ kind: 'replace', species: 'CO2 FFI', from: 2030, values: Array<number>(2300 - 2030).fill(rate) }]
});

// Counts from crates/wdm-fair/README.md, for the default request without member series.
test.each([[-30, 10], [-40, 175]])('SSP2-4.5 with fossil CO2 at %i Gt/yr affects %i members by 2300', async (rate, count) => {
	const run = await service.run(edited(rate));
	expect(run.inputs.members.count).toBe(841);
	expect(run.domain.count).toBe(count);
	expect(run.domain).not.toHaveProperty('memberYears');
	expect(affectedBy(run, 2300)).toBe(count);
	const first = run.domain.firstYear!;
	expect(first).toBeGreaterThan(2030);
	expect(affectedBy(run, first - 1)).toBe(0);
	expect(affectedBy(run, first)).toBeGreaterThan(0);
	expect(describeFairRun(run).summary).toContainEqual({ name: 'FaIR members outside the model range', value: count, unit: 'members' });
});

test.each(['ssp119', 'ssp126', 'ssp245', 'ssp370', 'ssp434', 'ssp460', 'ssp534-over', 'ssp585'])('all members stay in range on unedited %s', async (scenario) => {
	const run = await service.run({ scenario });
	expect(run.domain).toStrictEqual({ count: 0, firstYear: null, changes: [] });
	expect(affectedBy(run, 2300)).toBe(0);
});

test('member years and cumulative counts match the first negative CO2 in one slice or slices of 64', async () => {
	const engine = await loadEngine();
	const request: FairRequest = { ...edited(-40), outputs: [], memberSeries: ['concentration:CO2'] };
	const sliced = await engine.run(request, undefined, 64);
	const whole = await engine.run(request, undefined, 841);
	expect(sliced.domain).toStrictEqual(whole.domain);
	expect(sliced.series['concentration:CO2']!.bands).toEqual(whole.series['concentration:CO2']!.bands);

	const data = whole.series['concentration:CO2']!.members!;
	const steps = whole.years.length;
	const memberYears = Array.from({ length: 841 }, (_, i) => {
		const t = data.subarray(i * steps, (i + 1) * steps).findIndex((v) => v < 0);
		return t < 0 ? null : whole.years[t]!;
	});
	const changes: FairRun['domain']['changes'] = [];
	for (const year of whole.years) {
		const count = memberYears.filter((from) => from !== null && from <= year).length;
		expect(affectedBy(sliced, year), String(year)).toBe(count);
		if (count !== (changes.at(-1)?.count ?? 0)) changes.push({ year, count });
	}
	expect(sliced.domain).toStrictEqual({ count: 175, firstYear: changes[0]!.year, changes, memberYears });
	// The median still takes all 841 values, including the negative ones.
	const last = memberYears.map((_, i) => data[(i + 1) * steps - 1]!).sort((a, b) => a - b);
	expect(valueAt(sliced, 'concentration:CO2', 2300)).toBe(last[420]);

	const subset = await engine.run({ ...request, members: { start: 60, count: 75 } });
	expect(subset.domain.memberYears).toStrictEqual(memberYears.slice(60, 135));
});

test('superseding an edited run halfway leaves no flags on the replacement', async () => {
	const control = { supersede: 'domain' };
	let next: Promise<FairRun> | undefined;
	let calls = 0;
	const run = FairEngine.prototype.run;
	const spy = vi.spyOn(FairEngine.prototype, 'run').mockImplementationOnce(function (this: FairEngine, request, checkpoint) {
		return run.call(this, request, async () => {
			// The checkpoint precedes each slice. Seven of fourteen have finished.
			if (++calls === 8) next = service.run({ scenario: 'ssp245', memberSeries: ['warming'] }, control);
			await checkpoint!();
		});
	});
	try {
		expect(await service.run(edited(-40), control).catch(isAbort)).toBe(true);
		const fresh = await next!;
		expect(fresh.domain).toStrictEqual({ count: 0, firstYear: null, changes: [], memberYears: Array(841).fill(null) });
	} finally {
		spy.mockRestore();
	}
});
