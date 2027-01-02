<!-- Cutting sulphur quickly or slowly, against the CO2 still to come in the same scenario. -->
<script lang="ts">
	import DomainWarning from '../../models/fair/DomainWarning.svelte';
	import { onMount } from 'svelte';
	import { resolve } from '$app/paths';
	import { latest } from '../../budget/latest';
	import { fixed, PlumeChart, SeriesChart, seriesColour, type Domain } from '../../charts';
	import Slider from '../../energy-balance/Slider.svelte';
	import { bandAt, fairService, type EmissionsEdit, type EmissionsTable, type FairRun } from '../../models/fair';
	import { describeFairRun, type NewRun } from '../../session';
	import type { ExperimentProps } from '../catalogue';
	import ExperimentRun from '../ExperimentRun.svelte';
	import { fairFiles } from '../fair-files';
	import { expose } from '../handle';
	import Kind from '../Kind.svelte';
	import PackSources from '../PackSources.svelte';
	import { CO2, difference, FIRST_CUT_YEAR, noMoreCo2, overtakes, peak, sulphur, SULPHUR, sulphurEdits, type Extra, type Schedule } from './aerosols';

	let { claims }: ExperimentProps = $props();

	/** One with falling, one with middling and one with lasting sulphur emissions. */
	const SCENARIOS = ['ssp126', 'ssp245', 'ssp370'] as const;
	const TABLE_YEARS = [2030, 2035, 2040, 2050, 2075, 2100];
	const END = 2100;
	const CHART: Domain = [2020, END];
	const two = fixed(2);

	let scenario = $state<(typeof SCENARIOS)[number]>('ssp245');
	/** Percent of the scenario's sulphur that is left. */
	let left = $state(20);
	let fastBy = $state(2030);
	let slowBy = $state(2060);

	interface Settings {
		scenario: string;
		fast: Schedule;
		slow: Schedule;
	}
	interface Unedited {
		table: EmissionsTable;
		run: FairRun;
		without: Pick<FairRun, 'inputs' | 'domain'> & { record: NewRun };
		/** Warming by the CO2 that the scenario still emits from 2027. */
		co2: Extra;
	}
	interface Shown extends Settings {
		unedited: Unedited;
		runs: { fast: FairRun; slow: FairRun };
		extra: { fast: Extra; slow: Extra };
	}
	const settings = $derived<Settings>({ scenario, fast: { factor: left / 100, by: fastBy }, slow: { factor: left / 100, by: slowBy } });
	let shown = $state.raw<Shown | null>(null);
	let failed = $state('');
	let labels = $state.raw<ReadonlyMap<string, string>>(new Map());
	const runs = latest<Shown>(200, {
		done: (result) => ((shown = result), (failed = '')),
		failed: (err) => (failed = err instanceof Error ? err.message : String(err))
	});

	/** The two runs that depend on the scenario alone. A failed pair is forgotten, so that it can be tried again. */
	const unedited = new Map<string, Promise<Unedited>>();
	const run = (id: string, edits: EmissionsEdit[], key?: string, signal?: AbortSignal) =>
		fairService().run({ scenario: id, edits, memberSeries: ['warming'] }, { supersede: key && `experiment-aerosols-${key}`, signal });
	function getUnedited(id: string): Promise<Unedited> {
		let found = unedited.get(id);
		if (!found) {
			found = (async () => {
				const table = await fairService().emissions({ scenario: id, species: [SULPHUR, ...CO2] });
				const [own, without] = await Promise.all([run(id, []), run(id, noMoreCo2(table))]);
				return { table, run: own, without: { inputs: without.inputs, domain: without.domain, record: describeFairRun(without) }, co2: difference(own, without) };
			})();
			unedited.set(id, found);
			found.catch(() => unedited.delete(id));
		}
		return found;
	}

	$effect(() => {
		const wanted = settings;
		runs.start(async (signal) => {
			const base = await getUnedited(wanted.scenario);
			// Settings may have moved on while the scenario ran.
			signal.throwIfAborted();
			const [fast, slow] = await Promise.all([run(wanted.scenario, sulphurEdits(base.table, wanted.fast), 'fast', signal), run(wanted.scenario, sulphurEdits(base.table, wanted.slow), 'slow', signal)]);
			return { ...wanted, unedited: base, runs: { fast, slow }, extra: { fast: difference(fast, base.run), slow: difference(slow, base.run) } };
		});
	});
	/** What is on screen is not yet what the controls say. */
	const waiting = $derived(
		!shown || shown.scenario !== settings.scenario || (['fast', 'slow'] as const).some((k) => shown![k].factor !== settings[k].factor || shown![k].by !== settings[k].by)
	);

	const facts = $derived.by(() => {
		if (!shown) return null;
		const { unedited, extra } = shown;
		const years = unedited.run.years;
		return {
			years,
			fastPeak: peak(years, extra.fast.median, END),
			slowPeak: peak(years, extra.slow.median, END),
			overtakes: overtakes(years, unedited.co2.median, extra.fast.median, END),
			none: extra.fast.median.every((v) => v === 0)
		};
	});
	const columns = $derived(
		shown && [
			{ id: 'fast', label: `Sulphur cut by ${shown.fast.by}`, extra: shown.extra.fast, colour: seriesColour(2) },
			{ id: 'slow', label: `Sulphur cut by ${shown.slow.by}`, extra: shown.extra.slow, colour: seriesColour(4) },
			{ id: 'co2', label: `CO₂ still emitted from ${FIRST_CUT_YEAR}`, extra: shown.unedited.co2, colour: seriesColour(1) }
		]
	);
	const name = (id: string) => labels.get(id) ?? id;
	const label = $derived(shown ? name(shown.scenario) : '');
	const percent = (factor: number) => `${Math.round(factor * 100)}%`;

	onMount(() => {
		fairService()
			.info()
			.then((info) => (labels = new Map(info.scenarios.map((s) => [s.id, s.label]))), () => {});
		const hide = expose('aerosols', { shown: () => shown });
		return () => {
			runs.stop();
			hide();
		};
	});
</script>

<section>
	<h2>Try it</h2>
	<p>
		Burning coal and oil sends up CO₂, which warms for centuries, and sulphur, which forms particles that cool for days or weeks. Stop both and the cooling ends first. Here only
		the sulphur changes, on a fast and a slow schedule, so that its part can be seen on its own.
	</p>
	<div class="controls">
		<label class="field">
			Scenario
			<select bind:value={scenario} data-testid="scenario">
				{#each SCENARIOS as id (id)}<option value={id}>{name(id)}</option>{/each}
			</select>
		</label>
		<div class="wide"><Slider label="Sulphur left" bind:value={left} min={0} max={100} step={5} show={(v) => `${v}% of the scenario’s`} hint="At 100% nothing is changed." testid="left" /></div>
		<div class="wide"><Slider label="Fast schedule: cut in full by" bind:value={fastBy} min={2027} max={2045} step={1} show={String} testid="fast-by" /></div>
		<div class="wide"><Slider label="Slow schedule: cut in full by" bind:value={slowBy} min={2046} max={2100} step={1} show={String} testid="slow-by" /></div>
	</div>

	{#if failed}<p class="error" role="alert">The model could not run: {failed}</p>{/if}
	<p class="status" role="status" data-testid="status" data-state={failed ? 'failed' : waiting ? 'running' : 'ready'}>{#if waiting && !failed}Running the model…{/if}</p>
	{#if shown && facts && columns}
		<div class={{ stale: waiting }}>
			<DomainWarning run={shown.runs.fast} label="the fast sulphur cut" />
			<DomainWarning run={shown.runs.slow} label="the slow sulphur cut" />
			<DomainWarning run={shown.unedited.without} label="the comparison without further CO₂" />
			<p class="headline" data-testid="headline">
				{#if facts.none}
					With all its sulphur left, {label} is unchanged: no extra warming in any year.
				{:else}
					Cutting sulphur to {percent(shown.fast.factor)} by {shown.fast.by} adds up to <strong><span data-testid="fast-peak">{two(facts.fastPeak.value)}</span> °C</strong>, reached in
					<span data-testid="fast-peak-year">{facts.fastPeak.year}</span>. By {shown.slow.by} instead, it adds up to <span data-testid="slow-peak">{two(facts.slowPeak.value)}</span> °C, in
					<span data-testid="slow-peak-year">{facts.slowPeak.year}</span>.
					{#if facts.overtakes}
						The CO₂ that {label} still emits from {FIRST_CUT_YEAR} adds more than the fast cut from <span data-testid="overtakes">{facts.overtakes}</span> on, and
						{two(shown.unedited.co2.median[END - 1750]!)} °C by {END}.
					{:else}
						The CO₂ that {label} still emits from {FIRST_CUT_YEAR} adds {two(shown.unedited.co2.median[END - 1750]!)} °C by {END}.
					{/if}
				{/if}
			</p>

			<SeriesChart
				title="Warming added: by cutting sulphur, and by the CO₂ still to come"
				unit="°C"
				x={facts.years}
				domain={CHART}
				series={columns.map((c) => ({ label: c.label, values: c.extra.median, colour: c.colour }))}
				description={columns.map((c) => `${c.label}: ${two(c.extra.median[2035 - 1750]!)} °C in 2035 and ${two(c.extra.median[END - 1750]!)} °C in ${END}`).join('. ') + `. Medians of the differences between runs, ${label}.`}
			/>
			<Kind of={{ emulated: `differences between FaIR runs of ${label}`, illustrative: 'the sulphur schedules, and CO₂ that stops at once' }} />

			<div class="scroll">
				<table data-testid="table">
					<caption class="hint">°C added at the start of the year: median, and the range from the 5th to the 95th percentile of the ensemble’s members</caption>
					<thead>
						<tr><th scope="col">Year</th>{#each columns as c (c.id)}<th scope="col" class="num">{c.label}</th>{/each}</tr>
					</thead>
					<tbody>
						{#each TABLE_YEARS as year (year)}
							<tr data-year={year}>
								<th scope="row">{year}</th>
								{#each columns as c (c.id)}
									<td class="num">{two(c.extra.median[year - 1750]!)} <span class="hint">({two(c.extra.low[year - 1750]!)} to {two(c.extra.high[year - 1750]!)})</span></td>
								{/each}
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
			<p class="hint">
				Each difference is taken within a member of the ensemble and then summarised. The range is wide because the strength of aerosol cooling is uncertain{#if claims?.get('ar6-aerosol-erf-2019')?.quantity}; the
					IPCC’s assessment of it is {claims.get('ar6-aerosol-erf-2019')?.quantity}{/if}. “CO₂ still emitted” is the scenario less the same scenario with no CO₂ at all from
				{FIRST_CUT_YEAR}: a yardstick, not a proposal.
			</p>

			<h2>The whole warming</h2>
			<PlumeChart
				title="Warming with and without the cuts, {label}"
				unit="°C above 1850–1900"
				x={facts.years}
				domain={[1990, END]}
				median={bandAt(shown.unedited.run, 'warming', 50)}
				medianLabel="{label}, unchanged"
				bands={[{ label: '5–95%, unchanged', low: bandAt(shown.unedited.run, 'warming', 5), high: bandAt(shown.unedited.run, 'warming', 95) }]}
				series={(['fast', 'slow'] as const).map((k, i) => ({ label: `Sulphur cut by ${shown![k].by}`, x: facts!.years, y: bandAt(shown!.runs[k], 'warming', 50), colour: columns![i]!.colour }))}
			/>
			<Kind of={{ emulated: 'FaIR’s median and range', illustrative: 'the sulphur schedules' }} />

			<h2>The sulphur</h2>
			<SeriesChart
				title="Sulphur emissions"
				unit="Mt SO₂ per year"
				x={shown.unedited.table.years}
				domain={[1950, END]}
				height={260}
				format={fixed(1)}
				series={[
					{ label: `${label}, unchanged`, values: shown.unedited.table.series[SULPHUR]!, colour: seriesColour(1) },
					{ label: `Cut by ${shown.fast.by}`, values: sulphur(shown.unedited.table, shown.fast), colour: seriesColour(2) },
					{ label: `Cut by ${shown.slow.by}`, values: sulphur(shown.unedited.table, shown.slow), colour: seriesColour(4) }
				]}
			/>
			<Kind of={{ observed: 'emissions to 2021, compiled from inventories and estimates', illustrative: 'the scenario from 2022 on, and the two schedules' }} />
			<p>
				The scenario cuts sulphur itself as time goes on, so what a further cut adds can shrink again. A cut starts after {FIRST_CUT_YEAR - 1}, grows in a straight line and is then a fixed share
				of the scenario’s own emissions.
			</p>
			{#if !waiting}
				<h2>Runs behind the differences</h2>
				<ExperimentRun label="{label}, unchanged" run={describeFairRun(shown.unedited.run)} slider />
				<ExperimentRun label="No CO₂ emissions from {FIRST_CUT_YEAR}" run={shown.unedited.without.record} slider />
				<ExperimentRun label="Sulphur to {percent(shown.fast.factor)} by {shown.fast.by}" run={describeFairRun(shown.runs.fast)} slider />
				<ExperimentRun label="Sulphur to {percent(shown.slow.factor)} by {shown.slow.by}" run={describeFairRun(shown.runs.slow)} slider />
			{/if}
		</div>
	{/if}
	<p>
		The aerosol forcing of every member, and its sensitivity, are on <a href={resolve('/fair')}>the FaIR page</a>, where sulphur, methane and CO₂ can be changed together.
	</p>
	<PackSources files={{ scenarios: fairFiles(SCENARIOS) }} />
</section>

<style>
	.wide {
		flex: 1 1 14rem;
	}
	.headline {
		font-size: var(--text-lg);
	}
	.stale {
		opacity: 0.55;
	}
	caption {
		text-align: left;
	}
</style>
