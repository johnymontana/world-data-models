<!--
	Draws an Observable Plot at the width available and redraws when the
	options or the width change. Goes inside a ChartFrame. The library is loaded
	when the first chart is, not with the page.
-->
<script lang="ts">
	import type { PlotOptions } from '@observablehq/plot';

	type Plot = typeof import('@observablehq/plot');

	interface Props {
		/** Called with the library; everything reactive it reads redraws the chart. */
		options: (plot: Plot) => PlotOptions;
		label: string;
		height: number;
	}
	let { options, label, height }: Props = $props();

	let host: HTMLDivElement;
	let width = $state(0);
	let plot = $state.raw<Plot | null>(null);
	let failed = $state('');

	$effect(() => {
		import('@observablehq/plot').then(
			(module) => (plot = module),
			(err: unknown) => (failed = `The chart library could not be loaded: ${String(err)}`)
		);
	});

	$effect(() => {
		if (!plot || width === 0) return;
		const chart = plot.plot({
			width,
			height,
			marginLeft: 48,
			marginBottom: 32,
			style: { background: 'transparent', color: 'var(--text)', fontFamily: 'var(--font-body)', fontSize: '12px', overflow: 'visible' },
			...options(plot)
		});
		// The tooltips' fill. Plot's own stylesheet sets it on the chart itself, so an inherited value would lose.
		(chart as HTMLElement | SVGElement).style.setProperty('--plot-background', 'var(--surface)');
		chart.setAttribute('role', 'img');
		chart.setAttribute('aria-label', label);
		// Plot labels its SVG mark groups (line, area, etc.). A generic
		// container cannot have an accessible name.
		for (const group of chart.querySelectorAll('g[aria-label]:not([role])')) group.setAttribute('role', 'group');
		host.replaceChildren(chart);
		return () => chart.remove();
	});
</script>

{#if failed}<p class="error" role="alert">{failed}</p>{/if}
<div bind:this={host} bind:clientWidth={width} style:min-height="{height}px"></div>
