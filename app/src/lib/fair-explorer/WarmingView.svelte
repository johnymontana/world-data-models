<!-- Warming: the plume, the three periods, when levels are crossed, and AR6 beside it. -->
<script lang="ts">
	import { PlumeChart, fixed, type ReferenceRange, type ReferenceSeries } from '../charts';
	import { bandAt, fairService, isAbort, periodSummary } from '../models/fair';
	import { session } from '../session';
	import { explorer, LAST_RUN_YEAR, median, memberWarming, message, PERIODS } from './explorer.svelte';
	import { isEdited } from './pathway';
	import RangeChart, { type RangeRow } from './RangeChart.svelte';
	import { crossings, midpoint, WINDOW } from './statistics';

	const { year: sharedYear } = session();
	let { horizon }: { horizon: number } = $props();

	const lab = explorer();
	const shown = $derived(lab.shown);
	const run = $derived(shown?.run);
	const number = fixed(2);
	const LEVELS = [1.5, 2, 3];
	const BY_TIME = [PERIODS[1]!, PERIODS[2]!, PERIODS[0]!];

	const edited = $derived(shown !== null && isEdited(shown.pathway));
	/** AR6 assessed the scenarios, not edits of them. */
	const assessed = $derived(shown && !edited ? lab.assessment?.get(shown.pathway.scenario) : undefined);
	const ranges = $derived<ReferenceRange[]>((assessed ?? []).map((a) => ({ label: a.basis === 'assessed' ? 'AR6 very likely' : 'Mean of AR6 annual ranges', from: a.from, to: a.to, low: a.low, mid: a.best, high: a.high })).sort((a, b) => a.from - b.from));
	const series = $derived<ReferenceSeries[]>(edited && lab.reference ? [{ label: `${lab.reference.scenario.label} without edits, median`, x: lab.reference.years, y: median(lab.reference) }] : []);

	const crossed = $derived.by(() => {
		const members = run && memberWarming(run);
		return members ? crossings(members, LEVELS, horizon === 2300 ? LAST_RUN_YEAR : 2100) : [];
	});
	const when = (start: number | null) => (start === null ? 'not reached' : String(midpoint(start)));

	const rows = $derived<RangeRow[]>(
		run
			? BY_TIME.flatMap(({ from, to }): RangeRow[] => {
					const p = periodSummary(run, 'warming', from, to);
					const a = assessed?.find((r) => r.from === from);
					return [
						{ label: `${from}–${to}, this run`, mid: p(50), low: p(5), high: p(95) },
						...(a ? [{ label: `${from}–${to}, ${a.basis === 'assessed' ? 'AR6' : 'AR6 annual mean'}`, mid: a.best, low: a.low, high: a.high, reference: true }] : [])
					];
				})
			: []
	);

	// ---- every scenario, on request ----
	let all = $state.raw<RangeRow[]>([]);
	let allStatus = $state('');
	async function runAll() {
		const scenarios = lab.info?.scenarios ?? [];
		all = [];
		try {
			for (const [i, scenario] of scenarios.entries()) {
				allStatus = `Running ${scenario.label}, ${i + 1} of ${scenarios.length}…`;
				const result = await fairService().run({ scenario: scenario.id }, { supersede: 'fair-explorer:all' });
				const p = periodSummary(result, 'warming', 2081, 2100);
				const a = lab.assessment?.get(scenario.id)?.find((r) => r.from === 2081);
				all = [
					...all,
					{ label: `${scenario.label}, this model`, mid: p(50), low: p(5), high: p(95) },
					...(a ? [{ label: `${scenario.label}, AR6`, mid: a.best, low: a.low, high: a.high, reference: true }] : [])
				];
			}
			allStatus = `${scenarios.length} scenarios run. AR6 gave a 2081–2100 range for five of them in its Summary for Policymakers.`;
		} catch (err) {
			if (!isAbort(err)) allStatus = `The scenarios could not be run: ${message(err)}`;
		}
	}
</script>

{#if run && shown}
	<PlumeChart
		markerYear={$sharedYear}
		title="Global surface warming, {lab.label(shown.pathway)}"
		unit="°C above 1850–1900"
		x={run.years}
		median={median(run)}
		bands={[
			{ label: '5–95% of members', low: bandAt(run, 'warming', 5), high: bandAt(run, 'warming', 95) },
			{ label: '17–83% of members', low: bandAt(run, 'warming', 17), high: bandAt(run, 'warming', 83) }
		]}
		domain={[1850, horizon]}
		{series}
		{ranges}
	/>
	<p class="hint">
		Each of the {run.inputs.members.count} members is one version of the climate that fits the observed record. The spread between them is uncertainty about
		the response to these emissions, not about the emissions. The values are global, annual means:
		{run.inputs.internalVariability ? 'natural year-to-year variability is added at random, so single members are noisy.' : 'natural year-to-year variability is switched off, so real years will scatter around the curve.'}
		There are no regions, no weather and no tipping elements.
	</p>

	<div class="scroll">
		<table data-testid="periods">
			<caption>Warming above 1850–1900, °C</caption>
			<thead>
				<tr>
					<th scope="col">Period</th><th scope="col" class="num">Median</th><th scope="col" class="num">17–83%</th><th scope="col" class="num">5–95%</th>
					{#if assessed}<th scope="col" class="num">AR6 (range)</th><th scope="col">What the AR6 numbers are</th>{/if}
				</tr>
			</thead>
			<tbody>
				{#each BY_TIME as { from, to } (from)}
					{const p = $derived(periodSummary(run, 'warming', from, to))}
					{const a = $derived(assessed?.find((r) => r.from === from))}
					<tr data-period={from}>
						<th scope="row">{from}–{to}</th>
						<td class="num" data-cell="p50">{number(p(50))}</td>
						<td class="num" data-cell="p17-83">{number(p(17))} to {number(p(83))}</td>
						<td class="num" data-cell="p5-95">{number(p(5))} to {number(p(95))}</td>
						{#if assessed}<td class="num" data-cell="ar6">{a ? `${number(a.best)} (${number(a.low)} to ${number(a.high)})` : '–'}</td>
							<td class="hint" data-cell="ar6-basis">{a?.basis === 'assessed' ? 'Assessed: best estimate, very likely range' : 'Not assessed: 20-year mean of annual data'}</td>{/if}
					</tr>
				{/each}
			</tbody>
		</table>
	</div>
	{#if assessed}
		<p class="hint" data-testid="ar6-note">
			Only the 2081–2100 row is AR6's own assessment of the period. For the two earlier periods this page averages the annual values and ranges behind AR6's
			Figure SPM.8a. That makes the range a little narrower, by up to 0.1 °C at each end, than the one AR6 states in Table SPM.1.
		</p>
	{/if}

	<div class="scroll">
		<table data-testid="crossings">
			<caption>When warming levels are crossed, searching up to {horizon}</caption>
			<thead>
				<tr>
					<th scope="col">Level</th><th scope="col" class="num">Median</th><th scope="col" class="num">Earliest (95th percentile)</th><th scope="col" class="num">Latest (5th percentile)</th>
					<th scope="col" class="num">Members that cross it</th>
				</tr>
			</thead>
			<tbody>
				{#each crossed as c (c.level)}
					<tr data-level={c.level}>
						<th scope="row">{c.level} °C</th>
						<td class="num" data-cell="median">{when(c.median)}</td>
						<td class="num" data-cell="earliest">{when(c.earliest)}</td>
						<td class="num" data-cell="latest">{when(c.latest)}</td>
						<td class="num" data-cell="share">{Math.round(c.share * 100)}%</td>
					</tr>
				{/each}
			</tbody>
		</table>
	</div>
	<p class="hint">
		As in AR6, a level counts as crossed in the first {WINDOW}-year period whose mean exceeds it; the year given is the middle of that period (2031 for
		2021–2040). One hot year does not count. A level can be crossed and later fall below again.
	</p>

	<h3>Beside the IPCC assessment</h3>
	{#if lab.assessmentError}<p class="error" role="alert">The AR6 values could not be read: {lab.assessmentError}</p>{/if}
	<RangeChart title="This run and AR6" unit="°C above 1850–1900" {rows} referenceLabel="AR6 best estimate and very likely range; “annual mean”: averaged here from annual data" marginLeft={215} />
	{#if edited}
		<p class="hint">AR6 assessed the scenarios as published, so there is no AR6 range for an edited pathway.</p>
	{:else if !assessed && lab.assessment}
		<p class="hint">AR6's Summary for Policymakers gives no range for {run.scenario.label}.</p>
	{/if}
	<button type="button" onclick={runAll} disabled={!lab.info} data-testid="run-all">Run all eight scenarios and compare with AR6</button>
	<p class="status hint" role="status" data-testid="all-status">{allStatus}</p>
	{#if all.length > 0}
		<RangeChart title="Warming in 2081–2100 by scenario" unit="°C above 1850–1900" rows={all} referenceLabel="AR6 best estimate and very likely range" marginLeft={210} />
	{/if}
	<details>
		<summary>Why this model and AR6 differ</summary>
		<p>
			This ensemble warms less than AR6's best estimate under high emissions (SSP3-7.0 and SSP5-8.5). Under strong mitigation (SSP1-1.9 and SSP1-2.6) it warms
			more, above all at the upper end of the range. The model's authors describe both (Smith et al. 2024, section 4). For the low scenarios they suggest three
			reasons:
		</p>
		<ul data-testid="ar6-reasons">
			<li>
				<strong>Newer starting point</strong>, which they call the most important. The future now starts in 2023, not 2015, and real emissions since 2015 were
				higher than in the original SSP1-1.9 and SSP1-2.6.
			</li>
			<li>
				<strong>Emissions-driven.</strong> Here the model computes CO₂ from emissions, so uncertainty in the carbon cycle is part of the spread. AR6's
				ranges rest on runs with prescribed concentrations, which leave it out.
			</li>
			<li>
				<strong>Aerosols.</strong> The spread in aerosol forcing is larger in this calibration than in the CMIP6 climate models and in the emulator AR6 used.
			</li>
		</ul>
		<p>
			For the high scenarios they point to the starting point again: the extra years of nearly constant CO₂ emissions, 2015 to 2022, narrow the gap between
			scenarios from both sides. FaIR also tends to arrive at lower CO₂ concentrations than the ones prescribed for the CMIP6 runs.
		</p>
		<p>
			Apart from that paper: AR6's ranges combine several lines of evidence, namely climate models, observed warming and the assessed climate sensitivity. This is
			one simple model with one calibration.
		</p>
		<p class="hint">
			AR6 values: for 2081–2100 the assessed best estimate and very likely range behind Figure SPM.4b, equal to
			<a href="https://www.ipcc.ch/report/ar6/wg1/chapter/summary-for-policymakers/">Table SPM.1</a>; for the two earlier periods, 20-year means of the annual
			data behind Figure SPM.8a, which are not in the table. Data: Rogelj et al. 2021,
			<a href="https://doi.org/10.5285/bd65331b1d344ccca44852e495d3a049">doi:10.5285/bd65331b…</a>, and Fyfe et al. 2021,
			<a href="https://doi.org/10.5285/98af2184e13e4b91893ab72f301790db">doi:10.5285/98af2184…</a>, CC BY 4.0. Assessment as of August 2021.
			Smith, C. et al. 2024, Geosci. Model Dev. 17, 8569: <a href="https://doi.org/10.5194/gmd-17-8569-2024">doi:10.5194/gmd-17-8569-2024</a>.
		</p>
	</details>
{/if}

<style>
	table {
		margin-bottom: var(--space-4);
	}
	caption {
		text-align: left;
		font-weight: 600;
	}
	h3 {
		font-size: var(--text-md);
	}
</style>
