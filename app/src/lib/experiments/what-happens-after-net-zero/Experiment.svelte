<!-- Two fixed scenarios. Only the warming level used for counting years changes. -->
<script lang="ts">
	import { onMount } from 'svelte';
	import { fixed, PlumeChart, SeriesChart, seriesColour } from '../../charts';
	import { LineagePanel, recorder } from '../../lineage';
	import { fairService, isAbort } from '../../models/fair';
	import { describeFairRun } from '../../session';
	import { fairFiles } from '../fair-files';
	import { expose } from '../handle';
	import Kind from '../Kind.svelte';
	import PackSources from '../PackSources.svelte';
	import { LEVELS, overshoot, WINDOW } from './overshoot';

	const SCENARIOS = ['ssp119', 'ssp534-over'] as const;
	const two = fixed(2);
	const whole = fixed(0);
	const lower = recorder();
	const higher = recorder();
	const { recording: lowerRecord } = lower;
	const { recording: higherRecord } = higher;

	async function path(scenario: string, signal: AbortSignal) {
		const [table, run] = await Promise.all([
			fairService().emissions({ scenario, species: ['CO2'] }),
			fairService().run({ scenario, memberSeries: ['warming'], periods: [] }, { signal, supersede: `experiment-net-zero-${scenario}` })
		]);
		signal.throwIfAborted();
		const members = run.series.warming?.members;
		if (!members) throw new Error('the run has no warming by member');
		const result = overshoot(run.years, members, table);
		return { ...run.scenario, ...result, record: describeFairRun(run, { also: result.summary }) };
	}

	let limit = $state<(typeof LEVELS)[number]>('1.5');
	let paths = $state.raw<Awaited<ReturnType<typeof path>>[] | null>(null);
	let failed = $state('');
	const shown = $derived(paths?.map((p) => ({ ...p, duration: p.above.get(limit)! })));

	onMount(() => {
		const hide = expose('netZero', { shown: () => shown });
		const controller = new AbortController();
		const { signal } = controller;
		Promise.all([path(SCENARIOS[0], signal), path(SCENARIOS[1], signal)])
			.then(([a, b]) => {
				if (signal.aborted) return;
				paths = [a, b];
				lower.settle(a.record, 0);
				higher.settle(b.record, 0);
			})
			.catch((err: unknown) => {
				if (!signal.aborted && !isAbort(err)) failed = err instanceof Error ? err.message : String(err);
				controller.abort();
			});
		return () => {
			controller.abort();
			lower.hold();
			higher.hold();
			hide();
		};
	});
</script>

{#snippet range(values: number[], format: (n: number) => string)}
	<strong>{format(values[1]!)}</strong> <span class="hint">({format(values[0]!)} to {format(values[2]!)})</span>
{/snippet}

<section>
	<h2>Try it</h2>
	<p>
		Compare a path that cuts CO₂ emissions early with an overshoot path that cuts them later and then removes more CO₂.
		Choose a warming level and see how long the world spends above it, even if it cools again.
	</p>
	<div class="controls">
		<label class="field">
			Warming above 1850–1900
			<select bind:value={limit} data-testid="limit">
				{#each LEVELS as level (level)}<option value={level}>{level} °C</option>{/each}
			</select>
		</label>
	</div>

	{#if failed}<p class="error" role="alert">The comparison could not run. {failed}</p>{/if}
	<p class="status" role="status" data-testid="status" data-state={failed ? 'failed' : shown ? 'ready' : 'running'}>
		{#if shown}
			From {WINDOW.from} to {WINDOW.to}, the median number of years above {limit} °C is
			{whole(shown[0]!.duration[1]!)} for {shown[0]!.label} and {whole(shown[1]!.duration[1]!)} for {shown[1]!.label}.
		{:else if !failed}
			Running both scenarios in FaIR…
		{/if}
	</p>
	{#if shown}
		<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
		<div class="scroll" role="region" aria-label="Net zero, warming and duration" tabindex="0">
			<table data-testid="net-zero">
				<caption class="hint">
					FaIR, {WINDOW.from}–{WINDOW.to}. Median and 5th to 95th percentiles across {shown[0]!.count} members.
					Each scenario has one net-zero year.
				</caption>
				<thead>
					<tr>
						<th scope="col">Scenario</th>
						<th scope="col" class="num">Net-zero CO₂ year</th>
						<th scope="col" class="num">Peak warming (°C)</th>
						<th scope="col" class="num">Years above {limit} °C</th>
						<th scope="col" class="num">Change from net zero to {WINDOW.to} (°C)</th>
					</tr>
				</thead>
				<tbody>
					{#each shown as p (p.id)}
						<tr data-path={p.id}>
							<th scope="row">{p.label}</th>
							<td class="num">{p.zero}</td>
							<td class="num">{@render range(p.peak, two)}</td>
							<td class="num">{@render range(p.duration, whole)}</td>
							<td class="num">{@render range(p.change, two)}</td>
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
		<Kind of={{ emulated: 'peak, years above the level and temperature change in FaIR', illustrative: 'each scenario’s net-zero year' }} />
		<p>
			Here <strong>net zero</strong> starts in the first year that global CO₂ emissions reach zero or less and stay there through {WINDOW.to}.
			We add fossil fuel and industrial emissions to those from agriculture, forestry and other land use.
			The last column compares the temperature in {WINDOW.to} with that first year. A negative change means cooling.
		</p>
		<p>
			The two paths reach net zero at different times, so the changes cover different spans of time.
			Both paths go on to remove more CO₂ than they emit. Other emissions, including methane, also change.
			These runs cannot isolate the effect of holding CO₂ emissions at zero. They leave out sea level and ice loss.
		</p>

		<h2>How long does warming stay above {limit} °C?</h2>
		<p>
			For each member, we average the temperatures at the start and end of each year and measure warming from that member’s own 1850–1900 mean.
			We find the peak, count every year strictly above the chosen level, even in separate spells, and calculate the change after net zero.
			Only then do we take percentiles. The peak of the median line can differ because members peak at different times.
		</p>
		<p class="hint">
			The count uses single years, so it cannot tell us when a long-term warming limit is crossed.
			The spread shows differences among model members. FaIR’s internal variability is switched off.
		</p>
		{#each shown as p, i (p.id)}
			<PlumeChart
				title="Annual warming, {p.label}"
				unit="°C above 1850–1900"
				x={p.years}
				median={p.warming}
				colour={seriesColour(i + 1)}
				bands={[{ label: '5th to 95th percentile', low: p.low, high: p.high }]}
				series={[{ label: `Selected level, ${limit} °C`, x: p.years, y: p.years.map(() => Number(limit)) }]}
			/>
			<Kind of={{ emulated: 'FaIR’s annual median and range', illustrative: 'the level chosen for counting years' }} />
			<div data-stored={(i === 0 ? $lowerRecord : $higherRecord).record?.stored}>
				<strong>{p.label}</strong>
				<LineagePanel of={p.label} recording={i === 0 ? $lowerRecord : $higherRecord} />
			</div>
		{/each}

		<h2>When do removals outweigh emissions?</h2>
		<SeriesChart
			title="Net CO₂ emissions worldwide"
			unit="Gt CO₂ per year"
			x={shown[0]!.years}
			series={shown.map((p, i) => ({ label: p.label, values: p.emissions, colour: seriesColour(i + 1) }))}
			description={shown.map((p) => `${p.label} reaches sustained net zero in ${p.zero}.`).join(' ') + ' Below zero, removals exceed emissions.'}
		/>
		<Kind of={{ illustrative: `the two scenario paths from ${WINDOW.from}, after their shared emissions record ends` }} />
	{/if}
	<PackSources files={{ scenarios: fairFiles(SCENARIOS) }} />
</section>

<style>
	caption {
		text-align: left;
	}
	td span {
		white-space: nowrap;
	}
</style>
