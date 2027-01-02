<!-- One reference region: its mean change in every model, and its neighbours in the atlas graph. -->
<script lang="ts">
	import type { Quantity } from './quantity';
	import { neighboursOf, NEIGHBOURS, type Region } from './regions';
	import { mean, scale, signed, size, spreadAt } from './warming';

	let {
		region,
		quantity,
		annual,
		patterns,
		models,
		cells,
		shown,
		globalWarming,
		selected,
		valueOf,
		isDry,
		onselect
	}: {
		region: Region;
		quantity: Quantity;
		/** The field that finished loading, even when the next one has been requested. */
		annual: boolean;
		/** Mean pattern over the region, one per model. NaN if the region is too dry for a percentage. */
		patterns: number[];
		models: string[];
		cells: number;
		/** The model on the map, or null for the mean of all. */
		shown: string | null;
		globalWarming: number;
		/** False while it only follows the pointer. */
		selected: boolean;
		/** Local change of another region, as the map's table shows it. */
		valueOf: (key: string) => number;
		/** Whether a region is too dry for a percentage. Not the same as having no value: without a global warming no region has one. */
		isDry: (key: string) => boolean;
		onselect: (key: string | null) => void;
	} = $props();

	let neighbours = $state.raw<{ key: string; name: string }[] | null>(null);
	let error = $state('');

	$effect(() => {
		const { key } = region;
		neighbours = null;
		error = '';
		let current = true;
		neighboursOf(key).then(
			(found) => current && (neighbours = found),
			(err: unknown) => current && (error = err instanceof Error ? err.message : String(err))
		);
		return () => (current = false);
	});

	const all = $derived(`the mean of ${models.length} models`);
	const spread = $derived(spreadAt(patterns, globalWarming, quantity.floor));
	const dry = $derived(isDry(region.key));
	const change = (value: number) => signed(value, quantity.digits);
	const ranked = $derived(models.map((model, k) => ({ model, value: scale(patterns[k]!, globalWarming, quantity.floor) })).sort((a, b) => b.value - a.value));
</script>

<section aria-labelledby="region-heading" data-testid="region" data-key={region.key} data-selected={selected}>
	<h2 id="region-heading">{region.name} <span class="hint">{region.key}, {region.surface.toLowerCase()}</span></h2>
	{#if dry}
		<p data-testid="region-dry">Too dry here {annual ? 'over the whole year' : 'in this season'} for a percentage.</p>
	{:else}
		<p>
			<strong><span data-testid="region-value">{change(valueOf(region.key))}</span>{quantity.suffix}</strong>
			{quantity.variable === 'pr' ? 'of the precipitation over the region' : 'on average over the region'}, in {shown ?? all}.
			{#if shown}The mean of {models.length} models is <span data-testid="region-mean">{change(scale(mean(patterns), globalWarming, quantity.floor))}</span>{quantity.suffix}.{/if}
			Standard deviation between the models <span data-testid="region-sd">{size(spread.sd, quantity.digits)}</span>{quantity.suffix}; they range from
			<span data-testid="region-min">{change(spread.min)}</span> to <span data-testid="region-max">{change(spread.max)}</span>{quantity.suffix}.
		</p>
	{/if}

	<h3>Neighbours <span class="hint" data-testid="neighbours-of">{quantity.local} in {shown ?? all}</span></h3>
	{#if error}
		<p class="error" role="alert">The graph query failed: {error}</p>
	{:else if neighbours === null}
		<p class="hint">Asking the atlas…</p>
	{:else}
		<ul data-testid="neighbours">
			{#each neighbours as neighbour (neighbour.key)}
				<li>
					<button type="button" onclick={() => onselect(neighbour.key)} data-key={neighbour.key}>{neighbour.name}</button>
					<span class="num">{isDry(neighbour.key) ? 'too dry' : change(valueOf(neighbour.key)) + quantity.suffix}</span>
				</li>
			{/each}
		</ul>
	{/if}
	<details>
		<summary>The graph query behind this list</summary>
		<pre>{NEIGHBOURS}</pre>
		<p class="hint">Run in the <code>atlas</code> store in this tab, with <code>$key</code> = <code>{region.key}</code>. Regions that meet only at a corner count.</p>
	</details>
	{#if !dry}<details>
		<summary>Each model over this region</summary>
		<table>
			<thead><tr><th scope="col">Model</th><th scope="col" class="num">Local change, {quantity.unit}</th></tr></thead>
			<tbody>
				{#each ranked as { model, value } (model)}
					<tr><th scope="row">{model}</th><td class="num">{change(value)}</td></tr>
				{/each}
			</tbody>
		</table>
		<p class="hint">
			{quantity.variable === 'pr' ? 'The change of the region’s total as a percentage of that total,' : 'Area-weighted'} over the {cells} grid cells whose centre is inside the region.
		</p>
	</details>{/if}
	{#if selected}
		<button type="button" onclick={() => onselect(null)} data-testid="region-clear">Clear the selection</button>
	{/if}
</section>

<style>
	h2,
	h3 {
		margin: var(--space-2) 0 var(--space-1);
		font-size: var(--text-md);
	}
	h3 {
		font-size: var(--text-sm);
	}
	p {
		margin: var(--space-1) 0;
	}
	ul {
		margin: 0;
		padding: 0;
		list-style: none;
	}
	li {
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: var(--space-2);
		margin-bottom: var(--space-1);
	}
	li button {
		padding: 0 var(--space-2);
		text-align: left;
	}
	pre {
		margin: var(--space-1) 0;
		font-size: var(--text-xs);
		white-space: pre-wrap;
	}
	details {
		margin: var(--space-2) 0;
	}
</style>
