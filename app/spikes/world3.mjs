// From app/: npm run wasm && node --experimental-strip-types spikes/world3.mjs
// Measure integration and copies in Chromium. Compile the graph before timing.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadavg } from 'node:os';
import { appDir, loadPlaywright } from '../e2e/lib/harness.mjs';
import { compile } from '../src/lib/models/sd/compiler.ts';

const pack = (file) => readFileSync(join(appDir, 'static/packs/systems-world3', file), 'utf8');
const { parts } = JSON.parse(pack('manifest.json'));
const rows = (part) => pack(part.file).trimEnd().split('\n').map((line) => JSON.parse(line));
const [model] = rows(parts.find((p) => p.label === 'SystemModel'));
const variables = rows(parts.find((p) => p.label === 'SystemVariable'));
const edges = parts.filter((p) => p.kind === 'rel').flatMap((part) =>
	rows(part).map(({ a, b }) => ({ from: a, to: b, type: part.type })));
const { program, names } = compile({ model, variables, edges });
const wrapper = readFileSync(join(appDir, '../crates/wdm-sd/js/wdm-sd.mjs'), 'base64');
const wasm = readFileSync(join(appDir, 'src/lib/models/wasm/wdm-sd.wasm'), 'base64');
const { chromium } = loadPlaywright();
const browser = await chromium.launch();
try {
	const page = await browser.newPage();
	const load = loadavg()[0];
	const times = await page.evaluate(async ({ code, wrapper, wasm, columns }) => {
		const { instantiate } = await import('data:text/javascript;base64,' + wrapper);
		const sd = await instantiate(Uint8Array.from(atob(wasm), (c) => c.charCodeAt(0)));
		const program = Float64Array.from(code);
		const samples = [];
		for (let i = 0; i < 31; i++) {
			const start = performance.now();
			const values = sd.run(program);
			const ms = performance.now() - start;
			if (values.length !== columns * 401 || !values.every(Number.isFinite)) throw new Error('Bad standard run');
			if (i) samples.push(ms);
		}
		return samples.sort((a, b) => a - b);
	}, { code: [...program], wrapper, wasm, columns: names.length });
	console.log(`Chromium ${browser.version()}, load ${load}, 30 runs after one warm-up`);
	console.log(`Median ${(times[14] + times[15]) / 2} ms, range ${times[0]} to ${times.at(-1)} ms`);
} finally {
	await browser.close();
}
