<!-- Climate sensitivity against the strength of aerosol cooling, judged by the temperature record. -->
<script lang="ts">
	import { onMount } from 'svelte';
	import { asset, resolve } from '$app/paths';
	import { fixed, PlumeChart } from '../../charts';
	import Slider from '../../energy-balance/Slider.svelte';
	import { ebmModule, ebmService } from '../../models/ebm';
	import { bandAt, fairService, isAbort } from '../../models/fair';
	import type { NewRun } from '../../session/run-registry';
	import type { ExperimentProps } from '../catalogue';
	import ExperimentRun from '../ExperimentRun.svelte';
	import { fairFiles } from '../fair-files';
	import { expose } from '../handle';
	import Kind from '../Kind.svelte';
	import PackSources from '../PackSources.svelte';
	import { describeSensitivityRun, FORCING, sensitivityInputs, sensitivityRecord } from './describe';
	import { AEROSOL, annualMeans, BASELINE, DOUBLING, extent, judge, LATE, SENSITIVITY, stops, type ObservedRecord, type Pair, type Responses } from './fit';
	import FitMap from './FitMap.svelte';

	let { claims }: ExperimentProps = $props();

	const SCENARIO = 'ssp245';
	const two = fixed(2);

	interface Results {
		description: NewRun;
		record: ObservedRecord;
		/** First calendar year of every warming series. */
		start: number;
		scenario: string;
		pairs: Pair[];
		best: Pair;
		close: Pair[];
		tcr: Map<number, number>;
		/** Median aerosol forcing in 2019, W m⁻². */
		aerosol2019: number;
		files: string[];
	}
	let results = $state.raw<Results | null>(null);
	let failed = $state('');
	let ecs = $state(3);
	let factor = $state(1);

	async function load(signal: AbortSignal): Promise<Results> {
		const [{ observations, record }, fair] = await Promise.all([
			sensitivityRecord(asset('model-packs/observations/manifest.json')),
			fairService().run({ scenario: SCENARIO, outputs: [FORCING.output, FORCING.aerosols], percentiles: [FORCING.percentile] }, { supersede: 'experiment-sensitivity', signal })
		]);
		// The visitor may have left while the observations were still loading.
		signal.throwIfAborted();
		const { params, doublingForcing, sensitivities } = sensitivityInputs(fair);
		const [forcing, aerosol] = [bandAt(fair, FORCING.output, FORCING.percentile), bandAt(fair, FORCING.aerosols, FORCING.percentile)];
		const start = fair.years[0]!;
		const solved = await Promise.all(
			sensitivities.map(async (sensitivity) => {
				const settings = { ...params, feedback: doublingForcing / sensitivity };
				const [total, alone] = await Promise.all([forcing, aerosol].map((f) => ebmService().run('twoLayer', { params: settings, forcing: f, doublingForcing })));
				return { sensitivity, tcr: total!.tcr, responses: { start, total: annualMeans(total!.surface), aerosol: annualMeans(alone!.surface) } satisfies Responses };
			})
		);
		signal.throwIfAborted();
		const fit = judge(new Map(solved.map((s) => [s.sensitivity, s.responses])), record);
		return {
			description: describeSensitivityRun(ebmModule(), fair, observations, { record, ...fit }),
			record,
			start,
			scenario: fair.scenario.label,
			...fit,
			tcr: new Map(solved.map((s) => [s.sensitivity, s.tcr])),
			aerosol2019: annualMeans(aerosol)[2019 - start]!,
			files: observations.files
		};
	}

	const chosen = $derived(results?.pairs.find((p) => p.ecs === ecs && p.factor === factor));
	const summary = $derived.by(() => {
		if (!results) return null;
		const { close } = results;
		const leastError = (value: number) => close.filter((p) => p.ecs === value).reduce((a, b) => (b.error < a.error ? b : a));
		const range = extent(close.map((p) => p.ecs));
		return {
			ecs: range,
			factor: extent(close.map((p) => p.factor)),
			late: extent(close.map((p) => p.late)),
			now: extent(close.map((p) => p.now)),
			/** Close pairs at the end of the slider: the record does not bound the sensitivity there. */
			edges: [range[0] === SENSITIVITY.min, range[1] === SENSITIVITY.max],
			low: leastError(range[0]),
			high: leastError(range[1])
		};
	});
	const chart = $derived.by(() => {
		if (!results || !chosen) return null;
		const { start, close, record } = results;
		const from = BASELINE.from - start;
		const years = Array.from({ length: LATE.to - BASELINE.from + 1 }, (_, i) => BASELINE.from + i);
		const warming = chosen.warming.subarray(from, from + years.length);
		const ranges = years.map((_, i) => extent(close.map((p) => p.warming[from + i]!)));
		const observed = record.mean.rows.filter((r) => r.complete);
		const last = years.length - 1;
		const [low, high] = ranges[last]!;
		const firstObserved = observed[0]!;
		const lastObserved = observed.at(-1)!;
		return {
			years,
			chosen: warming,
			low: ranges.map((r) => r[0]),
			high: ranges.map((r) => r[1]),
			observed: { x: observed.map((r) => r.year), y: observed.map((r) => r.value) },
			description: [
				`Your pair (sensitivity ${two(chosen.ecs)} °C, aerosol factor ${chosen.factor.toFixed(1)}) goes from ${two(warming[0]!)} °C in ${years[0]} to ${two(warming[last]!)} °C in ${years[last]}.`,
				`In ${years[last]} the close pairs range from ${two(low)} °C to ${two(high)} °C.`,
				`The IGCC record goes from ${two(firstObserved.value)} °C in ${firstObserved.year} to ${two(lastObserved.value)} °C in ${lastObserved.year}.`,
				`Warming is relative to the ${BASELINE.from}–${BASELINE.to} mean.`
			].join(' ')
		};
	});
	const lastTen = $derived(results?.record.decades[0]);

	function pick(pair: Pair) {
		ecs = pair.ecs;
		factor = pair.factor;
	}

	onMount(() => {
		const controller = new AbortController();
		const { signal } = controller;
		load(signal).then(
			(found) => {
				if (!signal.aborted) results = found;
			},
			(err: unknown) => {
				if (!signal.aborted && !isAbort(err)) failed = err instanceof Error ? err.message : String(err);
			}
		);
		const hide = expose('sensitivity', { results: () => results, chosen: () => chosen });
		return () => {
			controller.abort();
			hide();
		};
	});
</script>

<section>
	<h2>Try it</h2>
	<p>
		Two things decide most of how far the Earth has warmed so far: how strongly the climate reacts, and how much of the push from greenhouse gases aerosols have hidden.
		Choose both, and see whether the model still follows the record.
	</p>
	<div class="controls">
		<div class="wide">
			<Slider label="Climate sensitivity" bind:value={ecs} {...SENSITIVITY} show={(v) => `${two(v)} °C`} hint="Warming that a doubling of CO₂ ends in." testid="ecs" />
		</div>
		<div class="wide">
			<Slider
				label="Strength of aerosol cooling"
				bind:value={factor}
				{...AEROSOL}
				show={(v) => `×${v.toFixed(1)}${results ? `, ${two(v * results.aerosol2019)} W m⁻² in 2019` : ''}`}
				hint="Times the cooling that the FaIR model computes from emissions, in every year."
				testid="aerosol"
			/>
		</div>
	</div>
	{#if claims}
		<p class="hint">Assessed by the IPCC: sensitivity {claims.get('ar6-ecs')?.quantity}. Aerosol forcing in 2019: {claims.get('ar6-aerosol-erf-2019')?.quantity}.</p>
	{/if}

	{#if failed}
		<p class="error" role="alert">The experiment could not run: {failed}</p>
	{:else if !results || !chosen || !summary || !chart || !lastTen}
		<p class="status" role="status">Running {stops(SENSITIVITY).length * stops(AEROSOL).length} pairs…</p>
	{:else}
		<div class="controls">
			<button type="button" onclick={() => pick(summary.low)} data-testid="pick-low">Least sensitive close pair</button>
			<button type="button" onclick={() => pick(results!.best)} data-testid="pick-best">Best pair</button>
			<button type="button" onclick={() => pick(summary.high)} data-testid="pick-high">Most sensitive close pair</button>
		</div>
		<p class="headline" role="status" data-testid="verdict" data-close={chosen.close}>
			This pair is <strong>{chosen.close ? 'close to the record' : 'not close to the record'}</strong>: it misses it by
			<span data-testid="error">{two(chosen.error)}</span> °C. The best pair misses it by <span data-testid="best-error">{two(results.best.error)}</span> °C, and the
			datasets differ from each other by <span data-testid="spread">{two(results.record.spread)}</span> °C.
		</p>
		<dl class="tiles">
			<div><dt>Warming in {lastTen.years.from}–{lastTen.years.to}</dt><dd><span data-testid="now">{two(chosen.now)}</span> °C</dd><dd class="hint">record: <span data-testid="now-observed">{two(lastTen.value)}</span> °C</dd></div>
			<div><dt>Warming in {LATE.from}–{LATE.to}</dt><dd><span data-testid="late">{two(chosen.late)}</span> °C</dd><dd class="hint">{results.scenario}</dd></div>
			<div><dt>Transient response (TCR)</dt><dd><span data-testid="tcr">{two(results.tcr.get(ecs)!)}</span> °C</dd><dd class="hint">when CO₂ has doubled at 1% a year</dd></div>
		</dl>

		<PlumeChart
			title="Your pair, every close pair, and the record"
			unit="°C above 1850–1900"
			x={chart.years}
			median={chart.chosen}
			medianLabel="Your pair"
			description={chart.description}
			bands={[{ label: 'Range of the close pairs', low: chart.low, high: chart.high }]}
			series={[{ label: 'Record: IGCC multi-dataset mean', x: chart.observed.x, y: chart.observed.y }]}
		/>
		<Kind of={{ observed: 'the record', emulated: `your pair and the range, two-layer model under the forcing of ${results.scenario} from FaIR`, illustrative: 'the sensitivity and aerosol strength you chose' }} />

		<h2>What the record can and cannot tell</h2>
		<p data-testid="finding">
			{results.close.length} of {results.pairs.length} pairs are close. They have sensitivities from <span data-testid="close-ecs-low">{two(summary.ecs[0])}</span> to
			<span data-testid="close-ecs-high">{two(summary.ecs[1])}</span> °C and aerosol factors from {summary.factor[0].toFixed(1)} to {summary.factor[1].toFixed(1)}.
			{#if summary.edges[0] && summary.edges[1]}
				That is the whole of the sensitivity slider: judged this way, the record alone rules out none of it.
			{:else if summary.edges[0] || summary.edges[1]}
				That reaches the {summary.edges[0] ? 'lower' : 'upper'} end of the sensitivity slider, so the record alone sets no bound there.
			{/if}
			A sensitive climate fits if aerosols have hidden much, and an insensitive one if they have hidden little.
		</p>
		<p>
			Under the same emissions the close pairs then part: by {LATE.from}–{LATE.to} they warm by <strong><span data-testid="late-low">{two(summary.late[0])}</span> to
			<span data-testid="late-high">{two(summary.late[1])}</span> °C</strong>. In {results.scenario} aerosol cooling shrinks while CO₂ goes on rising, so less and less hides the
			sensitivity.
		</p>
		<FitMap pairs={results.pairs} {chosen} faded={results.best.error + 4 * results.record.spread} />
		<Kind of={{ emulated: 'the two-layer model for every pair', observed: 'the record it is compared with' }} />

		<h2>How “close” is judged</h2>
		<p>
			The <strong>error</strong> of a pair is the root-mean-square difference between model and record over {results.record.decades.length} ten-year means, from
			{results.record.decades.at(-1)!.years.from} to {lastTen.years.to}, both relative to their own mean over 1850–1900. Ten years, because the model has no El Niño and no weather.
			The <strong>spread</strong> is how far HadCRUT5, ERA5 and JMA differ, highest minus lowest, as the root mean square over the {results.record.compared} of those ten-year
			periods that at least two of them cover. A pair is <strong>close</strong> if its error is at most the error of the best pair plus the spread: the datasets then differ from
			each other by more than the pair differs in fit from the best one.
		</p>
		<p>
			This rule was written down before any pair was run and has not been changed to suit the result. It is generous: it weighs every period alike, so a close pair can still miss
			the last ten years, where the close pairs have {two(summary.now[0])} to {two(summary.now[1])} °C and the record {two(lastTen.value)} °C. Another rule would draw another line. It
			is not an estimate of climate sensitivity: for that, see the assessed range below, which rests on more evidence than this.
		</p>
		<p>
			The model is the <a href={resolve('/two-layer')}>two-layer model</a> with λ = {DOUBLING} W m⁻² divided by the sensitivity, and its other numbers at the mean of 16 CMIP5 models. Its
			forcing is the median total forcing of FaIR, plus the factor less one times the median aerosol forcing. Scaling the cooling scales all of its history alike. The
			<a href={resolve('/fair')}>FaIR page</a> shows the sensitivity and the aerosol forcing of each of its members, which were chosen by more evidence than temperature.
		</p>
		<p>One record covers every pair. The sliders select a result from this grid.</p>
		<ExperimentRun label="The sensitivity experiment" run={results.description} />
		<PackSources files={{ observations: results.files, scenarios: fairFiles([SCENARIO]) }} />
	{/if}
</section>

<style>
	.wide {
		flex: 1 1 18rem;
	}
	.headline {
		font-size: var(--text-lg);
	}
	.tiles {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-3) var(--space-6);
		margin: 0 0 var(--space-4);
	}
	dt {
		color: var(--text-muted);
		font-size: var(--text-sm);
	}
	dd {
		margin: 0;
		font-size: var(--text-lg);
		font-weight: 600;
		font-variant-numeric: tabular-nums;
	}
	dd.hint {
		font-size: var(--text-xs);
		font-weight: 400;
	}
</style>
