// Manual hardware measurements. No timing assertions in CI.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { appDir, buildApp, expect, loadPlaywright, serveApp } from '../e2e/lib/harness.mjs';
import { timeEdits } from '../e2e/lib/fair-edits.mjs';
import { load, loadStatus, machine } from '../../crates/wdm-fair/js/bench-report.mjs';
import { requests, storeBytes, summary, workerRuns } from './perf-samples.mjs';

async function measureFair(page) {
	await page.locator('[data-testid=run-status][data-status=ready]').waitFor({ timeout: 120_000 });
	await page.locator('[data-testid=headline][data-scenario=ssp245][data-edited=false]').waitFor();
	const worker = {};
	for (const [name, request] of Object.entries(requests)) {
		console.log('Measuring FaIR in the worker,', name);
		const timings = await page.evaluate(workerRuns, request);
		worker[name] = Object.fromEntries(Object.entries(timings).map(([metric, samples]) => [metric, summary(samples, 20)]));
	}
	console.log('Measuring twenty methane edits');
	const editMs = summary(await page.evaluate(timeEdits), 20);
	return { scenario: 'ssp245', members: 841, requests, worker, editMs };
}

async function measureStores(page) {
	await page.getByTestId('boot-status').filter({ hasText: 'Runtime ready.' }).waitFor({ timeout: 120_000 });
	return storeBytes(await page.evaluate(async () => {
		const runtime = globalThis.__wdm.constellation;
		await runtime.refresh();
		const { stores, workers } = runtime.snapshot();
		return { stores, workers };
	}));
}

async function measureGlobe(page) {
	await page.getByTestId('perf-start').click({ timeout: 120_000 });
	const result = page.getByTestId('perf-result');
	await result.waitFor({ timeout: 300_000 });
	const globe = JSON.parse(await result.getAttribute('data-result'));
	expect(globe?.status === 'measured' || globe?.status === 'refused', globe?.reason ?? 'Missing frame report');
	console.log(globe.reason ?? JSON.stringify(globe.motions, null, 2));
	return {
		...await page.evaluate(() => ({
			window: { width: innerWidth, height: innerHeight },
			devicePixelRatio
		})),
		...globe
	};
}

const { chromium } = loadPlaywright();
const headless = process.argv.includes('--headless');
buildApp();
const server = await serveApp();
let browser;
try {
	browser = await chromium.launch({ headless });
	// Keep the real screen density and use a fresh profile for each reading.
	async function visit(path, measure) {
		const page = await browser.newPage({ viewport: null });
		const errors = [];
		page.on('pageerror', (e) => errors.push(e.message));
		try {
			await page.goto(server.url + path, { timeout: 120_000 });
			await page.bringToFront();
			const result = await measure(page);
			expect(!errors.length, errors.join('\n'));
			return result;
		} finally {
			await page.close();
		}
	}

	const host = machine(join(appDir, '..'));
	const loadBefore = load();
	const fair = await visit('fair', measureFair);
	console.log('Measuring store workers in three fresh browser profiles');
	const memory = [];
	for (let i = 0; i < 3; i++) memory.push(await visit('stores', measureStores));
	const wasmBytes = Object.fromEntries(['reference', 'workspace'].map((id) => [id, summary(memory.map((row) => row[id]), 3)]));
	console.log('Measuring the warming map');
	const globe = await visit('globe?perf', measureGlobe);
	const loadAfter = load();
	const status = loadStatus(loadBefore, loadAfter, host.effectiveCores);
	const result = {
		...host, browser: 'Chromium ' + browser.version(), headless, loadBefore, loadAfter, loadStatus: status,
		diagnosticOnly: headless || status !== 'accepted' || !host.commit || !host.trackedFilesClean,
		fair, wasmBytes, globe
	};
	const path = join(appDir, 'perf-' + host.date.replaceAll(':', '-') + '.json');
	writeFileSync(path, JSON.stringify(result, null, 2) + '\n', { flag: 'wx' });
	console.log('Load:', status, result.diagnosticOnly ? '(diagnostic run only)' : '');
	console.log('Report:', path);
} finally {
	await browser?.close();
	await server.stop();
}
