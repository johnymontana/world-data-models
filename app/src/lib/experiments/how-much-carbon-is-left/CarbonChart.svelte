<!-- Warming against all the CO2 emitted since 1850, with the assessed budgets as bars at their limits. -->
<script lang="ts">
	import type { Limit } from '../../budget/packs';
	import { ChartFrame, fixed, PlotArea, REFERENCE, seriesColour } from '../../charts';
	import { COUNT_FROM, END, START, type Bar, type Path } from './carbon';

	interface Props {
		paths: readonly Path[];
		budgets: readonly { label: string; colour: string; bars: Bar[] }[];
		limit: Limit;
		/** Assessed °C per 1000 GtCO2. */
		tcre: number;
		/** From 1850 to 2100 instead of the part with the budgets. */
		whole: boolean;
	}
	let { paths, budgets, limit, tcre, whole }: Props = $props();

	const gt = fixed(0);
	const two = fixed(2);
	const title = 'Warming against CO₂ emitted since 1850';
	const points = $derived(paths.flatMap((p) => Array.from(p.warming, (warming, i) => ({ path: p.label, year: START + i, emitted: p.emitted[i]!, warming }))));
	const widest = $derived(Math.max(...points.map((p) => p.emitted)));
	/** Where the budgets are, with some room around them. */
	const view = $derived.by((): { x: [number, number]; y: [number, number] } | null => {
		const ends = budgets.flatMap((b) => b.bars.flatMap((bar) => [bar.safe, bar.risky]));
		return whole || ends.length === 0 ? null : { x: [Math.min(...ends) - 500, Math.max(...ends) + 250], y: [1, 2.6] };
	});
	const origin = $derived({ x: paths[0]!.emitted[COUNT_FROM - START]!, y: paths[0]!.warming[COUNT_FROM - START]! });
	const text = $derived(
		`${paths.map((p) => `${p.label} ends 2100 with ${gt(p.emitted.at(-1)!)} GtCO₂ and ${two(p.warming.at(-1)!)} °C`).join('; ')}. The bars run, for each limit, from the budget for an 83% chance of staying below it to the one for a 17% chance, with a mark at 50%.`
	);
</script>

<ChartFrame
	{title}
	description={text}
	sample={() => ({ row: END, column: `${paths[0]!.label}, °C`, value: paths[0]!.warming[END - START]! })}
	legend={[
		...paths.map((p, i) => ({ label: p.label, colour: seriesColour(i + 1), mark: 'line' as const })),
		{ label: `Assessed TCRE from ${COUNT_FROM}, ${two(tcre)} °C per 1000 GtCO₂`, colour: REFERENCE, mark: 'dashed' as const },
		...budgets.map((b) => ({ label: `Budgets, ${b.label}`, colour: b.colour, mark: 'area' as const }))
	]}
	table={() => ({
		columns: ['Start of year', ...paths.flatMap((p) => [`${p.label}, GtCO₂`, `${p.label}, °C`])],
		rows: Array.from(paths[0]!.emitted, (_, i) => [START + i, ...paths.flatMap((p) => [gt(p.emitted[i]!), two(p.warming[i]!)])])
	})}
>
	<PlotArea
		label="{title}. {text}"
		height={440}
		options={(Plot) => ({
			marginBottom: 44,
			x: { label: 'GtCO₂ since 1850', labelAnchor: 'center', ...(view ? { domain: view.x } : { domain: [0, widest], nice: true }), tickFormat: (d: number) => gt(d) },
			y: { label: '°C above 1850–1900', ...(view ? { domain: view.y } : { nice: true }) },
			clip: view !== null,
			color: { domain: paths.map((p) => p.label), range: paths.map((_, i) => seriesColour(i + 1)) },
			marks: [
				Plot.gridY({ stroke: 'var(--chart-grid)', strokeOpacity: 1 }),
				...(view ? [] : [Plot.ruleY([0], { stroke: 'var(--border-control)' })]),
				...budgets.flatMap(({ bars, colour }, k) => {
					// The two assessments share a height; draw one above the line and one below.
					const dy = k === 0 ? -5 : 5;
					const strong = (b: Bar) => (b.limit === limit ? 1 : 0.35);
					return [
						Plot.link(bars, { x1: 'safe', x2: 'risky', y1: (b: Bar) => Number(b.limit), y2: (b: Bar) => Number(b.limit), stroke: colour, strokeWidth: 7, strokeOpacity: strong, dy }),
						Plot.dot(bars, { x: 'even', y: (b: Bar) => Number(b.limit), r: 4, fill: 'var(--surface)', stroke: colour, strokeWidth: 2, strokeOpacity: strong, dy })
					];
				}),
				Plot.link([origin], { x1: 'x', y1: 'y', x2: widest, y2: (o: typeof origin) => o.y + ((widest - o.x) * tcre) / 1000, stroke: REFERENCE, strokeDasharray: '5 4', strokeWidth: 1.5 }),
				Plot.line(points, { x: 'emitted', y: 'warming', z: 'path', stroke: 'path', strokeWidth: 2 }),
				Plot.tip(points, Plot.pointer({ x: 'emitted', y: 'warming', title: (d: (typeof points)[number]) => `${d.path}, start of ${d.year}\n${gt(d.emitted)} GtCO₂\n${two(d.warming)} °C` }))
			]
		})}
	/>
</ChartFrame>
