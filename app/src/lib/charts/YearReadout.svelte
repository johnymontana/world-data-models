<script lang="ts">
	import type { YearMarker } from './year';

	let { marker, unit, format }: { marker: YearMarker; unit: string; format: (value: number) => string } = $props();
</script>

<p data-testid="year-marker" data-year={marker.year}>
	<strong>{marker.year}</strong>
	{#if marker.year !== marker.requested}
		<span class="hint">Nearest year on this chart to {marker.requested}.</span>
	{/if}
	{#each marker.values as { label, value }}
		<span>{label}
			{#if Number.isFinite(value)}
				<b data-testid="year-marker-value" data-value={value}>{format(value)}</b> {unit}
			{:else}
				<span class="hint">No value</span>
			{/if}
		</span>
	{/each}
</p>

<style>
	p {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: var(--space-1) var(--space-4);
		margin: var(--space-2) 0;
		font-size: var(--text-sm);
		font-variant-numeric: tabular-nums;
		overflow-wrap: anywhere;
	}
	strong {
		border-left: 2px dashed var(--text);
		padding-left: var(--space-2);
	}
</style>
