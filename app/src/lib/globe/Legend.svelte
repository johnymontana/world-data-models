<!-- The colour scale, with each label centred on the place where the ramp has that value. -->
<script lang="ts">
	import { rampCss, rampPosition, type Ramp } from './ramp';
	import { signed } from './warming';

	let { ramp, title, hatching = '', gaps = '' }: { ramp: Ramp; title: string; hatching?: string; /** What a place without a colour means. */ gaps?: string } = $props();

	const diverging = $derived(ramp.domain[0] < 0);
	const label = (value: number) => {
		const end = value === ramp.domain[1] ? '≥ ' : diverging && value === ramp.domain[0] ? '≤ ' : '';
		return end + (diverging ? signed(value, 0) : value);
	};
</script>

<figure data-testid="legend">
	<figcaption>{title}</figcaption>
	<div class="ramp" style:background={rampCss(ramp.stops)}></div>
	<div class="ticks">
		{#each ramp.ticks as tick (tick)}
			<span class={{ first: tick === ramp.domain[0], last: tick === ramp.domain[1] }} style:left="{rampPosition(ramp, tick)}%" data-value={tick}>{label(tick)}</span>
		{/each}
	</div>
	{#if hatching}
		<p class="hint"><span class="swatch" aria-hidden="true"></span>{hatching}</p>
	{/if}
	{#if gaps}
		<p class="hint" data-testid="legend-gaps">{gaps}</p>
	{/if}
</figure>

<style>
	figure {
		margin: 0;
		font-size: var(--text-sm);
	}
	.ramp {
		box-sizing: border-box;
		height: 0.9rem;
		border: 1px solid var(--border-control);
	}
	.ticks {
		position: relative;
		height: 1.5rem;
		font-size: var(--text-xs);
		font-variant-numeric: tabular-nums;
	}
	.ticks span {
		position: absolute;
		transform: translateX(-50%);
		white-space: nowrap;
	}
	/* The end labels stay inside the figure. */
	.ticks .first {
		transform: none;
	}
	.ticks .last {
		transform: translateX(-100%);
	}
	p {
		margin: 0;
	}
	.swatch {
		display: inline-block;
		width: 1.5rem;
		height: 0.8rem;
		margin-right: var(--space-2);
		border: 1px solid var(--border-control);
		vertical-align: middle;
		background: repeating-linear-gradient(45deg, var(--text) 0 1.5px, transparent 1.5px 6px);
	}
</style>
