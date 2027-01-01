import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { averageAnnual, loadAssessment } from './ar6';
import { staticFetch } from './testing';

beforeAll(() => vi.stubGlobal('fetch', staticFetch));
afterAll(() => vi.unstubAllGlobals());

/** Quoted to check the pack against, not shown on any page. IPCC AR6 WG1 SPM (2021), Table SPM.1: best estimate, low and high, for 2021–2040, 2041–2060 and 2081–2100. */
const TABLE_SPM_1: Record<string, [number, number, number][]> = {
	ssp119: [[1.5, 1.2, 1.7], [1.6, 1.2, 2.0], [1.4, 1.0, 1.8]],
	ssp126: [[1.5, 1.2, 1.8], [1.7, 1.3, 2.2], [1.8, 1.3, 2.4]],
	ssp245: [[1.5, 1.2, 1.8], [2.0, 1.6, 2.5], [2.7, 2.1, 3.5]],
	ssp370: [[1.5, 1.2, 1.8], [2.1, 1.7, 2.6], [3.6, 2.8, 4.6]],
	ssp585: [[1.6, 1.3, 1.9], [2.4, 1.9, 3.0], [4.4, 3.3, 5.7]]
};

test('the pack equals Table SPM.1 for 2081–2100 and is within 0.1 °C of it before that', async () => {
	const assessment = await loadAssessment('http://app.test/model-packs/ar6-warming/manifest.json');
	expect([...assessment.keys()].sort()).toEqual(Object.keys(TABLE_SPM_1));
	for (const [scenario, [near, mid, long]] of Object.entries(TABLE_SPM_1)) {
		const ranges = assessment.get(scenario)!;
		const of = (from: number) => {
			const r = ranges.find((a) => a.from === from)!;
			return [r.best, r.low, r.high];
		};
		expect(of(2081)).toEqual(long);
		of(2021).forEach((v, i) => expect(Math.abs(v - near![i]!)).toBeLessThan(0.1));
		of(2041).forEach((v, i) => expect(Math.abs(v - mid![i]!)).toBeLessThan(0.1));
		// What the page says of the averaged periods: they are marked, and narrower than what AR6 assessed.
		expect(ranges.map((r) => [r.from, r.basis])).toEqual([[2081, 'assessed'], [2021, 'annual-mean'], [2041, 'annual-mean']]);
		for (const [from, [, low, high]] of [[2021, near!], [2041, mid!]] as const) {
			expect(of(from)[1]).toBeGreaterThan(low);
			expect(of(from)[2]).toBeLessThan(high);
		}
	}
});

test('a file that does not cover the period, or has other columns, is refused', () => {
	expect(() => averageAnnual('Year,5%,Mean,95%\n2021.0,1,2,3', 2021, 2040)).toThrow(/does not cover/);
	expect(() => averageAnnual('Year,Mean\n2021,1', 2021, 2021)).toThrow(/unexpected columns/);
});
