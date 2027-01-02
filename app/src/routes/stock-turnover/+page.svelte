<script lang="ts">
	import DomainWarning from '../../lib/models/fair/DomainWarning.svelte';
	import { onMount } from 'svelte';
	import { asset, resolve } from '$app/paths';
	import { fixed, PlumeChart, REFERENCE, SeriesChart, seriesColour } from '../../lib/charts';
	import { bands } from '../../lib/fair-explorer/statistics';
	import { LineagePanel, recorder } from '../../lib/lineage';
	import { fairService, isAbort, type FairInfo, type FairRun } from '../../lib/models/fair';
	import LicenceLabel from '../../lib/packs/LicenceLabel.svelte';
	import { describeFairRun } from '../../lib/session';
	import { compareRuns, COMPARISON, cutsTooMuch, describeComparison, FOSSIL, PERIOD, scenarioFossil, turnoverEdit, type Comparison, type Settings } from '../../lib/turnover/fair';
	import { defaultsOf, loadTurnoverData, type Case, type CitedKey, type TurnoverData } from '../../lib/turnover/packs';
	import { BASE_YEAR, cumulative, LAST_YEAR, simulate, spans, staysBelow, vintageGroups, type Change, type Equipment, type Shape } from '../../lib/turnover/turnover';

	const FIRST = BASE_YEAR + 1;
	const SHAPES: { id: Shape; label: string }[] = [
		{ id: 's-curve', label: 'S-curve: slow, fast, slow' },
		{ id: 'linear', label: 'Equal steps every year' },
		{ id: 'step', label: 'All at once in that year' }
	];
	const QUANTITIES: { key: CitedKey; label: string }[] = [
		{ key: 'meanLifetime', label: 'Mean lifetime' },
		{ key: 'spread', label: 'Spread of lifetimes' },
		{ key: 'stock', label: 'In use' },
		{ key: 'intensity', label: 'Emissions per unit in use' }
	];
	/** More than any use of the page needs; keeps a slip of the finger from overflowing the charts. */
	const MOST = 1e6;

	let data = $state.raw<TurnoverData | null>(null);
	let info = $state.raw<FairInfo | null>(null);
	let loadError = $state('');
	const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

	// ---- the controls ----
	let chosen = $state.raw<Case | null>(null);
	let meanLifetime = $state(0);
	let spread = $state(0);
	let stock = $state<number | null>(null);
	let intensity = $state<number | null>(null);
	let growth = $state(0);
	let becomesClean = $state(true);
	let cleanBy = $state(FIRST);
	let shape = $state<Shape>('linear');
	let retiresEarly = $state(false);
	let retireAt = $state(1);

	function choose(id: string) {
		chosen = data!.cases.find((c) => c.id === id)!;
		({ meanLifetime, spread, stock, intensity } = defaultsOf(chosen, data!.start));
	}

	onMount(() => {
		loadTurnoverData(asset('model-packs/stock-turnover/manifest.json')).then(
			(d) => {
				data = d;
				({ cleanBy, shape, growth, retireAt } = d.start);
				choose(d.cases[0]!.id);
			},
			(err: unknown) => (loadError = message(err))
		);
		fairService()
			.info()
			.then((i) => (info = i), (err: unknown) => (runError = message(err)));
		return () => {
			running?.abort();
			records.hold();
		};
	});

	// ---- the stock ----
	const usable = (v: number | null): v is number => v !== null && v >= 0 && v <= MOST;
	const settings = $derived.by((): Settings | null => {
		if (!chosen || !usable(stock) || stock === 0 || !usable(intensity)) return null;
		const equipment: Equipment = { meanLifetime, spread, stock, intensity, growth };
		const change: Change = { clean: becomesClean ? { by: cleanBy, shape } : null, retireAt: retiresEarly ? retireAt : null };
		return { case: chosen.id, equipment, change };
	});
	const result = $derived(settings ? simulate(settings.equipment, settings.change) : null);
	const unchanged = $derived(settings ? simulate(settings.equipment) : null);
	const view = $derived.by(() => {
		if (!settings || !result || !unchanged) return null;
		const { years } = result;
		const total = result.fossil.map((f, i) => f + result.clean[i]!);
		const cleanStock = result.clean.map((c, i) => c / total[i]!);
		const fossilStock = result.fossil.map((f, i) => f / total[i]!);
		const gt = (mt: readonly number[]) => mt.map((v) => v / 1000);
		const late = result.emissions.map((e, i) => e - result.fromToday[i]!);
		const at = (year: number) => result.emissions[year - BASE_YEAR]! / 1000;
		const avoided = cumulative(gt(unchanged.emissions)).at(-1)! - cumulative(gt(result.emissions)).at(-1)!;
		return {
			years,
			groups: vintageGroups(result),
			cleanSales: result.cleanSales.map((s) => s * 100),
			cleanStock: cleanStock.map((s) => s * 100),
			emissions: gt(result.emissions),
			unchanged: gt(unchanged.emissions),
			fromToday: cumulative(gt(result.fromToday)),
			// Rounding can leave a difference just below zero.
			fromLater: cumulative(gt(late.map((v) => Math.max(0, v)))),
			committed: result.committed / 1000,
			avoided,
			/** More is emitted with the change than without, by an amount that shows. */
			adds: avoided <= -0.05,
			half: staysBelow(years, fossilStock, 0.5),
			tenth: staysBelow(years, fossilStock, 0.1),
			today: at(BASE_YEAR),
			at,
			surplus: spans(years, result.surplus)
		};
	});

	// ---- FaIR ----
	let scenario = $state('ssp245');
	let status = $state<'idle' | 'running' | 'ready' | 'failed'>('idle');
	let runError = $state('');
	const records = recorder();
	const { recording } = records;
	const recorded = $derived.by(() => {
		const { record, error } = $recording;
		if (error) return `The comparison could not be recorded: ${error}`;
		if (!record) return '';
		return record.stored ? 'Recorded in this browser’s run registry.' : 'Will be recorded when the workspace store is free: another tab is using it.';
	});
	let running: AbortController | undefined;
	/** The last comparison, with what it was made from. */
	let shown = $state.raw<{ key: string; run: FairRun; comparison: Comparison; changeSet: boolean; tooMuch: number | null } | null>(null);
	const keyOf = (s: Settings | null, id: string) => JSON.stringify([s, id]);
	const key = $derived(keyOf(settings, scenario));
	const stale = $derived(shown !== null && shown.key !== key);

	$effect(() => {
		// A comparison for other settings is no longer wanted.
		void key;
		return () => {
			running?.abort();
			running = undefined;
			if (status === 'running') status = 'idle';
		};
	});

	async function compare() {
		if (!settings || !result || !unchanged || !data) return;
		running?.abort();
		const mine = (running = new AbortController());
		const asked = { settings, key, scenario, identity: data.identity };
		const [changedStock, plainStock] = [result, unchanged];
		status = 'running';
		runError = '';
		records.hold();
		try {
			const base = scenarioFossil(await fairService().emissions({ scenario: asked.scenario, species: [FOSSIL] }));
			const edit = turnoverEdit(base, changedStock, plainStock);
			const control = { signal: mine.signal };
			const [run, plain] = await Promise.all([
				fairService().run({ scenario: asked.scenario, edits: [edit], ...COMPARISON }, control),
				fairService().run({ scenario: asked.scenario, ...COMPARISON }, control)
			]);
			if (mine.signal.aborted) return;
			const comparison = compareRuns(run, plain);
			const { clean, retireAt } = asked.settings.change;
			shown = { key: asked.key, run, comparison, changeSet: clean !== null || retireAt !== null, tooMuch: cutsTooMuch(base, edit) };
			status = 'ready';
			// Asked for with a button: there is nothing to wait for.
			records.settle(describeComparison(describeFairRun(run), comparison, asked.settings, asked.identity), 0);
		} catch (err) {
			if (mine.signal.aborted || isAbort(err)) return;
			runError = message(err);
			status = 'failed';
		}
	}

	const warming = $derived(shown ? bands(shown.comparison.difference, [5, 17, 50, 83, 95]) : null);

	const whole = fixed(0);
	const one = fixed(1);
	const two = fixed(2);
	const degrees = fixed(3);
	const CLEAN = seriesColour(3);
	const WITH = seriesColour(1);
</script>

<main>
	<h1>Stock turnover: why clean sales are not clean streets</h1>
	<p>
		Cars and power plants last for decades. Even when everything sold is clean, the old ones stay in use and keep emitting until they
		wear out. This page follows a stock of equipment year by year: how old it is, how fast it turns over, and how much CO₂ is already
		on its way.
	</p>

	{#if loadError}<p class="error" role="alert">The data could not be loaded: {loadError}</p>{/if}

	{#if data && chosen}
		<div class="controls">
			<fieldset>
				<legend>Equipment</legend>
				{#each data.cases as c (c.id)}
					<label><input type="radio" name="case" value={c.id} checked={chosen.id === c.id} onchange={() => choose(c.id)} /> {c.label}</label>
				{/each}
			</fieldset>
			<label class="field">
				Mean lifetime: {one(meanLifetime)} years
				<input
					type="range"
					min="2"
					max="80"
					step="0.1"
					bind:value={() => meanLifetime, (v) => ((meanLifetime = v), (spread = Math.min(spread, v)))}
					data-testid="mean-lifetime"
				/>
			</label>
			<label class="field">
				Spread (standard deviation): {one(spread)} years
				<input type="range" min="0" max={meanLifetime} step="0.1" bind:value={spread} data-testid="spread" />
			</label>
			<label class="field">
				In use in {BASE_YEAR}, {chosen.unit}
				<input type="number" min="0" max={MOST} step="any" bind:value={stock} aria-invalid={!usable(stock) || stock === 0} aria-describedby="bad-numbers" data-testid="stock" />
			</label>
			<label class="field">
				Emissions, {chosen.intensityUnit}
				<input type="number" min="0" max={MOST} step="any" bind:value={intensity} aria-invalid={!usable(intensity)} aria-describedby="bad-numbers" data-testid="intensity" />
			</label>
			<label class="field">
				Growth of the number in use: {one(growth)} % a year
				<input type="range" min="-10" max="5" step="0.1" bind:value={growth} data-testid="growth" />
			</label>
		</div>
		<p id="bad-numbers" class="error" role="alert">
			{#if !settings}Enter a number in use above 0, and emissions of 0 or more, both up to {MOST.toLocaleString('en')}.{/if}
		</p>
		<div class="controls">
			<fieldset>
				<legend>Change 1: clean sales</legend>
				<label><input type="checkbox" bind:checked={becomesClean} data-testid="becomes-clean" /> Sales become clean</label>
				<label class="field">
					All sales are clean from {cleanBy}
					<input type="range" min={FIRST} max={LAST_YEAR} step="1" bind:value={cleanBy} disabled={!becomesClean} data-testid="clean-by" />
				</label>
				<label class="field">
					Path until then
					<select bind:value={shape} disabled={!becomesClean} data-testid="shape">
						{#each SHAPES as s (s.id)}<option value={s.id}>{s.label}</option>{/each}
					</select>
				</label>
			</fieldset>
			<fieldset>
				<legend>Change 2: early retirement</legend>
				<label><input type="checkbox" bind:checked={retiresEarly} data-testid="retires-early" /> Retire fossil units early</label>
				<label class="field">
					From {FIRST}, at the age of {retireAt} years
					<input type="range" min="1" max="60" step="1" bind:value={retireAt} disabled={!retiresEarly} data-testid="retire-at" />
				</label>
			</fieldset>
		</div>
		<p class="hint">
			The lifetime, its spread, the number in use and the emissions start from cited data, listed with their licences under
			<a href="#sources">Sources</a>. The other controls start anywhere: they are your choices, not data or a forecast.
		</p>

		{#if view && settings && result}
			<section aria-labelledby="inertia">
				<h2 id="inertia">What is already on its way</h2>
				<p class="headline" aria-live="polite">
					If every unit in use at the end of {BASE_YEAR} lives out its normal life, this stock still emits
					<strong><span data-testid="committed">{one(view.committed)}</span> GtCO₂</strong>, {one(view.today > 0 ? view.committed / view.today : 0)} times its
					emissions of {BASE_YEAR}, even if nothing fossil is ever sold again.
				</p>
				<p data-testid="summary">
					{#if becomesClean}
						All sales are clean from {cleanBy}. In that year the stock still emits {two(view.at(cleanBy))} GtCO₂, against {two(view.today)} in {BASE_YEAR}.
					{:else}
						Sales stay fossil.
					{/if}
					{#if view.half === null}Fossil units remain more than half of the stock until {LAST_YEAR}.{:else}Fossil units are down to half of the stock in
						<strong data-testid="half">{view.half}</strong>{view.tenth === null ? '.' : ` and to a tenth in ${view.tenth}.`}{/if}
					{#if becomesClean || retiresEarly}
						Up to {LAST_YEAR} the change {view.adds ? 'adds' : 'avoids'} <span data-testid="avoided">{one(Math.abs(view.avoided))}</span> GtCO₂.
					{/if}
				</p>
				{#if view.surplus}
					<p class="status" role="status" data-testid="surplus">
						Surplus stock in {view.surplus}: the number wanted falls faster than units retire, so nothing is sold and more units are in use than wanted.
					</p>
				{/if}

				<SeriesChart
					title="In use, by year of sale"
					unit={chosen.unit}
					mode="stacked-area"
					x={view.years}
					series={view.groups}
					height={300}
					format={whole}
					description="The stock of {chosen.thing} from {BASE_YEAR} to {LAST_YEAR}, stacked by when units were sold. Each group grows while it is sold and shrinks as its units retire."
				/>
				<SeriesChart
					title="Clean share of sales and of the stock"
					unit="%"
					x={view.years}
					series={[
						{ label: 'Share of sales', values: view.cleanSales, colour: seriesColour(2) },
						{ label: 'Share of the stock in use', values: view.cleanStock, colour: CLEAN }
					]}
					height={260}
					format={one}
					description="The clean share of the stock follows the clean share of sales with a delay that depends on how long units last."
				/>
				<SeriesChart
					title="Yearly emissions"
					unit="GtCO₂ a year"
					x={view.years}
					series={[
						{ label: 'With the change', values: view.emissions, colour: WITH },
						{ label: 'Without', values: view.unchanged, colour: REFERENCE }
					]}
					height={260}
					format={two}
					description="From {two(view.today)} GtCO₂ in {BASE_YEAR} to {two(view.at(LAST_YEAR))} in {LAST_YEAR} with the change, and {two(view.unchanged.at(-1)!)} without."
				/>
				<SeriesChart
					title="Emissions added up from the start of {FIRST}, with the change"
					unit="GtCO₂"
					mode="stacked-area"
					x={view.years}
					series={[
						{ label: `Units sold up to ${BASE_YEAR}: today’s stock`, values: view.fromToday, colour: seriesColour(8) },
						{ label: `Units sold from ${FIRST} on`, values: view.fromLater, colour: seriesColour(4) }
					]}
					height={260}
					format={one}
					description="By {LAST_YEAR}, today’s stock has added {one(view.fromToday.at(-1)!)} GtCO₂ and units sold from {FIRST} on {one(view.fromLater.at(-1)!)}."
				/>
				{#if retiresEarly}
					<p>
						With early retirement at {retireAt}, today’s stock emits <span data-testid="committed-early">{one(view.fromToday.at(-1)!)}</span> GtCO₂ up to {LAST_YEAR}. A
						retired unit is replaced by what is sold in that year. While sales are still fossil, that only swaps one fossil unit for another, and units here emit
						the same whatever their age. So it saves nothing, as long as no more units are in use than wanted.
					</p>
					<p data-testid="early-surplus">
						A fast fall in the number wanted is different, because it leaves surplus units. Retiring early takes some of them away, which avoids emissions. It also leaves
						a younger stock that wears out more slowly, so more can be in surplus later, which adds emissions. Either effect can be the larger one.
					</p>
				{/if}
			</section>

			<section aria-labelledby="warming">
				<h2 id="warming">What it does to warming</h2>
				<p>
					The FaIR climate model runs twice in this tab for every member of its ensemble: a scenario as it is, and the same scenario with the
					change in yearly emissions above applied to its fossil CO₂. What is shown is the difference.
				</p>
				<div class="controls">
					<label class="field">
						Scenario
						<select bind:value={scenario} disabled={!info} data-testid="scenario">
							{#each info?.scenarios ?? [] as s (s.id)}<option value={s.id}>{s.label}</option>{/each}
						</select>
					</label>
					<button type="button" class="primary" onclick={compare} disabled={!info || status === 'running'} data-testid="compare">Compare the warming in FaIR</button>
				</div>
				<p class="status" role="status" data-testid="fair-status" data-status={stale && status === 'ready' ? 'stale' : status}>
					{#if status === 'running'}Running the ensemble twice…{:else if stale}The settings have changed since this comparison. Compare again to update it.{:else if shown && status === 'ready'}{shown.run.inputs.members.count} members. {recorded}{/if}
				</p>
				{#if runError}<p class="error" role="alert">The model could not run: {runError}</p>{/if}

				{#if shown}<DomainWarning run={shown.run} />{/if}
				{#if shown && warming}
					<div class={{ stale: stale || status === 'running' }}>
						<p class="headline">
							{#if shown.comparison.zero}
								<strong data-testid="no-difference">No difference.</strong>
								{#if shown.changeSet}
									The change leaves emissions the same, and every member gives exactly the same warming.
								{:else}
									Nothing was changed, and every member gives exactly the same warming.
								{/if}
							{:else}
								Warming in {PERIOD.from}–{PERIOD.to} changes by <strong><span data-testid="warming-p50">{degrees(shown.comparison.period[1]!)}</span> °C</strong>
								(median; 5–95 % of members: <span data-testid="warming-range">{degrees(shown.comparison.period[0]!)} to {degrees(shown.comparison.period[2]!)}</span>) in {shown.run.scenario.label}.
							{/if}
						</p>
						{#if shown.tooMuch !== null}
							<p class="status" data-testid="too-much">
								From {shown.tooMuch} the change takes away more than all the fossil CO₂ this scenario has left, which makes it negative. The difference still shows the effect of the
								change, but this scenario already assumes much of it.
							</p>
						{/if}
						<PlumeChart
							title="Change in warming, {shown.run.scenario.label}"
							unit="°C"
							x={shown.run.years}
							median={warming[2]!}
							bands={[
								{ label: '5–95% of members', low: warming[0]!, high: warming[4]! },
								{ label: '17–83% of members', low: warming[1]!, high: warming[3]! }
							]}
							domain={[BASE_YEAR, LAST_YEAR]}
							height={280}
							format={degrees}
						/>
						<p class="hint">
							Subtracted member by member, before the percentiles are taken. {shown.run.model.description}. Only CO₂ changes: the soot, sulphur and methane that come with
							the fuel stay as in the scenario. After {LAST_YEAR} the scenario’s own emissions return, outside the chart.
						</p>
						<LineagePanel of="the comparison in FaIR" recording={$recording} testid="lineage-fair" />
					</div>
				{/if}
			</section>

			<section aria-labelledby="left-out">
				<h2 id="left-out">How it works, and what it leaves out</h2>
				<p>
					Each year, units retire by age along a Weibull survival curve, and sales fill the gap to the number wanted. Clean units are taken to emit nothing. The stock
					starts in a steady state, as if sales had been constant and all fossil for a whole lifetime. Real fleets are younger or older: one that has grown fast is
					younger, lasts longer from today, and is committed to more.
				</p>
				<ul data-testid="left-out">
					<li><strong>Costs</strong>: what units, fuel or early retirement cost, and who pays.</li>
					<li><strong>Charging and fuel supply</strong>: whether clean units can be powered, and the emissions of making their electricity or fuel.</li>
					<li><strong>Emissions from making things</strong>: building new units, clean or not, and scrapping old ones.</li>
					<li><strong>Changes in use with age</strong>: if old cars are driven less, or old plants run less, than new ones, the old stock emits less than shown.</li>
					<li>Better efficiency of new fossil units, the clean units already in use, and differences between countries.</li>
				</ul>
			</section>
		{/if}

		<section aria-labelledby="sources">
			<h2 id="sources">Sources</h2>
			<LineagePanel of="the stock and its emissions" packs={[{ url: asset('model-packs/stock-turnover/manifest.json') }]} testid="lineage-stock">
				<p>Arithmetic on one data pack and your settings, without a climate model.</p>
			</LineagePanel>
			<div class="scroll">
				<table data-testid="sources">
					<caption>{chosen.label}: the default numbers and where they come from</caption>
					<thead>
						<tr><th scope="col">Quantity</th><th scope="col" class="num">Default</th><th scope="col">Used now</th><th scope="col">Source and licence</th></tr>
					</thead>
					<tbody>
						{#each QUANTITIES as { key: quantity, label } (quantity)}
							{const cited = $derived(chosen[quantity])}
							{const source = $derived(data.sources[cited.source]!)}
							{const now = $derived({ meanLifetime, spread, stock, intensity }[quantity])}
							<tr data-quantity={quantity}>
								<th scope="row">{label}</th>
								<td class="num">{cited.value} {quantity === 'stock' ? chosen.unit : quantity === 'intensity' ? chosen.intensityUnit : 'years'}</td>
								<td>{now === cited.value ? 'the default' : 'your number'}</td>
								<td>
									<a href="https://doi.org/{source.doi}">{source.title}</a>, {source.where}. <LicenceLabel licence={source} source={source.title} />
									<span class="hint">{cited.note}</span>
								</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
			<p class="hint">
				The survival curve is the one Held et al. fit to cars; for power plants the same form is our assumption. Emissions scenarios: see
				<a href={resolve('/fair')}>FaIR</a>.
			</p>
		</section>
		<p>See also: <a href={resolve('/carbon-budget')}>how much CO₂ is left</a>, and <a href={resolve('/kaya')}>what drives the emissions</a>.</p>
	{/if}
</main>

<style>
	.headline {
		font-size: var(--text-lg);
	}
	.stale {
		opacity: 0.55;
	}
	caption {
		padding-bottom: var(--space-2);
		text-align: left;
		color: var(--text-muted);
	}
	fieldset {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-2) var(--space-3);
		margin: 0;
		border: 1px solid var(--border);
		border-radius: var(--radius);
		font-size: var(--text-sm);
	}
	input[type='range'] {
		width: 14rem;
	}
	td .hint {
		display: block;
	}
</style>
