<!--
@component
Several named series over years or categories: lines, or parts stacked to a
total. In a stack, negative values go below zero, so a forcing breakdown with
cooling aerosols reads correctly.

```svelte
<SeriesChart
	title="Effective radiative forcing by cause"
	unit="W m⁻²"
	mode="stacked-area"
	x={run.years}
	series={[
		{ label: 'CO₂', values: bandAt(run, 'speciesForcing:CO2', 50) },
		{ label: 'Aerosols', values: bandAt(run, 'speciesForcing:Aerosol-radiation interactions+Aerosol-cloud interactions', 50) }
	]}
	domain={[1850, 2100]}
	markerYear={2050}
/>
```
-->
<script lang="ts">
	import ChartFrame from './ChartFrame.svelte';
	import { fixed, seriesRows, seriesTable, type CategorySeries, type Domain, type LegendItem } from './data';
	import { seriesColour } from './palette';
	import PlotArea from './PlotArea.svelte';
	import { yearMarker } from './year';
	import { yearRule } from './year-rule.svelte';
	import YearReadout from './YearReadout.svelte';

	interface Props {
		title: string;
		/** Names the vertical axis. */
		unit: string;
		/** Numbers (years) for lines and areas; categories for bars, drawn in this order. */
		x: ArrayLike<number | string>;
		/** At most eight, each with one value per `x`. Order is stacking order and colour order. */
		series: CategorySeries[];
		mode?: 'line' | 'stacked-area' | 'stacked-bar';
		/** The part of a numeric `x` to show. Default: all. */
		domain?: Domain;
		/** Mark this year on an annual axis and give its values beside the chart. */
		markerYear?: number;
		xLabel?: string;
		height?: number;
		format?: (value: number) => string;
		/** Whether the vertical axis must include zero. Set false for lines far from it, such as a concentration; stacks need it. */
		zero?: boolean;
		/** What the chart shows, in a sentence. Default: names the series and says where the table is. */
		description?: string;
	}
	let { title, unit, x, series, mode = 'line', domain, markerYear, xLabel = 'Year', height = 360, format = fixed(2), zero = true, description }: Props = $props();

	const colours = $derived(series.map((s, i) => s.colour ?? seriesColour(i + 1)));
	const rows = $derived(seriesRows(x, series, domain));
	const marker = $derived(mode === 'stacked-bar' ? undefined : yearMarker(rows, markerYear));
	const text = $derived(description ?? `${series.map((s) => s.label).join(', ')}, in ${unit}. The values are in the data table.`);
	const legend = $derived(series.map((s, i): LegendItem => ({ label: s.label, colour: colours[i]!, mark: mode === 'line' ? 'line' : 'area' })));
	function sample() {
		for (const { label, values } of series) {
			for (let i = 0; i < x.length; i++) {
				const row = x[i]!;
				if (domain && typeof row === 'number' && (row < domain[0] || row > domain[1])) continue;
				if (Number.isFinite(values[i])) return { row, column: label, value: values[i]! };
			}
		}
	}
	/** One readout per x, listing every series. */
	const tips = $derived(
		seriesTable(rows, series, xLabel, format).rows.map(([at, ...values]) => ({
			x: at!,
			title: [`${at}`, ...series.map((s, i) => `${s.label}: ${values[i]}`)].join('\n')
		}))
	);
	const marked = $derived(marker !== undefined);
</script>

<ChartFrame {title} {legend} {sample} description={text} table={() => seriesTable(rows, series, xLabel, format)}>
	<PlotArea
		label="{title}. {text}"
		{height}
		options={(Plot) => {
			const order = series.map((s) => s.label);
			// The gap between stacked parts is drawn in the surface colour.
			const part = { x: 'x', y: 'value', z: 'series', fill: 'series', order, stroke: 'var(--surface)', strokeWidth: 1 };
			return {
				// Without a domain, Plot would sort the categories.
				x: { label: null, ...(mode === 'stacked-bar' ? { type: 'band' as const, padding: 0.4, domain: tips.map((t) => t.x) } : { tickFormat: (d: number) => String(d), ...(domain ? { domain } : {}) }) },
				y: { label: unit, grid: true, nice: true },
				color: { domain: order, range: colours },
				marks: [
					Plot.gridY({ stroke: 'var(--chart-grid)', strokeOpacity: 1 }),
					...(mode === 'line' ? [Plot.lineY(rows, { x: 'x', y: 'value', stroke: 'series', strokeWidth: 2 })] : []),
					// Above and below zero as two areas: as one, a part that changes sign would be joined across the stack.
					...(mode === 'stacked-area' ? [Math.max, Math.min].map((side) => Plot.areaY(rows.map((r) => ({ ...r, value: side(r.value, 0) })), part)) : []),
					...(mode === 'stacked-bar' ? [Plot.barY(rows, part)] : []),
					...(zero ? [Plot.ruleY([0], { stroke: 'var(--border-control)' })] : []),
					marked ? yearRule(() => marker?.year) : null,
					Plot.ruleX(tips, Plot.pointerX({ x: 'x', stroke: 'var(--border-control)' })),
					Plot.tip(tips, Plot.pointerX({ x: 'x', title: 'title', frameAnchor: 'top' }))
				]
			};
		}}
	/>
	{#if marker}<YearReadout {marker} {unit} {format} />{/if}
</ChartFrame>
