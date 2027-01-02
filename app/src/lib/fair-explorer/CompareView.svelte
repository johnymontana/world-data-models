<!-- Pinned runs, side by side and as differences taken member by member. -->
<script lang="ts">
	import DomainWarning from '../models/fair/DomainWarning.svelte';
	import { fixed, PlumeChart, seriesColour, SeriesChart } from '../charts';
	import { bandAt, fairService, isAbort, type FairInputs, type FairRun } from '../models/fair';
	import { runRegistry, session, type RecordedRun } from '../session';
	import { explorer, memberWarming, message, PERIODS, sameInputs } from './explorer.svelte';
	import type { Pathway } from './pathway';
	import { bands, memberDifference, memberPeriodMeans, periodPercentiles } from './statistics';
	import { percentilesOf } from '../models/percentiles';

	const { year: sharedYear } = session();
	let { horizon }: { horizon: number } = $props();

	const lab = explorer();
	const registry = runRegistry();
	const { revision } = registry;
	const number = fixed(2);
	/** Each run held for comparison is 3.7 MB, and colours run out at eight. */
	const MOST = 6;

	let pins = $state.raw<RecordedRun[]>([]);
	let unavailable = $state('');
	let error = $state('');
	let loaded = $state(false);
	/** Runs by `inputsHash`: made again from the recorded inputs, which decide every number. */
	let runs = $state.raw<ReadonlyMap<string, FairRun>>(new Map());
	/** Why a run could not be made, by `inputsHash`: it is not tried again until asked, and the others go on. */
	let failures = $state.raw<ReadonlyMap<string, string>>(new Map());
	let baselineId = $state<string | null>(null);

	$effect(() => {
		void $revision;
		registry.list({ pinned: true, crate: 'wdm-fair' }).then(
			({ runs: list, available, reason }) => {
				// In the order they were pinned.
				pins = list.toSorted((a, b) => (a.pin!.pinnedAt < b.pin!.pinnedAt ? -1 : 1));
				unavailable = available ? '' : reason;
				loaded = true;
			},
			(err: unknown) => (error = message(err))
		);
	});

	const compared = $derived(pins.slice(0, MOST));
	$effect(() => {
		// One at a time, and only while the current run is not waiting for the worker.
		if (lab.stale) return;
		const next = compared.find((p) => !runs.has(p.inputsHash) && !failures.has(p.inputsHash));
		if (!next) return;
		const abort = new AbortController();
		const inputs = { scenario: next.scenario!.id, ...next.inputs } as FairInputs;
		fairService()
			.run({ ...sameInputs(inputs), outputs: ['warming'], memberSeries: ['warming'], periods: PERIODS }, { signal: abort.signal })
			.then(
				(run) => (runs = new Map(runs).set(next.inputsHash, run)),
				(err: unknown) => {
					if (!isAbort(err)) failures = new Map(failures).set(next.inputsHash, message(err));
				}
			);
		return () => abort.abort();
	});

	function retry(pin: RecordedRun) {
		const rest = new Map(failures);
		rest.delete(pin.inputsHash);
		failures = rest;
	}

	interface Row {
		pin: RecordedRun;
		label: string;
		colour: string;
		run: FairRun;
		stored: number | undefined;
	}
	const rows = $derived(
		compared.flatMap((pin, i): Row[] => {
			const run = runs.get(pin.inputsHash);
			return run ? [{ pin, label: `${i + 1}. ${pin.pin!.label}`, colour: seriesColour(i + 1), run, stored: pin.summary.find((s) => s.name === 'warming 2081-2100 p50')?.value }] : [];
		})
	);
	const baseline = $derived(rows.find((r) => r.pin.id === baselineId) ?? rows[0]);
	const differences = $derived(
		baseline
			? rows
					.filter((r) => r !== baseline)
					.map((row) => {
						const own = memberWarming(row.run)!;
						const from = memberWarming(baseline.run)!;
						const difference = memberDifference(own, from);
						const q = (r: FairRun) => percentilesOf(memberPeriodMeans(memberWarming(r)!, 2081, 2100), [5, 95]) as [number, number];
						const [a, b] = [q(row.run), q(baseline.run)];
						return {
							row,
							values: periodPercentiles(difference, 2081, 2100, [5, 50, 95]) as [number, number, number],
							less: memberPeriodMeans(difference, 2081, 2100).filter((v) => v < 0).length / difference.members,
							ends: [a[0] - b[0], a[1] - b[1]] as const,
							plume: bands(difference, [5, 17, 50, 83, 95])
						};
					})
			: []
	);
	const summary = (r: FairRun) => r.series.warming!.periods.find((p) => p.from === 2081)!.values;
	/** The recorded model or data is not today's, so the numbers may have moved. */
	const moved = (row: Row) => row.stored !== undefined && Math.abs(row.stored - summary(row.run)[2]!) > 1e-9;

	const unpin = (pin: RecordedRun) => registry.setPin(pin.id, null).catch((err: unknown) => (error = message(err)));
</script>

<p>
	Pin the run on screen with the button above, change the scenario or the emissions, and pin again. Pinned runs are kept in this browser's workspace store. What is
	kept is their inputs and main results, so the model runs them again here to compare them year by year.
</p>
{#if error}<p class="error" role="alert">{error}</p>{/if}
{#if unavailable}<p class="hint" role="status">The workspace store cannot be read now ({unavailable}), so only runs pinned in this tab are shown.</p>{/if}
{#if loaded && pins.length === 0}<p class="hint" data-testid="no-pins">Nothing is pinned yet.</p>{/if}
{#if pins.length > MOST}<p class="hint">The first {MOST} pinned runs are compared. Unpin one to make room.</p>{/if}

{#if pins.length > 0}
	<div class="scroll">
		<table data-testid="pins">
			<caption>Pinned runs: warming above 1850–1900 in 2081–2100, °C</caption>
			<thead>
				<tr>
					<th scope="col">Run</th><th scope="col" class="num">Median</th><th scope="col" class="num">5–95%</th><th scope="col">Compare with</th><th scope="col">Actions</th>
				</tr>
			</thead>
			<tbody>
				{#each pins as pin, i (pin.id)}
					{const row = $derived(rows.find((r) => r.pin.id === pin.id))}
					{const failure = $derived(failures.get(pin.inputsHash))}
					{const empty = $derived(failure === undefined && i < MOST ? '…' : '–')}
					<tr data-pin={pin.id} data-stored={pin.stored}>
						<th scope="row">
							{#if row}<DomainWarning run={row.run} label={pin.pin!.label} />{/if}
							{i + 1}. {pin.pin!.label}
							{#if !pin.stored}<span class="hint">(not stored yet)</span>{/if}
							{#if row && moved(row)}<span class="hint">(recorded as {number(row.stored!)}: the model or its data has changed since)</span>{/if}
							{#if failure !== undefined}<span class="error" role="alert" data-cell="failure">This run could not be made again: {failure}</span>{/if}
						</th>
						<td class="num" data-cell="p50">{row ? number(summary(row.run)[2]!) : empty}</td>
						<td class="num" data-cell="p5-95">{row ? `${number(summary(row.run)[0]!)} to ${number(summary(row.run)[4]!)}` : empty}</td>
						<td>
							<input type="radio" name="baseline" aria-label="Compare the others with {pin.pin!.label}" checked={baseline?.pin.id === pin.id} onchange={() => (baselineId = pin.id)} disabled={!row} />
						</td>
						<td class="actions">
							{#if failure !== undefined}<button type="button" onclick={() => retry(pin)} aria-label="Try again: {pin.pin!.label}">Try again</button>{/if}
							{#if pin.pin!.state}<button type="button" onclick={() => lab.set(pin.pin!.state as Pathway)} aria-label="Open {pin.pin!.label} in the editor">Open</button>{/if}
							<button type="button" onclick={() => unpin(pin)} aria-label="Unpin {pin.pin!.label}">Unpin</button>
						</td>
					</tr>
				{/each}
			</tbody>
		</table>
	</div>
{/if}

{#if rows.length > 0}
	<SeriesChart
		markerYear={$sharedYear}
		title="Median warming of the pinned runs"
		unit="°C above 1850–1900"
		x={rows[0]!.run.years}
		series={rows.map((r) => ({ label: r.label, colour: r.colour, values: bandAt(r.run, 'warming', 50) }))}
		domain={[1950, horizon]}
		height={300}
	/>
{/if}
{#if baseline && differences.length > 0}
	<h3>Difference from {baseline.label}</h3>
	<div class="scroll">
		<table data-testid="differences">
			<caption>Change in warming, 2081–2100, °C (negative: avoided warming)</caption>
			<thead>
				<tr><th scope="col">Run</th><th scope="col" class="num">Median</th><th scope="col" class="num">5–95%</th><th scope="col" class="num">Members that warm less</th></tr>
			</thead>
			<tbody>
				{#each differences as { row, values, less } (row.pin.id)}
					<tr data-difference={row.pin.id}>
						<th scope="row">{row.label}</th>
						<td class="num" data-cell="p50">{number(values[1])}</td>
						<td class="num" data-cell="p5-95">{number(values[0])} to {number(values[2])}</td>
						<td class="num">{Math.round(less * 100)}%</td>
					</tr>
				{/each}
			</tbody>
		</table>
	</div>
	<p>
		The two runs are subtracted member by member, and only then is the range taken. The same member is the same climate in both runs, so what the runs share
		cancels. Subtracting the ends of the two ranges instead would compare different climates: for {differences[0]!.row.label} it gives
		{number(differences[0]!.ends[0])} and {number(differences[0]!.ends[1])} °C, two differences between percentiles that say nothing about how likely either is.
	</p>
	{#each differences as { row, plume } (row.pin.id)}
		<PlumeChart
			markerYear={$sharedYear}
			title="{row.label}, minus {baseline.label}"
			unit="°C"
			x={row.run.years}
			median={plume[2]!}
			bands={[
				{ label: '5–95% of members', low: plume[0]!, high: plume[4]! },
				{ label: '17–83% of members', low: plume[1]!, high: plume[3]! }
			]}
			colour={row.colour}
			domain={[2000, horizon]}
			height={240}
		/>
	{/each}
{/if}

<style>
	caption {
		text-align: left;
		font-weight: 600;
	}
	h3 {
		font-size: var(--text-md);
	}
	.actions {
		display: flex;
		gap: var(--space-2);
	}
</style>
