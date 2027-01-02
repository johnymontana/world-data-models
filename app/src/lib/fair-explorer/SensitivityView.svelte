<!-- Which physics makes a member warm more, and what is left if some are excluded. -->
<script lang="ts">
	import { onMount } from 'svelte';
	import { fixed, PlumeChart } from '../charts';
	import { percentilesOf } from '../models/percentiles';
	import { session } from '../session';
	import { AEROSOL_PERIOD, explorer, median, memberWarming, message } from './explorer.svelte';
	import ScatterChart from './ScatterChart.svelte';
	import { bands, memberPeriodMeans, periodPercentiles, subset } from './statistics';

	const { year: sharedYear } = session();
	let { horizon }: { horizon: number } = $props();

	const lab = explorer();
	const run = $derived(lab.shown?.run);
	const number = fixed(2);

	let aerosol = $state.raw<Float64Array | null>(null);
	let error = $state('');
	onMount(() => {
		lab.presentAerosolForcing().then(
			(values) => (aerosol = values),
			(err: unknown) => (error = message(err))
		);
	});

	/** Empty fields mean no limit. */
	const open = { ecsMin: null, ecsMax: null, tcrMin: null, tcrMax: null };
	let limits = $state.raw<Record<keyof typeof open, number | null>>(open);
	const FIELDS = [
		['ecsMin', 'ECS from'],
		['ecsMax', 'ECS to'],
		['tcrMin', 'TCR from'],
		['tcrMax', 'TCR to']
	] as const;

	const members = $derived(run ? memberWarming(run) : null);
	const warming = $derived(members && memberPeriodMeans(members, 2081, 2100));
	const selected = $derived(
		run
			? Array.from(run.ecs, (ecs, m) => {
					const tcr = run.tcr[m]!;
					const { ecsMin, ecsMax, tcrMin, tcrMax } = limits;
					return ecs >= (ecsMin ?? -Infinity) && ecs <= (ecsMax ?? Infinity) && tcr >= (tcrMin ?? -Infinity) && tcr <= (tcrMax ?? Infinity);
				})
			: []
	);
	const keep = $derived(selected.flatMap((yes, m) => (yes ? [m] : [])));
	const filtered = $derived(keep.length < selected.length);
	const part = $derived(members && keep.length > 0 ? subset(members, keep) : null);
	const plume = $derived(part && bands(part, [5, 17, 50, 83, 95]));
	const summary = $derived(part && periodPercentiles(part, 2081, 2100, [5, 50, 95]));
	const whole = $derived(members && periodPercentiles(members, 2081, 2100, [5, 50, 95]));
	const range = (values: Float64Array) => percentilesOf(values, [5, 50, 95]).map(number);
</script>

{#if error}<p class="error" role="alert">The aerosol forcing could not be computed: {error}</p>{/if}
{#if run && members && warming && whole}
	<p>
		Each dot is one member. <strong>ECS</strong> is the warming once the climate has fully adjusted to doubled CO₂; here the median is {range(run.ecs)[1]} °C (5–95%:
		{range(run.ecs)[0]} to {range(run.ecs)[2]}). <strong>TCR</strong> is the warming at the moment CO₂ has doubled at 1% a year: {range(run.tcr)[1]} °C ({range(run.tcr)[0]} to
		{range(run.tcr)[2]}).
	</p>
	<div class="grid">
		<ScatterChart title="Warming against ECS" xLabel="ECS, °C" yLabel="2081–2100, °C" x={run.ecs} y={warming} {selected} />
		<ScatterChart title="Warming against TCR" xLabel="TCR, °C" yLabel="2081–2100, °C" x={run.tcr} y={warming} {selected} />
		{#if aerosol}
			<ScatterChart title="Warming against aerosol forcing" xLabel="Aerosol forcing {AEROSOL_PERIOD.from}–{AEROSOL_PERIOD.to}, W m⁻²" yLabel="2081–2100, °C" x={aerosol} y={warming} {selected} />
		{/if}
	</div>
	<p class="hint">
		Members with strongly cooling aerosols must be more sensitive to match the warming observed so far. When aerosols are cleaned up, that hidden warming
		appears. Which of ECS and TCR tells more depends on the pathway: TCR describes the response while CO₂ rises, ECS the full adjustment that takes the deep ocean centuries.
	</p>

	<h3>Keep only some members</h3>
	<div class="controls">
		{#each FIELDS as [key, label] (key)}
			<label class="field">
				{label}, °C
				<input
					type="number"
					min="0"
					max="12"
					step="0.1"
					placeholder="any"
					value={limits[key] ?? ''}
					oninput={(e) => (limits = { ...limits, [key]: Number.isFinite(e.currentTarget.valueAsNumber) ? e.currentTarget.valueAsNumber : null })}
					data-testid={key}
				/>
			</label>
		{/each}
		<button type="button" onclick={() => (limits = open)} disabled={!filtered}>Keep all</button>
	</div>
	<p role="status" data-testid="filter-status" data-kept={keep.length}>
		{#if summary}
			{keep.length} of {selected.length} members: median {number(summary[1]!)} °C in 2081–2100 (5–95%: {number(summary[0]!)} to {number(summary[2]!)}).
			{#if filtered}All members: {number(whole[1]!)} °C ({number(whole[0]!)} to {number(whole[2]!)}).{/if}
		{:else}
			No member has these values.
		{/if}
	</p>
	<p class="warning">
		<strong>For exploration only.</strong> The members were chosen together so that, as a set, they match the observed record and the assessed ranges. A part of
		the set no longer does, so the filtered range is not a projection and its percentiles are not probabilities.
	</p>
	{#if plume}
		<PlumeChart
			markerYear={$sharedYear}
			title="Warming of the selected members"
			unit="°C above 1850–1900"
			x={run.years}
			median={plume[2]!}
			bands={[
				{ label: '5–95% of selected', low: plume[0]!, high: plume[4]! },
				{ label: '17–83% of selected', low: plume[1]!, high: plume[3]! }
			]}
			series={filtered ? [{ label: 'Median of all members', x: run.years, y: median(run) }] : []}
			domain={[1850, horizon]}
			height={300}
		/>
	{/if}
{/if}

<style>
	.grid {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(100%, 17rem), 1fr));
		gap: 0 var(--space-4);
	}
	h3 {
		font-size: var(--text-md);
	}
	input {
		width: 6rem;
	}
	.warning {
		padding-left: var(--space-3);
		border-left: 4px solid var(--warning);
	}
</style>
