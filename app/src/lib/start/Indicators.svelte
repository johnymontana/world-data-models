<script lang="ts">
	import { asset, resolve } from '$app/paths';
	import { onMount } from 'svelte';
	import { fixed } from '../charts';
	import { loadObservations, type DatasetInfo } from '../observations/pack';
	import LicenceLabel from '../packs/LicenceLabel.svelte';
	import { selected, summary } from './summary';

	function read() {
		const url = new URL(asset('model-packs/observations/manifest.json'), location.href);
		return loadObservations(url.href).then(({ datasets }) =>
			selected.map((indicator) => ({ indicator, result: summary(indicator, datasets) }))
		);
	}
	let rows = $state.raw<Awaited<ReturnType<typeof read>>>();
	let failure = $state('');
	onMount(() => {
		read().then(
			(value) => (rows = value),
			(error: unknown) => (failure = error instanceof Error ? error.message : String(error))
		);
	});
</script>

{#snippet source(info: DatasetInfo)}
	<a href={info.homepage}>{info.title}</a> <LicenceLabel licence={info} source={info.title} />
	{#if info.check.state === 'stale'}<span class="warning">Refresh failed on {info.check.date}</span>{/if}
{/snippet}

<section aria-labelledby="indicators">
	<h2 id="indicators">What do the latest observations show?</h2>
	{#if failure}
		<p class="error" role="alert">The observations could not be loaded. {failure}</p>
	{:else if !rows}
		<p role="status">Loading observations…</p>
	{:else}
		<div class="indicators">
			{#each rows as { indicator, result } (indicator.id)}
				<article data-testid="start-{indicator.id}" data-year={result?.year}>
					<h3><a href="{resolve('/observations')}#{indicator.id}">{indicator.title}</a></h3>
					{#if result}
						{const { year, latest, anchor } = $derived(result)}
						{const show = $derived(fixed(indicator.digits))}
						{const unit = $derived(latest.datasets[0]!.info.unit)}
						<p><strong><span data-testid="latest">{show(latest.mean)}</span> {unit}</strong> in {year}</p>
						<p>
							{#if indicator.baseline}Relative to the {indicator.baseline}.{:else}Parts per million of dry air.{/if}
							{#if latest.datasets.length > 1}
								Mean of {latest.datasets.length} datasets ranging from <span data-testid="low">{show(latest.low)}</span> to
								<span data-testid="high">{show(latest.high)}</span> {unit}.
							{/if}
						</p>
						{#if indicator.id === 'sea-level'}<p>The satellite estimates differ in coverage and treatment of the sinking ocean floor.</p>{/if}
						<ul>
							{#each latest.datasets as { info } (info.id)}<li>{@render source(info)}</li>{/each}
							{#if anchor}<li>Aligned using {@render source(anchor.info)}</li>{/if}
						</ul>
					{:else}
						<p>No complete headline year is available.</p>
					{/if}
				</article>
			{/each}
		</div>
		<p class="hint">
			A single warm year tells us little about a long-term trend. The ranges show how far datasets differ. They leave out uncertainty shared by the datasets.
			<a href={resolve('/observations')}>See the full records, methods and credits</a>.
		</p>
	{/if}
</section>

<style>
	.indicators {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(100%, 19rem), 1fr));
		gap: var(--space-4);
	}
	article {
		border-top: 1px solid var(--border);
		padding-top: var(--space-3);
		font-size: var(--text-sm);
	}
	h3 {
		margin: 0;
		font-size: var(--text-md);
	}
	article p {
		margin: var(--space-2) 0;
	}
	strong {
		font-size: var(--text-xl);
		font-variant-numeric: tabular-nums;
	}
	ul {
		list-style: none;
		font-size: var(--text-xs);
		padding: 0;
	}
	li {
		margin-block: var(--space-1);
	}
</style>
