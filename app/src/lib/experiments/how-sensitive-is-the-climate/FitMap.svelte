<!-- Every pair the sliders can make: the stronger the colour, the smaller the error. A dot marks the close pairs. -->
<script lang="ts">
	import { ChartFrame, fixed, PlotArea, seriesColour } from '../../charts';
	import { AEROSOL, SENSITIVITY, stops, type Pair } from './fit';

	interface Props {
		pairs: readonly Pair[];
		chosen: Pair;
		/** Error at which the colour has faded out, °C. */
		faded: number;
	}
	let { pairs, chosen, faded }: Props = $props();

	const two = fixed(2);
	const sensitivities = stops(SENSITIVITY);
	const factors = stops(AEROSOL);
	const title = 'How well each pair fits the record';
	const best = $derived(Math.min(...pairs.map((p) => p.error)));
	const shade = (p: Pair) => Math.max(0.04, 1 - (p.error - best) / (faded - best));
	const close = $derived(pairs.filter((p) => p.close));
	/** The factor that fits best at a sensitivity. */
	const bestFactor = (ecs: number) => pairs.filter((p) => p.ecs === ecs).reduce((a, b) => (b.error < a.error ? b : a)).factor;
	const text = $derived(
		`${close.length} of ${pairs.length} pairs are close. They form a band from low sensitivity with weak aerosol cooling to high sensitivity with strong aerosol cooling: the best factor is ${bestFactor(sensitivities[0]!)} at ${sensitivities[0]} °C and ${bestFactor(sensitivities.at(-1)!)} at ${sensitivities.at(-1)} °C.`
	);
</script>

<ChartFrame
	{title}
	description={text}
	sample={() => ({ row: two(chosen.ecs), column: `×${chosen.factor.toFixed(1)}`, value: chosen.error })}
	legend={[
		{ label: 'Small error', colour: seriesColour(1), mark: 'area' },
		{ label: `Error of ${two(faded)} °C or more`, colour: seriesColour(1), mark: 'area', opacity: 0.04 },
		{ label: 'Close pair (dot)', colour: 'var(--text)', mark: 'area' },
		{ label: 'Your pair', colour: seriesColour(2), mark: 'outline' }
	]}
	table={() => ({
		columns: ['Sensitivity, °C', ...factors.map((f) => `×${f.toFixed(1)}`)],
		rows: sensitivities.map((ecs) => [two(ecs), ...pairs.filter((p) => p.ecs === ecs).map((p) => `${two(p.error)}${p.close ? ' close' : ''}`)])
	})}
>
	<PlotArea
		label="{title}. {text}"
		height={380}
		options={(Plot) => {
			const at = { x: (p: Pair) => p.ecs, y: (p: Pair) => p.factor };
			return {
				marginBottom: 44,
				x: { type: 'band', domain: sensitivities, label: 'Climate sensitivity, °C', labelAnchor: 'center', padding: 0.05, ticks: sensitivities.filter(Number.isInteger) },
				y: { type: 'band', domain: [...factors].reverse(), label: 'Aerosol cooling, times the model’s', padding: 0.05, ticks: [0, 0.5, 1, 1.5, 2], tickFormat: (d: number) => d.toFixed(1) },
				marks: [
					Plot.cell(pairs, { ...at, fill: seriesColour(1), fillOpacity: shade, title: (p: Pair) => `${two(p.ecs)} °C, ×${p.factor.toFixed(1)}: error ${two(p.error)} °C` }),
					Plot.dot(close, { ...at, r: 2, fill: 'var(--text)' }),
					Plot.cell([chosen], { ...at, stroke: seriesColour(2), strokeWidth: 3, fill: 'none', inset: -1 })
				]
			};
		}}
	/>
</ChartFrame>
