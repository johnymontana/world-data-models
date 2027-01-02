<!-- The run registry: what was run in this browser, with everything each run rests on. -->
<script lang="ts">
	import { onMount, tick } from 'svelte';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { loadTrace } from '../../lib/lineage/load';
	import { exportRun } from '../../lib/lineage/export';
	import RunTrace from '../../lib/lineage/RunTrace.svelte';
	import { recordedWarning } from '../../lib/models/fair/describe';
	import DomainWarning from '../../lib/models/fair/DomainWarning.svelte';
	import { download } from '../../lib/observations/download';
	import { sharedConstellation } from '../../lib/runtime/shared';
	import { runRegistry, type RecordedRun, type RunKinds, type RunList } from '../../lib/session';

	const PAGE = 50;
	const MODELS: Record<string, string> = { fair: 'FaIR', 'budyko-ebm': 'Energy balance by latitude', 'two-layer-ebm': 'Two-layer energy balance' };

	const registry = runRegistry();
	const { revision } = registry;
	let scenario = $state('');
	let model = $state('');
	let limit = $state(PAGE);
	let list = $state.raw<RunList | null>(null);
	let kinds = $state.raw<RunKinds>({ total: 0, scenarios: [], models: [] });
	/** Another tab has the store, and can be asked for it. */
	let elsewhere = $state(false);
	let error = $state('');
	let announcement = $state('');
	let asking = $state.raw<RecordedRun | null>(null);
	let dialog = $state<HTMLDialogElement>();
	let heading = $state<HTMLHeadingElement>();
	let detail = $state<HTMLHeadingElement>();

	const message = (err: unknown) => (err instanceof Error ? err.message : String(err));
	const modelName = (m: { crate: string; name?: string | undefined }) => MODELS[m.name ?? ''] ?? m.name ?? m.crate;
	const when = (run: RecordedRun) => new Date(run.recordedAt).toLocaleString('en-GB');
	const value = (v: number) => String(Number(v.toPrecision(4))).replace('-', '−');
	/** The number that stands for the run in the list: a median if there is one. */
	const main = (run: RecordedRun) => run.summary.find((s) => s.name.endsWith(' p50')) ?? run.summary[0];
	const describe = (run: RecordedRun) => `${modelName(run.model)}${run.scenario ? `, ${run.scenario.label}` : ''}, ${when(run)}`;

	$effect(() => {
		void $revision;
		let current = true;
		const filter = { limit: limit + 1, ...(scenario && { scenario }), ...(model && { model }) };
		Promise.all([registry.list(filter), registry.kinds()]).then(
			([runs, found]) => {
				if (!current) return;
				[list, kinds, error] = [runs, found, ''];
				// The last run of a kind was removed: its choice is gone from the lists.
				if (scenario && !found.scenarios.some((s) => s.id === scenario)) scenario = '';
				if (model && !found.models.some((m) => m.name === model)) model = '';
			},
			(err: unknown) => {
				if (current) error = message(err);
			}
		);
		return () => (current = false);
	});
	const rows = $derived(list?.runs.slice(0, limit) ?? []);

	// The address says which run is open, so that a panel elsewhere can lead here.
	const openId = $derived(page.url.hash.slice(1));
	let opened = $state.raw<RecordedRun | null>(null);
	let openError = $state('');
	$effect(() => {
		void $revision;
		const id = openId;
		let current = true;
		openError = '';
		if (!id) {
			opened = null;
			return;
		}
		registry.get(id).then(
			async (run) => {
				if (!current) return;
				// It waited here, and the store turned out to have the same run.
				if (run && run.id !== id) return void goto(`#${run.id}`, { replace: true, reset: false });
				const isNew = opened?.id !== run?.id;
				opened = run;
				if (!run) openError = 'This run is not in the registry. It was removed, or made in another browser.';
				await tick();
				if (run && isNew) detail?.focus();
			},
			(err: unknown) => {
				if (!current) return;
				opened = null;
				openError = `The run could not be read: ${message(err)}`;
			}
		);
		return () => (current = false);
	});

	onMount(() => {
		// A handle for the browser console and for the end-to-end checks.
		((globalThis as { __wdm?: Record<string, unknown> }).__wdm ??= {}).runs = registry;
		return sharedConstellation().subscribe(({ stores }) => (elsewhere = stores.find((s) => s.name === 'workspace')?.status === 'owned-elsewhere'));
	});

	function askOrRemove(run: RecordedRun) {
		if (!run.pin) return void remove(run);
		asking = run;
		dialog?.showModal();
	}

	async function remove(run: RecordedRun) {
		dialog?.close();
		error = '';
		try {
			await registry.remove(run.id);
			announcement = `Removed: ${describe(run)}.`;
			// The button that had the focus is gone with its row.
			heading?.focus();
		} catch (err) {
			error = `The run could not be removed: ${message(err)}`;
		}
	}

	async function save(run: RecordedRun) {
		error = '';
		try {
			const trace = await loadTrace(run.id);
			if (trace) download(`run-${run.id}.json`, exportRun(trace), 'application/json');
		} catch (err) {
			error = `The run could not be exported: ${message(err)}`;
		}
	}
</script>

<main>
	<h1 bind:this={heading} tabindex="-1">Recorded runs</h1>
	<p>
		Pages that run a climate model record the run you settle on: its inputs, the exact version of the model and the data, and the main results. The same run made again
		is not recorded twice. The record is kept in this browser and is sent nowhere. Time series are not kept: the model makes them again from the inputs.
	</p>
	<p data-testid="not-recording">
		<a href={resolve('/degree-days')}>Degree days</a> calculates sums from live data without running a model, so those results have no record here.
		The extra runs behind comparisons and sensitivity views on the <a href={resolve('/fair')}>FaIR page</a> are also left out.
	</p>

	{#if error}<p class="error" role="alert">{error}</p>{/if}
	<p class="status" role="status" data-testid="announcement">{announcement}</p>

	{#if list && !list.available}
		<p data-testid="unavailable">
			<strong>The recorded runs cannot be read now.</strong> They are kept in a store that one tab at a time can use: {list.reason}
			{rows.length > 0 ? 'Below are only the runs of this tab that still wait to be stored.' : 'No run of this tab is waiting to be stored.'}
			{#if elsewhere}<button type="button" onclick={() => sharedConstellation().takeOver('workspace')} data-testid="take-over">Take over here</button>{/if}
		</p>
	{/if}

	<div class="controls">
		<label class="field">
			Scenario
			<select bind:value={scenario} data-testid="filter-scenario">
				<option value="">All</option>
				{#each kinds.scenarios as { id, label } (id)}<option value={id}>{label}</option>{/each}
			</select>
		</label>
		<label class="field">
			Model
			<select bind:value={model} data-testid="filter-model">
				<option value="">All</option>
				{#each kinds.models as m (`${m.crate} ${m.name}`)}{#if m.name}<option value={m.name}>{modelName(m)}</option>{/if}{/each}
			</select>
		</label>
	</div>

	{#if !list}
		{#if !error}<p role="status">Opening the store…</p>{/if}
	{:else if rows.length === 0}
		<p data-testid="empty">{scenario || model ? 'No run matches both choices.' : list.available ? 'Nothing is recorded yet. Run a model on one of the other pages and come back.' : ''}</p>
	{:else}
		<div class="scroll">
			<table data-testid="runs">
				<caption>Newest first. {rows.length} of {kinds.total} runs.</caption>
				<thead>
					<tr><th scope="col">Recorded</th><th scope="col">Model</th><th scope="col">Scenario</th><th scope="col">Main result</th><th scope="col">Pinned as</th><th scope="col">Actions</th></tr>
				</thead>
				<tbody>
					{#each rows as run (run.id)}
						{const result = $derived(main(run))}
						{const warning = $derived(recordedWarning(run))}
						<tr data-run={run.id} data-stored={run.stored} aria-current={run.id === openId ? 'true' : undefined}>
							<th scope="row">{when(run)}{run.stored ? '' : ' (not stored yet)'}</th>
							<td>{modelName(run.model)} <span class="hint">{run.model.version}</span></td>
							<td>{run.scenario?.label ?? 'none'}</td>
							<td>
								{#if warning}
									<strong class="error">Outside FaIR’s physical range for {warning.domain.count} members, starting in {warning.domain.firstYear}. Open for details.</strong>
								{:else if result}
									{result.name}: <span class="value">{value(result.value)}</span> {result.unit}
								{/if}
							</td>
							<td data-testid="pin-label">{run.pin?.label ?? ''}</td>
							<td class="actions">
								<a href="#{run.id}" data-testid="open" aria-label="Open {describe(run)}">Open</a>
								<button type="button" onclick={() => save(run)} data-testid="export" aria-label="Export as JSON: {describe(run)}">Export</button>
								<button type="button" onclick={() => askOrRemove(run)} data-testid="remove" aria-label="Remove {describe(run)}">Remove</button>
							</td>
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
		{#if list.runs.length > limit}<button type="button" onclick={() => (limit += PAGE)} data-testid="more">Show more</button>{/if}
	{/if}

	{#if openError}<p class="error" role="alert" data-testid="open-error">{openError}</p>{/if}
	{#if opened && opened.id === openId}
		<section aria-labelledby="open-run" data-testid="opened" data-run={opened.id}>
			<h2 id="open-run" bind:this={detail} tabindex="-1">Run <code>{opened.id}</code></h2>
			<p><a href={resolve('/runs')}>Close</a></p>
			<h3>Results</h3>
			{const warning = $derived(recordedWarning(opened))}
			{#if warning}<DomainWarning run={warning} identity={opened.id} />{/if}
			<div class="scroll">
				<table data-testid="results">
					<thead><tr><th scope="col">What</th><th scope="col" class="num">Value</th><th scope="col">Unit</th></tr></thead>
					<tbody>
						{#each opened.summary as s (s.name)}<tr><th scope="row">{s.name}</th><td class="num">{value(s.value)}</td><td>{s.unit}</td></tr>{/each}
					</tbody>
				</table>
			</div>
			<p class="hint">Rounded to four digits here. The exported file has every digit. A p and a number is a percentile of the ensemble’s members.</p>
			<h3>Where it comes from</h3>
			<div class="trace"><RunTrace run={opened.id} /></div>
		</section>
	{/if}

	<dialog bind:this={dialog} onclose={() => (asking = null)} aria-labelledby="ask" data-testid="confirm">
		{#if asking}
			{const run = $derived(asking)}
			<p id="ask">“{run.pin?.label}” is pinned. Remove it from the registry all the same? It also leaves the comparison on the FaIR page, and cannot be brought back.</p>
			<div class="controls">
				<button type="button" onclick={() => dialog?.close()} data-testid="keep">Keep it</button>
				<button type="button" onclick={() => remove(run)} data-testid="confirm-remove">Remove the pinned run</button>
			</div>
		{/if}
	</dialog>
</main>

<style>
	caption {
		padding-bottom: var(--space-2);
		text-align: left;
		color: var(--text-muted);
	}
	.value {
		font-variant-numeric: tabular-nums;
	}
	tr[aria-current] {
		background: var(--surface-raised);
	}
	.actions {
		white-space: nowrap;
	}
	h3 {
		margin: var(--space-4) 0 var(--space-1);
		font-size: var(--text-md);
	}
	h2 code {
		overflow-wrap: anywhere;
	}
	.trace {
		font-size: var(--text-sm);
	}
	dialog {
		max-width: 30rem;
		border: 1px solid var(--border-control);
		border-radius: var(--radius);
		background: var(--surface);
		color: var(--text);
	}
</style>
