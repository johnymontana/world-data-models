// The four SSP2-4.5 requests in docs/architecture/app-foundation.md.
// No narrow member range, and no coalescing or concurrent calls.
export const requests = {
	warming: {},
	edit: { edits: [{ kind: 'scale', species: 'CO2 FFI', from: 2030, to: 2299, factor: 0.5 }] },
	energy: { outputs: ['warming', 'forcing', 'toaImbalance', 'oceanHeatContentChange'] },
	groups: {
		outputs: [
			'warming', 'speciesForcing:CO2', 'speciesForcing:CH4', 'speciesForcing:N2O',
			'speciesForcing:Aerosol-radiation interactions+Aerosol-cloud interactions',
			'speciesForcing:Solar+Volcanic', 'concentration:CO2'
		]
	}
};

// As in the module benchmark and explorer-latency, take the upper middle.
export function summary(samples, expected) {
	if (samples.length !== expected || !expected || samples.some((x) => !Number.isFinite(x) || x < 0))
		throw new Error('Incomplete or invalid performance samples');
	const sorted = samples.toSorted((a, b) => a - b);
	return { samples: expected, min: sorted[0], median: sorted[Math.floor(expected / 2)], max: sorted.at(-1) };
}

// Sent to Chromium by Playwright. Keep the Node round trip out of the timings.
export async function workerRuns(request) {
	const fair = globalThis.__wdm.fair;
	const times = { roundTripMs: [], modelMs: [], statisticsMs: [] };
	for (let i = 0; i < 20; i++) {
		const start = performance.now();
		const run = await fair.run({ scenario: 'ssp245', ...request });
		times.roundTripMs.push(performance.now() - start);
		if (run.inputs.members.count !== 841 || run.years.length !== 551 ||
			!(request.outputs ?? ['warming']).every((id) => run.series[id]?.bands[0].length === 551))
			throw new Error('Expected the full FaIR ensemble and every requested series');
		times.modelMs.push(run.timing.modelMs);
		times.statisticsMs.push(run.timing.statisticsMs);
	}
	return times;
}

export function storeBytes({ stores, workers }) {
	for (const name of ['knowledge', 'atlas', 'workspace']) {
		const expected = name === 'workspace' ? 'workspace' : 'reference';
		if (!stores.some((s) => s.name === name && s.worker === expected && s.status === 'ready'))
			throw new Error(`Missing open store ${name}`);
	}
	return Object.fromEntries(['reference', 'workspace'].map((id) => {
		const w = workers.find((w) => w.id === id && w.status === 'ready');
		if (!Number.isSafeInteger(w?.wasmBytes) || w.wasmBytes <= 0) throw new Error(`Missing Wasm memory for ${id}`);
		return [id, w.wasmBytes];
	}));
}
