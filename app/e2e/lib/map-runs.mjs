// The warming map's default run in a fresh browser profile.
import { expect } from './harness.mjs';

// A temporary id can be visible while this tab waits for the workspace.
// waitForFunction tests a Promise for truthiness before it resolves. Wait on
// the recorder's state in the page, then check the actual registry as well.
export async function savedId(page) {
	const saved = page.locator('[data-testid=run-id][data-stored=true]');
	await saved.waitFor({ state: 'attached' });
	const id = await saved.textContent();
	const stored = await page.evaluate(async (id) => {
		const { available, runs } = await globalThis.__wdm.globe.runs.list();
		return available && runs.some((r) => r.id === id && r.stored);
	}, id);
	expect(stored && id, 'the displayed run is missing from the store');
	return id;
}

// Keep inputs, pins, results and error messages out of the diagnostic.
export function savedRecord(page, id) {
	return page.evaluate(async (id) => {
		const r = await globalThis.__wdm.globe.runs.get(id);
		if (r == null) return null;
		return {
			id: r.id, stored: r.stored, inputsHash: r.inputsHash,
			summary: Array.isArray(r.summary) ? r.summary.map((s) => s.name) : null,
			scenario: { id: r.scenario?.id }, model: { crate: r.model.crate }
		};
	}, id);
}

async function report(page, before, displayed) {
	const id = displayed ?? await page.evaluate(() => document.querySelector('[data-testid=run-id]')?.textContent ?? null).catch(() => null);
	const old = await savedRecord(page, before.id).catch(() => undefined);
	const current = id === before.id ? old : id && await savedRecord(page, id).catch(() => undefined);
	const count = (hash) => page.evaluate(async (inputsHash) => {
		const { runs, available } = await globalThis.__wdm.globe.runs.list({ inputsHash });
		return available ? runs.filter((r) => r.stored).length : null;
	}, hash).catch(() => null);
	const sameHash = current ? current.inputsHash === before.inputsHash : null;
	const originalCount = await count(before.inputsHash);
	return JSON.stringify({
		before: { id: before.id, summary: before.summary, storedForHash: originalCount },
		after: {
			id, summary: current?.summary ?? null,
			storedForHash: sameHash ? originalCount : current ? await count(current.inputsHash) : null
		},
		sameHash,
		originalStillStored: old === undefined ? null : old?.id === before.id && old.stored,
		originalSummaryNow: old?.summary ?? null
	});
}

async function onlyRecord(page, before, stage, wholeProfile = false) {
	const { available, runs } = await page.evaluate(async (inputsHash) => {
		const { available, runs } = await globalThis.__wdm.globe.runs.list({ inputsHash });
		return { available, runs: runs.map(({ id, stored }) => ({ id, stored })) };
	}, wholeProfile ? null : before.inputsHash).catch(() => ({ available: false, runs: [] }));
	const unique = available && runs.length === 1 && runs[0].id === before.id && runs[0].stored;
	expect(unique, unique ? '' : `${stage} ${JSON.stringify({ available, runs })} ${await report(page, before)}`);
}

export async function checkReload(page, before, settled) {
	let id;
	try {
		await settled(page);
		id = await savedId(page);
	} catch (cause) {
		throw new Error(`no saved run displayed on reload ${await report(page, before)}`, { cause });
	}
	expect(id === before.id, id === before.id ? '' : `the stored id changed ${await report(page, before, id)}`);
	await onlyRecord(page, before, 'after reload');
}

// Hold the old worker's real OPFS handles until the new one has tried to open
// the workspace. Listen for the engine's reply without changing any messages.
function delayWorkspaceRelease() {
	const NativeWorker = Worker;
	let old, locked = false;
	globalThis.Worker = class extends NativeWorker {
		constructor(url, options) {
			super(url, options);
			if (options?.name !== 'store-host:workspace') return;
			if (!old) {
				old = this;
				return;
			}
			this.addEventListener('message', ({ data }) => {
				if (data.error?.kind === 'host' && /storage locked|NoModificationAllowed/i.test(data.error.message)) {
					locked = true;
					NativeWorker.prototype.terminate.call(old);
				}
			});
		}
	};
	globalThis.restartWithFilesHeld = async () => {
		let stopped = false;
		old.terminate = () => { stopped = true; };
		try {
			await globalThis.__wdm.globe.runs.runtime.restartWorker('workspace');
			return stopped && locked;
		} finally {
			globalThis.Worker = NativeWorker;
			NativeWorker.prototype.terminate.call(old);
		}
	};
}

export async function gatedReload({ open, newContext, settled }) {
	const context = await newContext();
	const { promise: held, resolve: release } = Promise.withResolvers();
	try {
		const page = await open('globe', { context });
		await settled(page);
		const id = await savedId(page);
		const before = await savedRecord(page, id);
		expect(before?.id === id && before.stored && before.scenario.id === 'ssp245' && before.model.crate === 'wdm-fair', 'the original run was not saved');
		const takeOver = async () => {
			const tab = await open('runs', { context });
			await tab.getByTestId('take-over').click();
			await tab.locator(`[data-testid=runs] tr[data-run="${before.id}"][data-stored=true]`).waitFor();
			return tab;
		};
		const owner = await takeOver();

		const scenario = /\/emissions_ssp245\.csv$/;
		await context.route(scenario, async (route) => {
			await held;
			await route.continue();
		});
		await page.addInitScript(delayWorkspaceRelease);
		await Promise.all([context.waitForEvent('request', { predicate: (req) => scenario.test(req.url()), timeout: 60_000 }), page.reload()]);
		await page.waitForFunction(() => globalThis.__wdm?.globe?.session.current.get().status === 'running');
		const available = await page.evaluate(async () => (await globalThis.__wdm.globe.runs.list()).available);
		expect(!available, 'the map has the workspace while Runs owns it');
		await owner.close();
		await page.waitForFunction(() =>
			globalThis.__wdm.globe.runs.runtime.snapshot().stores.some((s) => s.name === 'workspace' && s.status === 'ready'),
			null, { timeout: 60_000 });
		await onlyRecord(page, before, 'after handoff', true);
		expect(await page.evaluate(() => globalThis.restartWithFilesHeld()), 'the replacement never encountered the held workspace');
		await onlyRecord(page, before, 'after replacement', true);
		expect(await page.evaluate(() => globalThis.__wdm.globe.session.current.get().status === 'running'), 'the model finished before release');
		// Make the map finish with a temporary id. After the handoff the
		// recorder must follow that id to the original one in the store.
		const other = await takeOver();
		release();
		await settled(page);
		const pending = page.locator('[data-testid=run-id][data-stored=false]');
		await pending.waitFor({ state: 'attached' });
		const temp = await pending.textContent();
		expect(temp && temp !== before.id, 'expected a temporary run while the other tab owns the store');
		await other.close();
		await checkReload(page, before, settled);
		await onlyRecord(page, before, 'all runs in fresh profile', true);
		return `run ${before.id.slice(0, 8)} through handoff, locked files and reload`;
	} finally {
		release();
		await context.close();
	}
}
