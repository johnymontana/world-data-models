<!--
	Ranges side by side: one row each, with a dot at the centre and a bar over
	the range. A hollow square and a dashed bar mark a value that is not the
	model's, so colour is not the only signal.
-->
<script lang="ts">
	import { ChartFrame, fixed, PlotArea, REFERENCE, seriesColour, type LegendItem } from '../charts';

	export interface RangeRow {
		label: string;
		mid: number;
		low: number;
		high: number;
		/** An assessed value to compare with. */
		reference?: boolean;
		colour?: string;
	}
	interface Props {
		title: string;
		unit: string;
		/** Drawn from top to bottom. Labels must differ. */
		rows: RangeRow[];
		midLabel?: string;
		rangeLabel?: string;
		/** Names the reference rows in the legend. */
		referenceLabel?: string;
		marginLeft?: number;
		digits?: number;
	}
	let { title, unit, rows, midLabel = 'Median', rangeLabel = '5–95%', referenceLabel, marginLeft = 190, digits = 2 }: Props = $props();

	const format = $derived(fixed(digits));
	const colourOf = (r: RangeRow) => r.colour ?? (r.reference ? REFERENCE : seriesColour(1));
	const text = $derived(rows.map((r) => `${r.label}: ${format(r.mid)}, ${format(r.low)} to ${format(r.high)} ${unit}.`).join(' '));
	const legend = $derived<LegendItem[]>([
		{ label: `${midLabel} (dot) and ${rangeLabel} of members (bar)`, colour: seriesColour(1), mark: 'line' },
		...(referenceLabel && rows.some((r) => r.reference) ? [{ label: `${referenceLabel} (square, dashed bar)`, colour: REFERENCE, mark: 'dashed' as const }] : [])
	]);
	const tips = $derived(rows.map((r) => ({ ...r, title: `${r.label}\n${format(r.mid)} (${format(r.low)} to ${format(r.high)}) ${unit}` })));
</script>

<ChartFrame
	{title}
	{legend}
	description={text}
	sample={() => {
		const point = rows.find((r) => Number.isFinite(r.mid));
		return point && { row: point.label, column: `${midLabel} or best estimate`, value: point.mid };
	}}
	table={() => ({ columns: ['', `${midLabel} or best estimate`, rangeLabel], rows: rows.map((r) => [r.label, format(r.mid), `${format(r.low)} to ${format(r.high)}`]) })}
>
	<PlotArea
		label="{title}. {text}"
		height={rows.length * 26 + 50}
		options={(Plot) => ({
			marginLeft,
			x: { label: unit, grid: true, nice: true },
			y: { type: 'band', label: null, domain: rows.map((r) => r.label) },
			marks: [
				Plot.gridX({ stroke: 'var(--chart-grid)', strokeOpacity: 1 }),
				Plot.ruleX([0], { stroke: 'var(--border-control)' }),
				Plot.ruleY(rows.filter((r) => !r.reference), { y: 'label', x1: 'low', x2: 'high', stroke: colourOf, strokeWidth: 4, strokeOpacity: 0.6 }),
				Plot.ruleY(rows.filter((r) => r.reference), { y: 'label', x1: 'low', x2: 'high', stroke: colourOf, strokeWidth: 3, strokeDasharray: '5 3' }),
				Plot.dot(rows.filter((r) => !r.reference), { y: 'label', x: 'mid', r: 5, fill: colourOf }),
				Plot.dot(rows.filter((r) => r.reference), { y: 'label', x: 'mid', r: 5, symbol: 'square', fill: 'var(--surface)', stroke: colourOf, strokeWidth: 2 }),
				Plot.tip(tips, Plot.pointerY({ y: 'label', x: 'mid', title: 'title' }))
			]
		})}
	/>
</ChartFrame>
