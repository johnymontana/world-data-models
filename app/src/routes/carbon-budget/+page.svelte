<script lang="ts">
	import { onMount } from 'svelte';
	import { asset, resolve } from '$app/paths';
	import BudgetChoice from '../../lib/budget/BudgetChoice.svelte';
	import { cumulative, emittedBetween, exceededIn, fairEdits, memberPeaks, nonCo2Species, pathway, remainingBudget, RESIDUAL, runsOutAt, sum, tcrePeak, warmingFrom, type Shape } from '../../lib/budget/budget';
	import { choice } from '../../lib/budget/choice.svelte';
	import { latest } from '../../lib/budget/latest';
	import { LIMITS, loadBudgetData, WARMING_SERIES, type BudgetData } from '../../lib/budget/packs';
	import { fixed, PlumeChart, REFERENCE, SeriesChart, seriesColour } from '../../lib/charts';
	import { LineagePanel, recorder } from '../../lib/lineage';
	import { bandAt, fairService, periodSummary, valueAt, type FairInfo, type FairRun, type SeriesId } from '../../lib/models/fair';
	import { percentilesOf } from '../../lib/models/percentiles';
	import { describeFairRun, runRegistry } from '../../lib/session';

	/** The sketch and the peak are looked at up to here. */
	const HORIZON = 2100;

	let data = $state.raw<BudgetData | null>(null);
	let info = $state.raw<FairInfo | null>(null);
	let loadError = $state('');

	let shape = $state<Shape>('linear');
	let netZero = $state(2050);
	let scenario = $state('ssp126');

	const gt = fixed(0);
	const gt1 = fixed(1);
	const degrees = fixed(2);

	onMount(() => {
		const fail = (err: unknown) => (loadError = err instanceof Error ? err.message : String(err));
		loadBudgetData((pack) => asset(`model-packs/${pack}/manifest.json`)).then((d) => (data = d), fail);
		fairService()
			.info()
			.then((i) => (info = i), (err: unknown) => (runError = err instanceof Error ? err.message : String(err)));
		// A handle for the browser console and for the end-to-end checks.
		const handle = ((globalThis as { __wdm?: Record<string, unknown> }).__wdm ??= {});
		handle.carbonBudget = { runs: runRegistry(), recorded: () => $recording.record };
		return () => {
			runs.stop();
			recorded.hold();
			delete handle.carbonBudget;
		};
	});

	// ---- the budget ----
	const last = $derived(data?.history.at(-1));
	/** Budgets are carried to the start of this year: the first without emissions in the pack. */
	const from = $derived((last?.year ?? 2026) + 1);
	/** Starts at the first year the pack leaves open, whichever that is; the slider overrides it. */
	let cutsFrom = $derived(from);
	const spent = $derived(data ? emittedBetween(data.history, data.budgets.ar6.from, from - 1) : 0);
	const left = $derived(data ? remainingBudget(data.budgets.ar6, choice.limit, choice.likelihood, data.history, from) : 0);
	const updated = $derived(data ? remainingBudget(data.budgets.update, choice.limit, choice.likelihood, data.history, from) : 0);
	const assessed = $derived(data ? remainingBudget(data.budgets.ar6, choice.limit, choice.likelihood, data.history, data.budgets.ar6.from) : 0);
	const outAt = $derived(last ? runsOutAt(left, last.total, from) : null);
	const updatedOutAt = $derived(last ? runsOutAt(updated, last.total, from) : null);

	// ---- the sketch ----
	const path = $derived(last ? pathway(last.total, { shape, cutsFrom, netZero }, from, HORIZON) : null);
	const pathTotal = $derived(path ? sum(path.values) : 0);
	const overIn = $derived(path ? exceededIn(path.years, path.values, left) : null);
	const overUpdatedIn = $derived(path ? exceededIn(path.years, path.values, updated) : null);
	const now = $derived(data?.warming.at(-1));
	const simple = $derived(data && path && now ? tcrePeak(now, data.history, path.values, data.budgets.tcre) : null);

	const emissionsChart = $derived.by(() => {
		if (!data || !path) return null;
		const recorded = data.history.filter((h) => h.year >= 1990);
		const gap = (n: number) => Array<number>(n).fill(NaN);
		return {
			x: [...recorded.map((h) => h.year), ...path.years],
			recorded: [...recorded.map((h) => h.total), ...gap(path.years.length)],
			// Starts at the last known year, so the lines meet.
			sketched: [...gap(recorded.length - 1), recorded.at(-1)!.total, ...path.values]
		};
	});

	/** Warming against CO2 emitted since 1850, both at the middle of each year. */
	const proportional = $derived.by(() => {
		if (!data || !path || !now || !simple) return null;
		const byYear = new Map(data.history.map((h) => [h.year, h.total]));
		let before = 0;
		const observed = data.warming.map((w) => {
			const thisYear = byYear.get(w.year)!;
			const x = Math.round(before + thisYear / 2);
			before += thisYear;
			return { x, y: w.mean };
		});
		const start = observed.at(-1)!;
		const end = Math.round(start.x + simple.co2);
		const top = Math.max(3500, Math.ceil(end / 500) * 500);
		const x = Array.from({ length: top / 100 + 1 }, (_, i) => i * 100);
		const line = x.map((co2) => warmingFrom(co2, data!.budgets.tcre));
		return { x, line, observed, sketch: [start, { x: end, y: simple.best }], total: start.x };
	});

	// ---- the cross-check ----
	const PERCENTILES = [5, 17, 50, 83, 95];
	const recorded = recorder();
	const { recording } = recorded;
	let run = $state.raw<FairRun | null>(null);
	let status = $state<'idle' | 'running' | 'ready' | 'failed'>('idle');
	let runError = $state('');
	/** What `run` was made from, so its labels never describe a newer sketch. */
	let ran = $state.raw<{ netZero: number; peak: number[]; peaks: Float64Array } | null>(null);
	/** Waits for the slider to rest, and drops the run of an older sketch the moment the sketch changes. */
	const runs = latest<{ result: FairRun; netZero: number }>(200, {
		done: ({ result, netZero }) => {
			const peaks = memberPeaks(result.series.warming!.members!, result.years, from, HORIZON);
			const peak = percentilesOf(peaks, PERCENTILES);
			ran = { netZero, peaks, peak };
			recorded.settle(describeFairRun(result, { also: peak.map((value, i) => ({ name: `peak warming ${from}-${HORIZON} p${PERCENTILES[i]}`, value, unit: '°C' })) }));
			run = result;
			runError = '';
			status = 'ready';
		},
		failed: (err) => {
			runError = err instanceof Error ? err.message : String(err);
			status = 'failed';
		}
	});

	const otherForcing = $derived<SeriesId | null>(info ? `speciesForcing:${nonCo2Species(info.species).join('+')}` : null);

	$effect(() => {
		if (!data || !path || !info || !otherForcing) return;
		const request = {
			scenario,
			edits: fairEdits(data.history, path, info.emissionYears.to),
			outputs: ['warming', otherForcing] as SeriesId[],
			percentiles: PERCENTILES,
			periods: [{ from: now!.year, to: now!.year }],
			memberSeries: ['warming'] as SeriesId[]
		};
		const sketched = netZero;
		recorded.hold();
		status = 'running';
		runs.start(async (signal) => ({ result: await fairService().run(request, { supersede: 'carbon-budget', signal }), netZero: sketched }));
	});

	const fairNow = $derived(run && now ? periodSummary(run, 'warming', now.year, now.year) : null);
	const below = $derived(ran ? ran.peaks.filter((p) => p <= Number(choice.limit)).length / ran.peaks.length : 0);
	const median = (year: number) => valueAt(run!, 'warming', year);
	const other = (year: number) => valueAt(run!, otherForcing!, year);
	const signed = (v: number) => (v >= 0 && !/^0\.?0*$/.test(degrees(v)) ? '+' : '') + degrees(v);
	const year = (at: number | null) => (at === null ? 'already used up' : Number.isFinite(at) ? `${Math.floor(at)}` : 'never');
</script>

<main>
	<h1>The remaining carbon budget</h1>
	<p>
		Warming from CO₂ grows almost in proportion to all the CO₂ ever emitted. So a warming limit comes with a limited amount of CO₂: the
		carbon budget. Emissions have to reach net zero before it is spent. This page shows what is left, and what your own path to net zero
		would do.
	</p>

	{#if loadError}<p class="error" role="alert">The data could not be loaded: {loadError}</p>{/if}

	{#if data && last && path && simple && proportional && emissionsChart && now}
		<div class="controls"><BudgetChoice likelihoods={data.budgets.likelihoods} /></div>

		<section aria-labelledby="left">
			<h2 id="left">What is left</h2>
			<p class="headline" aria-live="polite">
				{#if left > 0}
					From the start of {from}, <strong><span data-testid="remaining">{gt(left)}</span> GtCO₂</strong> are left to keep warming below
					{choice.limit} °C with a likelihood of {choice.likelihood} %. At the emissions of {last.year} it runs out in
					<strong data-testid="runs-out">{year(outAt)}</strong>.
				{:else}
					The budget to keep warming below {choice.limit} °C with a likelihood of {choice.likelihood} % is
					<strong data-testid="runs-out">already used up</strong>: <span data-testid="remaining">{gt(left)}</span> GtCO₂ at the start of {from}.
				{/if}
			</p>
			<p>
				The IPCC’s Sixth Assessment Report (AR6) put the budget at <span data-testid="assessed">{gt(assessed)}</span> GtCO₂ from the start
				of {data.budgets.ar6.from}. Since then the world has emitted <span data-testid="spent">{gt(spent)}</span> GtCO₂ from fossil fuels,
				industry and land use. That includes {gt1(last.total)} GtCO₂ for {last.year}{last.projected ? ', which is a projection' : ''}.
			</p>
			<p>
				<strong data-testid="revision">{updated < left ? 'A newer estimate is lower.' : 'For this choice, a newer estimate is higher.'}</strong> The
				<i>Indicators of Global Climate Change 2025</i> repeats the AR6 method with newer data. Less emissions since the start of {data.budgets.update.from}, it
				leaves <strong><span data-testid="updated">{gt(updated)}</span> GtCO₂</strong>{#if updatedOutAt !== null}, which runs out in {year(updatedOutAt)}{/if}.
				At 50 % likelihood it is below AR6 for every limit. Besides emissions, its authors name two main reasons: cleaner air removes more of the cooling
				by aerosols than AR6 assumed, and recent years were warmer. The likelihoods are not quite the same thing: the update’s covers only how strongly
				warming follows CO₂, while AR6’s also covers feedbacks such as thawing permafrost. Leaving those out narrows the spread, which can raise the budget at high
				likelihoods.
			</p>

			<div class="scroll">
				<table data-testid="budget-table">
					<caption>GtCO₂ left from the start of {from}: AR6 less emissions since, and the 2025 update less emissions since. Negative is overspent. AR6’s likelihood covers more than the update’s.</caption>
					<thead>
						<tr>
							<th scope="col">Limit</th>
							<th scope="col">Assessment</th>
							{#each data.budgets.likelihoods as likelihood (likelihood)}<th scope="col" class="num">{likelihood} %</th>{/each}
						</tr>
					</thead>
					<tbody>
						{#each LIMITS as limit (limit)}
							{#each [data.budgets.ar6, data.budgets.update] as assessment (assessment.id)}
								<tr>
									<th scope="row">{limit} °C</th>
									<td>{assessment.label}</td>
									{#each data.budgets.likelihoods as likelihood (likelihood)}
										<td class={['num', { chosen: limit === choice.limit && likelihood === choice.likelihood }]}>{gt(remainingBudget(assessment, limit, likelihood, data.history, from))}</td>
									{/each}
								</tr>
							{/each}
						{/each}
					</tbody>
				</table>
			</div>
			{#if data.budgets.gcb.from === from}
				<p class="hint">
					For comparison, the Global Carbon Budget 2026 averages the two assessments for a 50 % likelihood, from the start of {data.budgets.gcb.from}:
					{#each LIMITS as limit, i (limit)}{i > 0 ? ', ' : ''}{gt(data.budgets.gcb.average[limit])} GtCO₂ for {limit} °C{/each}. Its own AR6 figures
					are about 5 GtCO₂ higher than the table’s, because it takes off the CO₂ that cement absorbs, and rounds.
				</p>
			{/if}

			<h3>How sure is this?</h3>
			<p>
				Not very. AR6’s likelihood covers how strongly warming follows CO₂ (the TCRE, below) and feedbacks that models often lack, such as thawing
				permafrost. AR6 names these further uncertainties, each in GtCO₂ either way:
			</p>
			<ul data-testid="uncertainties">
				<li>
					<strong>Partly covered by the likelihood:</strong> how much it has warmed so far (±{data.budgets.uncertainties.historical_warming}), and how much
					methane, aerosols and everything else but CO₂ push and warm (±{data.budgets.uncertainties.non_co2_forcing_and_response}).
				</li>
				<li>
					<strong>Not covered:</strong> warming after net zero (±{data.budgets.uncertainties.zero_emissions_commitment}), and emissions since 2015
					(±{data.budgets.uncertainties.recent_emissions}).
				</li>
				<li>
					<strong>A choice still to be made:</strong> how far the other gases are cut. That moves the budget by {data.budgets.uncertainties.non_co2_mitigation} or
					more. The budgets assume strong cuts; without them less CO₂ is left.
				</li>
			</ul>
			<p>
				The 2025 update’s likelihood covers the TCRE alone. Its authors leave out warming after net zero and the uncertain response to other emissions, and count
				feedbacks at their middle estimate only.
			</p>
			<LineagePanel
				of="the budget and the emissions"
				testid="lineage-budget"
				packs={[
					{ url: asset('model-packs/ar6-budgets/manifest.json') },
					{ url: asset('model-packs/emissions-history/manifest.json'), files: ['global.csv', 'warming.csv'] }
				]}
			>
				<p>Arithmetic on two data packs, without a model: the assessed budget less the emissions since. The sketch and the rule of thumb below use the same two.</p>
			</LineagePanel>
		</section>

		<section aria-labelledby="sketch">
			<h2 id="sketch">Sketch a path to net zero</h2>
			<div class="controls">
				<fieldset>
					<legend>Shape of the decline</legend>
					<label><input type="radio" bind:group={shape} value="linear" /> Equal steps (linear)</label>
					<label><input type="radio" bind:group={shape} value="exponential" /> Equal percentages (exponential)</label>
				</fieldset>
				<label class="field">
					Cuts start in {cutsFrom}
					<input type="range" min={from} max={netZero - 1} step="1" bind:value={cutsFrom} data-testid="cuts-from" />
				</label>
				<label class="field">
					Net zero CO₂ in {netZero}
					<input type="range" min={Math.max(2030, cutsFrom + 1)} max="2100" step="1" bind:value={netZero} data-testid="net-zero" />
				</label>
			</div>
			<p class="headline" aria-live="polite">
				This path emits <strong><span data-testid="path-total">{gt(pathTotal)}</span> GtCO₂</strong> from {from} on.
				{#if left <= 0}
					The AR6 budget for {choice.limit} °C at {choice.likelihood} % was already spent before it starts.
				{:else if overIn === null}
					That is within the AR6 budget of {gt(left)} GtCO₂ for {choice.limit} °C at {choice.likelihood} %.
				{:else}
					It passes the AR6 budget of {gt(left)} GtCO₂ for {choice.limit} °C at {choice.likelihood} % in <strong data-testid="over-in">{overIn}</strong>.
				{/if}
				{#if overUpdatedIn === null}
					It stays within the 2025 update’s budget too.
				{:else if updated > 0}
					By the 2025 update, it passes the budget in {overUpdatedIn}.
				{:else}
					By the 2025 update, the budget was already spent.
				{/if}
			</p>
			<SeriesChart
				title="World CO₂ emissions: the record and your path"
				unit="GtCO₂ a year"
				x={emissionsChart.x}
				series={[
					{ label: `Recorded (${last.year} projected)`, values: emissionsChart.recorded, colour: REFERENCE },
					{ label: 'Your path', values: emissionsChart.sketched, colour: seriesColour(1) }
				]}
				height={260}
				format={gt1}
			/>
			<SeriesChart
				title="CO₂ emitted from the start of {from}, against the budget for {choice.limit} °C at {choice.likelihood} %"
				unit="GtCO₂"
				x={path.years}
				series={[
					{ label: 'Your path, total so far', values: cumulative(path.values), colour: seriesColour(1) },
					{ label: 'Budget left, AR6', values: path.years.map(() => left), colour: seriesColour(8) },
					{ label: 'Budget left, 2025 update', values: path.years.map(() => updated), colour: seriesColour(4) }
				]}
				height={260}
				format={gt}
			/>
			<p class="hint">
				Emissions stay at the {last.year} level until the cuts start. An exponential decline never reaches zero, so it is drawn to
				{RESIDUAL * 100} % of today’s level at net zero, and CO₂ removal is taken to balance the rest from then on. Net removal is not
				offered: the proportionality below is not established for it.
			</p>
		</section>

		<section aria-labelledby="tcre">
			<h2 id="tcre">Why a budget exists: warming follows total CO₂</h2>
			<p>
				The ratio of warming to total CO₂ is called the TCRE, the transient climate response to cumulative emissions. AR6 assesses it at
				<span data-testid="tcre">{data.budgets.tcre.best}</span> °C per 1000 GtCO₂, likely {data.budgets.tcre.low} to {data.budgets.tcre.high}. That is
				the line and the band below. The record is the warming people have caused, from all gases, in each year from {data.warming[0]!.year} to {now.year}: the mean of three
				attribution methods.
			</p>
			<PlumeChart
				title="Warming against all CO₂ emitted since 1850 (horizontal axis, GtCO₂)"
				unit="°C above 1850–1900"
				xLabel="GtCO₂ since 1850"
				x={proportional.x}
				median={proportional.line.map((l) => l.best)}
				medianLabel="TCRE, best estimate"
				bands={[{ label: 'TCRE, likely range', low: proportional.line.map((l) => l.low), high: proportional.line.map((l) => l.high) }]}
				series={[
					{ label: WARMING_SERIES, x: proportional.observed.map((p) => p.x), y: proportional.observed.map((p) => p.y) },
					{ label: 'Your path, by TCRE', x: proportional.sketch.map((p) => p.x), y: proportional.sketch.map((p) => p.y), colour: seriesColour(2) }
				]}
				domain={[0, proportional.x.at(-1)!]}
				description="By the best estimate of the TCRE, warming rises in a straight line, {degrees(data.budgets.tcre.best)} °C for each 1000 GtCO₂. Human-induced warming, as the mean of three attribution methods, reached {degrees(now.mean)} °C at {gt(proportional.total)} GtCO₂ in {now.year}; your path would take it to {degrees(simple.best)} °C."
			/>
			<p data-testid="warming-headline">
				The warming charts need a value for each year, so they draw the yearly record. The TCRE estimate starts from its last value, {degrees(now.mean)} °C in
				{now.year}, so that it continues the record as drawn. The authors’ own headline for
				human-induced warming in {data.headline.year} is <strong><span data-testid="headline-best">{degrees(data.headline.best)}</span> °C</strong>, likely range
				<span data-testid="headline-range">{fixed(1)(data.headline.low)} to {fixed(1)(data.headline.high)}</span> °C ({data.headline.definition}). The two differ
				because the record gives each calendar year’s own mean, and the headline the present value of the trend, which evens out variation from year to year.
			</p>
			<p class="hint">
				The record runs above the line in recent years ({degrees(now.mean)} °C at {gt(proportional.total)} GtCO₂). The line is CO₂ alone;
				methane and other gases add warming and aerosols take some away. Early land-use emissions are poorly known.
			</p>
		</section>

		<section aria-labelledby="check">
			<h2 id="check">Check the sketch with a climate model</h2>
			<p>
				The rule of thumb adds TCRE times the CO₂ still to come to the warming so far. The FaIR model, running here in this tab, instead
				follows your path year by year through the carbon cycle and the energy balance, for every member of its ensemble. Everything other
				than CO₂ comes from a scenario.
			</p>
			<div class="controls">
				<label class="field">
					Other gases and aerosols from
					<select bind:value={scenario} disabled={!info} data-testid="scenario">
						{#each info?.scenarios ?? [] as s (s.id)}<option value={s.id}>{s.label}</option>{/each}
					</select>
				</label>
			</div>
			<p class="status" role="status" data-testid="fair-status" data-status={status}>
				{status === 'running' ? 'Running the ensemble…' : status === 'ready' && run ? `${run.inputs.members.count} members in ${Math.round(run.timing.totalMs)} ms.` : ''}
			</p>
			{#if runError}<p class="error" role="alert">The model could not run: {runError}</p>{/if}

			{#if run && ran && fairNow}
				<div class={{ stale: status !== 'ready' }}>
					<div class="scroll">
						<table>
							<caption>Peak warming of your path by {HORIZON}, °C above 1850–1900</caption>
							<thead>
								<tr>
									<th scope="col"></th>
									<th scope="col" class="num">TCRE rule of thumb</th>
									<th scope="col" class="num">FaIR, other gases from {run.scenario.label}</th>
								</tr>
							</thead>
							<tbody>
								<tr>
									<th scope="row">Warming in {now.year}</th>
									<td class="num">{degrees(now.mean)}</td>
									<td class="num" data-testid="fair-now">{degrees(fairNow(50))}</td>
								</tr>
								<tr>
									<th scope="row">Further warming to the peak</th>
									<td class="num">{signed(simple.best - now.mean)}</td>
									<td class="num">{signed(ran.peak[2]! - fairNow(50))}</td>
								</tr>
								<tr>
									<th scope="row">Peak warming</th>
									<td class="num"><strong data-testid="tcre-peak">{degrees(simple.best)}</strong></td>
									<td class="num"><strong data-testid="fair-peak">{degrees(ran.peak[2]!)}</strong></td>
								</tr>
								<tr>
									<th scope="row">Likely range (17–83 %)</th>
									<td class="num" data-testid="tcre-range">{degrees(simple.low)} to {degrees(simple.high)}</td>
									<td class="num" data-testid="fair-range">{degrees(ran.peak[1]!)} to {degrees(ran.peak[3]!)}</td>
								</tr>
								<tr>
									<th scope="row">5–95 % range</th>
									<td class="num">–</td>
									<td class="num">{degrees(ran.peak[0]!)} to {degrees(ran.peak[4]!)}</td>
								</tr>
							</tbody>
						</table>
					</div>
					<p>
						In <strong data-testid="below">{Math.round(below * 100)} %</strong> of the ensemble’s members the warming stays below {choice.limit} °C until {HORIZON}.
					</p>
					<PlumeChart
						title="Warming along your path, by FaIR"
						unit="°C above 1850–1900"
						x={run.years}
						median={bandAt(run, 'warming', 50)}
						bands={[
							{ label: '5–95% of members', low: bandAt(run, 'warming', 5), high: bandAt(run, 'warming', 95) },
							{ label: '17–83% of members', low: bandAt(run, 'warming', 17), high: bandAt(run, 'warming', 83) }
						]}
						series={[
							{ label: WARMING_SERIES, x: data.warming.map((w) => w.year), y: data.warming.map((w) => w.mean) },
							{ label: `The ${choice.limit} °C limit`, x: [from, HORIZON], y: [Number(choice.limit), Number(choice.limit)], colour: seriesColour(8) }
						]}
						domain={[1950, HORIZON]}
					/>

					<h3>Why the two differ</h3>
					<ul>
						<li>
							<strong>Other gases and aerosols.</strong> The rule of thumb counts only CO₂. In this run, everything people emit apart from CO₂ pushes with
							{degrees(other(from))} W m⁻² at the start of {from} and {degrees(other(ran.netZero))} W m⁻² in {ran.netZero}, the year of net
							zero (medians). Cutting methane cools; cutting the sulphur that comes with fossil fuels removes a cooling.
						</li>
						<li>
							<strong>Warming after net zero.</strong> The rule of thumb stops with the emissions. In FaIR the median moves by
							{#if ran.netZero < HORIZON}{signed(median(HORIZON) - median(ran.netZero))} °C from {ran.netZero} to {HORIZON}, other gases included{:else}nothing that can be shown here, as net zero is at the end of the period{/if}.
							AR6 assesses the effect of CO₂ alone, the zero emissions commitment, as close to zero but uncertain: that is the {data.budgets.uncertainties.zero_emissions_commitment} GtCO₂ above.
						</li>
						<li>
							<strong>The range.</strong> The rule’s range is the likely range of TCRE applied to future CO₂ only; it takes the warming so far as exact. FaIR’s range
							is the spread between members, which differ in the past as well as in the future.
						</li>
						<li>
							<strong>A different starting point.</strong> FaIR’s {now.year} is its own, not that of the record above. In each member the peak is the
							highest single year until {HORIZON}, so the median peak can lie above the peak of the median line.
						</li>
					</ul>
					<p class="hint">
						{run.model.description}. Its CO₂ is the record from 2022 to {last.year} and your path after that, split between fossil and land use as in {last.year}. Left
						out: natural variability from year to year, tipping elements, regions, and any link between CO₂ and the other emissions, which in reality often share a source.
					</p>
					<LineagePanel of="the FaIR run" recording={$recording} testid="lineage-fair" />
				</div>
			{/if}
		</section>

		<h2>Sources</h2>
		<ul class="hint">
			<li>Budgets and TCRE: IPCC (2021), AR6 Working Group I, Summary for Policymakers, {data.budgets.ar6.table.replace('AR6 WGI ', '')} and paragraph D.1.1, <a href="https://doi.org/10.1017/9781009157896.001">doi:10.1017/9781009157896.001</a>.</li>
			<li>Update, and human-induced warming (the yearly mean of three attribution methods, and the headline of {data.headline.table.replace('Forster et al. (2026) ', '')}): Forster et al. (2026), <a href="https://essd.copernicus.org/articles/18/3889/2026/">Indicators of Global Climate Change 2025</a>, CC BY 4.0.</li>
			<li>Emissions: <a href="https://doi.org/10.5194/essd-2026-895">Global Carbon Budget 2026</a> (Friedlingstein et al.), with major processing by <a href="https://github.com/owid/co2-data">Our World in Data</a>, CC BY 4.0.</li>
		</ul>
		<p>Next: <a href={resolve('/kaya')}>what drives the emissions</a>.</p>
	{/if}
</main>

<style>
	.headline {
		font-size: var(--text-lg);
	}
	.stale {
		opacity: 0.55;
	}
	h3 {
		margin: var(--space-5) 0 var(--space-1);
		font-size: var(--text-md);
	}
	caption {
		padding-bottom: var(--space-2);
		text-align: left;
		color: var(--text-muted);
	}
	.chosen {
		font-weight: 700;
		outline: 2px solid var(--accent);
		outline-offset: -2px;
	}
	fieldset {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-1) var(--space-3);
		margin: 0;
		border: 1px solid var(--border);
		border-radius: var(--radius);
		font-size: var(--text-sm);
	}
	input[type='range'] {
		width: 14rem;
	}
</style>
