<!-- From emissions to concentrations to total forcing. -->
<script lang="ts">
	import { fixed, PlumeChart, seriesColour } from '../charts';
	import { bandAt, type SeriesId } from '../models/fair';
	import { session } from '../session';
	import { companion, explorer } from './explorer.svelte';

	const { year: sharedYear } = session();
	let { horizon }: { horizon: number } = $props();

	const CHARTS: { id: SeriesId; title: string; colour: string; digits: number }[] = [
		{ id: 'forcing', title: 'Total effective radiative forcing', colour: seriesColour(7), digits: 2 },
		{ id: 'concentration:CO2', title: 'CO₂ concentration', colour: seriesColour(1), digits: 0 },
		{ id: 'concentration:CH4', title: 'CH₄ concentration', colour: seriesColour(2), digits: 0 },
		{ id: 'concentration:N2O', title: 'N₂O concentration', colour: seriesColour(3), digits: 0 }
	];
	const lab = explorer();
	const result = companion({ outputs: CHARTS.map((c) => c.id) }, 'concentrations');
	const run = $derived(result.run);
</script>

<p>
	Emissions add to a gas's concentration while natural sinks remove it. The concentration sets the <em>effective radiative forcing</em>: how much more energy
	the planet takes in than it gives off, before it warms in response. CO₂ stays for centuries, CH₄ for about a decade.
</p>
{#if result.error}<p class="error" role="alert">The model could not run: {result.error}</p>{/if}
{#if run}
	<div class={['grid', { stale: result.stale }]} data-testid="concentrations" data-stale={result.stale}>
		{#each CHARTS as { id, title, colour, digits } (id)}
			<PlumeChart
				markerYear={$sharedYear}
				{title}
				{colour}
				unit={id === 'forcing' ? 'W m⁻² above 1750' : run.series[id]!.unit}
				x={run.years}
				median={bandAt(run, id, 50)}
				bands={[
					{ label: '5–95%', low: bandAt(run, id, 5), high: bandAt(run, id, 95) },
					{ label: '17–83%', low: bandAt(run, id, 17), high: bandAt(run, id, 83) }
				]}
				domain={[1850, horizon]}
				height={260}
				format={fixed(digits)}
			/>
		{/each}
	</div>
	<p class="hint">
		{run.inputs.edits.length > 0 ? lab.label(lab.shown!.pathway) : run.scenario.label}. The CO₂ range is the uncertainty in how much land and ocean
		take up. N₂O barely varies between members because its lifetime is the same in all of them. The downward spikes in forcing are volcanic eruptions. The
		model leaves out abrupt releases from permafrost or wetlands beyond what the calibrated feedbacks imply.
	</p>
{:else}
	<p class="hint">Running…</p>
{/if}

<style>
	.grid {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(100%, 22rem), 1fr));
		gap: 0 var(--space-5);
	}
	.stale {
		opacity: 0.55;
	}
</style>
