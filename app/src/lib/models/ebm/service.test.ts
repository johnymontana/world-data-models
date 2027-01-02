// The service with a stand-in worker, and the module it runs against the golden files.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { instantiate } from '../../../../../crates/wdm-ebm/js/wdm-ebm.mjs';
import { isAbort } from '../fair/service';
import type { FromWorker, ToWorker } from './protocol';
import { passage, SETTLED_WITHIN } from './passage';
import { EbmService } from './service';

class FakeWorker {
	onmessage: ((event: { data: FromWorker }) => void) | null = null;
	onerror: ((event: { message: string; preventDefault(): void }) => void) | null = null;
	calls: Extract<ToWorker, { type: 'call' }>[] = [];
	terminated = false;
	postMessage(message: ToWorker) {
		if (message.type === 'call') this.calls.push(structuredClone(message));
	}
	terminate() {
		this.terminated = true;
	}
	answer(message: FromWorker) {
		this.onmessage?.({ data: message });
	}
}

function setup() {
	const workers: FakeWorker[] = [];
	const service = new EbmService(
		() => {
			workers.push(new FakeWorker());
			return workers.at(-1) as unknown as Worker;
		},
		() => ({ url: 'http://app.test/ebm.wasm', sha256: '00' })
	);
	return { service, workers };
}

const request = (co2: number) => ({ params: { co2 } });
const outcome = (p: Promise<unknown>) => p.then((v) => v, (e: unknown) => (isAbort(e) ? 'aborted' : (e as Error).message));

test('with a key the active call and the latest waiting call are answered, one at a time', async () => {
	const { service, workers } = setup();
	const results = [300, 400, 500].map((co2) => outcome(service.run('equilibrium', request(co2), 'page')));
	const [worker] = workers;
	expect(worker!.calls).toHaveLength(1);
	worker!.answer({ id: worker!.calls[0]!.id, ok: true, result: 'old' });
	expect(worker!.calls.map((c) => c.args)).toEqual([request(300), request(500)]);
	worker!.answer({ id: worker!.calls[1]!.id, ok: true, result: 'new' });
	expect(await Promise.all(results)).toEqual(['old', 'aborted', 'new']);
	// The lane is free again.
	void service.run('equilibrium', request(600), 'page');
	expect(worker!.calls).toHaveLength(3);
});

test('a drag keeps getting answers even when inputs outpace the worker', async () => {
	const { service, workers } = setup();
	const offer = (co2: number) => outcome(service.run('equilibrium', request(co2), 'page'));
	let active = offer(300);
	const worker = workers[0]!;
	for (let i = 0; i < 10; i++) {
		const replaced = offer(301 + i * 2);
		const latest = offer(302 + i * 2);
		expect(await replaced).toBe('aborted');
		expect(worker.calls).toHaveLength(i + 1);
		const current = worker.calls[i]!;
		expect(current.args).toEqual(request(300 + i * 2));
		worker.answer({ id: current.id, ok: true, result: i });
		expect(await active).toBe(i);
		active = latest;
	}
	expect(worker.calls).toHaveLength(11);
	const final = worker.calls.at(-1)!;
	expect(final.args).toEqual(request(320));
	worker.answer({ id: final.id, ok: true, result: 'last' });
	expect(await active).toBe('last');
});

test('calls with other keys or none do not wait for each other', () => {
	const { service, workers } = setup();
	for (const key of ['a', 'b', undefined, undefined]) void service.run('equilibrium', request(300), key);
	expect(workers[0]!.calls).toHaveLength(4);
});

test('a failed run rejects and the next one is still sent', async () => {
	const { service, workers } = setup();
	const bad = outcome(service.run('equilibrium', request(-1), 'page'));
	workers[0]!.answer({ id: 1, ok: false, message: 'the CO2 concentration must be positive', fatal: false });
	expect(await bad).toContain('positive');
	void service.run('equilibrium', request(300), 'page');
	expect(workers[0]!.calls).toHaveLength(2);
});

test('a fatal failure ends the worker and everything waiting; the next call starts another', async () => {
	const { service, workers } = setup();
	const all = [service.run('equilibrium', request(1), 'page'), service.run('equilibrium', request(2), 'page'), service.run('sweep', { first: 1, last: 2 })].map(outcome);
	workers[0]!.answer({ id: 1, ok: false, message: 'trapped', fatal: true });
	expect(await Promise.all(all)).toEqual(['trapped', 'trapped', 'trapped']);
	expect(workers[0]!.terminated).toBe(true);
	void service.run('equilibrium', request(3), 'page');
	expect(workers).toHaveLength(2);
});

test('an argument that cannot be sent rejects and does not block its key', async () => {
	const { service, workers } = setup();
	expect(await outcome(service.run('equilibrium', { params: { co2: (() => 1) as never } }, 'page'))).toMatch(/clone/);
	void service.run('equilibrium', request(300), 'page');
	expect(workers[0]!.calls).toHaveLength(1);
});

// The Rust tests check the native build. This checks the module the app runs.
const load = () => instantiate(readFileSync(join(process.cwd(), 'src/lib/models/wasm/wdm-ebm.wasm')));
const golden = (name: string) =>
	new Map(
		readFileSync(join(process.cwd(), '../validation/ebm/golden', name), 'utf8')
			.split('\n')
			.filter((line) => line && !line.startsWith('#'))
			.map((line): [string, number[]] => {
				const [key, values] = line.split('\t');
				return [key!, values!.split(' ').map(Number)];
			})
	);

test('the WebAssembly two-layer model equals the SciPy reference within 1e-10', async () => {
	const ebm = await load();
	const want = golden('two_layer.txt');
	const cases = [...want.keys()].filter((k) => k.endsWith('/forcing')).map((k) => k.slice(0, -'/forcing'.length));
	expect(cases).toHaveLength(6);
	for (const name of cases) {
		const [surfaceCapacity, deepCapacity, feedback, exchange, efficacy] = want.get(`${name}/parameters`) as [number, number, number, number, number];
		const run = ebm.twoLayer({ params: { surfaceCapacity, deepCapacity, feedback, exchange, efficacy }, forcing: want.get(`${name}/forcing`)! });
		for (const key of ['surface', 'deep', 'imbalance'] as const) {
			const worst = Math.max(...want.get(`${name}/${key}`)!.map((v, i) => Math.abs(v - run[key][i]!)));
			// tolerance ebm/integrator: 1e-10
			expect(worst, `${name} ${key}`).toBeLessThan(1e-10);
		}
	}
});

test('the WebAssembly latitude model agrees with climlab away from an ice edge, as the native one does', async () => {
	const ebm = await load();
	const want = golden('climlab.txt');
	for (const [name, solarConstant, start] of [['warm', 1365.2, 'hot'], ['frozen', 1365.2, 'snowball'], ['melted-1845', 1845, 'snowball']] as const) {
		const got = ebm.equilibrium({ params: { solarConstant }, start }).globalMean;
		// tolerance ebm/default-numerics: 0.006
		expect(Math.abs(got - want.get(`${name}/global_mean`)![0]!), name).toBeLessThan(0.006);
	}
});

test('the wrapper refuses names it does not know', async () => {
	const ebm = await load();
	expect(() => ebm.equilibrium({ params: { CO2: 1 } as never })).toThrow('unknown parameter');
	expect(() => ebm.equilibrium({ start: 'warm' as never })).toThrow('unknown start');
	expect(() => ebm.twoLayer({ params: { lambda: 1 } as never, forcing: [1] })).toThrow('unknown parameter');
	expect(() => ebm.equilibrium({ params: { albedoIce: 0.1 } })).toThrow('ice must reflect');
});

test('the run in time lasts until the climate is the equilibrium, however long a tipping point delays it', async () => {
	const ebm = await load();
	const start = ebm.equilibrium({ start: 'today' }).temperature;
	const cases = [
		[{}, 20, 0, 0],
		[{ co2: 560 }, 20, 1, 20],
		[{ solarConstant: 1258 }, 320, 160, 320],
		[{ solarConstant: 1255 }, 40, 20, 40],
		[{ co2: 12.4 }, 40, 20, 40]
	] as const;
	for (const [params, length, least, most] of cases) {
		const run = passage(ebm, { params, start });
		const name = JSON.stringify(params);
		expect(run.climate.globalMean, name).toBe(ebm.equilibrium({ params, start }).globalMean);
		expect(run.years, name).toHaveLength(401);
		expect(run.years.at(-1), name).toBeCloseTo(length, 9);
		expect(Math.abs(run.globalMean.at(-1)! - run.climate.globalMean), name).toBeLessThan(SETTLED_WITHIN);
		expect(run.settledAfter, name).toBeGreaterThanOrEqual(least);
		expect(run.settledAfter, name).toBeLessThanOrEqual(most);
	}
	// 0.1 to 0.2 s on an idle machine of 4 cores, 2 to 10 s at a load average of 27 to 55.
}, 30_000);

test('a run in time that is not there at the longest length says so', () => {
	const state = (globalMean: number) => ({ globalMean, temperature: [globalMean] });
	const stuck = {
		equilibrium: () => state(-45),
		transient: ({ steps, stepYears }: { steps: number; stepYears: number }) => ({
			...state(-8),
			history: { years: Array.from({ length: steps + 1 }, (_, i) => i * stepYears), globalMean: new Array(steps + 1).fill(-8) }
		})
	} as unknown as Parameters<typeof passage>[0];
	const run = passage(stuck, {});
	expect(run.settledAfter).toBeNull();
	expect(run.years.at(-1)).toBe(1280);
	expect(run.globalMean.at(-1)).toBe(-8);
});
