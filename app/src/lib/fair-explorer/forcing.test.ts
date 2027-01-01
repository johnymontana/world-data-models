import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import type { FairEngine } from '../models/fair/engine';
import { bandAt } from '../models/fair/read';
import { COMPONENTS, FORCING_OUTPUTS, forcingOf, GROUPS, SUM_OF_PARTS, SUM_TOLERANCE, WITHOUT_FORCING } from './forcing';
import { loadEngine, staticFetch } from './testing';

/** These run the real ensemble. The slowest takes 1.9 to 2.2 s on an idle machine of 4 cores, and 14 to 49 s at a load average of 27 to 42. */
const SLOW = 180_000;
let engine: FairEngine;
beforeAll(async () => {
	vi.stubGlobal('fetch', staticFetch);
	engine = await loadEngine();
}, SLOW);
afterAll(() => vi.unstubAllGlobals());

test('every species is in exactly one part and one group, or is listed as exerting no forcing', async () => {
	const { species } = engine.info();
	for (const parts of [COMPONENTS, GROUPS]) {
		expect([...parts.flatMap((p) => p.species), ...WITHOUT_FORCING].toSorted()).toEqual([...species].toSorted());
	}
});

test('in every member and year the parts, and the groups, add up to the model’s total within 1e-9 W m⁻²', async () => {
	for (const scenario of ['ssp119', 'ssp585']) {
		const ids = [...COMPONENTS, ...GROUPS].map(forcingOf);
		const run = await engine.run({ scenario, outputs: ['forcing'], memberSeries: [...new Set([...ids, 'forcing' as const])], members: { start: 0, count: 200 } });
		const total = run.series.forcing!.members!;
		for (const parts of [COMPONENTS, GROUPS]) {
			const sum = new Float64Array(total.length);
			for (const part of parts) run.series[forcingOf(part)]!.members!.forEach((v, i) => (sum[i]! += v));
			const worst = sum.reduce((w, v, i) => Math.max(w, Math.abs(v - total[i]!)), 0);
			expect(worst).toBeLessThan(SUM_TOLERANCE);
		}
	}
}, SLOW);

test('the sum the page asks for has the percentiles of the total', async () => {
	const run = await engine.run({ scenario: 'ssp245', outputs: FORCING_OUTPUTS, percentiles: [5, 50, 95] });
	for (const p of [5, 50, 95]) bandAt(run, SUM_OF_PARTS, p).forEach((v, i) => expect(Math.abs(v - bandAt(run, 'forcing', p)[i]!)).toBeLessThan(SUM_TOLERANCE));
}, SLOW);
