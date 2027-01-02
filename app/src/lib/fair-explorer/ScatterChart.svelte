<!-- One point per ensemble member. Members outside the selection are small crosses. -->
<script lang="ts">
	import { ChartFrame, fixed, PlotArea, REFERENCE, seriesColour } from '../charts';
	import { correlation } from './statistics';

	interface Props {
		title: string;
		xLabel: string;
		yLabel: string;
		x: ArrayLike<number>;
		y: ArrayLike<number>;
		/** Aligned with x. */
		selected: readonly boolean[];
		height?: number;
	}
	let { title, xLabel, yLabel, x, y, selected, height = 260 }: Props = $props();

	const format = fixed(2);
	const points = $derived(Array.from({ length: x.length }, (_, i) => ({ member: i, x: x[i]!, y: y[i]!, in: selected[i]! })));
	const r = $derived(correlation(x, y));
	const count = $derived(points.filter((p) => p.in).length);
	const text = $derived(
		`${points.length} members, ${count} selected. Correlation over all members ${format(r)}: ${Math.abs(r) < 0.3 ? 'a weak relation' : r > 0 ? 'higher goes with more warming' : 'lower (more negative) goes with more warming'}.`
	);
</script>

<ChartFrame
	{title}
	description={text}
	sample={() => {
		for (let i = 0; i < y.length; i++) if (Number.isFinite(y[i])) return { row: i, column: yLabel, value: y[i]! };
	}}
	legend={[
		{ label: `Selected member (dot), ${count}`, colour: seriesColour(1), mark: 'area' },
		...(count < points.length ? [{ label: `Left out (cross), ${points.length - count}`, colour: REFERENCE, mark: 'area' as const }] : [])
	]}
	table={() => ({ columns: ['Member', xLabel, yLabel, 'Selected'], rows: points.map((p) => [p.member, format(p.x), format(p.y), p.in ? 'yes' : 'no']) })}
>
	<PlotArea
		label="{title}. {text}"
		{height}
		options={(Plot) => ({
			x: { label: xLabel, labelAnchor: 'center', nice: true },
			y: { label: yLabel, grid: true, nice: true },
			marginBottom: 40,
			marks: [
				Plot.gridY({ stroke: 'var(--chart-grid)', strokeOpacity: 1 }),
				Plot.dot(points.filter((p) => !p.in), { x: 'x', y: 'y', r: 2, symbol: 'times', stroke: REFERENCE, strokeOpacity: 0.5 }),
				Plot.dot(points.filter((p) => p.in), { x: 'x', y: 'y', r: 2, fill: seriesColour(1), fillOpacity: 0.6 })
			]
		})}
	/>
	<p class="hint">Correlation r = {format(r)} over all members.</p>
</ChartFrame>
