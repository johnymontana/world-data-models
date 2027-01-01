<!-- Warming against cumulative CO2 for five scenarios, beside the assessed carbon budgets. -->
<script lang="ts">
	import { onMount } from 'svelte';
	import { asset, resolve } from '$app/paths';
	import { emittedBetween } from '../../budget/budget';
	import { latest } from '../../budget/latest';
	import { LIMITS, loadBudgetData, type BudgetData, type Limit } from '../../budget/packs';
	import { fixed, REFERENCE, seriesColour } from '../../charts';
	import { bandAt, fairService, type EmissionsTable } from '../../models/fair';
	import type { ExperimentProps } from '../catalogue';
	import { expose } from '../handle';
	import Kind from '../Kind.svelte';
	import PackSources from '../PackSources.svelte';
	import { AFOLU, budgetBars, co2Edits, COUNT_FROM, cumulativeCo2, emittedAt, END, FFI, SAME_OTHERS, SCENARIOS, START, straightness, type Path } from './carbon';
	import CarbonChart from './CarbonChart.svelte';

	let { claims }: ExperimentProps = $props();

	const gt = fixed(0);
	const two = fixed(2);

	let data = $state.raw<BudgetData | null>(null);
	let failed = $state('');
	let sameOthers = $state(false);
	let limit = $state<Limit>('1.5');
	let whole = $state(false);
	/** With whose other gases they were run is part of the result, so that text and lines always agree. */
	let shown = $state.raw<{ sameOthers: boolean; paths: Path[] } | null>(null);

	const fail = (err: unknown) => (failed = err instanceof Error ? err.message : String(err));
	const runs = latest<{ sameOthers: boolean; paths: Path[] }>(0, { done: (result) => ((shown = result), (failed = '')), failed: fail });

	async function load(same: boolean, signal: AbortSignal) {
		const fair = fairService();
		const paths = await Promise.all(
			SCENARIOS.map(async (id): Promise<Path> => {
				const table: EmissionsTable = await fair.emissions({ scenario: id, species: [FFI, AFOLU] });
				const request = same ? { scenario: SAME_OTHERS, edits: co2Edits(table) } : { scenario: id };
				const run = await fair.run({ ...request, percentiles: [50] }, { supersede: `experiment-carbon-${id}`, signal });
				const first = START - run.years[0]!;
				return { id, label: labels.get(id) ?? id, emitted: cumulativeCo2(table), warming: bandAt(run, 'warming', 50).slice(first, first + END - START + 1) };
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
		return assessments.map((a, i) => ({ label: `${a.label}, from ${a.from}`, colour: colours[i]!, bars: budgetBars(a, at2020 + (a.from > COUNT_FROM ? emittedBetween(history, COUNT_FROM, a.from - 1) : 0)) }));
	});
	const even = $derived(data ? data.budgets.ar6.budgets[limit][data.budgets.ar6.likelihoods.indexOf(50)]! : NaN);

	onMount(() => {
		loadBudgetData((pack) => asset(`model-packs/${pack}/manifest.json`)).then((found) => (data = found), fail);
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

	{#if failed}<p class="error" role="alert">The experiment could not run: {failed}</p>{/if}
	<p class="status" role="status" data-testid="status" data-state={shown && shown.sameOthers === sameOthers ? 'ready' : 'running'} data-same={shown?.sameOthers}>
		{#if !failed && shown?.sameOthers !== sameOthers}Running five pathways…{/if}
	</p>
	{#if shown && lines && data}
		<div class={{ stale: shown.sameOthers !== sameOthers }}>
			<CarbonChart paths={shown.paths} budgets={bars} {limit} {whole} tcre={data.budgets.tcre.best} />
			<Kind of={{ emulated: `the lines, FaIR’s median${shown.sameOthers ? ', with SSP2-4.5’s other emissions' : ''}`, assessed: 'the budgets and the TCRE', illustrative: 'the pathways: scenarios, not forecasts' }} />
			<p class="hint">
				The CO₂ of a scenario is counted from {START}. The bars begin where the emissions before them end: at the start of {COUNT_FROM} for the IPCC’s, and for the update after the
				recorded emissions since.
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
		</div>
	{/if}

	{#if data}
		<h2>The assessed budgets</h2>
		<p>
			GtCO₂ that can still be emitted from the start of the year given. The columns are <strong>chances of staying below the limit, not error bars</strong>: a smaller budget gives a better chance.
			They cover the uncertainty in how strongly the climate reacts to CO₂. Other uncertainties come on top, above all how far the other emissions are
			cut{#if claims?.get('ar6-budget-non-co2')?.quantity}: {claims.get('ar6-budget-non-co2')?.quantity}{/if}.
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
		<p><a href={resolve('/carbon-budget')}>The carbon budget page</a> spends these budgets year by year, and lets you draw a path to net zero.</p>
	{/if}
	<PackSources files={{ 'ar6-budgets': ['budgets.json'], 'emissions-history': ['global.csv'], scenarios: ['calibrated_constrained_parameters.csv', 'emissions_historical.csv', ...SCENARIOS.map((s) => `emissions_${s}.csv`), 'forcing_solar_volcanic.csv'] }} />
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
