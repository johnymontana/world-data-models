import assert from 'node:assert/strict';
import test from 'node:test';
import { EventEmitter } from 'node:events';
import { boundedVisit, requests, storeBytes, summary, workerRuns } from './perf-samples.mjs';

test('a stalled worker, page error or crash terminates the measurement and closes the page', async () => {
	for (const event of [null, 'pageerror', 'crash']) {
		const page = new EventEmitter();
		let closed = 0;
		page.close = async () => { closed++; };
		const task = () => {
			if (event) page.emit(event, new Error('test failure'));
			return new Promise(() => {});
		};
		await assert.rejects(boundedVisit(page, 'fair', task, 5), /fair: (Timed out|test failure|Chromium page crashed)/);
		assert.equal(closed, 1);
		assert.equal(page.listenerCount('pageerror'), 0);
		assert.equal(page.listenerCount('crash'), 0);
	}
});

test('reports spread and the same upper middle as the explorer and module', () => {
	assert.deepEqual(summary([5, 1, 2, 4], 4), { samples: 4, min: 1, median: 4, max: 5 });
	assert.deepEqual(summary([5, 1, 2], 3), { samples: 3, min: 1, median: 2, max: 5 });
	for (const samples of [[1], [1, NaN], [Infinity, 1], [1, -1]]) assert.throws(() => summary(samples, 2));
});

test('times twenty complete runs for each request, rejecting a partial ensemble or missing output', async (t) => {
	const calls = [];
	const run = {
		inputs: { members: { count: 841 } }, years: new Float64Array(551),
		timing: { modelMs: 2, statisticsMs: 1 }, series: {}
	};
	globalThis.__wdm = { fair: { async run(request) {
		calls.push(request);
		run.series = Object.fromEntries((request.outputs ?? ['warming']).map((id) => [id, { bands: [run.years] }]));
		return run;
	} } };
	t.after(() => { delete globalThis.__wdm; });
	for (const request of Object.values(requests)) {
		const result = await workerRuns(request);
		assert.equal(result.roundTripMs.length, 20);
		assert.deepEqual(result.modelMs, Array(20).fill(2));
		assert.deepEqual(result.statisticsMs, Array(20).fill(1));
	}
	assert.equal(calls.length, 80);
	assert.ok(calls.every((r) => r.scenario === 'ssp245' && !r.members));
	assert.equal(calls[20].edits[0].factor, 0.5);
	assert.deepEqual(calls[40].outputs, ['warming', 'forcing', 'toaImbalance', 'oceanHeatContentChange']);
	assert.equal(calls[60].outputs.filter((id) => id.startsWith('speciesForcing:')).length, 5);
	run.inputs.members.count--;
	await assert.rejects(workerRuns(requests.warming), /full FaIR/);
	run.inputs.members.count++;
	globalThis.__wdm.fair.run = async () => run;
	await assert.rejects(workerRuns(requests.groups), /full FaIR/);
});

test('requires two live workers and all three open handles before reporting memory', () => {
	const workers = [{ id: 'reference', wasmBytes: 100 }, { id: 'workspace', wasmBytes: 80 }].map((w) => ({ ...w, status: 'ready' }));
	const stores = ['knowledge', 'atlas', 'workspace'].map((name) => ({ name, worker: name === 'workspace' ? name : 'reference', status: 'ready' }));
	assert.deepEqual(storeBytes({ stores, workers }), { reference: 100, workspace: 80 });
	assert.throws(() => storeBytes({ stores: stores.slice(1), workers }), /knowledge/);
	workers[1].status = 'failed';
	assert.throws(() => storeBytes({ stores, workers }), /workspace/);
});
