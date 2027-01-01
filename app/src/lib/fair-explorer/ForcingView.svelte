<!-- What drives the warming: forcing by component, over time and in one year. -->
<script lang="ts">
	import { fixed, SeriesChart } from '../charts';
	import { bandAt, valueAt } from '../models/fair';
	import { companion, explorer } from './explorer.svelte';
	import { COMPONENTS, FORCING_OUTPUTS, forcingOf, GROUPS, SUM_OF_PARTS } from './forcing';
	import RangeChart, { type RangeRow } from './RangeChart.svelte';

	let { horizon }: { horizon: number } = $props();

	const lab = explorer();
	const result = companion({ outputs: FORCING_OUTPUTS, percentiles: [5, 50, 95] }, 'forcing');
	const run = $derived(result.run);
	const number = fixed(2);

	let wanted = $state(2050);
	const year = $derived(Math.min(wanted, horizon));

	const bars = $derived<RangeRow[]>(
		run
			? [
					...COMPONENTS.map((part): RangeRow => {
						const id = forcingOf(part);
						const group = GROUPS.find((g) => g.species.includes(part.species[0]!))!;
						return { label: part.label, mid: valueAt(run, id, year), low: valueAt(run, id, year, 5), high: valueAt(run, id, year, 95), colour: group.colour };
					}),
					{ label: 'Total', mid: valueAt(run, 'forcing', year), low: valueAt(run, 'forcing', year, 5), high: valueAt(run, 'forcing', year, 95), colour: 'var(--text)' }
				]
			: []
	);
	const sumOfMedians = $derived(bars.slice(0, -1).reduce((sum, r) => sum + r.mid, 0));
	/** Parts added member by member, against the model's own total, over every year and percentile. */
	const residual = $derived.by(() => {
		if (!run) return NaN;
		let worst = 0;
		for (const p of [5, 50, 95]) {
			const total = bandAt(run, 'forcing', p);
			bandAt(run, SUM_OF_PARTS, p).forEach((v, i) => (worst = Math.max(worst, Math.abs(v - total[i]!))));
		}
		return worst;
	});
</script>

<p>
	Forcing is the push on the climate from each cause since 1750, in watts per square metre. Greenhouse gases push towards warming; aerosols from the same
	smokestacks push back, by an uncertain amount. Temperature follows the total with a delay of years to centuries, so these bars are not shares of the warming
	in that year.
</p>
{#if result.error}<p class="error" role="alert">The model could not run: {result.error}</p>{/if}
{#if run}
	<div class={{ stale: result.stale }} data-testid="forcing" data-stale={result.stale}>
		<SeriesChart
			title="Forcing by cause, median of each, {lab.scenarioLabel(run.inputs.scenario)}{run.inputs.edits.length > 0 ? ' with edits' : ''}"
			unit="W m⁻² above 1750"
			mode="stacked-area"
			x={run.years}
			series={GROUPS.map((g) => ({ label: g.label, colour: g.colour, values: bandAt(run, forcingOf(g), 50) }))}
			domain={[1850, horizon]}
		/>
		<label class="field year">
			<span>Year: <output data-testid="forcing-year">{year}</output></span>
			<input type="range" min="1850" max={horizon} step="1" value={year} oninput={(e) => (wanted = e.currentTarget.valueAsNumber)} aria-label="Year for the forcing bars" data-testid="year" />
		</label>
		<RangeChart title="Forcing by cause at the start of {year}" unit="W m⁻² above 1750" rows={bars} />
		<p data-testid="forcing-sum">
			The medians of the parts add up to {number(sumOfMedians)} W m⁻²; the median of the total is {number(bars.at(-1)!.mid)} W m⁻². They need not be equal: the middle
			member for aerosols is not the middle member for CO₂. Within each member the parts do add up to the total; here the two agree to
			<span data-testid="residual" data-value={residual}>{residual.toExponential(0)}</span> W m⁻² in every year.
		</p>
	</div>
	<p class="hint">
		The ozone part includes ozone formed from methane and other short-lived gases. Left out: aircraft contrails, which this calibration has no term for. Solar
		and volcanic forcing are prescribed, and the volcanic part settles to zero by 2050, its long-term average: real eruptions cannot be forecast.
	</p>
{:else}
	<p class="hint">Running…</p>
{/if}

<style>
	.stale {
		opacity: 0.55;
	}
	.year {
		max-width: 30rem;
	}
</style>
