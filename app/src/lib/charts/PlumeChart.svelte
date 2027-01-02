<!--
@component
An ensemble over time: the median as a line, up to two percentile bands, and
optionally series and assessed ranges to compare with.

```svelte
<PlumeChart
	title="Global warming, SSP2-4.5"
	unit="°C above 1850–1900"
	x={run.years}
	median={bandAt(run, 'warming', 50)}
	bands={[
		{ label: '5–95%', low: bandAt(run, 'warming', 5), high: bandAt(run, 'warming', 95) },
		{ label: '17–83%', low: bandAt(run, 'warming', 17), high: bandAt(run, 'warming', 83) }
	]}
	domain={[1850, 2100]}
	markerYear={2050}
	ranges={[{ label: 'AR6 assessed', from: 2081, to: 2100, low: 2.1, mid: 2.7, high: 3.5 }]}
/>
```
-->
<script lang="ts">
	import ChartFrame from './ChartFrame.svelte';
	import { describePlume, fixed, plumeReadouts, plumeRows, plumeTable, referencePoints, type Band, type Domain, type LegendItem, type PlumeReadout, type ReferenceRange, type ReferenceSeries } from './data';
	import { REFERENCE, seriesColour } from './palette';
	import PlotArea from './PlotArea.svelte';
	import { yearMarker } from './year';
	import { yearRule } from './year-rule.svelte';
	import YearReadout from './YearReadout.svelte';

	interface Props {
		title: string;
		/** Names the vertical axis. */
		unit: string;
		/** Years, or any increasing numbers. Every array below is aligned with it. */
		x: ArrayLike<number>;
		median: ArrayLike<number>;
		/** At most two, the wider first. A third is an error. */
		bands?: Band[];
		/** Each with its own x. They are in the table, the description and the readout too. */
		series?: ReferenceSeries[];
		ranges?: ReferenceRange[];
		/** The part of `x` to show. Default: all. */
		domain?: Domain;
		/** Mark this year on an annual axis and give its values beside the chart. */
		markerYear?: number;
		xLabel?: string;
		medianLabel?: string;
		/** Default: the first series colour. */
		colour?: string;
		height?: number;
		format?: (value: number) => string;
		/** Whether the vertical axis must include zero. Set false for values far from it, such as a concentration. */
		zero?: boolean;
		/** Replaces the generated text description. */
		description?: string;
	}
	let {
		title,
		unit,
		x,
		median,
		bands = [],
		series = [],
		ranges = [],
		domain,
		markerYear,
		xLabel = 'Year',
		medianLabel = 'Median',
		colour = seriesColour(1),
		height = 360,
		format = fixed(2),
		zero = true,
		description
	}: Props = $props();

	const OPACITY = [0.18, 0.3];
	/** What the eye sees: the inner band is drawn over the outer one. */
	const SEEN = [OPACITY[0]!, 1 - (1 - OPACITY[0]!) * (1 - OPACITY[1]!)];

	const rows = $derived(plumeRows(x, median, bands, domain));
	const marker = $derived(yearMarker(rows, markerYear, medianLabel));
	const references = $derived(referencePoints(series, domain));
	const text = $derived(description ?? describePlume(rows, bands, references, unit, format));
	const rangeLabel = (r: ReferenceRange) =>
		`${r.label}, ${r.from}–${r.to}: ${r.mid === undefined ? '' : `${format(r.mid)} `}(${format(r.low)} to ${format(r.high)})`;
	const legend = $derived<LegendItem[]>([
		{ label: medianLabel, colour, mark: 'line' },
		...bands.map((b, i): LegendItem => ({ label: b.label, colour, mark: 'area', opacity: SEEN[i] })),
		...series.map((s): LegendItem => ({ label: s.label, colour: s.colour ?? REFERENCE, mark: s.colour ? 'line' : 'dashed' })),
		...ranges.map((r): LegendItem => ({ label: rangeLabel(r), colour: REFERENCE, mark: 'outline' }))
	]);
	/** One readout per x that has a value, at the median or else at the first reference series there. */
	const tip = ({ x: at, plume, references: values }: PlumeReadout) => ({
		x: at,
		y: [plume?.median, ...values].find((v) => v !== undefined && Number.isFinite(v)),
		title: [
			`${at}`,
			...(plume ? [`${medianLabel}: ${format(plume.median)}`, ...plume.bands.map((b, i) => `${bands[i]!.label}: ${format(b.low)} to ${format(b.high)}`)] : []),
			...values.flatMap((v, i) => (v === undefined ? [] : [`${references[i]!.label}: ${format(v)}`]))
		].join('\n')
	});
	const tips = $derived(plumeReadouts(rows, references).map(tip).filter((t) => t.y !== undefined));
	const marked = $derived(marker !== undefined);
	function sample() {
		for (const line of [{ label: medianLabel, x, y: median }, ...series]) {
			for (let i = 0; i < line.x.length; i++) {
				const row = line.x[i]!;
				if (domain && (row < domain[0] || row > domain[1])) continue;
				if (Number.isFinite(line.y[i])) return { row, column: line.label, value: line.y[i]! };
			}
		}
	}
</script>

<ChartFrame {title} {legend} {sample} description={text} table={() => plumeTable(rows, bands, references, xLabel, medianLabel, format)}>
	<PlotArea
		label="{title}. {text}"
		{height}
		options={(Plot) => ({
			x: { label: null, tickFormat: (d: number) => String(d), ...(domain ? { domain } : {}) },
			y: { label: unit, grid: true, nice: true },
			marks: [
				Plot.gridY({ stroke: 'var(--chart-grid)', strokeOpacity: 1 }),
				...(zero ? [Plot.ruleY([0], { stroke: 'var(--border-control)' })] : []),
				...bands.map((_, i) => Plot.areaY(rows, { x: 'x', y1: (r) => r.bands[i].low, y2: (r) => r.bands[i].high, fill: colour, fillOpacity: OPACITY[i] })),
				...ranges.flatMap((r) => [
					Plot.rect([r], { x1: 'from', x2: 'to', y1: 'low', y2: 'high', fill: 'none', stroke: REFERENCE, strokeWidth: 2 }),
					...(r.mid === undefined ? [] : [Plot.ruleY([r], { x1: 'from', x2: 'to', y: 'mid', stroke: REFERENCE, strokeWidth: 2 })])
				]),
				...references.map((s) => Plot.lineY(s.points, { x: 'x', y: 'y', stroke: s.colour ?? REFERENCE, strokeWidth: 2, strokeDasharray: s.colour ? undefined : '5 4' })),
				Plot.lineY(rows, { x: 'x', y: 'median', stroke: colour, strokeWidth: 2 }),
				marked ? yearRule(() => marker?.year) : null,
				Plot.ruleX(tips, Plot.pointerX({ x: 'x', stroke: 'var(--border-control)' })),
				Plot.tip(tips, Plot.pointerX({ x: 'x', y: 'y', title: 'title' }))
			]
		})}
	/>
	{#if marker}<YearReadout {marker} {unit} {format} />{/if}
</ChartFrame>
