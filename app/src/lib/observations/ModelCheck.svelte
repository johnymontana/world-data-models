<!--
@component
The FaIR ensemble's history beside the observations it can be judged against.
-->
<script lang="ts">
	import { onMount } from 'svelte';
	import { PlumeChart, fixed, seriesColour } from '../charts';
	import { LineagePanel, recorder } from '../lineage';
	import { isAbort, periodSummary, type FairRun } from '../models/fair';
	import { describeFairRun, runRegistry } from '../session';
	import { annualPlume, historicalRun } from './model-check';
	import { latestDecade, onSharedYears, periodMean, span, spread, type Aligned } from './series';

	interface Props {
		temperature: Aligned[];
		co2: Aligned[];
	}
	let { temperature, co2 }: Props = $props();

	const YEARS = $derived({ from: 1850, to: onSharedYears(temperature).years.at(-1)! });
	let run = $state.raw<FairRun | null>(null);
	let error = $state('');

	const recorded = recorder();
	const { recording } = recorded;

	onMount(() => {
		// A handle for the browser console and for the end-to-end checks.
		const handle = ((globalThis as { __wdm?: Record<string, unknown> }).__wdm ??= {});
		handle.observations = { runs: runRegistry(), recorded: () => $recording.record };
		let gone = false;
		const decades = [latestDecade(separate), latestDecade(globalCo2)];
		historicalRun(YEARS, decades).then(
			(result) => {
				if (gone) return;
				run = result;
				// Nothing on the page changes it. The single years are a time series, which the registry does not keep.
				recorded.settle(describeFairRun(result, { periods: decades }), 0);
			},
			(err: unknown) => {
				if (!isAbort(err)) error = err instanceof Error ? err.message : String(err);
			}
		);
		return () => {
			gone = true;
			recorded.hold();
			delete handle.observations;
		};
	});

	// A site on a mountain is not a global mean, so Mauna Loa is left out of this comparison.
	// The IGCC mean is made of datasets like these, so it is drawn in the first chart only.
	const separate = $derived(temperature.filter((d) => d.info.id !== 'temperature-igcc'));
	const globalCo2 = $derived(co2.filter((d) => d.info.id === 'co2-noaa-global' || d.info.id === 'co2-igcc'));
	const show = fixed(2);
	const ppm = fixed(1);

	const lines = (datasets: Aligned[], all: Aligned[]) =>
		datasets.map((d) => {
			const rows = d.rows.filter((r) => r.complete && r.year >= YEARS.from);
			return { label: d.info.title, x: rows.map((r) => r.year), y: rows.map((r) => r.value), colour: seriesColour(all.indexOf(d) + 2) };
		});
	const compare = (datasets: Aligned[], id: 'warming' | 'concentration:CO2') => {
		const decade = latestDecade(datasets);
		const model = periodSummary(run!, id, decade.from, decade.to);
		const observed = spread(datasets, (d) => periodMean(d.rows, decade));
		const inside = observed?.datasets.filter((d) => {
			const mean = periodMean(d.rows, decade)!;
			return mean >= model(5) && mean <= model(95);
		}).length;
		return { decade, model, observed, inside };
	};
	const bands = (p: ReturnType<typeof annualPlume>) => [
		{ label: '5–95% of members', low: p.p5, high: p.p95 },
		{ label: '17–83% of members', low: p.p17, high: p.p83 }
	];
</script>

<section id="model" aria-labelledby="model-title">
	<h2 id="model-title">The model beside the observations</h2>
	<p>
		The FaIR ensemble runs here in your tab, from emissions and the record of the sun and volcanoes. No observed temperature or CO₂
		concentration is fed in. Emissions follow the historical record to 2021 and SSP2-4.5 after it.
	</p>
	<p data-testid="emissions-note">
		Other observed concentrations did shape the emissions. The authors of the emissions file scaled N₂O and most other gases, though not CO₂ or
		methane, so that the model reproduces their concentrations observed in 2019, and worked out the early emissions of 16 halogenated gases from
		their concentrations.
	</p>
	<p data-testid="calibration-note">
		<strong>Agreement here is not independent evidence that the model is right.</strong> Its members were selected to match observed warming,
		ocean heat and CO₂ concentration up to 2022 (<a href="https://doi.org/10.5194/gmd-17-8569-2024">Smith et al. 2024</a>). A mismatch would mean
		something. So do the years after 2022, though they are still few.
	</p>
	{#if error}
		<p class="error" role="alert">The model could not run: {error}</p>
	{/if}
	<p class={run ? 'visually-hidden' : 'status'} role="status" data-testid="model-status" data-status={error ? 'failed' : run ? 'ready' : 'running'}>{#if !run && !error}Running the ensemble…{:else if run}The model has run.{/if}</p>

	{#if run}
		{const warming = $derived(annualPlume(run, 'warming', YEARS))}
		{const t = $derived(compare(separate, 'warming'))}
		{const carbon = $derived(annualPlume(run, 'concentration:CO2', YEARS))}
		{const c = $derived(compare(globalCo2, 'concentration:CO2'))}
		<p data-testid="model-temperature">
			Warming in {span(t.decade)}: model median <strong><span data-testid="model-p50">{show(t.model(50))}</span> °C</strong>, 5–95% of members
			<span data-testid="model-p5">{show(t.model(5))}</span> to <span data-testid="model-p95">{show(t.model(95))}</span> °C.
			{#if t.observed}
				Observed: <strong><span data-testid="observed-decade">{show(t.observed.mean)}</span> °C</strong>, datasets <span data-testid="observed-decade-low">{show(t.observed.low)}</span> to
				<span data-testid="observed-decade-high">{show(t.observed.high)}</span> °C.
				<span data-testid="inside">{t.inside}</span> of {t.observed.datasets.length} datasets lie inside the model’s range.
			{/if}
		</p>
		<PlumeChart
			title="Global warming: FaIR and observations"
			unit="°C above 1850–1900"
			x={warming.years}
			median={warming.p50}
			medianLabel="FaIR median"
			bands={bands(warming)}
			series={lines(separate, temperature)}
		/>
		<p class="hint">
			The model has no El Niño, no weather and no other year-to-year variability, so observed years should scatter around it. Its dips follow volcanic
			eruptions. Its range is uncertainty in the forced response, not a range for single years.
		</p>

		<p data-testid="model-co2">
			CO₂ in {span(c.decade)}: model median <strong><span data-testid="model-co2-p50">{ppm(c.model(50))}</span> ppm</strong>, 5–95% of members
			<span data-testid="model-co2-p5">{ppm(c.model(5))}</span> to <span data-testid="model-co2-p95">{ppm(c.model(95))}</span> ppm.
			{#if c.observed}Observed: <strong><span data-testid="observed-co2">{ppm(c.observed.mean)}</span> ppm</strong>, global means only.{/if}
		</p>
		<PlumeChart
			title="CO₂ concentration: FaIR and observations"
			unit="ppm"
			x={carbon.years}
			median={carbon.p50}
			medianLabel="FaIR median"
			bands={bands(carbon)}
			series={lines(globalCo2, co2)}
			format={ppm}
			zero={false}
		/>
		<p class="hint">
			{run.inputs.members.count} members of {run.model.description}. Each year is the model’s mean over that calendar year, member by member, as an observed annual mean is.
		</p>
		<LineagePanel of="the FaIR run" recording={$recording} testid="lineage-fair" />
	{/if}
</section>

<style>
	section {
		margin-top: var(--space-6);
		padding-top: var(--space-2);
		border-top: 1px solid var(--border);
	}
	h2 {
		margin-top: var(--space-4);
	}
</style>
