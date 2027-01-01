<!-- The proof page for the Phase 1 foundation. The FaIR explorer will replace it. -->
<script lang="ts">
	import { onMount } from 'svelte';
	import { PlumeChart } from '../../lib/charts';
	import { bandAt, fairService, periodSummary, type FairInfo, type FairRun } from '../../lib/models/fair';
	import { describeFairRun, runRegistry, session, type RecordedRun } from '../../lib/session';

	const { current } = session();
	const registry = runRegistry();
	const { revision } = registry;

	let info = $state.raw<FairInfo | null>(null);
	let loadError = $state('');
	let recorded = $state.raw<{ run: FairRun; record: RecordedRun } | null>(null);
	let recordError = $state('');

	const run = $derived($current.run);
	const warming = $derived(run && periodSummary(run, 'warming', 2081, 2100));
	const number = (value: number) => value.toFixed(2).replace('-', '−');

	// A run waiting for another tab to let go of the workspace: say so once it is stored.
	$effect(() => {
		const waiting = $revision > 0 ? recorded : null;
		if (!waiting || waiting.record.stored) return;
		void registry.get(waiting.record.id).then(
			(record) => {
				if (record?.stored && recorded === waiting) recorded = { ...waiting, record };
			},
			() => {}
		);
	});

	onMount(() => {
		// A handle for the browser console and for the end-to-end check.
		Object.assign(((globalThis as { __wdm?: Record<string, unknown> }).__wdm ??= {}), { fair: fairService(), session: session(), runs: registry });
		fairService().info().then(
			(value) => (info = value),
			(err: unknown) => (loadError = err instanceof Error ? err.message : String(err))
		);
		if (session().current.get().status === 'idle') void choose(session().current.get().path.scenario);
	});

	async function choose(scenario: string) {
		const result = await session().select({ scenario });
		if (!result) return;
		recordError = '';
		try {
			recorded = { run: result, record: await registry.record(describeFairRun(result)) };
		} catch (err) {
			recordError = err instanceof Error ? err.message : String(err);
		}
	}
</script>

<main>
	<h1>Warming under an emissions scenario</h1>
	<p>
		The FaIR climate model runs here, in this tab: every member of its calibrated ensemble, from 1750 to 2300. The spread between members
		is the uncertainty in how the climate responds. The emissions are taken as given.
	</p>

	<div class="controls">
		<label class="field">
			Scenario
			<select value={$current.path.scenario} onchange={(event) => choose(event.currentTarget.value)} disabled={!info} data-testid="scenario">
				{#each info?.scenarios ?? [] as scenario (scenario.id)}
					<option value={scenario.id}>{scenario.label}</option>
				{/each}
			</select>
		</label>
	</div>

	<p class="status" role="status" data-testid="run-status" data-status={$current.status}>
		{#if $current.status === 'running'}
			Running the ensemble…
		{:else if $current.status === 'ready' && run}
			{run.inputs.members.count} members in {Math.round(run.timing.totalMs)} ms.
		{/if}
	</p>
	{#if loadError || $current.error}
		<p class="error" role="alert">The model could not run: {$current.error ?? loadError}</p>
	{/if}

	{#if run && warming}
		<div class={{ stale: $current.status !== 'ready' }}>
			<p class="headline" data-testid="headline" data-scenario={run.inputs.scenario}>
				Median warming <strong><span data-testid="p50">{number(warming(50))}</span> °C</strong>
				in 2081–2100 under {run.scenario.label}; 5–95% range
				<span data-testid="p5">{number(warming(5))}</span> to <span data-testid="p95">{number(warming(95))}</span> °C.
			</p>

			<PlumeChart
				title="Global surface warming, {run.scenario.label}"
				unit="°C above 1850–1900"
				x={run.years}
				median={bandAt(run, 'warming', 50)}
				bands={[
					{ label: '5–95% of members', low: bandAt(run, 'warming', 5), high: bandAt(run, 'warming', 95) },
					{ label: '17–83% of members', low: bandAt(run, 'warming', 17), high: bandAt(run, 'warming', 83) }
				]}
				domain={[1850, 2100]}
			/>

			<p class="hint">
				Emulated by {run.model.description}. Without year-to-year natural variability. The model knows only global means: no regions, no
				weather, and no tipping elements. This calibration warms less under high emissions than the IPCC AR6 best estimates.
			</p>
		</div>
	{/if}

	{#if recordError}
		<p class="error" role="alert">The run could not be recorded: {recordError}</p>
	{:else if recorded && recorded.run === run}
		<p class="hint" data-testid="recorded" data-run={recorded.record.id} data-stored={recorded.record.stored}>
			{recorded.record.stored
				? 'Recorded in this browser’s workspace store, with the model version and data checksums.'
				: 'Not recorded yet: the workspace store is in use by another tab or still starting. It will be recorded when the store is free.'}
		</p>
	{/if}
</main>

<style>
	.headline {
		font-size: var(--text-lg);
	}
	.stale {
		opacity: 0.55;
	}
</style>
