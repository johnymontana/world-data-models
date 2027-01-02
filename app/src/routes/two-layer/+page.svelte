<!-- The two-layer model: fast and slow warming under a forcing the visitor chooses. -->
<script lang="ts">
	import DomainWarning from '../../lib/models/fair/DomainWarning.svelte';
	import { onMount } from 'svelte';
	import { fixed, REFERENCE, SeriesChart, seriesColour } from '../../lib/charts';
	import Slider from '../../lib/energy-balance/Slider.svelte';
	import { LineagePanel, recorder } from '../../lib/lineage';
	import { describeTwoLayerRun, ebmModule, ebmService, forcingOf, LATE_CENTURY, PREINDUSTRIAL, yearsMean, type SimpleForcing, type TwoLayerRun } from '../../lib/models/ebm';
	import { bandAt, fairService, isAbort, periodSummary, type FairRun } from '../../lib/models/fair';
	import { percentilesOf } from '../../lib/models/percentiles';
	import TimeScrubber from '../../lib/session/TimeScrubber.svelte';
	import { clampYear, runRegistry, session } from '../../lib/session';
	import { TWO_LAYER_DEFAULTS } from '../../../../crates/wdm-ebm/js/wdm-ebm.mjs';

	const { current, year } = session();
	const ebm = ebmService();
	const runs = recorder();
	const { recording } = runs;
	const two = fixed(2);

	/** Forcing of a doubling of CO₂, W m⁻²: IPCC AR6 WG1, section 7.3.2. */
	const DOUBLING = 3.93;
	/**
	 * The same for the 16 CMIP5 models the default parameters were fitted to:
	 * half their mean for four times the CO₂, 6.9 (Geoffroy et al. 2013, read
	 * from Table 2 of arXiv:2411.10768).
	 */
	const CMIP5_DOUBLING = 6.9 / 2;
	const YEARS = 300;
	const RAMP = 70;

	type Scenario = 'step' | 'ramp' | 'fair';
	let feedback = $state(TWO_LAYER_DEFAULTS.feedback);
	let exchange = $state(TWO_LAYER_DEFAULTS.exchange);
	let surfaceCapacity = $state(TWO_LAYER_DEFAULTS.surfaceCapacity);
	let deepCapacity = $state(TWO_LAYER_DEFAULTS.deepCapacity);
	let efficacy = $state(TWO_LAYER_DEFAULTS.efficacy);
	let scenario = $state<Scenario>('step');
	let level = $state(DOUBLING);
	/** The year in the detail table: years since the start, and a calendar year with FaIR's forcing. */
	let yearSince = $state(100);

	let fair = $state.raw<FairRun | null>(null);
	let fairError = $state('');
	let error = $state('');
	/** A finished run with everything it was made from, so that labels never mix two runs. */
	interface Shown {
		run: TwoLayerRun;
		scenario: Scenario;
		feedback: number;
		years: Float64Array;
		forcing: Float64Array;
		fair: FairRun | null;
	}
	let shown = $state.raw<Shown | null>(null);

	function reset() {
		({ feedback, exchange, surfaceCapacity, deepCapacity, efficacy } = TWO_LAYER_DEFAULTS);
		level = DOUBLING;
	}

	/** The median FaIR forcing of the path that is current in the session. Asked for when it is wanted. */
	async function loadFair(path: typeof $current.path) {
		fairError = '';
		fair = null;
		try {
			fair = await fairService().run({ ...path, outputs: ['warming', 'forcing'] }, { supersede: 'two-layer' });
		} catch (err) {
			if (!isAbort(err)) fairError = err instanceof Error ? err.message : String(err);
		}
	}
	const path = $derived($current.path);
	$effect(() => {
		if (scenario === 'fair') void loadFair(path);
	});

	const forcing = $derived.by((): { years: Float64Array; forcing: Float64Array; fair: FairRun | null; given: SimpleForcing | FairRun } | null => {
		if (scenario === 'fair') return fair && { years: fair.years, forcing: bandAt(fair, 'forcing', 50), fair, given: fair };
		const given: SimpleForcing = scenario === 'step' ? { kind: 'step', level, years: YEARS } : { kind: 'ramp', level, years: YEARS, rampYears: RAMP };
		return { ...forcingOf(given), fair: null, given };
	});

	let left = false;
	let latest = 0;
	$effect(() => {
		const id = ++latest;
		runs.hold();
		if (!forcing) return;
		const { given, ...rest } = forcing;
		const asked = { ...rest, scenario, feedback };
		const params = { feedback, exchange, surfaceCapacity, deepCapacity, efficacy };
		ebm.run('twoLayer', { params, forcing: forcing.forcing, doublingForcing: DOUBLING }, 'two-layer').then(
			(run) => {
				if (left) return;
				shown = { ...asked, run };
				if (id !== latest) return;
				runs.settle(describeTwoLayerRun(ebmModule(), { params, doublingForcing: DOUBLING, forcing: given }, run));
				error = '';
			},
			(err: unknown) => {
				if (!left && id === latest && !isAbort(err)) error = err instanceof Error ? err.message : String(err);
			}
		);
	});

	const run = $derived(shown?.run);
	const source = $derived(shown?.fair);
	/** Why there is nothing to show for the chosen forcing. Results of an earlier one are then taken away. */
	const failure = $derived(error ? `The model could not run: ${error}` : scenario === 'fair' && fairError ? `FaIR could not run: ${fairError}` : '');
	/** The results on screen are not yet those of the chosen forcing. */
	const waiting = $derived(!shown || shown.scenario !== scenario || (scenario === 'fair' && shown.fair !== fair));
	// Follows the run on screen and not the radio button, so that it always fits the charts.
	const domain = $derived<[number, number]>(shown?.fair ? [1850, 2300] : [0, YEARS]);
	const inspect = $derived(shown?.fair ? clampYear($year, ...domain) : yearSince);
	const at = $derived.by(() => {
		if (!shown) return null;
		const { run, years, forcing, feedback } = shown;
		const i = Math.min(Math.max(Math.round(inspect - years[0]!), 0), years.length - 1);
		const equilibrium = forcing[i]! / feedback;
		return {
			year: years[i]!,
			forcing: forcing[i]!,
			surface: run.surface[i]!,
			deep: run.deep[i]!,
			fast: run.fast[i]!,
			slow: run.slow[i]!,
			imbalance: run.imbalance[i]!,
			equilibrium,
			committed: equilibrium - run.surface[i]!
		};
	});

	/** FaIR's warming is relative to 1850–1900; put the two-layer run on the same footing to compare. */
	const comparison = $derived.by(() => {
		if (!shown?.fair) return null;
		const { run, years, fair } = shown;
		const base = yearsMean(run.surface, years[0]!, PREINDUSTRIAL);
		const mine = run.surface.map((v) => v - base);
		const theirs = bandAt(fair, 'warming', 50);
		const mineLate = yearsMean(run.surface, years[0]!, LATE_CENTURY) - base;
		// The median of the members' means, as on the FaIR page, not the mean of each year's median.
		const theirsLate = periodSummary(fair, 'warming', 2081, 2100)(50);
		const tcr = percentilesOf(fair.tcr, [50])[0]!;
		return { tcr, mine, theirs, mineLate, theirsLate };
	});

	onMount(() => {
		// A handle for the browser console and for the end-to-end check.
		const handle = ((globalThis as { __wdm?: Record<string, unknown> }).__wdm ??= {});
		handle.twoLayer = { shown: () => shown, comparison: () => comparison, runs: runRegistry(), recorded: () => $recording.record };
		return () => {
			left = true;
			runs.hold();
			delete handle.twoLayer;
		};
	});
</script>

<main>
	<h1>Fast warming, slow warming</h1>
	<p>
		Push the climate and the surface answers within a few years. The deep ocean answers over centuries, and while it is still cold it keeps
		drawing heat down and holds the surface back. Two layers of water are enough to show it, and to show why warming goes on after the push
		stops growing.
	</p>

	<div class="layout">
		<form class="panel" aria-label="Settings" onsubmit={(event) => event.preventDefault()}>
			<fieldset>
				<legend>Forcing</legend>
				{#each [['step', 'All at once'], ['ramp', `Rising for ${RAMP} years, then held`], ['fair', 'From the FaIR model’s scenario']] as const as [id, label] (id)}
					<label><input type="radio" name="scenario" checked={scenario === id} onchange={() => (scenario = id)} data-testid="scenario-{id}" /> {label}</label>
				{/each}
				{#if scenario === 'fair'}
					<p class="hint">The scenario chosen on the <a href="./fair">FaIR page</a>, with any edits made there.</p>
				{/if}
			</fieldset>
			{#if scenario !== 'fair'}
				<Slider label="Size of the forcing" bind:value={level} min={-4} max={10} step={0.01} show={(v) => `${two(v)} W m⁻²`} hint="A doubling of CO₂ is {DOUBLING} W m⁻² (IPCC AR6)." testid="level" />
			{/if}
			<Slider label="Feedback parameter λ" bind:value={feedback} min={0.5} max={2.5} step={0.01} show={(v) => `${two(v)} W m⁻² K⁻¹`} hint="Heat lost to space for each degree of warming. Small means a sensitive climate." testid="feedback" />
			<Slider label="Ocean heat uptake γ" bind:value={exchange} min={0.1} max={2} step={0.01} show={(v) => `${two(v)} W m⁻² K⁻¹`} hint="Heat passed to the deep ocean for each degree between the layers." testid="exchange" />
			<Slider label="Heat capacity, surface C" bind:value={surfaceCapacity} min={2} max={20} step={0.1} show={(v) => `${v.toFixed(1)} W yr m⁻² K⁻¹`} testid="surface-capacity" />
			<Slider label="Heat capacity, deep ocean C₀" bind:value={deepCapacity} min={20} max={300} step={1} show={(v) => `${v} W yr m⁻² K⁻¹`} testid="deep-capacity" />
			<Slider label="Efficacy ε of ocean uptake" bind:value={efficacy} min={0.8} max={2} step={0.01} show={two} hint="Above 1, heat going into the deep ocean cools the surface more than its watts alone would. 1 leaves this out." testid="efficacy" />
			<button type="button" onclick={reset} data-testid="reset">Back to the CMIP5 mean</button>
			<p class="hint">λ, γ, C and C₀ start at the mean of 16 CMIP5 climate models (Geoffroy et al. 2013). The forcing of a doubling is the newer AR6 value, not theirs.</p>
		</form>

		<div>
			{#if failure}<p class="error" role="alert" data-testid="failure">{failure}. There are no results for this forcing. Choose another one, or this one again to retry.</p>{/if}
			<p class="status" role="status" data-testid="status" data-scenario={failure ? undefined : shown?.scenario}>
				{#if waiting && !failure}
					{scenario === 'fair' ? 'Running FaIR for its forcing…' : 'Running the model…'}
					{#if shown}Until then, the results below are for the forcing chosen before.{/if}
				{/if}
			</p>
			{#if shown && run && at && !failure}
				<div class={{ stale: waiting }} data-testid="results">
					<dl class="tiles">
						<div><dt>Climate sensitivity (ECS)</dt><dd><span data-testid="ecs">{two(run.ecs)}</span> °C</dd></div>
						<div><dt>Transient response (TCR)</dt><dd><span data-testid="tcr">{two(run.tcr)}</span> °C</dd></div>
						<div><dt>Fast time scale</dt><dd><span data-testid="fast-time">{run.fastTime.toFixed(1)}</span> years</dd></div>
						<div><dt>Slow time scale</dt><dd><span data-testid="slow-time">{run.slowTime.toFixed(0)}</span> years</dd></div>
					</dl>
					<p class="hint">
						ECS and TCR are for {two(DOUBLING)} W m⁻² per doubling of CO₂ (IPCC AR6). The CMIP5 models behind the starting values had {two(CMIP5_DOUBLING)}
						on average. With that, these settings have an ECS of <span data-testid="ecs-cmip5">{two((run.ecs / DOUBLING) * CMIP5_DOUBLING)}</span> °C and a TCR
						of <span data-testid="tcr-cmip5">{two((run.tcr / DOUBLING) * CMIP5_DOUBLING)}</span> °C.
					</p>

					{#if source && comparison}
						<DomainWarning run={source} />
						<p class="headline" data-testid="fair-line" data-path={source.inputs.scenario}>
							{source.scenario.label}{source.inputs.edits.length > 0 ? ' with your edits' : ''}: in 2081–2100 this model warms by
							<strong><span data-testid="mine">{two(comparison.mineLate)}</span> °C</strong> above 1850–1900, and the median of FaIR by
							<strong><span data-testid="theirs">{two(comparison.theirsLate)}</span> °C</strong>, under the same forcing.
						</p>
						<SeriesChart
							title="Two layers against FaIR, {source.scenario.label}"
							unit="°C above 1850–1900"
							x={shown.years}
							{domain}
							height={300}
							series={[
								{ label: 'Two-layer model', values: comparison.mine, colour: seriesColour(1) },
								{ label: 'FaIR, median of its ensemble', values: comparison.theirs, colour: REFERENCE }
							]}
						/>
						<p class="hint">
							They should not agree exactly, and nothing is tuned to make them. The main reason is sensitivity: this model’s TCR is {two(run.tcr)} °C,
							{Math.abs(Math.round((run.tcr / comparison.tcr - 1) * 100))}% {run.tcr < comparison.tcr ? 'below' : 'above'} the median of FaIR’s members,
							<span data-testid="fair-tcr">{two(comparison.tcr)}</span> °C, so expect a difference of about that size. FaIR also has a third layer, and the
							median of many runs is not one run.
						</p>
					{/if}

					<SeriesChart
						title="Temperature change"
						unit="°C"
						x={shown.years}
						{domain}
						xLabel="Year"
						series={[
							{ label: 'Surface', values: run.surface, colour: seriesColour(1) },
							{ label: 'Deep ocean', values: run.deep, colour: seriesColour(7) },
							{ label: 'Surface, fast part', values: run.fast, colour: seriesColour(2) },
							{ label: 'Surface, slow part', values: run.slow, colour: seriesColour(3) }
						]}
						description="Warming of the surface and the deep ocean since the forcing began. The fast and the slow part add up to the surface."
					/>
					<SeriesChart
						title="Forcing and what is left of it"
						unit="W m⁻²"
						x={shown.years}
						{domain}
						xLabel="Year"
						height={260}
						series={[
							{ label: 'Forcing', values: shown.forcing, colour: seriesColour(4) },
							{ label: 'Imbalance at the top of the atmosphere', values: run.imbalance, colour: seriesColour(8) }
						]}
						description="The imbalance is the forcing that warming has not yet offset. It is the heat going into the two layers."
					/>

					<h2>One year in detail, and what is still to come</h2>
					<!-- Made anew when the range changes: a browser clamps a value to the old range for good. -->
					{#if shown.fair}
						<TimeScrubber first={domain[0]} last={domain[1]} testid="inspect" />
					{:else}
						<Slider label="Year" bind:value={yearSince} min={domain[0]} max={domain[1]} step={1} show={(v) => `${v}`} testid="inspect" />
					{/if}
					<div class="scroll">
						<p id="detail-baseline" data-testid="detail-baseline">
							Temperatures here are changes since year {shown.years[0]}, when this run began.
							{#if shown.fair}The headline and comparison chart use the 1850–1900 mean instead.{/if}
							“Still to come” is the extra warming from year {at.year} if the forcing stays fixed.
						</p>
						<table data-testid="detail" aria-describedby="detail-baseline">
							<caption class="visually-hidden">The model in year {at.year}</caption>
							<tbody>
								{#each [['forcing', 'Forcing', 'W m⁻²', 'The push.'], ['surface', 'Surface warming', '°C', 'So far.'], ['fast', 'of which fast', '°C', 'Keeps up with the forcing within years.'], ['slow', 'of which slow', '°C', 'Grows as the deep ocean warms.'], ['deep', 'Deep-ocean warming', '°C', 'So far.'], ['imbalance', 'Imbalance', 'W m⁻²', 'Heat still going in.'], ['equilibrium', 'Warming this forcing ends in', '°C', 'Forcing divided by λ.'], ['committed', 'Still to come at this forcing', '°C', 'The difference: committed warming if the forcing stayed as it is.']] as const as [key, label, unit, text] (key)}
									<tr>
										<th scope="row">{label}</th>
										<td class="num"><span data-testid="at-{key}">{two(at[key])}</span> {unit}</td>
										<td>{text}</td>
									</tr>
								{/each}
							</tbody>
						</table>
					</div>
					<p class="hint">
						Holding the forcing constant is not the same as ending emissions. If emissions stop, CO₂ falls as oceans and plants take it up, which roughly
						offsets the warming still to come.
					</p>
					<LineagePanel of="this run of the two-layer model" recording={$recording} />
				</div>
			{/if}
		</div>
	</div>

	<section>
		<h2>The equations</h2>
		<p class="equations">
			C dT/dt = F − λ T − ε γ (T − T₀)<br />
			C₀ dT₀/dt = γ (T − T₀)<br />
			N = F − λ T − (ε − 1) γ (T − T₀)
		</p>
		<p>
			<i>T</i> is the surface and <i>T₀</i> the deep ocean, both as a change since the start; <i>F</i> is the forcing and <i>N</i> the imbalance (Held et al.
			2010; Geoffroy et al. 2013, parts I and II). The model is solved exactly for a forcing that is straight between years, so there is no step size to choose.
		</p>
		<p>
			<strong>ECS</strong> = F₂ₓ / λ: the warming that a doubling of CO₂, F₂ₓ = {DOUBLING} W m⁻², ends in. <strong>TCR</strong> is the warming in year {RAMP} of CO₂ rising by 1% a year, when
			it has doubled: F₂ₓ / λ times 1 − Σ a τ/{RAMP} (1 − e<sup>−{RAMP}/τ</sup>), summed over the fast and the slow mode, with their time scales τ and shares a
			(Geoffroy et al. 2013, part I). Only λ decides the ECS. The ocean decides how long it takes, and so the TCR.
		</p>

		<h2>What this model leaves out</h2>
		<p>
			It knows one temperature for the whole surface: no regions, no land and sea, no seasons, no year-to-year variability. λ stays the same however
			warm it gets, where real feedbacks change with temperature and with the pattern of warming. The deep ocean is one box with a fixed exchange,
			with no currents that could slow down. And forcing is given, not worked out from emissions: FaIR does that.
		</p>
		<p class="hint">
			The model is this project’s <code>wdm-ebm</code>, checked against its closed-form solution and an independent integrator. For the temperature of each latitude
			see the <a href="./energy-balance">energy balance model</a>.
		</p>
	</section>
</main>

<style>
	.layout {
		display: grid;
		grid-template-columns: minmax(15rem, 19rem) minmax(0, 1fr);
		gap: var(--space-6);
		align-items: start;
	}
	.panel {
		display: grid;
		gap: var(--space-4);
		padding: var(--space-4);
		border: 1px solid var(--border);
		border-radius: var(--radius);
		background: var(--surface-raised);
	}
	fieldset {
		display: grid;
		gap: var(--space-1);
		margin: 0;
		padding: var(--space-2) var(--space-3);
		border: 1px solid var(--border);
		border-radius: var(--radius);
		font-size: var(--text-sm);
	}
	.panel p {
		margin: 0;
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
	.tiles dt {
		color: var(--text-muted);
		font-size: var(--text-sm);
	}
	.tiles dd {
		margin: 0;
		font-size: var(--text-lg);
		font-weight: 600;
		font-variant-numeric: tabular-nums;
	}
	.equations {
		font-family: var(--font-mono);
		font-size: var(--text-sm);
	}
	.num {
		white-space: nowrap;
	}
	.stale {
		opacity: 0.55;
	}
	@media (max-width: 50rem) {
		.layout {
			grid-template-columns: minmax(0, 1fr);
		}
	}
</style>
