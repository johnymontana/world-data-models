<!-- Compare recorded CO₂ with the SSPs after their shared history, then follow those paths through 2100. -->
<script lang="ts">
	import { onMount } from 'svelte';
	import { asset, resolve } from '$app/paths';
	import { parseGlobal } from '../../budget/packs';
	import { fixed, PlumeChart, REFERENCE, seriesColour } from '../../charts';
	import { LineagePanel } from '../../lineage';
	import { fairService, periodSummary } from '../../models/fair';
	import { VerifiedPack } from '../../packs/verified';
	import { describeFairRun } from '../../session';
	import type { ExperimentProps } from '../catalogue';
	import ExperimentRun from '../ExperimentRun.svelte';
	import { fairFiles } from '../fair-files';
	import { expose } from '../handle';
	import Kind from '../Kind.svelte';
	import PackSources from '../PackSources.svelte';
	import { FIRST, LAST, recordedCo2, scenarioCo2, SCENARIOS } from './emissions';

	let { claims }: ExperimentProps = $props();
	const claimId = 'cmip7-high-emissions-implausible';
	const design = $derived(claims?.get(claimId));
	const gt = fixed(3);
	const degrees = fixed(2);
	const historyUrl = asset('model-packs/emissions-history/manifest.json');
	let whole = $state(false);
	let failed = $state('');
	let shown = $state.raw<Awaited<ReturnType<typeof compare>> | null>(null);

	async function compare(signal: AbortSignal) {
		const history = await VerifiedPack.open(historyUrl);
		const record = recordedCo2(parseGlobal(await history.text('global.csv')));
		signal.throwIfAborted();
		const fair = fairService();
		const paths = await Promise.all(
			SCENARIOS.map(async (scenario, i) => {
				const [table, run] = await Promise.all([
					fair.emissions({ scenario, species: ['CO2'] }),
					fair.run({ scenario }, { supersede: `experiment-plausibility-${scenario}`, signal })
				]);
				const warming = periodSummary(run, 'warming', 2081, LAST);
				return {
					...run.scenario, ...scenarioCo2(table), colour: seriesColour(i + 1),
					low: warming(5), median: warming(50), high: warming(95), run: describeFairRun(run)
				};
			})
		);
		return { history, record, paths, last: record.x.at(-1)! };
	}

	onMount(() => {
		const controller = new AbortController();
		const hide = expose('plausibility', { shown: () => shown });
		compare(controller.signal).then(
			(result) => {
				if (!controller.signal.aborted) shown = result;
			},
			(err) => {
				if (controller.signal.aborted) return;
				failed = err instanceof Error ? err.message : String(err);
				controller.abort();
			}
		);
		return () => {
			controller.abort();
			hide();
		};
	});
</script>

<section>
	<h2>Try it</h2>
	<p>
		How closely do the scenarios track recent CO₂ emissions? Compare the years on record, then extend the lines to see where those paths lead.
		The scenarios were re-harmonised to a common emissions history through 2021. The comparison starts in {FIRST}, when each scenario begins to follow its own path.
	</p>
	<p>
		Use <strong>SSP5-8.5 as a stress test</strong>. Whether such high emissions are plausible depends on judgements about energy costs and policy.
		A few years of agreement cannot tell us how likely a pathway is. See the
		<a href="{resolve('/knowledge')}?id={claimId}&store=knowledge">CMIP7 scenario design claim</a>{#if design} as of <time datetime={design.as_of}>{design.as_of}</time>{/if}.
	</p>
	{#if failed}<p class="error" role="alert">Could not compare emissions and warming. {failed}</p>{/if}
	<p class="status" role="status" data-testid="status" data-state={failed ? 'failed' : shown ? 'ready' : 'running'}>
		{#if !shown && !failed}Reading the emissions record and running FaIR for all eight scenarios…{/if}
	</p>

	{#if shown}
		<div class="controls">
			<label><input type="checkbox" bind:checked={whole} data-testid="whole" /> Extend the scenarios to {LAST}</label>
		</div>
		<PlumeChart
			title="Global CO₂ emissions from fossil fuels, industry and land use"
			unit="GtCO₂ per year"
			x={shown.record.x}
			median={shown.record.y}
			medianLabel="Recorded CO₂"
			colour={REFERENCE}
			series={shown.paths}
			domain={[FIRST, whole ? LAST : shown.last]}
			zero={whole}
			format={gt}
			description="Recorded emissions go from {gt(shown.record.y[0]!)} GtCO₂ per year in {FIRST} to {gt(shown.record.y.at(-1)!)} in {shown.last}. Eight scenarios run from {FIRST} to {whole ? LAST : shown.last}. The table gives each annual total."
		/>
		<Kind of={{ observed: 'the annual estimates of recorded CO₂', illustrative: 'the eight emissions scenarios' }} />
		<p class="hint">
			The record ends in {shown.last}. These estimates can be revised. We exclude the following year’s projection, which also subtracts the CO₂ absorbed by cement.
			Negative emissions mean that removals exceed releases.
		</p>
		<LineagePanel of="recorded CO₂" packs={[{ url: historyUrl, opened: shown.history, files: ['global.csv'] }]} />

		<h2>What would those paths mean for warming?</h2>
		<p>
			FaIR runs each scenario with all its emissions, including methane and sulphur. We average global warming over 2081–{LAST} for each member
			relative to its own 1850–1900 mean, then take the percentiles across members. The spread describes the model response within each scenario.
			It gives no odds of following that scenario.
		</p>
		<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
		<div class="scroll" role="region" aria-label="Scenario emissions and warming" tabindex="0">
			<table data-testid="warming">
				<caption>Scenario CO₂ in GtCO₂ per year and warming in 2081–{LAST} in °C above 1850–1900</caption>
				<thead>
					<tr>
						<th scope="col">Scenario</th>
						<th scope="col" class="num">CO₂ in {shown.last}</th>
						<th scope="col" class="num">CO₂ in {LAST}</th>
						<th scope="col" class="num">5th percentile (°C)</th>
						<th scope="col" class="num">Median (°C)</th>
						<th scope="col" class="num">95th percentile (°C)</th>
					</tr>
				</thead>
				<tbody>
					{#each shown.paths as path (path.id)}
						<tr data-path={path.id}>
							<th scope="row">{path.label}{#if path.id === 'ssp585'} (stress test){/if}</th>
							<td class="num">{gt(path.y[shown.last - FIRST]!)}</td>
							<td class="num">{gt(path.y.at(-1)!)}</td>
							<td class="num">{degrees(path.low)}</td>
							<td class="num">{degrees(path.median)}</td>
							<td class="num">{degrees(path.high)}</td>
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
		<Kind of={{ illustrative: 'scenario CO₂', emulated: 'warming from FaIR in this tab' }} />
		<h3>The model runs</h3>
		{#each shown.paths as path (path.id)}
			<ExperimentRun label={path.label} run={path.run} />
		{/each}
	{/if}
	<PackSources files={{ 'emissions-history': ['global.csv'], scenarios: fairFiles(SCENARIOS) }} />
</section>
