<script lang="ts">
	import { onMount } from 'svelte';
	import { asset, resolve } from '$app/paths';
	import { emittedBetween, exceededIn, remainingBudget, sum } from '../../lib/budget/budget';
	import BudgetChoice from '../../lib/budget/BudgetChoice.svelte';
	import { choice } from '../../lib/budget/choice.svelte';
	import { combinedGrowth, FACTOR_INFO, FACTORS, factorsOf, growthBetween, isComplete, isRate, lmdi, MAX_RATE, periodsWithin, project, recentSpan, yearsAbove, type Factor, type Factors } from '../../lib/budget/kaya';
	import { loadBudgetData, loadCountries, type BudgetData, type Country, type Fuel } from '../../lib/budget/packs';
	import { fixed, REFERENCE, SeriesChart, seriesColour } from '../../lib/charts';
	import { LineagePanel } from '../../lib/lineage';
	import LicenceLabel from '../../lib/packs/LicenceLabel.svelte';
	import GasSection from '../../lib/gases/GasSection.svelte';

	/** The projection is drawn to here, and searched for the year the budget is passed up to LATEST. */
	const HORIZON = 2050;
	const LATEST = 2100;

	let data = $state.raw<BudgetData | null>(null);
	let countries = $state.raw<Country[]>([]);
	let highestFuel = $state.raw<Fuel | null>(null);
	let loadError = $state('');
	/** The gas section fetches its pack when it is first opened. */
	let gasesOpen = $state(false);

	let code = $state('WLD');
	let first = $state(1990);
	let second = $state(2022);
	/** The years last asked for. A country without them shows its nearest. */
	let asked = { first: 1990, second: 2022 };
	/** Percent a year, as typed. */
	let rates = $state<Record<Factor, number | null>>({ population: 0, affluence: 0, energyIntensity: 0, carbonIntensity: 0 });

	onMount(() => {
		const packs = (pack: 'ar6-budgets' | 'emissions-history') => asset(`model-packs/${pack}/manifest.json`);
		Promise.all([loadBudgetData(packs), loadCountries(packs)]).then(
			([d, c]) => {
				highestFuel = c.highestFuel;
				data = d;
				countries = c.countries;
				choose('WLD');
			},
			(err: unknown) => (loadError = err instanceof Error ? err.message : String(err))
		);
	});

	const country = $derived(countries.find((c) => c.code === code));
	const rows = $derived(country?.rows.filter(isComplete) ?? []);
	const years = $derived(rows.map((r) => r.year));
	const before = $derived(rows.find((r) => r.year === first));
	const after = $derived(rows.find((r) => r.year === second));
	const span = $derived(rows.length > 1 ? recentSpan(rows) : null);

	function choose(next: string) {
		code = next;
		const available = countries.find((c) => c.code === next)!.rows.filter(isComplete);
		const nearest = (y: number) => available.reduce((best, r) => (Math.abs(r.year - y) < Math.abs(best - y) ? r.year : best), available[0]!.year);
		first = nearest(asked.first);
		second = nearest(asked.second);
		if (second <= first) [first, second] = [available[0]!.year, available.at(-1)!.year];
		resetRates(next);
	}

	function resetRates(of = code) {
		const growth = growthBetween(...recentSpan(countries.find((c) => c.code === of)!.rows.filter(isComplete)));
		for (const f of FACTORS) rates[f] = Number((growth[f] * 100).toFixed(2));
	}

	// ---- the past ----
	const COLOURS: Record<Factor, string> = { population: seriesColour(1), affluence: seriesColour(2), energyIntensity: seriesColour(3), carbonIntensity: seriesColour(4) };
	const indexed = $derived.by(() => {
		if (!before || !after) return null;
		const shown = rows.filter((r) => r.year >= first && r.year <= second);
		const base = factorsOf(before);
		return {
			x: shown.map((r) => r.year),
			series: [
				...FACTORS.map((f) => ({ label: FACTOR_INFO[f].label, values: shown.map((r) => (100 * factorsOf(r)[f]) / base[f]), colour: COLOURS[f] })),
				{ label: 'CO₂', values: shown.map((r) => (100 * r.co2) / before.co2), colour: REFERENCE }
			]
		};
	});
	/** Of the years shown, those whose CO2 per energy is above that of the fuel in the pack that gives off the most. */
	const suspect = $derived(indexed && highestFuel ? yearsAbove(rows.filter((r) => r.year >= first && r.year <= second), highestFuel.intensity) : []);
	const levels = $derived(before && after ? { before: factorsOf(before), after: factorsOf(after) } : null);
	const parts = $derived(before && after ? lmdi(before, after) : null);
	const periods = $derived.by(() => {
		const split = periodsWithin(years, first, second).map(([a, b]) => ({ label: `${a}–${b}`, parts: lmdi(rows.find((r) => r.year === a)!, rows.find((r) => r.year === b)!) }));
		return { x: split.map((p) => p.label), series: FACTORS.map((f) => ({ label: FACTOR_INFO[f].label, values: split.map((p) => p.parts[f]), colour: COLOURS[f] })) };
	});

	// ---- the future ----
	const badRates = $derived(FACTORS.filter((f) => !isRate(rates[f])));
	/** Null while a rate is missing or out of range: then nothing is projected. */
	const growth = $derived(badRates.length > 0 ? null : (Object.fromEntries(FACTORS.map((f) => [f, rates[f]! / 100])) as Factors));
	const last = $derived(country?.rows.at(-1));
	const from = $derived((data?.history.at(-1)?.year ?? 2026) + 1);
	const projected = $derived(last && growth ? project({ year: last.year, co2: last.co2 / 1000 }, growth, LATEST) : null);
	/** Years that count against the budget, which starts at `from`. */
	const counted = $derived.by(() => {
		if (!projected) return null;
		const at = projected.years.indexOf(from);
		return { years: projected.years.slice(at), values: projected.values.slice(at) };
	});
	const left = $derived(data ? remainingBudget(data.budgets.ar6, choice.limit, choice.likelihood, data.history, from) : 0);
	const updated = $derived(data ? remainingBudget(data.budgets.update, choice.limit, choice.likelihood, data.history, from) : 0);
	const toHorizon = $derived(counted ? sum(counted.values.slice(0, HORIZON - from + 1)) : 0);
	const passedIn = $derived(counted ? exceededIn(counted.years, counted.values, left) : null);
	const landUse = $derived(data?.history.at(-1)?.landUse ?? 0);
	const future = $derived.by(() => {
		if (!country || !projected || !last) return null;
		const past = country.rows.filter((r) => r.year >= 1990);
		const ahead = projected.years.filter((y) => y > last.year && y <= HORIZON);
		const gap = (n: number) => Array<number>(n).fill(NaN);
		return {
			x: [...past.map((r) => r.year), ...ahead],
			recorded: [...past.map((r) => r.co2 / 1000), ...gap(ahead.length)],
			projected: [...gap(past.length - 1), ...projected.values.slice(0, ahead.length + 1)]
		};
	});

	/** Enough digits for the country: Mt for most, and more for small ones. */
	const mt = $derived(fixed((last?.co2 ?? 0) >= 100 ? 0 : (last?.co2 ?? 0) >= 1 ? 1 : 3));
	const gtDigits = $derived(fixed((last?.co2 ?? 0) >= 1000 ? 1 : 3));
	const signed = (text: string) => (/^[−–]/.test(text) || /^[0.]+$/.test(text) ? text : `+${text}`);
	const value = (f: Factor, v: number) => (f === 'population' ? Math.round(v).toLocaleString('en-GB') : f === 'affluence' ? Math.round(v).toLocaleString('en-GB') : v.toFixed(f === 'energyIntensity' ? 2 : 1));
	const percent = fixed(1);
	/** Inside a sentence. */
	const named = $derived(code === 'WLD' ? 'the world' : code === 'EU27' ? 'the European Union' : country?.name);
</script>

<main>
	<h1>What drives CO₂ emissions</h1>
	<p>The Kaya identity splits the CO₂ a country emits from fossil fuels and industry into four factors:</p>
	<p class="identity">CO₂ = population × <span>GDP ∕ population</span> × <span>energy ∕ GDP</span> × <span>CO₂ ∕ energy</span></p>

	{#if loadError}<p class="error" role="alert">The data could not be loaded: {loadError}</p>{/if}

	{#if data && country && before && after && levels && parts && indexed && last && span}
		<div class="controls">
			<label class="field">
				Country or region
				<select value={code} onchange={(event) => choose(event.currentTarget.value)} data-testid="country">
					{#each countries as c (c.code)}<option value={c.code}>{c.name}</option>{/each}
				</select>
			</label>
			<label class="field">
				From
				<select bind:value={first} onchange={() => (asked.first = first)} data-testid="first">
					{#each years.filter((y) => y < second) as y (y)}<option value={y}>{y}</option>{/each}
				</select>
			</label>
			<label class="field">
				To
				<select bind:value={second} onchange={() => (asked.second = second)} data-testid="second">
					{#each years.filter((y) => y > first) as y (y)}<option value={y}>{y}</option>{/each}
				</select>
			</label>
		</div>

		<section aria-labelledby="past">
			<h2 id="past">The four factors, {country.name}</h2>
			<SeriesChart title="Change since {first} ({first} = 100)" unit="index" x={indexed.x} series={indexed.series} format={fixed(0)} />
			{#if code === 'WLD'}
				<p class="hint">World GDP is given for only some years before 2015; the lines are straight between them.</p>
			{/if}

			<h2>What changed emissions between {first} and {second}</h2>
			<p class="headline" aria-live="polite">
				Emissions went from {mt(before.co2)} to {mt(after.co2)} Mt a year, a change of
				<strong><span data-testid="change">{signed(mt(after.co2 - before.co2))}</span> Mt</strong>.
			</p>
			<div class="scroll">
				<table data-testid="decomposition">
					<caption>Each factor’s share of the change, by the logarithmic mean Divisia index (LMDI-I). The shares add up to the change exactly.</caption>
					<thead>
						<tr>
							<th scope="col">Factor</th>
							<th scope="col">Unit</th>
							<th scope="col" class="num">{first}</th>
							<th scope="col" class="num">{second}</th>
							<th scope="col" class="num">Change</th>
							<th scope="col" class="num">Effect on emissions, Mt a year</th>
						</tr>
					</thead>
					<tbody>
						{#each FACTORS as f (f)}
							<tr>
								<th scope="row">{FACTOR_INFO[f].label}</th>
								<td>{FACTOR_INFO[f].unit}</td>
								<td class="num">{value(f, levels.before[f])}</td>
								<td class="num">{value(f, levels.after[f])}</td>
								<td class="num">{signed(percent(100 * (levels.after[f] / levels.before[f] - 1)))} %</td>
								<td class="num" data-testid="effect-{f}">{signed(mt(parts[f]))}</td>
							</tr>
						{/each}
						<tr>
							<th scope="row">CO₂</th>
							<td>Mt a year</td>
							<td class="num">{mt(before.co2)}</td>
							<td class="num">{mt(after.co2)}</td>
							<td class="num">{signed(percent(100 * (after.co2 / before.co2 - 1)))} %</td>
							<td class="num"><strong>{signed(mt(after.co2 - before.co2))}</strong></td>
						</tr>
					</tbody>
				</table>
			</div>
			{#if suspect.length > 0 && highestFuel}
				<p data-testid="suspect">
					<strong>Read these with care.</strong> In {suspect.length === 1 ? suspect[0] : `${suspect.length} of the ${indexed.x.length} years shown`}, CO₂ per energy for
					{named} is above {percent(highestFuel.intensity)} g per MJ. That is the figure for {highestFuel.name}, the highest of any fuel in the
					<a href="https://www.eia.gov/environment/emissions/co2_vol_mass.php">EIA’s table of CO₂ coefficients</a>. An average over all of a country’s energy is
					unlikely to be higher still. More likely, the CO₂ and the energy, which come from different sources, do not cover the same things. Then the effects of
					energy per GDP and CO₂ per energy partly show that mismatch, not a change in technology. So may the average rates below.
				</p>
			{/if}
			{#if periods.x.length > 1}
				<SeriesChart title="The same, period by period" unit="Mt a year" xLabel="Period" mode="stacked-bar" x={periods.x} series={periods.series} height={300} format={mt} />
				<p class="hint">
					The bars’ totals add up to the whole change. A single factor’s bars need not add up to its row in the table, because the method
					weighs each period by its own emissions.
				</p>
			{/if}
		</section>

		<section aria-labelledby="future">
			<h2 id="future">A simple projection, against the carbon budget</h2>
			<p>
				Set how fast each factor grows, in percent a year. The defaults are the averages for {named} over {span[0].year}–{span[1].year}. This is
				arithmetic, not a forecast: nothing here makes a rate likely or possible.
			</p>
			<div class="controls">
				{#each FACTORS as f (f)}
					<label class="field">
						{FACTOR_INFO[f].label}, % a year
						<input type="number" min={-MAX_RATE} max={MAX_RATE} step="0.1" bind:value={rates[f]} aria-invalid={badRates.includes(f)} aria-describedby={badRates.includes(f) ? 'bad-rates' : undefined} data-testid="rate-{f}" />
					</label>
				{/each}
				<button type="button" onclick={() => resetRates()}>Reset to past averages</button>
			</div>
			<div class="controls limits"><BudgetChoice likelihoods={data.budgets.likelihoods} /></div>
			<p class="status error" role="status" id="bad-rates">
				{#if badRates.length > 0}Nothing is projected: enter a number from {fixed(0)(-MAX_RATE)} to {MAX_RATE} for {badRates.map((f) => FACTOR_INFO[f].label).join(', ')}.{/if}
			</p>
			{#if growth && projected && counted && future}
				<p class="headline" aria-live="polite">
					Emissions then change by <strong><span data-testid="combined">{signed(fixed(2)(100 * combinedGrowth(growth)))}</span> % a year</strong>. From {from} to
					{HORIZON}, {named} would emit <strong><span data-testid="projected-total">{gtDigits(toHorizon)}</span> GtCO₂</strong> from fossil fuels and industry.
					{#if left > 0}
						That is <strong><span data-testid="share">{percent((100 * toHorizon) / left)}</span> %</strong> of the {fixed(0)(left)} GtCO₂ the whole world has left for {choice.limit} °C at {choice.likelihood} %.
						{#if passedIn !== null}On its own it would use up that budget in <strong data-testid="passed-in">{passedIn}</strong>.{:else}On its own it would not use up that budget before {LATEST}.{/if}
					{:else}
						The world’s budget for {choice.limit} °C at {choice.likelihood} % is already used up.
					{/if}
				</p>
				<p>
					The 2025 update of the budget leaves {fixed(0)(updated)} GtCO₂ instead: see <a href={resolve('/carbon-budget')}>the carbon budget page</a>.
					The budget is for all CO₂. Land use is not in this projection; at the {from - 1} level of {fixed(1)(landUse)} GtCO₂ a year it would take
					another {fixed(0)(landUse * (HORIZON - from + 1))} GtCO₂ by {HORIZON}, worldwide.
				</p>
				<SeriesChart
					title="Fossil and industrial CO₂, {country.name}"
					unit="GtCO₂ a year"
					x={future.x}
					series={[
						{ label: 'Recorded', values: future.recorded, colour: REFERENCE },
						{ label: 'Projected', values: future.projected, colour: seriesColour(1) }
					]}
					height={280}
					format={gtDigits}
				/>
			{/if}
			{#if code !== 'WLD'}
				<p class="hint">The comparison is with the budget of the whole world. It does not say what share would be fair for {named}.</p>
			{/if}
		</section>

		<section aria-labelledby="gases">
			<h2 id="gases">Not only CO₂: emissions by gas</h2>
			<p>Everything above is about CO₂ alone. In some countries most of the warming emissions are methane and nitrous oxide, largely from farming, fuel production and waste.</p>
			<details bind:open={gasesOpen} data-testid="gases">
				<summary>Show emissions by gas for {named}</summary>
				{#if gasesOpen}<GasSection {code} name={country.name} named={named ?? country.name} budgetCo2={country.rows} />{/if}
			</details>
		</section>

		<section aria-labelledby="hides">
			<h2 id="hides">What the identity hides</h2>
			<ul>
				<li><strong>It is bookkeeping, not cause and effect.</strong> The factors multiply to the emissions whatever the world does, because each cancels the next. It does not show that changing one factor leaves the others alone.</li>
				<li><strong>The factors are not independent.</strong> Richer economies tend to have slower population growth, a different mix of industry and more money for clean energy. Setting one rate while holding the rest is a thought experiment.</li>
				<li>
					<strong>It counts where CO₂ is emitted, not who uses the goods.</strong>
					{#if Number.isFinite(after.consumptionCo2)}
						Adjusted for trade, {code === 'WLD' ? 'the world’s total is the same by definition; choose a country to see the difference' : `${named} accounts for ${mt(after.consumptionCo2)} Mt in ${second}, against ${mt(after.co2)} Mt emitted there`}.
					{:else}
						Figures adjusted for trade are not available for {named} in {second}.
					{/if}
				</li>
				<li>
					<strong>CO₂ and energy come from different sources.</strong> The CO₂ (Global Carbon Budget) includes gas flared at wells and the making of cement, which
					are not energy use. The energy (EIA) can miss fuels, and hydropower, wind and sun are counted differently from one dataset to the next. So the split
					between energy per GDP and CO₂ per energy is the least certain part: with another energy dataset, even the sign of an effect can change. The effects
					still add up, whatever the energy figure.
				</li>
				<li><strong>Land use is left out</strong>, deforestation included, and so are methane and every other gas, which <a href="#gases">emissions by gas</a> shows. Flights and ships between countries are in the world’s CO₂ but in no country’s.</li>
				<li><strong>It averages.</strong> GDP per person says nothing about how income or emissions are shared out within a country.</li>
			</ul>
		</section>

		<LineagePanel
			of="the factors, the projection and the budget"
			packs={[{ url: asset('model-packs/emissions-history/manifest.json') }, { url: asset('model-packs/ar6-budgets/manifest.json') }]}
		>
			<p>Arithmetic on two data packs, without a model.</p>
		</LineagePanel>

		<h2>Sources</h2>
		<ul class="hint">
			<li>CO₂: <a href="https://doi.org/10.5194/essd-2026-895">Global Carbon Budget 2026</a>, with major processing by <a href="https://github.com/owid/co2-data">Our World in Data</a>, CC BY 4.0.</li>
			<li>Population: United Nations, <a href="https://population.un.org/wpp/">World Population Prospects 2024</a>, by way of Our World in Data, <a href="https://creativecommons.org/licenses/by/3.0/igo/">CC BY 3.0 IGO</a>.</li>
			<li>GDP: <a href="https://doi.org/10.34894/INZBF2">Maddison Project Database 2023</a> (Bolt and van Zanden), by way of Our World in Data, CC BY 4.0. In international-$ at 2011 prices. It ends in 2022, and so do the four factors.</li>
			<li>Energy: total energy consumption, <a href="https://www.eia.gov/international/data/world">U.S. Energy Information Administration</a> (March 2026), public domain. Its <a href="https://www.eia.gov/environment/emissions/co2_vol_mass.php">CO₂ coefficients</a> give the figure for {highestFuel?.name}.</li>
			<li>Emissions by gas: <a href="https://doi.org/10.5281/zenodo.22876287">PRIMAP-hist 2.8</a>, <LicenceLabel licence="CC-BY-NC-SA-4.0" source="PRIMAP-hist" />. Nothing else on this page uses it.</li>
			<li>The European Union is the sum of its 27 members of today. World emissions since {data.budgets.ar6.from} taken off the budget: {fixed(0)(emittedBetween(data.history, data.budgets.ar6.from, from - 1))} GtCO₂.</li>
			<li>Method: Ang (2005), <a href="https://doi.org/10.1016/j.enpol.2003.10.010">The LMDI approach to decomposition analysis</a>.</li>
		</ul>
	{/if}
</main>

<style>
	.headline,
	.identity {
		font-size: var(--text-lg);
	}
	.identity span {
		white-space: nowrap;
	}
	summary {
		width: fit-content;
		cursor: pointer;
	}
	.limits {
		margin-top: var(--space-3);
	}
	caption {
		padding-bottom: var(--space-2);
		text-align: left;
		color: var(--text-muted);
	}
	input[type='number'] {
		width: 9rem;
		padding: 0.35rem 0.7rem;
		border: 1px solid var(--border-control);
		border-radius: var(--radius);
		background: var(--surface);
		color: var(--text);
	}
</style>
