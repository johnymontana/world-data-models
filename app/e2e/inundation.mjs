// Connected inundation in the browser: the real service, worker and module,
// against the golden files and the native build. No page uses them yet.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { openInundation } from './lib/inundation.mjs';

export default async ({ appDir, url, check, expect, open }) => {
	const { page, golden } = await openInundation({ appDir, url, open });
	const native = readFileSync(join(appDir, '../validation/inundation/golden/native.txt'), 'utf8')
		.split('\n')
		.filter((line) => line && !line.startsWith('#'));

	await check('inundation-golden', 'every golden grid gives the bytes of the reference and of the native build', async () => {
		const lines = [];
		for (const name of ['made-up.bin', 'random.bin', 'real.bin']) {
			const got = await page.evaluate((at) => globalThis.__inundation.answers(at), golden(name));
			expect(got.wrong.length === 0, `levels differ from the reference: ${got.wrong.slice(0, 5).join('; ')}`);
			lines.push(...got.lines);
		}
		expect(native.length === 504 && lines.length === native.length, `${lines.length} answers, ${native.length} native`);
		const different = lines.filter((line, i) => line !== native[i]);
		expect(different.length === 0, `differ from the native build: ${different.slice(0, 5).join('; ')}`);
		return `${lines.length / 2} grids with 4 and with 8 neighbours, 10 sea levels each`;
	});

	await check('inundation-slider', 'a new sea level is answered without running the priority queue again', async () => {
		const replies = await page.evaluate((at) => globalThis.__inundation.slide(at), golden('real.bin'));
		expect(new Set(replies.map((r) => r.queueRuns)).size === 1, `runs: ${replies.map((r) => r.queueRuns)}`);
		for (const [i, r] of replies.entries()) {
			expect(r.landCells === r.compared, `${r.landCells} cells from the worker, ${r.compared} by comparing levels`);
			expect(i === 0 || r.area >= replies[i - 1].area, 'the flooded area fell');
		}
		expect(replies.at(-1).area > replies[0].area, 'nothing flooded');
		return `${replies.length} sea levels, land cells ${replies.map((r) => r.landCells).join(', ')}`;
	});

	await check('inundation-no-sea', 'a grid without a sea cell gives the named error and no result', async () => {
		const got = await page.evaluate(() => globalThis.__inundation.withoutSea());
		expect(got === 'no-sea', String(got));
		return got;
	});
};
