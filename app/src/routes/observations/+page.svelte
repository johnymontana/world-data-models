<script lang="ts">
	import { asset } from '$app/paths';
	import { onMount, tick } from 'svelte';
	import { fixed } from '../../lib/charts';
	import LicenceLabel from '../../lib/packs/LicenceLabel.svelte';
	import IndicatorSection from '../../lib/observations/IndicatorSection.svelte';
	import { comparisonTemperatures, headlineDatasets, INDICATORS, type Indicator } from '../../lib/observations/indicators';
	import ModelCheck from '../../lib/observations/ModelCheck.svelte';
	import { loadObservations, type Observations } from '../../lib/observations/pack';
	import { align, lastComplete, latestDecade, periodMean, span, spread, valueIn, type Aligned } from '../../lib/observations/series';

	let data = $state.raw<Observations | null>(null);
	let error = $state('');

	onMount(() => {
		// On a link from Start the browser looks for the fragment before the data arrives.
		const fragment = location.hash;
		let mounted = true;
		loadObservations(new URL(asset('model-packs/observations/manifest.json'), location.href).href).then(
			async (value) => {
				data = value;
				await tick();
				if (mounted && fragment && fragment === location.hash) document.getElementById(fragment.slice(1))?.scrollIntoView();
			},
			(err: unknown) => (error = err instanceof Error ? err.message : String(err))
		);
		return () => { mounted = false; };
	});

	const shown = $derived.by(() => {
		if (!data) return [];
		const all = data.datasets;
		return INDICATORS.flatMap((indicator) => {
			const available = all.filter((d) => d.info.indicator === indicator.id);
			if (!available.length) return [];
			const datasets = align(available, indicator.alignment);
			const unaligned = available.filter((d) => !datasets.some((a) => a.info.id === d.info.id));
			return [{ indicator, datasets, unaligned, headline: headlineDatasets(indicator, datasets) }];
		});
	});
	const temperature = $derived(shown.find((s) => s.indicator.id === 'temperature'));
	const co2 = $derived(shown.find((s) => s.indicator.id === 'co2'));
	const comparison = $derived.by(() => {
		if (!temperature) return;
		const headline = comparisonTemperatures(temperature.headline);
		const datasets = temperature.datasets.filter((d) => headline.includes(d) || d.info.id === 'temperature-igcc');
		return { headline, datasets };
	});
	const canCompare = $derived(comparison?.headline.length || co2?.headline.length);
	const absent = $derived(data ? INDICATORS.filter((i) => !shown.some((s) => s.indicator === i)) : []);

	const two = fixed(2);
	/** The mean of the newest ten years, over the datasets in the headline. */
	const decade = $derived.by(() => {
		const datasets = temperature?.headline ?? [];
		const years = latestDecade(datasets);
		return years && { years, mean: spread(datasets, (d) => periodMean(d.rows, years)) };
	});

	/** The assessed concentration in the newest year against 1750. */
	function sincePreindustrial(indicator: Indicator, datasets: Aligned[]) {
		const igcc = datasets.find((d) => d.info.id === `${indicator.id}-igcc`);
		const before = igcc && valueIn(igcc, 1750);
		if (!igcc || !before) return null;
		const { year, value } = lastComplete(igcc);
		return { year, value, before, percent: (value / before - 1) * 100 };
	}
</script>

<main>
	<h1>Where are we now?</h1>
	<p>
		Observed indicators of the global climate. Where several groups measure the same thing and allow it to be passed on, all of them are shown, so
		you can see how far they agree. The files are mirrored from their publishers, with checksums, and read from this site.
	</p>

	{#if error}
		<p class="error" role="alert">The observations could not be loaded: {error}</p>
	{:else if !data}
		<p class="status" role="status">Loading the observations…</p>
	{:else}
		<nav aria-label="Indicators">
			<ul>
				{#each shown as { indicator } (indicator.id)}<li><a href="#{indicator.id}">{indicator.title}</a></li>{/each}
				{#if canCompare}<li><a href="#model">Model and observations</a></li>{/if}
				<li><a href="#left-out">Left out</a></li>
			</ul>
		</nav>

		{#each shown as { indicator, datasets, headline, unaligned } (indicator.id)}
			<IndicatorSection {indicator} {datasets} {headline} {unaligned}>
				{#if indicator.id === 'temperature'}
					{#if decade?.mean}
						<p>
							Mean of {span(decade.years)}: <strong><span data-testid="decade">{two(decade.mean.mean)}</span> °C</strong>{#if decade.mean.datasets.length > 1}, datasets
								<span data-testid="decade-low">{two(decade.mean.low)}</span> to <span data-testid="decade-high">{two(decade.mean.high)}</span> °C{/if}.
						</p>
					{/if}
					{#if data.humanInduced}
						{const info = $derived(data.humanInduced.info)}
						<p data-testid="human-induced">
							Human-induced warming, the part of it caused by people, is assessed, not observed.
							{#each data.humanInduced.rows as r (r.definition)}
								For {span(r)} ({r.definition}): <strong>{two(r.value)} °C</strong>, likely range {fixed(1)(r.lower)} to {fixed(1)(r.upper)} °C.{' '}
							{/each}
							Source: <a href={info.homepage}>{info.publisher}</a>, {info.version}, <a href={info.licence.url}>{info.licence.name}</a>. <LicenceLabel licence={info} source={info.title} /> {info.citation}
						</p>
					{/if}
				{:else}
					{const rise = $derived(sincePreindustrial(indicator, datasets))}
					{#if rise}
						<p data-testid="preindustrial">
							The IGCC assessment has {fixed(indicator.digits)(rise.before)} {datasets[0]!.info.unit} in 1750 and {fixed(indicator.digits)(rise.value)} in {rise.year}:
							<strong><span data-testid="percent">{fixed(0)(rise.percent)}</span>% more</strong>.
						</p>
					{/if}
				{/if}
			</IndicatorSection>
		{/each}

		{#if canCompare}
			<ModelCheck temperature={comparison} {co2} />
		{/if}

		<section id="left-out" aria-labelledby="left-out-title">
			<h2 id="left-out-title">What is left out, and why</h2>
			<p>Check the terms shown for each dataset before reusing it. Some publishers give no licence statement. The list below explains which sources the pack leaves out.</p>
			<ul>
				{#each data.manifest.excluded as { name, reason, url } (name)}<li><a href={url}>{name}</a>: {reason}</li>{/each}
				{#each data.manifest.missing as { id, title } (id)}<li>{title}: it could not be retrieved yet.</li>{/each}
				{#each absent as { id, title } (id)}<li>{title}: no dataset is in the pack.</li>{/each}
			</ul>
		</section>
	{/if}
</main>

<style>
	nav ul {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-1) var(--space-4);
		padding: 0;
		list-style: none;
	}
	#left-out li {
		overflow-wrap: anywhere;
	}
</style>
