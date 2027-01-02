<!-- The latitude model: a climate to change, and the loop between its stable states. -->
<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { fixed, REFERENCE, SeriesChart, seriesColour } from '../../lib/charts';
	import Slider from '../../lib/energy-balance/Slider.svelte';
	import { LineagePanel, recorder } from '../../lib/lineage';
	import { describePassageRun, describeSweepRun, ebmModule, ebmService, SETTLED_WITHIN, type Climate, type LatitudeParams, type LatitudeState, type Passage, type StartName, type SweepRun, type SweepVariable } from '../../lib/models/ebm';
	import { isAbort } from '../../lib/models/fair';
	import { runRegistry } from '../../lib/session';

	const ebm = ebmService();
	const climateRuns = recorder();
	const { recording: climateRun } = climateRuns;
	const sweepRuns = recorder();
	const { recording: sweepRun } = sweepRuns;
	const two = fixed(2);
	const one = fixed(1);
	const CLIMATE: Record<Climate, string> = { snowball: 'a snowball', 'ice-caps': 'ice caps', 'ice-free': 'ice-free' };

	// ---- the climate ----

	type Settings = Pick<LatitudeParams, 'solarConstant' | 'albedoIce' | 'albedoMean' | 'diffusivity'> & {
		/** CO₂ in doublings of the reference, so that equal steps of the slider are equal steps of forcing. */
		doublings: number;
	};
	type Origin = StartName | 'carry-on';

	let defaults = $state.raw<LatitudeParams | null>(null);
	/** The three climates that are stable with the default settings. */
	let references = $state.raw<Record<StartName, LatitudeState> | null>(null);
	let settings = $state<Settings>({ solarConstant: 0, albedoIce: 0, albedoMean: 0, diffusivity: 0, doublings: 0 });
	let origin = $state<Origin>('today');
	let climate = $state.raw<LatitudeState | null>(null);
	let passage = $state.raw<Passage | null>(null);
	let error = $state('');
	let busy = $state(true);

	const co2 = (doublings: number) => (defaults?.co2Reference ?? NaN) * 2 ** doublings;
	const ppm = (value: number) => `${value < 100 ? one(value) : Math.round(value).toLocaleString('en')} ppm`;
	const params = $derived.by((): Partial<LatitudeParams> => {
		const { doublings, ...rest } = settings;
		return { ...rest, co2: co2(doublings) };
	});
	const reference = $derived(references?.today ?? null);

	function reset() {
		if (!defaults) return;
		const { solarConstant, albedoIce, albedoMean, diffusivity } = defaults;
		settings = { solarConstant, albedoIce, albedoMean, diffusivity, doublings: 0 };
		origin = 'today';
	}

	let left = false;
	let running = false;
	let pending: { request: Partial<LatitudeParams>; from: Origin } | null = null;

	// For "the climate on screen", choose the start only once the previous
	// passage is on screen. Keep at most one newer set of slider values.
	async function update(request: Partial<LatitudeParams>, from: Origin) {
		if (!references || left) return;
		pending = { request, from };
		if (running) return;
		running = true;
		busy = true;
		climateRuns.hold();
		while (pending && !left) {
			const { request, from } = pending;
			pending = null;
			const start = (from === 'carry-on' ? (climate ?? references.today) : references[from]).temperature;
			try {
				const answer = await ebm.run('passage', { params: request, start }, 'climate');
				if (left) return;
				passage = answer;
				climate = answer.climate;
				error = '';
				if (!pending) {
					const origin = from === 'carry-on' ? { temperature: Array.from(start) } : { reference: from };
					climateRuns.settle(describePassageRun(ebmModule(), { params: { ...defaults!, ...request }, start: origin }, answer));
				}
			} catch (err) {
				if (!left && !pending && !isAbort(err)) error = message(err);
			}
		}
		running = false;
		busy = false;
	}

	$effect(() => {
		const [request, from] = [{ ...params }, origin];
		// `update` reads the climate on screen, whose change must not start another run.
		if (references) untrack(() => void update(request, from));
	});

	const message = (err: unknown) => (err instanceof Error ? err.message.replace(/^wdm-ebm: /, '') : String(err));

	onMount(() => {
		const handle = ((globalThis as { __wdm?: Record<string, unknown> }).__wdm ??= {});
		// A handle for the browser console and for the end-to-end check.
		handle.energyBalance = { climate: () => climate, references: () => references, sweep: () => sweep, service: ebm, runs: runRegistry(), recorded: () => ({ climate: $climateRun.record, sweep: $sweepRun.record }) };
		void (async () => {
			try {
				const [d, hot, today, snowball] = await Promise.all([
					ebm.run('defaults', null),
					...(['hot', 'today', 'snowball'] as const).map((start) => ebm.run('equilibrium', { start }))
				] as const);
				if (left) return;
				defaults = d;
				reset();
				references = { hot: hot!, today: today!, snowball: snowball! };
				usePreset();
				await runSweep();
			} catch (err) {
				error = message(err);
			}
		})();
		return () => {
			left = true;
			pending = null;
			climateRuns.hold();
			sweepRuns.hold();
			delete handle.energyBalance;
		};
	});

	// ---- the sweep ----

	type Experiment = 'ice-free' | 'snowball' | 'small-cap';
	const PRESETS: Record<SweepVariable, Record<Experiment, [number, number]>> = {
		solarConstant: { 'ice-free': [1100, 1900], snowball: [1100, 1900], 'small-cap': [1340, 1400] },
		co2: { 'ice-free': [5, 5_000_000], snowball: [5, 5_000_000], 'small-cap': [230, 340] }
	};
	let variable = $state<SweepVariable>('solarConstant');
	let experiment = $state<Experiment>('ice-free');
	let low = $state<number | null>(null);
	let high = $state<number | null>(null);
	let sweep = $state.raw<{ run: SweepRun; settings: string; experiment: Experiment; params: Partial<LatitudeParams> } | null>(null);
	let sweeping = $state(false);
	let sweepError = $state('');

	function usePreset() {
		[low, high] = PRESETS[variable][experiment];
	}
	/** What a sweep depends on, to tell when the one on screen is out of date. */
	const sweepSettings = $derived(JSON.stringify({ ...params, [variable]: null, variable, experiment, low, high }));
	const outdated = $derived(sweep !== null && sweep.settings !== sweepSettings);

	let sweepId = 0;
	async function runSweep() {
		const id = ++sweepId;
		sweepRuns.hold();
		if (low === null || high === null || !(low > 0) || !(high > low)) {
			sweep = null;
			sweeping = false;
			sweepError = 'Give two positive ends, the lower one first.';
			return;
		}
		sweeping = true;
		sweepError = '';
		const asked = { settings: sweepSettings, experiment, params: { ...params } };
		// The start must be a climate that exists at the first value.
		const [first, last] = experiment === 'ice-free' ? [high, low] : [low, high];
		const start = ({ 'ice-free': 'hot', snowball: 'snowball', 'small-cap': 'today' } as const)[experiment];
		try {
			const request = { variable, first, last, start, points: 81 };
			const run = await ebm.run('sweep', { ...request, params: asked.params }, 'sweep');
			if (left || id !== sweepId) return;
			sweep = { ...asked, run };
			// Asked for with a button: there is nothing to wait for.
			sweepRuns.settle(describeSweepRun(ebmModule(), { ...request, params: { ...defaults!, ...asked.params } }, sweep.run), 0);
		} catch (err) {
			if (left || id !== sweepId || isAbort(err)) return;
			sweep = null;
			sweepError = message(err);
		} finally {
			if (!left && id === sweepId) sweeping = false;
		}
	}

	/** The sweep for the charts: low values first, and which way each leg went. */
	const loop = $derived.by(() => {
		if (!sweep || !defaults) return null;
		const { run } = sweep;
		const reference = sweep.params.co2Reference ?? defaults.co2Reference;
		const isSun = run.variable === 'solarConstant';
		const outward = run.values[0]! < run.values.at(-1)! ? 'up' : 'down';
		const ordered = (v: Float64Array) => (outward === 'up' ? v : v.slice().reverse());
		const legs = { up: outward === 'up' ? run.out : run.back, down: outward === 'up' ? run.back : run.out };
		return {
			isSun,
			held: isSun
				? `CO₂ held at ${ppm(sweep.params.co2 ?? defaults.co2Reference)}`
				: `Solar constant held at ${one(sweep.params.solarConstant ?? defaults.solarConstant)} W m⁻²`,
			what: isSun ? 'sunlight' : 'CO₂',
			x: Array.from(ordered(run.values), (v) => (isSun ? v : Number(Math.log2(v / reference).toFixed(3)))),
			xLabel: isSun ? 'Solar constant (W m⁻²)' : `Doublings of CO₂ from ${reference} ppm`,
			up: { mean: ordered(legs.up.globalMean), ice: ordered(legs.up.iceLine) },
			down: { mean: ordered(legs.down.globalMean), ice: ordered(legs.down.iceLine) },
			tippings: run.tippings.map((t) => ({ ...t, direction: (t.leg === 'out') === (outward === 'up') ? 'up' : 'down' }))
		};
	});
	const value = (at: number, isSun: boolean) => (isSun ? `${one(at)} W m⁻²` : `${at < 1e5 ? ppm(at) : `${(at / 1e6).toFixed(2)} million ppm`}`);
</script>

<main>
	<h1>An energy balance you can break</h1>
	<p>
		A planet warms until it sends as much heat to space as it takes in from the Sun. This model works that out for every latitude, with one
		complication. Ice reflects sunlight, so wherever ice forms it gets colder still. By default each change starts from the same reference climate.
		Choose “The climate on screen” to let the planet remember its last state. Once it freezes over, restoring the sunlight may leave it frozen.
	</p>

	<div class="layout">
		<form class="panel" aria-label="Settings" onsubmit={(event) => event.preventDefault()}>
			{#if defaults}
				<Slider label="CO₂" bind:value={settings.doublings} min={-5} max={5} step={0.25} show={(v) => ppm(co2(v))} hint="Each doubling lowers the heat sent to space by the same amount. Reference: {ppm(defaults.co2Reference)}." testid="co2" />
				<Slider label="Solar constant" bind:value={settings.solarConstant} min={1100} max={1900} step={0.1} show={(v) => `${one(v)} W m⁻²`} hint="Sunlight at the Earth’s distance. Satellites measure about 1361 (Kopp and Lean 2011); this model is set up with {defaults.solarConstant}." testid="solar" />
				<Slider label="Albedo of ice" bind:value={settings.albedoIce} min={0.45} max={0.8} step={0.01} show={two} hint="The share of sunlight that ice and the air above it reflect." testid="albedo-ice" />
				<Slider label="Albedo without ice" bind:value={settings.albedoMean} min={0.2} max={0.36} step={0.01} show={two} hint="Includes an average of clouds, which the model does not have." testid="albedo-free" />
				<Slider label="Heat transport" bind:value={settings.diffusivity} min={0.1} max={1.5} step={0.005} show={(v) => `${v.toFixed(3)} W m⁻² K⁻¹`} hint="How readily winds and currents even out temperature." testid="diffusivity" />
			{/if}
			<fieldset>
				<legend>Start from</legend>
				{#each [['today', 'Ice caps, much like today'], ['hot', 'No ice'], ['snowball', 'Ice everywhere'], ['carry-on', 'The climate on screen']] as const as [id, label] (id)}
					<label><input type="radio" name="origin" value={id} bind:group={origin} data-testid="start-{id}" /> {label}</label>
				{/each}
				<p class="hint">The first three are all stable with the reference settings. The last lets the climate remember each change you make.</p>
			</fieldset>
			<button type="button" onclick={reset} disabled={!defaults} data-testid="reset">Back to the reference</button>
		</form>

		<div class={['results', { stale: busy }]}>
			{#if error}<p class="error" role="alert" data-testid="error">The model could not run: {error}.</p>{/if}
			{#if climate && reference && passage}
				<p class="headline" role="status" data-testid="headline" data-ready={!busy}>
					Global mean <strong><span data-testid="mean">{two(climate.globalMean)}</span> °C</strong>,
					<span data-testid="difference">{two(climate.globalMean - reference.globalMean)}</span> °C from the reference climate:
					<strong data-testid="climate" data-climate={climate.climate}>{CLIMATE[climate.climate]}</strong>{#if climate.climate === 'ice-caps'}, with the
						ice edge at <span data-testid="ice-line">{one(climate.iceLineNorth)}</span>° north and south{/if}.
				</p>

				<SeriesChart
					title="Temperature by latitude"
					unit="°C"
					x={climate.latitude}
					xLabel="Latitude (°)"
					height={300}
					series={[
						{ label: 'Reference climate', values: reference.temperature, colour: REFERENCE },
						{ label: 'Your climate', values: climate.temperature, colour: seriesColour(1) },
						{ label: 'Ice forms below', values: climate.latitude.map(() => defaults!.freezing), colour: seriesColour(3) }
					]}
					description="Annual mean temperature from the south pole, −90°, to the north pole, 90°. At the equator {one(climate.temperature[90]!)} °C, at the poles {one(climate.temperature[0]!)} °C."
				/>
				<SeriesChart
					title="Energy by latitude"
					unit="W m⁻²"
					x={climate.latitude}
					xLabel="Latitude (°)"
					height={300}
					series={[
						{ label: 'Sunlight arriving', values: climate.insolation, colour: seriesColour(4) },
						{ label: 'Sunlight absorbed', values: climate.absorbed, colour: seriesColour(2) },
						{ label: 'Heat sent to space', values: climate.emitted, colour: seriesColour(7) }
					]}
					description="Sunlight arriving and absorbed, and heat sent to space, by latitude. Where more is absorbed than sent out, the difference is carried towards the poles. Absorption drops at the edge of the ice."
				/>

				<h2>The budget</h2>
				<div class="scroll">
					<table data-testid="budget">
						<caption class="visually-hidden">Global mean energy budget of your climate and the reference climate</caption>
						<thead><tr><th scope="col">Global mean, W m⁻²</th><th scope="col" class="num">Your climate</th><th scope="col" class="num">Reference</th><th scope="col">What it is</th></tr></thead>
						<tbody>
							{#each [['insolation', 'Sunlight arriving', 'A quarter of the solar constant: a sphere has four times the area of its shadow.'], ['reflected', 'Reflected', 'Sunlight times albedo. Ice raises it.'], ['absorbed', 'Absorbed', 'What is left to warm the planet.'], ['emitted', 'Sent to space as heat', 'A + B T: a warmer planet loses more. CO₂ lowers it by 5.35 W m⁻² times the logarithm of its increase.'], ['imbalance', 'Left over', 'Zero once the climate has settled.']] as const as [key, label, text] (key)}
								<tr>
									<th scope="row">{label}</th>
									<td class="num" data-testid="budget-{key}">{two(climate.budget[key])}</td>
									<td class="num">{two(reference.budget[key])}</td>
									<td>{text}</td>
								</tr>
							{/each}
							<tr>
								<th scope="row">Carried polewards, at most (PW)</th>
								<td class="num" data-testid="transport">{two(Math.max(...climate.transport))}</td>
								<td class="num">{two(Math.max(...reference.transport))}</td>
								<td>Heat moved across one circle of latitude in each hemisphere, in millions of billions of watts. It cancels in the global mean.</td>
							</tr>
						</tbody>
					</table>
				</div>

				<SeriesChart
					title="Heat carried northwards"
					unit="PW"
					x={climate.edges}
					xLabel="Latitude (°)"
					height={240}
					series={[
						{ label: 'Reference climate', values: reference.transport, colour: REFERENCE },
						{ label: 'Your climate', values: climate.transport, colour: seriesColour(1) }
					]}
					description="Heat transport across each latitude. Positive is northwards, so both hemispheres carry heat to their pole."
				/>
				<SeriesChart
					title="How fast it gets there"
					unit="°C, global mean"
					x={passage.years}
					xLabel="Years after the change"
					height={240}
					series={[{ label: 'Global mean temperature', values: passage.globalMean, colour: seriesColour(1) }]}
					description="The global mean after the settings change at year 0: from {one(passage.globalMean[0]!)} °C to {one(passage.globalMean.at(-1)!)} °C after {passage.years.at(-1)} years."
				/>
				<p data-testid="passage" data-settled={passage.settledAfter ?? 'no'}>
					{#if passage.settledAfter === null}
						After {passage.years.at(-1)} years it has not settled: the global mean is still {two(Math.abs(climate.globalMean - passage.globalMean.at(-1)!))} °C
						from the {two(climate.globalMean)} °C it ends at.
					{:else if passage.settledAfter === 0}
						The global mean is within {SETTLED_WITHIN} °C of its final {two(climate.globalMean)} °C from the start.
					{:else}
						The global mean is within {SETTLED_WITHIN} °C of its final {two(climate.globalMean)} °C after {one(passage.settledAfter)} years.
					{/if}
				</p>
				<p class="hint">
					Heat is stored in a layer of water {defaults!.waterDepth} m deep and nothing else, so the model mostly settles within years. Just past a tipping
					point it can take centuries: what comes in and what goes out nearly cancel, and the ice creeps before it runs. The real ocean is slow
					everywhere: see the <a href="./two-layer">two-layer model</a>.
				</p>
				<LineagePanel of="your climate" recording={$climateRun} testid="lineage-climate">
					<p>Your climate is a run of the model in this tab. The reference climate is the same model with its default settings.</p>
				</LineagePanel>
			{:else if !error}
				<p role="status">Starting the model…</p>
			{/if}
		</div>
	</div>

	<section aria-labelledby="sweep-heading">
		<h2 id="sweep-heading">Experiment: push it over, then pull it back</h2>
		<p>
			Change one thing very slowly, letting the climate settle at every step, then go back the same way. If the way back differs from the way
			out, the climate remembers where it has been. That is hysteresis. The sweep takes every other setting from the controls above.
		</p>
		<div class="controls">
			<label class="field">
				Change
				<select bind:value={variable} onchange={usePreset} data-testid="sweep-variable">
					<option value="solarConstant">Solar constant</option>
					<option value="co2">CO₂</option>
				</select>
			</label>
			<label class="field">
				Start
				<select bind:value={experiment} onchange={usePreset} data-testid="sweep-start">
					<option value="ice-free">Without ice, from the top down</option>
					<option value="snowball">As a snowball, from the bottom up</option>
					<option value="small-cap">With ice caps, from the bottom up</option>
				</select>
			</label>
			<label class="field">
				Lowest ({variable === 'co2' ? 'ppm' : 'W m⁻²'})
				<input type="number" bind:value={low} min="0" step="any" data-testid="sweep-low" />
			</label>
			<label class="field">
				Highest ({variable === 'co2' ? 'ppm' : 'W m⁻²'})
				<input type="number" bind:value={high} min="0" step="any" data-testid="sweep-high" />
			</label>
			<button type="button" class="primary" onclick={runSweep} disabled={!references} data-testid="sweep-run">Run the sweep</button>
		</div>
		<p class="status" role="status" data-testid="sweep-status" data-state={sweeping ? 'running' : outdated ? 'outdated' : sweep ? 'ready' : 'idle'}>
			{#if sweeping}Running…{:else if outdated}The settings have changed since this sweep. Run it again.{/if}
		</p>
		{#if sweepError}<p class="error" role="alert" data-testid="sweep-error">{sweepError}</p>{/if}

		{#if loop}
			<div class={{ stale: sweeping || outdated }}>
				<p data-testid="sweep-held">{loop.held} throughout this sweep.</p>
				<SeriesChart
					title="Global mean temperature as {loop.what} changes"
					unit="°C"
					x={loop.x}
					xLabel={loop.xLabel}
					height={320}
					series={[
						{ label: `${loop.isSun ? 'Sunlight' : 'CO₂'} falling`, values: loop.down.mean, colour: seriesColour(1) },
						{ label: `${loop.isSun ? 'Sunlight' : 'CO₂'} rising`, values: loop.up.mean, colour: seriesColour(2) }
					]}
					description="Equilibrium temperature against {loop.xLabel}. Where the two lines are apart, two climates are stable with the same settings. The jumps are in the table of tipping points."
				/>
				<SeriesChart
					title="Edge of the ice as {loop.what} changes"
					unit="° latitude"
					x={loop.x}
					xLabel={loop.xLabel}
					height={260}
					series={[
						{ label: `${loop.isSun ? 'Sunlight' : 'CO₂'} falling`, values: loop.down.ice, colour: seriesColour(1) },
						{ label: `${loop.isSun ? 'Sunlight' : 'CO₂'} rising`, values: loop.up.ice, colour: seriesColour(2) }
					]}
					description="Latitude of the ice edge against {loop.xLabel}: 90 is no ice, 0 is ice everywhere."
				/>
				<p class="hint">Across: {loop.xLabel}. A jump is drawn as a slope between two points of the sweep; the table below has where it happens.</p>

				<h3>Tipping points</h3>
				{#if loop.tippings.length > 0}
					<div class="scroll">
						<table data-testid="tippings">
							<thead>
								<tr>
									<th scope="col">As {loop.what} goes</th><th scope="col">Change</th><th scope="col" class="num">At</th>
									<th scope="col" class="num">Global mean, °C</th><th scope="col" class="num">Ice edge, °</th>
								</tr>
							</thead>
							<tbody>
								{#each loop.tippings as t, i (i)}
									<tr data-at={t.at}>
										<td>{t.direction}</td>
										<td>{CLIMATE[t.from]} to {CLIMATE[t.to]}</td>
										<td class="num">{value(t.at, loop.isSun)}</td>
										<td class="num">{one(t.meanBefore)} to {one(t.meanAfter)}</td>
										<td class="num">{one(t.iceLineBefore)} to {one(t.iceLineAfter)}</td>
									</tr>
								{/each}
							</tbody>
						</table>
					</div>
				{:else}
					<p>None in this range: the climate stayed {CLIMATE[loop.up.ice[0] === 0 ? 'snowball' : loop.up.ice[0] === 90 ? 'ice-free' : 'ice-caps']}.</p>
				{/if}
				{#if !loop.isSun}
					<p class="hint">
						The formula for CO₂ holds for a few doublings. Beyond that, the amounts are what the formula gives and not a forecast: a million
						ppm is as much CO₂ as there is air today.
					</p>
				{/if}
				<LineagePanel of="the sweep" recording={$sweepRun} testid="lineage-sweep" />
			</div>
		{/if}
	</section>

	<section aria-labelledby="why-heading">
		<h2 id="why-heading">Why there are two stable climates, and a third</h2>
		<p>
			Two things happen when the planet cools. It sends less heat to space, which slows the cooling: that always works, and it is what keeps a
			climate stable. And ice spreads, so more sunlight is reflected, which speeds the cooling up. While the ice is far from the equator the
			first effect wins. But each degree of latitude nearer the equator holds more area and more sunlight, and past a certain edge the second
			wins: the ice runs to the equator by itself. That is the fall into the snowball.
		</p>
		<p>
			Once frozen, the planet reflects most sunlight, so the sunlight that was enough to keep it open is not enough to thaw it. It stays frozen
			until the equator reaches the melting point with the ice still there. Then the same runaway goes the other way, and lands in a climate far
			hotter than the one it left.
		</p>
		<p>
			There is a smaller jump near the poles. Heat carried in from warmer latitudes melts an ice cap that is too small, so a cap is either
			sizeable or not there. With the reference settings both are stable, and a small push decides between them. Doubling CO₂ from
			the ice-cap climate crosses that point, which is why it warms the model by more than the same CO₂ does without ice.
		</p>

		<h2>What each setting does</h2>
		<dl>
			<dt>Sunlight</dt>
			<dd>Annual mean at each latitude, computed from the solar constant, the tilt of the axis and the shape of the orbit (McGehee and Lehman 2012).</dd>
			<dt>Heat sent to space</dt>
			<dd>
				<i>A</i> + <i>B</i> <i>T</i>, with <i>A</i> = {defaults?.emissionAtZero} W m⁻² and <i>B</i> = {defaults?.emissionSlope} W m⁻² per degree (Budyko 1969; North
				1975). <i>B</i> holds water vapour and every other fast feedback except ice.
			</dd>
			<dt>CO₂</dt>
			<dd>Lowers that by 5.35 ln(CO₂ / {defaults?.co2Reference} ppm) W m⁻², or 3.7 W m⁻² for each doubling (Myhre et al. 1998).</dd>
			<dt>Albedo</dt>
			<dd>One value where the annual mean is below {fixed(0)(defaults?.freezing ?? NaN)} °C, and a lower one elsewhere that rises towards the poles, where the Sun is low.</dd>
			<dt>Heat transport</dt>
			<dd>Flows from warm to cold in proportion to the temperature difference (Sellers 1969; North 1975).</dd>
		</dl>

		<h2>What this model leaves out</h2>
		<p>
			There are no clouds that respond, no seasons, no ocean currents, no winds, and no land or sea: every latitude is the same all the way
			round. Ice appears at once where the annual mean is cold enough, and has no thickness. So the tipping points belong to this model and its
			settings, not to the Earth. What carries over is the mechanism: models of every kind, and the geological record, have snowball states.
			Nothing here says the Earth is near one.
		</p>
		<p class="hint">
			The model is this project’s <code>wdm-ebm</code>. It is checked against the climlab package, North’s exact solution and published runs with the same
			settings. With the simplified sunlight that solution uses, and otherwise the reference settings, its tipping points are within 0.05 W m⁻² of the exact ones.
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
	fieldset .hint {
		margin: 0;
		font-size: var(--text-xs);
	}
	.num {
		white-space: nowrap;
	}
	.headline {
		margin-top: 0;
		font-size: var(--text-lg);
	}
	.stale {
		opacity: 0.55;
	}
	dt {
		font-weight: 600;
	}
	dd {
		margin: 0 0 var(--space-2);
	}
	@media (max-width: 50rem) {
		.layout {
			grid-template-columns: minmax(0, 1fr);
		}
	}
</style>
