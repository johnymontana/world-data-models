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
	import { compareYears, latestDecade, onSharedYears, periodMean, span, spread, type Aligned } from './series';

	interface IndicatorData {
		datasets: Aligned[];
		headline: Aligned[];
	}
	interface Props {
		temperature?: IndicatorData;
		co2?: IndicatorData;
	}
	let { temperature = { datasets: [], headline: [] }, co2 = { datasets: [], headline: [] } }: Props = $props();

	// Draw IGCC beside the CO₂ headline, but leave out the single site on Mauna Loa.
	const globalCo2 = $derived(co2.datasets.filter((d) => co2.headline.includes(d) || d.info.id === 'co2-igcc'));
	const CALIBRATED_THROUGH = 2022;
	// A complete CO₂ year can arrive before that year's temperature.
	const YEARS = $derived({ from: 1850, to: onSharedYears([...temperature.datasets, ...globalCo2]).years.at(-1)! });
	let run = $state.raw<FairRun | null>(null);
	let error = $state('');

	const recorded = recorder();
	const { recording } = recorded;

	onMount(() => {
		// A handle for the browser console and for the end-to-end checks.
		const handle = ((globalThis as { __wdm?: Record<string, unknown> }).__wdm ??= {});
		handle.observations = { runs: runRegistry(), recorded: () => $recording.record };
		let gone = false;
		const decades = [latestDecade(temperature.headline), latestDecade(co2.headline)].filter((d) => d !== null);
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

	const show = fixed(2);
	const ppm = fixed(1);

	const lines = (datasets: Aligned[], all: Aligned[]) =>
		datasets.map((d) => {
			const rows = d.rows.filter((r) => r.complete && r.year >= YEARS.from);
			return { label: d.info.title, x: rows.map((r) => r.year), y: rows.map((r) => r.value), colour: seriesColour(all.indexOf(d) + 2) };
		});
	const compare = (datasets: Aligned[], id: 'warming' | 'concentration:CO2') => {
		const decade = latestDecade(datasets);
		if (!decade) return null;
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
		ocean heat and CO₂ concentration up to {CALIBRATED_THROUGH} (<a href="https://doi.org/10.5194/gmd-17-8569-2024">Smith et al. 2024</a>).
		The years since then give us a separate check.
	</p>
	{#if error}
		<p class="error" role="alert">The model could not run: {error}</p>
	{/if}
	<p class={run ? 'visually-hidden' : 'status'} role="status" data-testid="model-status" data-status={error ? 'failed' : run ? 'ready' : 'running'}>{#if !run && !error}Running the ensemble…{:else if run}The model has run.{/if}</p>

	{#if run}
		{const warming = $derived(annualPlume(run, 'warming', YEARS))}
		{const t = $derived(compare(temperature.headline, 'warming'))}
		{const carbon = $derived(annualPlume(run, 'concentration:CO2', YEARS))}
		{const c = $derived(compare(co2.headline, 'concentration:CO2'))}
		{const annual = $derived(compareYears(co2.headline, carbon, CALIBRATED_THROUGH))}
		{#if t}
			<p data-testid="comparison-datasets">
				To keep this comparison consistent over time, we use {temperature.headline.map((d) => d.info.title).join(', ')}.
				The temperature headline above includes a wider set of records when available.
			</p>
			<p data-testid="model-temperature">
				Warming in {span(t.decade)}: model median <strong><span data-testid="model-p50">{show(t.model(50))}</span> °C</strong>, 5–95% of members
				<span data-testid="model-p5">{show(t.model(5))}</span> to <span data-testid="model-p95">{show(t.model(95))}</span> °C.
				{#if t.observed}
					Observed: <strong><span data-testid="observed-decade">{show(t.observed.mean)}</span> °C</strong>{#if t.observed.datasets.length > 1}, datasets
						<span data-testid="observed-decade-low">{show(t.observed.low)}</span> to <span data-testid="observed-decade-high">{show(t.observed.high)}</span> °C.
						<span data-testid="inside">{t.inside}</span> of {t.observed.datasets.length} datasets lie inside the model’s range.
					{:else}, {t.inside ? 'inside' : 'outside'} the model’s range.{/if}
				{/if}
			</p>
			<PlumeChart
				title="Global warming: FaIR and observations"
				unit="°C above 1850–1900"
				x={warming.years}
				median={warming.p50}
				medianLabel="FaIR median"
				bands={bands(warming)}
				series={lines(temperature.headline, temperature.datasets)}
			/>
			<p class="hint">
				The model has no El Niño, no weather and no other year-to-year variability, so observed years should scatter around it. Its dips follow volcanic
				eruptions. Its range is uncertainty in the forced response, not a range for single years.
			</p>
		{/if}
		{#if c}
			<p data-testid="model-co2">
				For CO₂ in {span(c.decade)}, the model median is <strong><span data-testid="model-co2-p50">{ppm(c.model(50))}</span> ppm</strong>.
				The 5–95% range spans <span data-testid="model-co2-p5">{ppm(c.model(5))}</span> to <span data-testid="model-co2-p95">{ppm(c.model(95))}</span> ppm.
				{#if c.observed}
					NOAA’s observed ten-year global mean of <strong><span data-testid="observed-co2">{ppm(c.observed.mean)}</span> ppm</strong>
					lies <span data-testid="co2-position">{c.inside ? 'inside' : 'outside'}</span> that range.
				{/if}
				{#if annual.outside.length}
					After {CALIBRATED_THROUGH}, NOAA’s global mean fell outside the model’s annual 5–95% range in {annual.outside.length}
					complete {annual.outside.length === 1 ? 'year' : 'years'} (<span data-testid="co2-outside-years">{annual.outside.join(', ')}</span>).
				{:else if annual.compared}
					Of the complete years after {CALIBRATED_THROUGH}, <span data-testid="co2-outside-years">none</span> had a NOAA global mean outside the model’s annual 5–95% range.
				{:else}
					No complete years after {CALIBRATED_THROUGH} are available for comparison.
				{/if}
			</p>
		{/if}
		{#if globalCo2.length}
			<PlumeChart
				title="CO₂ concentration: FaIR and observations"
				unit="ppm"
				x={carbon.years}
				median={carbon.p50}
				medianLabel="FaIR median"
				bands={bands(carbon)}
				series={lines(globalCo2, co2.datasets)}
				format={ppm}
				zero={false}
			/>
		{/if}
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
