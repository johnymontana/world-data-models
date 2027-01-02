<!-- Warming against cumulative CO2 for five scenarios, beside the assessed carbon budgets. -->
<script lang="ts">
	import DomainWarning from '../../models/fair/DomainWarning.svelte';
	import { onMount } from 'svelte';
	import { asset, resolve } from '$app/paths';
	import { emittedBetween } from '../../budget/budget';
	import { latest } from '../../budget/latest';
	import { LIMITS, loadBudgetData, type BudgetData, type Limit } from '../../budget/packs';
	import { fixed, REFERENCE, seriesColour } from '../../charts';
	import { LineagePanel } from '../../lineage';
	import { bandAt, fairService, type EmissionsTable, type FairRun } from '../../models/fair';
	import { describeFairRun, type NewRun } from '../../session';
	import ExperimentRun from '../ExperimentRun.svelte';
	import { fairFiles } from '../fair-files';
	import { expose } from '../handle';
	import Kind from '../Kind.svelte';
	import PackSources from '../PackSources.svelte';
	import { AFOLU, budgetBars, co2Edits, COUNT_FROM, cumulativeCo2, emittedAt, END, FFI, SAME_OTHERS, SCENARIOS, START, straightness, type Path } from './carbon';
	import CarbonChart from './CarbonChart.svelte';

	const gt = fixed(0);
	const two = fixed(2);

	let data = $state.raw<BudgetData | null>(null);
	/** Apart from each other, so that a run that succeeds does not hide a pack that could not be read. */
	let runFailed = $state('');
	let dataFailed = $state('');
	let sameOthers = $state(false);
	let limit = $state<Limit>('1.5');
	let whole = $state(false);
	/** With whose other gases they were run is part of the result, so that text and lines always agree. */
	type Result = Path & Pick<FairRun, 'domain' | 'inputs'> & { run: NewRun };
	interface Shown {
		sameOthers: boolean;
		paths: Result[];
	}
	let shown = $state.raw<Shown | null>(null);

	const message = (err: unknown) => (err instanceof Error ? err.message : String(err));
	const runs = latest<Shown>(0, { done: (result) => ((shown = result), (runFailed = '')), failed: (err) => (runFailed = message(err)) });

	async function load(same: boolean, signal: AbortSignal) {
		const fair = fairService();
		const paths = await Promise.all(
			SCENARIOS.map(async (id): Promise<Result> => {
				const table: EmissionsTable = await fair.emissions({ scenario: id, species: [FFI, AFOLU] });
				const request = same ? { scenario: SAME_OTHERS, edits: co2Edits(table) } : { scenario: id };
				const run = await fair.run({ ...request, percentiles: [50] }, { supersede: `experiment-carbon-${id}`, signal });
				const first = START - run.years[0]!;
				return { id, domain: run.domain, inputs: run.inputs, label: labels.get(id) ?? id, emitted: cumulativeCo2(table), warming: bandAt(run, 'warming', 50).slice(first, first + END - START + 1), run: describeFairRun(run) };
			})
		);
		return { sameOthers: same, paths };
	}
	let labels = new Map<string, string>();
	$effect(() => {
		const same = sameOthers;
		runs.start(async (signal) => {
			labels = new Map((await fairService().info()).scenarios.map((s) => [s.id, s.label]));
			return load(same, signal);
		});
	});

	const lines = $derived(shown?.paths.map((path) => ({ path, line: straightness(path), reached: emittedAt(path, Number(limit)) })));
	const assessments = $derived(data ? [data.budgets.ar6, data.budgets.update] : []);
	const colours = [REFERENCE, seriesColour(7)];
	const bars = $derived.by(() => {
		if (!data || !shown) return [];
		// Until 2020 every path has the same CO2. What was emitted since comes from the budget pack's record, not from a scenario.
		const at2020 = shown.paths[0]!.emitted[COUNT_FROM - START]!;
		const { history } = data;
		return assessments.map((a, i) => {
			const before = at2020 + (a.from > COUNT_FROM ? emittedBetween(history, COUNT_FROM, a.from - 1) : 0);
			return { id: a.id, from: a.from, before, label: `${a.label}, from ${a.from}`, colour: colours[i]!, bars: budgetBars(a, before) };
		});
	});
	const u = $derived(data?.budgets.uncertainties);
	const even = $derived(data ? data.budgets.ar6.budgets[limit][data.budgets.ar6.likelihoods.indexOf(50)]! : NaN);

	onMount(() => {
		loadBudgetData((pack) => asset(`model-packs/${pack}/manifest.json`)).then((found) => (data = found), (err) => (dataFailed = message(err)));
		const hide = expose('carbon', { shown: () => shown, lines: () => lines, bars: () => bars });
		return () => {
			runs.stop();
			hide();
		};
	});
</script>

<section>
	<h2>Try it</h2>
	<p>
		Warming follows all the CO₂ ever emitted, whenever it was emitted, and nearly in a straight line. That is why there can be a budget at all. The lines below are not drawn with a
		ruler: each is the median of an ensemble run in this tab. Other emissions, such as methane and sulphur, tilt and bend them: tick the box to see how much.
	</p>
	<div class="controls">
		<label class="field">
			Warming limit
			<select bind:value={limit} data-testid="limit">
				{#each LIMITS as value (value)}<option {value}>{value} °C</option>{/each}
			</select>
		</label>
		<label><input type="checkbox" bind:checked={sameOthers} data-testid="same-others" /> Give every pathway the other emissions of SSP2-4.5, so that only CO₂ differs</label>
		<label><input type="checkbox" bind:checked={whole} data-testid="whole" /> Show the whole path from 1850 to 2100</label>
	</div>

	{#if runFailed}<p class="error" role="alert">The experiment could not run: {runFailed}</p>{/if}
	{#if dataFailed}<p class="error" role="alert">The assessed budgets and the record of emissions could not be read, and nothing is shown without them: {dataFailed}</p>{/if}
	<p class="status" role="status" data-testid="status" data-state={runFailed || dataFailed ? 'failed' : shown && shown.sameOthers === sameOthers ? 'ready' : 'running'} data-same={shown?.sameOthers}>
		{#if !runFailed && !dataFailed && shown?.sameOthers !== sameOthers}Running five pathways…{/if}
	</p>
	{#if shown && lines && data}
		<div class={{ stale: shown.sameOthers !== sameOthers }}>
			{#each shown.paths as path (path.id)}
				<DomainWarning run={path} label={path.label} />
			{/each}
			<CarbonChart paths={shown.paths} budgets={bars} {limit} {whole} tcre={data.budgets.tcre.best} />
			<Kind of={{ emulated: `the lines, FaIR’s median${shown.sameOthers ? ', with SSP2-4.5’s other emissions' : ''}`, assessed: 'the budgets and the TCRE', illustrative: 'the pathways from 2022 on: scenarios, not forecasts' }} />
			<p class="hint">
				The CO₂ of a scenario is counted from {START}. Each bar runs from the budget for an 83% chance of staying below its limit to the one for a 17% chance,
				with a mark at 50%. The budgets are counted from what was emitted before them:
				{#each bars as b, i (b.id)}{i > 0 ? ', and ' : ''}<span data-testid="before-{b.id}">{gt(b.before)}</span> GtCO₂ by the start of {b.from} for {b.id === 'ar6' ? 'the IPCC’s' : `the update’s, with the recorded emissions since ${COUNT_FROM} added`}{/each}.
			</p>

			<h2>How straight, and what bends it</h2>
			<p>
				From the start of {COUNT_FROM} until a pathway stops adding CO₂, or to {END}. The <strong>slope</strong> joins the two ends. The <strong>bend</strong> is the furthest the
				warming gets from that straight line. The IPCC’s slope for CO₂ alone, the TCRE, is {two(data.budgets.tcre.best)} °C per 1000 GtCO₂, likely {two(data.budgets.tcre.low)} to
				{two(data.budgets.tcre.high)}. The slopes here include the warming and cooling by everything else, so they need not equal it.
			</p>
			<div class="scroll">
				<table data-testid="lines">
					<caption class="visually-hidden">Slope and bend of each pathway, and when its median reaches {limit} °C</caption>
					<thead>
						<tr><th scope="col">CO₂ of</th><th scope="col" class="num">Until</th><th scope="col" class="num">GtCO₂ from {COUNT_FROM}</th><th scope="col" class="num">Slope, °C per 1000 GtCO₂</th><th scope="col" class="num">Bend, °C</th><th scope="col" class="num">GtCO₂ from {COUNT_FROM} when it reaches {limit} °C</th></tr>
					</thead>
					<tbody>
						{#each lines as { path, line, reached } (path.id)}
							<tr data-path={path.id}>
								<th scope="row">{path.label}</th>
								<td class="num">{line.until}</td>
								<td class="num">{gt(line.emitted)}</td>
								<td class="num">{two(line.slope)}</td>
								<td class="num">{two(line.bend)}</td>
								<td class="num">{reached ? `${gt(reached.co2)} (in ${reached.year})` : `not by ${END}`}</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
			<p>
				The IPCC’s budget for an even chance of staying below {limit} °C is <span data-testid="even">{gt(even)}</span> GtCO₂ from {COUNT_FROM}. The last column differs from it, and
				between pathways, because the other emissions differ, because this model is not the IPCC’s whole assessment, and because its median has its own warming by {COUNT_FROM}.
				{#if shown.sameOthers}With the same other emissions everywhere the low pathways are steep: the warming that SSP2-4.5’s other emissions bring is divided by less CO₂.{/if}
			</p>
			{#if shown.sameOthers === sameOthers}
				<h2>Runs behind the lines</h2>
				{#if shown.sameOthers}
					<p>Each run starts with SSP2-4.5. Its edits replace fossil and land-use CO₂ with the annual emissions of the pathway named below.</p>
				{/if}
				{#each shown.paths as path (path.id)}
					<ExperimentRun label={shown.sameOthers ? `CO₂ of ${path.label}` : path.label} run={path.run} />
				{/each}
			{/if}
		</div>
	{/if}

	{#if data && u}
		<h2>The assessed budgets</h2>
		<p>
			GtCO₂ that can still be emitted from the start of the year given. The columns are <strong>chances of staying below the limit, not error bars</strong>: a smaller budget gives a better chance.
			They cover the uncertainty in how strongly the climate reacts to CO₂. The IPCC names others that they cover only in part or not at all, each in GtCO₂ either way:
			<span data-testid="uncertainties">how much it has warmed so far (±{gt(u.historical_warming)}), warming after net zero (±{gt(u.zero_emissions_commitment)}), how strongly the other
				emissions act (±{gt(u.non_co2_forcing_and_response)}), how far those are cut (±{gt(u.non_co2_mitigation)} or more) and recent emissions (±{gt(u.recent_emissions)})</span>.
		</p>
		<div class="scroll">
			<table data-testid="budgets">
				<caption class="visually-hidden">Remaining carbon budgets in GtCO₂ by limit and chance of staying below it</caption>
				<thead>
					<tr><th scope="col">Assessment</th><th scope="col">From</th><th scope="col">Limit</th>{#each data.budgets.likelihoods as p (p)}<th scope="col" class="num">{p}% chance</th>{/each}</tr>
				</thead>
				<tbody>
					{#each assessments as a (a.id)}
						{#each LIMITS as l (l)}
							<tr data-assessment={a.id} data-limit={l} class={{ chosen: l === limit }}>
								<th scope="row">{a.label}<br /><span class="hint">{a.table}</span></th>
								<td>{a.from}</td>
								<td>{l} °C</td>
								{#each a.budgets[l] as value, i (i)}<td class="num">{gt(value)}</td>{/each}
							</tr>
						{/each}
					{/each}
					{#each LIMITS as l (l)}
						<tr data-assessment="gcb2026" data-limit={l} class={{ chosen: l === limit }}>
							<th scope="row">Global Carbon Budget 2026<br /><span class="hint">average of the two above, carried forward; for 50% only</span></th>
							<td>{data.budgets.gcb.from}</td>
							<td>{l} °C</td>
							{#each data.budgets.likelihoods as p (p)}<td class="num">{p === 50 ? gt(data.budgets.gcb.average[l]) : '–'}</td>{/each}
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
		<Kind of={{ assessed: 'every number in this table' }} />
		<LineagePanel
			of="the budgets and emissions"
			testid="lineage-budget"
			packs={[
				{ url: asset('model-packs/ar6-budgets/manifest.json'), files: ['budgets.json'] },
				{ url: asset('model-packs/emissions-history/manifest.json'), files: ['global.csv'] },
				{ url: asset('model-packs/scenarios/manifest.json'), files: SCENARIOS.map((id) => `emissions_${id}.csv`).concat('emissions_historical.csv') }
			]}
		>
			<p>The lines accumulate each pathway’s CO₂. The bars use the assessed budgets and the record of emissions since {COUNT_FROM}.</p>
		</LineagePanel>
		<p><a href={resolve('/carbon-budget')}>The carbon budget page</a> spends these budgets year by year, and lets you draw a path to net zero.</p>
	{/if}
	<PackSources files={{ 'ar6-budgets': ['budgets.json'], 'emissions-history': ['global.csv'], scenarios: fairFiles(SCENARIOS) }} />
</section>

<style>
	.stale {
		opacity: 0.55;
	}
	.chosen {
		font-weight: 600;
		background: var(--surface-raised);
	}
</style>
