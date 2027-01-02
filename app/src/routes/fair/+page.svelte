<!-- The FaIR explorer. Its parts are in lib/fair-explorer. -->
<script lang="ts">
	import DomainWarning from '../../lib/models/fair/DomainWarning.svelte';
	import { onMount } from 'svelte';
	import CompareView from '../../lib/fair-explorer/CompareView.svelte';
	import ConcentrationView from '../../lib/fair-explorer/ConcentrationView.svelte';
	import EmissionsEditor from '../../lib/fair-explorer/EmissionsEditor.svelte';
	import { explorer, memberWarming, message } from '../../lib/fair-explorer/explorer.svelte';
	import ForcingView from '../../lib/fair-explorer/ForcingView.svelte';
	import { isEdited } from '../../lib/fair-explorer/pathway';
	import SensitivityView from '../../lib/fair-explorer/SensitivityView.svelte';
	import { memberDifference, periodPercentiles } from '../../lib/fair-explorer/statistics';
	import WarmingView from '../../lib/fair-explorer/WarmingView.svelte';
	import { LineagePanel } from '../../lib/lineage';
	import { fairService, periodSummary, valueAt, type FairRun } from '../../lib/models/fair';
	import { clampYear, runRegistry, session } from '../../lib/session';
	import TimeScrubber from '../../lib/session/TimeScrubber.svelte';

	const lab = explorer();
	const { year } = session();
	const registry = runRegistry();
	const { revision } = registry;

	const VIEWS = [
		{ id: 'warming', label: 'Warming' },
		{ id: 'concentrations', label: 'Concentrations and forcing' },
		{ id: 'forcing', label: 'What drives it' },
		{ id: 'sensitivity', label: 'Sensitivity' },
		{ id: 'compare', label: 'Compare' }
	] as const;
	let view = $state<(typeof VIEWS)[number]['id']>('warming');
	let horizon = $state(2100);
	let pinned = $state.raw<{ run: FairRun; label: string } | null>(null);
	let pinError = $state('');

	const shown = $derived(lab.shown);
	const run = $derived(shown?.run ?? null);
	const warming = $derived(run && periodSummary(run, 'warming', 2081, 2100));
	const number = (value: number) => value.toFixed(2).replace('-', '−');

	const marked = $derived(clampYear($year, 1850, horizon));
	const valueText = $derived(
		run && view === 'warming'
			? `Start of ${marked}, ${number(valueAt(run, 'warming', marked))} °C median warming above 1850–1900`
			: `Year ${marked}`
	);

	/** What the edits do to each member's warming, against the scenario without them. */
	const change = $derived.by(() => {
		if (!shown || !isEdited(shown.pathway) || !lab.reference || lab.reference.inputs.scenario !== shown.pathway.scenario) return null;
		const [own, base] = [memberWarming(shown.run), memberWarming(lab.reference)];
		return own && base ? (periodPercentiles(memberDifference(own, base), 2081, 2100, [5, 50, 95]) as [number, number, number]) : null;
	});

	// The record can change after it was made: one waiting for another tab to let go of the workspace is stored at last, or the store turns out to have the same run, or the visitor removed it on /runs.
	$effect(() => {
		const known = $revision > 0 ? lab.recorded : null;
		if (!known) return;
		void registry.get(known.record.id).then(
			(record) => {
				if (lab.recorded !== known) return;
				if (!record) lab.forget(known.record);
				else if (record.stored !== known.record.stored) lab.recorded = { ...known, record };
			},
			() => {}
		);
	});

	onMount(() => {
		// A handle for the browser console and for the end-to-end checks.
		Object.assign(((globalThis as { __wdm?: Record<string, unknown> }).__wdm ??= {}), { fair: fairService(), session: session(), runs: registry });
		return lab.start();
	});

	async function pin() {
		if (!shown) return;
		const { run } = shown;
		const label = lab.label(shown.pathway);
		pinError = '';
		try {
			await lab.pin(label);
			if (!lab.recordError) pinned = { run, label };
		} catch (err) {
			pinError = message(err);
		}
	}

	/** Arrow keys move between tabs, as the ARIA pattern for tabs has it. */
	function moveTab(event: KeyboardEvent) {
		const at = VIEWS.findIndex((v) => v.id === view);
		const to = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: VIEWS.length - 1 }[event.key];
		if (to === undefined) return;
		event.preventDefault();
		view = VIEWS[(to + VIEWS.length) % VIEWS.length]!.id;
		document.getElementById(`tab-${view}`)?.focus();
	}
</script>

<main>
	<h1>Warming under an emissions scenario</h1>
	<p>
		The FaIR climate model runs here, in this tab: every member of its calibrated ensemble, from 1750 to 2300. Pick a scenario or change its emissions, and see
		what follows.
	</p>

	<div class="controls">
		<label class="field">
			Scenario
			<select value={lab.pathway.scenario} onchange={(event) => lab.choose(event.currentTarget.value)} disabled={!lab.info} data-testid="scenario">
				{#each lab.info?.scenarios ?? [] as scenario (scenario.id)}
					<option value={scenario.id}>{scenario.label}</option>
				{/each}
			</select>
		</label>
		<label class="field">
			Show until
			<select bind:value={horizon} data-testid="horizon">
				<option value={2100}>2100</option>
				<option value={2300}>2300</option>
			</select>
		</label>
		<label class="check">
			<input type="checkbox" checked={lab.pathway.internalVariability} onchange={(e) => lab.set({ ...lab.pathway, internalVariability: e.currentTarget.checked })} data-testid="variability" />
			Natural variability
		</label>
		<button type="button" onclick={pin} disabled={!shown || lab.stale} data-testid="pin">Pin this run</button>
	</div>

	<p class="status" role="status" data-testid="run-status" data-status={lab.error ? 'failed' : lab.stale ? 'running' : 'ready'}>
		{#if lab.error}
			<!-- The alert below says why. -->
		{:else if lab.stale}
			Running the ensemble…{shown ? ' The numbers below are still the previous run’s.' : ''}
		{:else if run}
			{run.inputs.members.count} members in {Math.round(run.timing.totalMs)} ms. {pinned?.run === run ? `Pinned: ${pinned.label}.` : ''}
		{/if}
	</p>
	{#if lab.error}<p class="error" role="alert">The model could not run: {lab.error}</p>{/if}
	{#if pinError}<p class="error" role="alert">The run could not be pinned: {pinError}</p>{/if}

	<div class="columns">
		<div class="editor"><EmissionsEditor /></div>

		<div class="results">
			{#if run && shown && warming}
				<div class={{ stale: lab.stale }}>
					<DomainWarning {run} />
					<p class="headline" data-testid="headline" data-scenario={run.inputs.scenario} data-edited={run.inputs.edits.length > 0}>
						Median warming <strong><span data-testid="p50">{number(warming(50))}</span> °C</strong>
						in 2081–2100 under {lab.label(shown.pathway)}; 5–95% range
						<span data-testid="p5">{number(warming(5))}</span> to <span data-testid="p95">{number(warming(95))}</span> °C.
					</p>
					{#if change}
						<p data-testid="effect">
							The edits change warming by <strong><span data-testid="effect-p50">{number(change[1])}</span> °C</strong>
							({number(change[0])} to {number(change[2])}), comparing each member with itself.
						</p>
					{/if}
					{#if run.inputs.scenario === 'ssp585'}
						<p class="hint">SSP5-8.5 is a stress test, not business as usual: its emissions are now widely judged implausible (as of 2026).</p>
					{/if}
				</div>
			{/if}

			<TimeScrubber first={1850} last={horizon} disabled={!run} {valueText} />

			<div role="tablist" aria-label="Views" tabindex="-1" onkeydown={moveTab}>
				{#each VIEWS as { id, label } (id)}
					<button type="button" role="tab" id="tab-{id}" aria-selected={view === id} aria-controls="panel" tabindex={view === id ? 0 : -1} onclick={() => (view = id)} data-testid="tab-{id}">{label}</button>
				{/each}
			</div>
			<div role="tabpanel" id="panel" aria-labelledby="tab-{view}" class={{ stale: lab.stale && (view === 'warming' || view === 'sensitivity') }}>
				{#if view === 'warming'}<WarmingView {horizon} />
				{:else if view === 'concentrations'}<ConcentrationView {horizon} />
				{:else if view === 'forcing'}<ForcingView {horizon} />
				{:else if view === 'sensitivity'}<SensitivityView {horizon} />
				{:else}<CompareView {horizon} />{/if}
			</div>
			{#if horizon === 2300}
				<p class="hint">After 2100 the scenarios follow simple extensions that take CO₂ emissions to zero by 2250. They are assumptions, not projections of society.</p>
			{/if}
		</div>
	</div>

	{#if run}
		<p class="hint">
			Emulated by {run.model.description}, with the scenarios' emissions adjusted to observations up to 2022. Emissions and calibration: Smith (2024),
			<a href="https://doi.org/10.5281/zenodo.10566813">doi:10.5281/zenodo.10566813</a>. See Data and licences for the terms of the calibration and emissions files. The model knows only global means: no regions, no weather, no
			tipping elements.
		</p>
	{/if}
	<p class="hint">
		For mitigation pathways assessed by IPCC Working Group III, see the
		<a href="https://doi.org/10.5281/zenodo.7197970">AR6 Scenarios Database</a>.
		Those pathways are separate from the scenarios you can run here.
	</p>
	{#if lab.recordError}
		<p class="error" role="alert">The run could not be recorded: {lab.recordError}</p>
	{:else if lab.recorded && lab.recorded.run === run}
		<p class="hint" data-testid="recorded" data-run={lab.recorded.record.id} data-stored={lab.recorded.record.stored}>
			{lab.recorded.record.stored
				? 'Recorded in this browser’s workspace store, with the model version and data checksums.'
				: 'Not recorded yet: the workspace store is in use by another tab or still starting. It will be recorded when the store is free.'}
		</p>
	{/if}
	{#if run}<LineagePanel of="this run" recording={{ record: lab.recorded?.run === run ? lab.recorded.record : null, error: lab.recordError }} />{/if}
</main>

<style>
	main {
		max-width: 88rem;
	}
	.columns {
		display: grid;
		gap: var(--space-5);
	}
	.columns > * {
		min-width: 0;
	}
	@media (min-width: 62rem) {
		.columns {
			grid-template-columns: 25rem minmax(0, 1fr);
		}
	}
	.headline {
		margin-top: 0;
		font-size: var(--text-lg);
	}
	.stale {
		opacity: 0.55;
	}
	.check {
		display: inline-flex;
		gap: var(--space-2);
		align-items: center;
		padding-bottom: 0.4rem;
		font-size: var(--text-sm);
	}
	[role='tablist'] {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-1);
		margin: var(--space-4) 0;
		border-bottom: 1px solid var(--border);
	}
	[role='tab'] {
		border-color: transparent;
		border-bottom: 3px solid transparent;
		border-radius: 0;
	}
	[role='tab'][aria-selected='true'] {
		border-bottom-color: var(--accent);
		font-weight: 600;
	}
</style>
