// Time and peak memory of connected inundation in headless Chromium, on the
// made-up terrain of crates/wdm-inundation/js/terrain.mjs.
//
//   npm run spike:inundation                  build, then 1024 and 4096 on a side
//   npm run spike:inundation -- --no-build 2048 4096
//
// Every case has its own browser, as a module's memory and a process's peak
// never fall. At the two default sizes the land cells under water must equal
// those of the native build. Results are in the crate's README.

import { readFileSync } from 'node:fs';
import { appDir, buildApp, expect, loadPlaywright, serveApp } from '../e2e/lib/harness.mjs';
import { openInundation } from '../e2e/lib/inundation.mjs';

const sizes = process.argv.slice(2).filter((a) => !a.startsWith('--')).map(Number);
const RUNS = 5;
const MIB = 1024 * 1024;

// crates/wdm-inundation/examples/bench.rs, 8 neighbours, sea level 1.
const nativeCells = {
	1024: { coast: 316_342, flat: 996_352, rough: 178 },
	4096: { coast: 4_084_393, flat: 15_941_632, rough: 564 }
};

const middle = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

/** Peak resident memory of the browser's largest page process (Linux). */
async function peak(browser) {
	const session = await browser.newBrowserCDPSession();
	const { processInfo } = await session.send('SystemInfo.getProcessInfo');
	const peaks = processInfo.filter((p) => p.type === 'renderer').map((p) => Number(/VmHWM:\s+(\d+)/.exec(readFileSync(`/proc/${p.id}/status`, 'utf8'))?.[1]) / 1024);
	return Math.max(...peaks);
}

buildApp();
const { chromium } = loadPlaywright();
const server = await serveApp();
try {
	for (const size of sizes.length > 0 ? sizes : [1024, 4096]) {
		const native = nativeCells[size];
		if (!native) console.log(`${size}x${size} has no native counts to compare with`);
		for (const kind of ['coast', 'flat', 'rough']) {
			const browser = await chromium.launch();
			const open = async () => {
				const page = await browser.newPage();
				await page.goto(server.url);
				return page;
			};
			const { page } = await openInundation({ appDir, url: server.url, open });
			const before = await peak(browser);
			const runs = [];
			let first;
			for (let i = 0; i < RUNS; i += 1) {
				runs.push(await page.evaluate(([k, s]) => globalThis.__inundation.measure(k, s, 8), [kind, size]));
				first ??= await peak(browser);
			}
			const at = (key) => Math.round(middle(runs.map((r) => r[key])));
			const modules = runs.map((r) => Math.round(r.module));
			console.log(
				`${kind} ${size}x${size}, 8 neighbours, Chromium ${browser.version()}: in the module ${at('module')} ms (${Math.min(...modules)} to ${Math.max(...modules)}), ` +
					`round trip ${at('roundTrip')} ms, flood ${at('flood')} ms, compare ${at('compare')} ms, ` +
					`module memory ${Math.round(runs[0].memoryBytes / MIB)} MiB, page process ${Math.round(before)} then ${Math.round(first)} MiB, ${runs[0].landCells} land cells at 1`
			);
			await browser.close();
			expect(runs.every((r) => r.landCells === runs[0].landCells && r.memoryBytes === runs[0].memoryBytes), 'runs differ');
			if (native) expect(runs[0].landCells === native[kind], `${kind} ${size}x${size} has ${runs[0].landCells} flooded land cells, native build has ${native[kind]}`);
		}
	}
} finally {
	await server.stop();
}
