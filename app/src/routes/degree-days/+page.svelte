<!-- Degree days at one place, from daily temperature read live from Open-Meteo when the visitor asks for it. -->
<script lang="ts">
	import { onMount } from 'svelte';
	import { asset } from '$app/paths';
	import { fixed, seriesColour, SeriesChart } from '../../lib/charts';
	import { loadCities, type City } from '../../lib/degree-days/cities';
	import { periodMean, spread, yearlyDegreeDays, type Period } from '../../lib/degree-days/degree-days';
	import { LineagePanel } from '../../lib/lineage';
	import { callsFor, CLIMATE_MODELS, LIMITS, OPEN_METEO, openMeteo, OpenMeteoError, type ClimateModelId, type DailyRequest, type DailySeries } from '../../lib/live/open-meteo';
	import LicenceLabel from '../../lib/packs/LicenceLabel.svelte';

	// AR6's recent past and a second twenty-year period ending when EC-Earth3P-HR does.
	const PAST: Period = [1995, 2014];
	const FUTURE: Period = [2030, 2049];
	const BASE = { min: -10, max: 40 };
	/** Together they stay under the service's limit for a minute; all seven do not. */
	const FIRST_CHOICE = CLIMATE_MODELS.slice(0, 4).map((m) => m.id);

	const reader = openMeteo();
	const { revision } = reader;
	const CACHED_LABEL = 'Show the answer from this tab’s memory';
	const whole = fixed(0);
	const two = fixed(2);
	const signed = (value: number) => (Math.round(value) > 0 ? `+${whole(value)}` : whole(value));
	const tableValue = (column: number, value: number) => column % 3 === 2 ? signed(value) : whole(value);
	const span = ([from, to]: Period) => `${from}–${to}`;
	const nameOf = (id: ClimateModelId) => CLIMATE_MODELS.find((m) => m.id === id)!.name;
	const colourOf = (id: ClimateModelId) => seriesColour(CLIMATE_MODELS.findIndex((m) => m.id === id) + 1);

	// ---- the request ----

	let cities = $state.raw<City[]>([]);
	let coordinates = $state.raw<Awaited<ReturnType<typeof loadCities>>['manifest']>();
	let citiesFailed = $state(false);
	let cityId = $state<number | null>(null);
	let latitude = $state<number | null>(null);
	let longitude = $state<number | null>(null);
	let chosen = $state<ClimateModelId[]>([...FIRST_CHOICE]);

	const round2 = (value: number) => Math.round(value * 100) / 100;
	const city = $derived(cities.find((c) => c.id === cityId));
	const placeName = $derived(city ? `${city.name}, ${city.country}` : '');

	function useCity() {
		if (!city) return;
		latitude = round2(city.latitude);
		longitude = round2(city.longitude);
	}

	const request = $derived<DailyRequest>({
		latitude: latitude ?? NaN,
		longitude: longitude ?? NaN,
		variable: 'temperature_2m_mean',
		models: CLIMATE_MODELS.map((m) => m.id).filter((id) => chosen.includes(id)),
		from: `${PAST[0]}-01-01`,
		to: `${FUTURE[1]}-12-31`
	});

	interface Shown {
		place: string;
		series: DailySeries;
	}
	let shown = $state.raw<Shown | null>(null);
	let loading = $state(false);
	let failure = $state.raw<OpenMeteoError | null>(null);
	let getButton: HTMLButtonElement;
	const missing = $derived.by(() => {
		void $revision;
		return Number.isFinite(request.latitude + request.longitude) ? reader.missing(request) : request.models;
	});
	const cached = $derived(request.models.length > 0 && missing.length === 0);
	const calls = $derived(callsFor({ ...request, models: missing }));

	/** Ask for what the form says at this press, which is what the notice beside the buttons describes. */
	async function get() {
		if (loading) return;
		const what = request;
		const place = placeName;
		loading = true;
		failure = null;
		try {
			shown = { place, series: await reader.daily(what) };
		} catch (err) {
			const error = err instanceof OpenMeteoError ? err : new OpenMeteoError('malformed', String(err));
			// Where nothing was sent, what is on screen is still the answer to the last request.
			if (error.problem !== 'invalid' && error.problem !== 'paced') shown = null;
			failure = error;
		} finally {
			loading = false;
		}
	}

	function retry() {
		// This button goes away with the message. The one that does the same keeps the keyboard focus.
		getButton.focus();
		void get();
	}

	function wait(seconds: number): string {
		if (seconds < 120) return `${Math.ceil(seconds)} seconds`;
		if (seconds < 7200) return `${Math.ceil(seconds / 60)} minutes`;
		return `${Math.ceil(seconds / 3600)} hours`;
	}

	// ---- degree days ----

	let base = $state<number | null>(18);
	const baseValid = $derived(base !== null && base >= BASE.min && base <= BASE.max);

	const result = $derived.by(() => {
		if (!shown || !baseValid) return null;
		const models = shown.series.models.map(({ id, values }) => {
			const yearly = yearlyDegreeDays(shown!.series.time, values, base!);
			const compare = (kind: 'heating' | 'cooling') => {
				const past = periodMean(yearly.years, yearly[kind], PAST);
				const future = periodMean(yearly.years, yearly[kind], FUTURE);
				return [past, future, future - past];
			};
			return { id, name: nameOf(id), colour: colourOf(id), yearly, row: [...compare('heating'), ...compare('cooling')] };
		});
		const columns = Array.from({ length: 6 }, (_, c) => spread(models.map((m) => m.row[c]!)));
		return { ...shown, years: models[0]!.yearly.years, models, spread: columns.some((s) => s !== null) ? columns : null };
	});
	const gaps = $derived(result?.models.filter((m) => m.yearly.incomplete.length > 0) ?? []);
	const gapText = (incomplete: { year: number; missingDays: number }[]) =>
		incomplete.length > 5
			? `${incomplete.length} years between ${incomplete[0]!.year} and ${incomplete.at(-1)!.year}`
			: incomplete.map((g) => `${g.year} (${g.missingDays} ${g.missingDays === 1 ? 'day' : 'days'} missing)`).join(', ');
	const ROWS = [
		['lowest', 'Lowest'],
		['median', 'Middle (median)'],
		['highest', 'Highest']
	] as const;
	const KINDS = [
		['heating', 'Heating degree days', 0],
		['cooling', 'Cooling degree days', 3]
	] as const;
	const describe = (title: string, at: number) => {
		const s = result?.spread?.[at + 2];
		const change = s ? ` From ${span(PAST)} to ${span(FUTURE)} the mean changes by ${signed(s.lowest)} to ${signed(s.highest)} °C days, depending on the model.` : '';
		return `${title} in each year from ${PAST[0]} to ${FUTURE[1]}, one line for each of ${result?.models.map((m) => m.name).join(', ')}.${change} The values are in the data table.`;
	};

	onMount(() => {
		loadCities(asset('packs/cities/manifest.json')).then(
			(list) => {
				cities = list.cities;
				coordinates = list.manifest;
			},
			() => (citiesFailed = true)
		);
	});
</script>

<main>
	<h1>Heating and cooling degree days</h1>
	<p>
		How cold or hot a place is over a year, as one number. Each day adds as many degrees as its mean temperature is below a base, for
		heating, or above it, for cooling. Choose a place to see how climate models have both change between {span(PAST)} and {span(FUTURE)}.
	</p>

	<form class="panel" aria-label="Place and models" onsubmit={(event) => event.preventDefault()}>
		<fieldset>
			<legend>Place</legend>
			<div class="controls">
				<label class="field">
					City
					<select bind:value={cityId} onchange={useCity} disabled={cities.length === 0} data-testid="city">
						<option value={null}>By coordinates</option>
						{#each cities as c (c.id)}<option value={c.id}>{c.name}, {c.country}</option>{/each}
					</select>
				</label>
				<label class="field">
					Latitude (° north)
					<input type="number" min="-90" max="90" step="any" bind:value={latitude} oninput={() => (cityId = null)} data-testid="latitude" />
				</label>
				<label class="field">
					Longitude (° east)
					<input type="number" min="-180" max="180" step="any" bind:value={longitude} oninput={() => (cityId = null)} data-testid="longitude" />
				</label>
			</div>
			<p class="hint">
				South and west are negative.
				{#if citiesFailed}The list of cities could not be loaded; coordinates work without it.{:else if coordinates}{coordinates.title} <LicenceLabel licence={coordinates} source={coordinates.title} />{/if}
			</p>
		</fieldset>
		<fieldset>
			<legend>Climate models</legend>
			<div class="models">
				{#each CLIMATE_MODELS as m (m.id)}
					<label><input type="checkbox" value={m.id} bind:group={chosen} data-testid="model-{m.id}" /> {m.name} <span class="hint">{m.from}, {m.gridKm} km grid</span></label>
				{/each}
			</div>
		</fieldset>
		<p class="hint" id="what-is-sent" data-testid="what-is-sent">
			{#if request.models.length === 0}
				Choose at least one climate model.
			{:else if cached}
				This place and these models are already in this tab’s memory: nothing will be sent.
			{:else}
				Nothing is sent until you press the button. Then your browser asks {OPEN_METEO.host}, a service outside this site, for daily temperature
				at these coordinates, rounded to two decimals. The service sees them together with your internet address, and its
				<a href={OPEN_METEO.terms}>terms</a> say that its logs may hold coordinates for up to 90 days. This request counts as about
				{Math.ceil(calls)} of the {LIMITS[0].calls} calls a minute and {LIMITS[2].calls.toLocaleString('en')} a day that
				it allows one address{#if calls >= LIMITS[0].calls}: ask for some of the models first, and the others a minute later{/if}.
			{/if}
		</p>
		<!-- Not `disabled` while loading: that would take the keyboard focus away. -->
		<button type="button" class="primary" aria-disabled={loading} aria-describedby="what-is-sent" onclick={get} bind:this={getButton} data-testid="get">
			{cached ? CACHED_LABEL : 'Get daily temperature from Open-Meteo'}
		</button>
	</form>

	<p class="status" role="status" data-testid="status" data-state={loading ? 'loading' : failure ? 'failed' : shown ? 'ready' : 'idle'}>
		{#if loading}Asking {OPEN_METEO.host}…{:else if shown && !failure}Daily temperature received for {shown.series.models.length} {shown.series.models.length === 1 ? 'model' : 'models'}.{/if}
	</p>
	{#if failure}
		<div class="error" role="alert" data-testid="failure" data-problem={failure.problem}>
			<p>
				{#if failure.problem === 'invalid'}Nothing was sent: {failure.message}.
				{:else if failure.problem === 'paced'}Not yet: {failure.message}. Try again in {wait(failure.retryAfterSeconds ?? 60)}.
				{:else}Open-Meteo gave no data: {failure.message}.{#if failure.retryAfterSeconds}{' '}It asks to wait {wait(failure.retryAfterSeconds)}.{/if} There are no numbers to show.{/if}
			</p>
			{#if failure.problem !== 'invalid'}
				<button type="button" aria-describedby="what-is-sent" onclick={retry} data-testid="retry">
					{cached ? CACHED_LABEL : 'Try again with Open-Meteo for the place and models chosen above'}
				</button>
			{/if}
		</div>
	{/if}

	<div class="controls base">
		<label class="field">
			Base temperature (°C)
			<input type="number" min={BASE.min} max={BASE.max} step="0.5" bind:value={base} aria-invalid={!baseValid} aria-describedby="base-hint" data-testid="base" />
		</label>
		<p class="hint" id="base-hint">
			There is no one right base. This page starts at 18 °C; the xclim library starts at 17 °C for heating and 18 °C for cooling. Changing it sends nothing.
		</p>
	</div>
	{#if !baseValid}<p class="error" role="alert" data-testid="base-error">The base must be a number from {whole(BASE.min)} to {BASE.max} °C.</p>{/if}

	{#if result}
		<section aria-labelledby="results" data-testid="results">
			<h2 id="results">{result.place || 'The place you chose'}: {two(result.series.latitude)}° north, {two(result.series.longitude)}° east</h2>
			<p data-testid="where">
				Answered from the grid cell at {two(result.series.cell.latitude)}°, {two(result.series.cell.longitude)}°, with temperatures shifted from the
				mean height of that cell to {whole(result.series.elevation)} m, the height of the point itself. Base temperature {base} °C.
			</p>
			{#if gaps.length > 0}
				<div class="gaps" role="status" data-testid="gaps">
					<p>Years with a missing day are left out, not filled, and a period with such a year has no mean:</p>
					<ul>
						{#each gaps as m (m.id)}<li>{m.name}: {gapText(m.yearly.incomplete)}</li>{/each}
					</ul>
				</div>
			{/if}

			<div class="scroll">
				<table data-testid="table">
					<caption>Mean degree days a year (°C days), and the change between the two periods</caption>
					<thead>
						<tr>
							<th scope="col" rowspan="2">Climate model</th>
							{#each KINDS as [id, title] (id)}<th scope="colgroup" colspan="3" class="num">{title}</th>{/each}
						</tr>
						<tr>
							{#each KINDS as [id] (id)}<th scope="col" class="num">{span(PAST)}</th><th scope="col" class="num">{span(FUTURE)}</th><th scope="col" class="num">Change</th>{/each}
						</tr>
					</thead>
					<tbody>
						{#each result.models as m (m.id)}
							<tr data-model={m.id}>
								<th scope="row">{m.name}</th>
								{#each m.row as value, c (c)}<td class="num">{tableValue(c, value)}</td>{/each}
							</tr>
						{/each}
					</tbody>
					{#if result.spread}
						<tfoot>
							{#each ROWS as [key, label] (key)}
								<tr data-spread={key}>
									<th scope="row">{label}</th>
									{#each result.spread as s, c (c)}<td class="num">{s ? tableValue(c, s[key]) : '–'}</td>{/each}
								</tr>
							{/each}
						</tfoot>
					{/if}
				</table>
			</div>
			<p class="hint">
				Every model counts the same, regardless of how well it does here.
				{#if result.spread}
					The last three rows are taken column by column over the models with a number there, so the middle change need not be the difference of the two middle values.
					{#if result.spread.includes(null)}A dash in the last three rows means fewer than two models have a value in that column.{/if}
				{/if}
			</p>

			{#each KINDS as [id, title, at] (id)}
				<SeriesChart
					{title}
					unit="°C days a year"
					x={result.years}
					series={result.models.map((m) => ({ label: m.name, values: m.yearly[id], colour: m.colour }))}
					format={whole}
					description={describe(title, at)}
				/>
			{/each}

			<p data-testid="source">
				Data: <a href={OPEN_METEO.documentation}>{OPEN_METEO.name} climate API</a>, from CMIP6 model output,
				<LicenceLabel licence={OPEN_METEO.licence} source="Open-Meteo" /> Models: {result.models.map((m) => m.name).join(', ')}. Earliest reply received
				{new Date(Math.min(...result.series.models.map((m) => m.received.getTime()))).toISOString().slice(0, 16).replace('T', ' ')} UTC. The degree days are computed in this tab.
			</p>
			<LineagePanel of="these degree days" live={{
				service: OPEN_METEO,
				place: `${result.place || 'Chosen point'} (${result.series.latitude}° north, ${result.series.longitude}° east)`,
				from: result.series.time[0]!,
				to: result.series.time.at(-1)!,
				models: result.series.models.map(({ id, received }) => ({ name: nameOf(id), received }))
			}}>
				<p>
					This tab sums the daily differences from {base} °C for heating and cooling, then compares {span(PAST)} with {span(FUTURE)}.
					The climate models ran elsewhere. No model run is saved here.
					See <code>validation/degree-days/</code> in the repository for the check against xclim.
				</p>
			</LineagePanel>
		</section>
	{/if}

	<h2>What the numbers are, and are not</h2>
	<ul>
		<li>
			<strong>Not energy use.</strong> Degree days measure how far the air is from the base and for how long. What a building uses also depends on its
			walls, sun, wind, humidity, equipment and the people in it.
		</li>
		<li>
			<strong>Coarser than a city.</strong> The models’ own grids are 20 to 51 km wide. On land the service brings them to a 10 km grid and adjusts
			temperatures month by month to the ERA5-Land reanalysis. Open-Meteo’s
			<a href="https://github.com/open-meteo/open-meteo/blob/main/Sources/App/Cmip6/CmipReader.swift">source code</a>
			shows that where the ERA5-Land cell is sea, the service uses ERA5 for both the grid cell and the adjustment, on a coarser grid of about 25 km.
			Neither step adds what buildings and asphalt do to a city’s temperature.
		</li>
		<li>
			<strong>Shifted to the height of the point.</strong> The service then adds (height of the grid cell − height of the point) × 6.5 °C per km to
			every day, with the point’s height from a 90 m elevation model. So two points in one cell can differ: 100 m higher is 0.65 °C colder on
			every day, in every model. The answer does not give the height of the cell, so this page cannot say how large the shift is.
		</li>
		<li>
			<strong>Models, unweighted.</strong> Each line is one run of one model. The distance between lines is the difference between models and their
			weather, not a probability range.
		</li>
		<li>
			<strong>Not a record of the past.</strong> The years {span(PAST)} are simulated too. Their weather is the model’s own, so a single year does not match
			the real one.
		</li>
		<li>
			<strong>One emissions path.</strong> The service describes the runs as “as close to RCP8.5 as possible within CMIP6”. That is a high path, a
			stress test and not business as usual. The service adds that paths differ less before 2050 than after.
		</li>
		<li>
			<strong>The method.</strong> HDD = Σ max(0, base − T) and CDD = Σ max(0, T − base) over the daily means T of a calendar year, with days in UTC.
			The sums are checked against the xclim library. The calendars of FGOALS-f3-H and CMCC-CM2-VHR4 have no 29 February; the service repeats the
			28th there.
		</li>
	</ul>
	<p class="hint">
		Temperature data from <a href="https://open-meteo.com/">Open-Meteo</a>, read only when you ask for it,
		<LicenceLabel licence={OPEN_METEO.licence} source="Open-Meteo" /> The models are part of the World Climate Research Programme’s CMIP6 (HighResMIP).
	</p>
</main>

<style>
	.panel {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: var(--space-4);
		justify-items: start;
		margin: var(--space-4) 0;
		padding: var(--space-4);
		border: 1px solid var(--border);
		border-radius: var(--radius);
		background: var(--surface-raised);
	}
	.panel > p,
	.base .hint,
	fieldset .hint {
		margin: 0;
	}
	fieldset {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: var(--space-2);
		box-sizing: border-box;
		width: 100%;
		min-width: 0;
		margin: 0;
		padding: var(--space-3);
		border: 1px solid var(--border);
		border-radius: var(--radius);
	}
	input[type='number'] {
		width: 9rem;
	}
	.models {
		display: grid;
		overflow-wrap: anywhere;
		grid-template-columns: repeat(auto-fill, minmax(min(100%, 26rem), 1fr));
		gap: var(--space-1) var(--space-4);
		font-size: var(--text-sm);
	}
	.base {
		margin-top: var(--space-4);
	}
	.base .hint {
		flex: 1 1 20rem;
	}
	.gaps {
		padding-left: var(--space-3);
		border-left: 3px solid var(--warning);
	}
	caption {
		text-align: left;
		font-weight: 600;
	}
	tfoot {
		border-top: 2px solid var(--border-control);
	}
	li {
		margin-bottom: var(--space-2);
	}
</style>
