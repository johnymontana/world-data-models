<!--
	One CO2 curve from 2000 to 2100 with a handle at every decade. The scenario
	is dashed; the edited pathway is solid. Each handle is a slider for the
	keyboard and for screen readers.
-->
<script lang="ts">
	import { CO2_LIMITS, DECADES, valueIn, type CarbonSector, type Emissions } from './pathway';

	interface Props {
		base: Emissions;
		edited: Emissions;
		sector: CarbonSector;
		onmove: (decade: number, value: number) => void;
	}
	let { base, edited, sector, onmove }: Props = $props();

	const WIDTH = 420;
	const HEIGHT = 240;
	const LEFT = 36;
	const RIGHT = 20;
	const TOP = 20;
	const BOTTOM = 24;
	const FROM = 2000;
	const TO = 2100;

	const name = $derived(sector === 'fossil' ? 'Fossil CO₂' : 'Land-use CO₂');
	const years = Array.from({ length: TO - FROM + 1 }, (_, i) => FROM + i);

	/** Room above and below the curves, so a handle can be moved out. */
	const fitted = $derived.by((): [number, number] => {
		const values = years.flatMap((y) => [valueIn(base, sector, y), valueIn(edited, sector, y)]);
		const step = sector === 'fossil' ? 20 : 5;
		return [Math.floor((Math.min(0, ...values) - step / 2) / step) * step, Math.ceil((Math.max(0, ...values) + step / 2) / step) * step];
	});
	/** The scale holds still during a drag. */
	let dragging = $state.raw<{ decade: number; range: [number, number] } | null>(null);
	const range = $derived(dragging?.range ?? fitted);

	const x = (year: number) => LEFT + ((year - FROM) / (TO - FROM)) * (WIDTH - LEFT - RIGHT);
	const y = (value: number) => TOP + ((range[1] - value) / (range[1] - range[0])) * (HEIGHT - TOP - BOTTOM);
	const line = (e: Emissions) => years.map((year, i) => `${i === 0 ? 'M' : 'L'}${x(year).toFixed(1)},${y(valueIn(e, sector, year)).toFixed(1)}`).join('');
	const ticks = $derived.by(() => {
		const span = range[1] - range[0];
		const step = [5, 10, 20, 50, 100].find((s) => span / s <= 7) ?? 200;
		const first = Math.ceil(range[0] / step) * step;
		return Array.from({ length: Math.floor((range[1] - first) / step) + 1 }, (_, i) => first + i * step);
	});
	const text = (v: number) => v.toFixed(1).replace('-', '−');

	const limits = $derived(CO2_LIMITS[sector]);
	const within = (value: number, digits: number) => Number(Math.min(limits.max, Math.max(limits.min, value)).toFixed(digits));

	let svg: SVGSVGElement;

	function drag(event: PointerEvent) {
		if (!dragging) return;
		const box = svg.getBoundingClientRect();
		const at = ((event.clientY - box.top) / box.height) * HEIGHT;
		const value = range[1] - ((at - TOP) / (HEIGHT - TOP - BOTTOM)) * (range[1] - range[0]);
		onmove(dragging.decade, within(Math.min(range[1], Math.max(range[0], value)), 1));
	}

	function key(event: KeyboardEvent, decade: number) {
		const small = sector === 'fossil' ? 1 : 0.5;
		const step = { ArrowUp: small, ArrowRight: small, ArrowDown: -small, ArrowLeft: -small, PageUp: small * 10, PageDown: -small * 10 }[event.key];
		if (step !== undefined) onmove(decade, within(valueIn(edited, sector, decade) + step, 2));
		else if (event.key === 'Delete' || event.key === 'Backspace') onmove(decade, valueIn(base, sector, decade));
		else return;
		event.preventDefault();
	}
</script>

<ul class="legend" aria-hidden="true">
	<li><span class="key"></span> This pathway</li>
	<li><span class="key dashed"></span> Scenario</li>
</ul>
<svg bind:this={svg} viewBox="0 0 {WIDTH} {HEIGHT}" role="group" aria-label="{name}, Gt CO₂ per year, 2000 to 2100: one slider per decade" data-testid="drag">
	<text x={LEFT} y="10">Gt CO₂/yr</text>
	{#each ticks as tick (tick)}
		<line x1={LEFT} x2={WIDTH - RIGHT} y1={y(tick)} y2={y(tick)} class={['grid', { zero: tick === 0 }]} />
		<text x={LEFT - 6} y={y(tick) + 4} text-anchor="end">{String(tick).replace('-', '−')}</text>
	{/each}
	{#each [2000, 2020, 2040, 2060, 2080, 2100] as year (year)}
		<text x={x(year)} y={HEIGHT - 6} text-anchor="middle">{year}</text>
	{/each}
	<path d={line(base)} class="base" />
	<path d={line(edited)} class="edited" />
	{#each DECADES as decade (decade)}
		{const value = $derived(valueIn(edited, sector, decade))}
		<g
			class="handle"
			role="slider"
			tabindex="0"
			aria-label="{name} in {decade}"
			aria-orientation="vertical"
			aria-valuemin={limits.min}
			aria-valuemax={limits.max}
			aria-valuenow={Number(value.toFixed(2))}
			aria-valuetext="{text(value)} Gt per year"
			data-decade={decade}
			onkeydown={(e) => key(e, decade)}
			onpointerdown={(e) => {
				e.currentTarget.setPointerCapture(e.pointerId);
				dragging = { decade, range: fitted };
			}}
			onpointermove={drag}
			onpointerup={() => (dragging = null)}
			onpointercancel={() => (dragging = null)}
		>
			<circle cx={x(decade)} cy={y(value)} r="15" class="hit" />
			<circle cx={x(decade)} cy={y(value)} r="6" class="dot" />
			{#if dragging?.decade === decade}<text x={x(decade)} y={y(value) - 12} text-anchor="middle" class="value">{text(value)}</text>{/if}
		</g>
	{/each}
</svg>

<style>
	svg {
		display: block;
		width: 100%;
		height: auto;
		font-size: 12px;
		user-select: none;
	}
	text {
		fill: var(--text-muted);
	}
	.value {
		fill: var(--text);
		font-weight: 600;
	}
	.grid {
		stroke: var(--chart-grid);
	}
	.zero {
		stroke: var(--border-control);
	}
	path {
		fill: none;
		stroke-width: 2;
	}
	.base {
		stroke: var(--series-reference);
		stroke-dasharray: 5 4;
	}
	.edited {
		stroke: var(--series-1);
	}
	.handle {
		cursor: ns-resize;
		touch-action: none;
	}
	.hit {
		fill: transparent;
	}
	.dot {
		fill: var(--surface);
		stroke: var(--series-1);
		stroke-width: 3;
	}
	.legend {
		display: flex;
		gap: var(--space-4);
		margin: var(--space-2) 0 0;
		padding: 0;
		list-style: none;
		font-size: var(--text-sm);
	}
	.key {
		display: inline-block;
		width: 1.25rem;
		vertical-align: middle;
		border-top: 2px solid var(--series-1);
	}
	.key.dashed {
		border-top: 2px dashed var(--series-reference);
	}
</style>
