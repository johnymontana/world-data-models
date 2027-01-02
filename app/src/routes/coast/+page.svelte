<script lang="ts">
	import { onMount } from 'svelte';
	import { LineagePanel, recorder } from '../../lib/lineage';
	import { describeInundationRun, inundationModule } from '../../lib/models/inundation';
	import CoastMap from '../../lib/coast/CoastMap.svelte';
	import { openStudy, studyUrls, type Study, type Reading } from '../../lib/coast/study';
	import LicenceLabel from '../../lib/packs/LicenceLabel.svelte';

	const runs = recorder();
	const { recording } = runs;
	let study = $state.raw<Study>();
	let handle = $state.raw<ReturnType<typeof openStudy>>();
	let reading = $state.raw<Reading>();
	let failure = $state('');
	let mode = $state('fixed');
	let start = $state(0);
	let fixed = $state(0);
	let scenario = $state('ssp245');
	let year = $state(2100);
	let quantile = $state('p50');
	let page = $state(0);
	const perPage = 100;
	const years = $derived(Array.from(new Set(study?.grid.projections.map((p) => p.year))));
	const selected = $derived(study?.grid.projections.find((p) =>
		p.scenario === scenario && p.year === year && p.quantile === quantile
	));
	const rise = $derived(mode === 'fixed' ? fixed : selected?.riseMm);
	const pending = $derived(!reading || reading.start !== start || reading.riseMm !== rise);
	const distance = (m: number | null) => m === null ? 'Unreachable' : Math.round(m).toLocaleString('en') + ' m';

	function change(value: number | null, baseline: number | null) {
		if (baseline === null) return value === null ? 'Still unreachable' : 'New access';
		if (value === null) return 'Access lost';
		const extra = Math.round(value - baseline);
		return extra === 0 ? 'Same distance' : (extra > 0 ? '+' : '') + distance(extra);
	}

	onMount(() => {
		let gone = false;
		function failed(detail: string) {
			if (!gone) failure = detail;
		}
		const active = openStudy(failed);
		handle = active;
		const debug = ((globalThis as { __wdm?: Record<string, unknown> }).__wdm ??= {});
		debug.coast = {
			runtime: active.runtime,
			snapshot() {
				const r = reading;
				const site = study?.site;
				if (!r || !site) return null;
				return {
					riseMm: r.riseMm, start: site.starts[r.start]!.key, queueRuns: r.queueRuns,
					areaM2: r.areaM2, floodedCells: r.floodedCells, peakBytes: active.peak(),
					closedKeys: r.access.closed.map((i) => site.roads[i]!.key), dryIn: r.dryIn, dryOut: r.dryOut
				};
			}
		};
		active.open().then((result) => {
			if (!gone) study = result;
		}, (error) => failed(String(error)));
		return () => {
			gone = true;
			delete debug.coast;
			active.close();
		};
	});

	// Keep only one pair of road and depth results in flight. A drag can
	// replace the waiting level many times while those workers are busy.
	let busy = false;
	let next: (() => Promise<void>) | undefined;
	async function refresh() {
		if (busy) return;
		busy = true;
		try {
			while (next) {
				const work = next;
				next = undefined;
				await work();
			}
		} finally {
			busy = false;
		}
	}
	$effect(() => {
		if (!handle || !study || rise === undefined || failure) return;
		const display = handle.display;
		const input = [study, start, rise] as const;
		let obsolete = false;
		next = async () => {
			if (obsolete) return;
			try {
				const result = await display(...input);
				if (!obsolete) {
					page = 0;
					reading = result;
				}
			} catch (error) {
				if (!obsolete) failure = String(error);
			}
		};
		void refresh();
		return () => { obsolete = true; };
	});

	$effect(() => {
		if (pending || !study || !reading || failure) return;
		runs.settle(describeInundationRun(inundationModule(), study.grid, reading, mode === 'projection' ? selected : undefined));
		return () => runs.hold();
	});
</script>

<main>
	<h1>Coastal flooding</h1>
	<p>Charleston, South Carolina · Follow the water inland and see which hospitals a car could still reach.</p>
	{#if failure}
		<p class="error" role="alert" data-testid="coast-error">
			The coastal model or its place worker could not finish. {failure} Reload the page to reopen the study.
		</p>
	{:else if study}
		{const { site, grid, report } = $derived(study)}
		{const { elevation, sea_level, mean_sea_level: mean } = $derived(grid.manifest)}
		<div class="layout">
			<section aria-label="Water level and route origin">
				<fieldset>
					<legend>Change in mean sea level</legend>
					<div class="controls">
						<label><input type="radio" bind:group={mode} value="fixed" /> Fixed level</label>
						<label><input type="radio" bind:group={mode} value="projection" data-testid="scenario-mode" /> AR6 scenario</label>
					</div>
					{#if mode === 'projection'}
						<div class="controls">
							<label class="field">Scenario
								<select data-testid="coast-scenario" bind:value={scenario}>
									{#each sea_level.scenarios as s}<option value={s}>{s.slice(0, 4).toUpperCase()}-{s.slice(4, 5)}.{s.slice(5)}</option>{/each}
								</select>
							</label>
							<label class="field">Year
								<select data-testid="coast-year" bind:value={year}>
									{#each years as y}<option value={y}>{y}</option>{/each}
								</select>
							</label>
							<label class="field">Quantile
								<select data-testid="coast-quantile" bind:value={quantile}>
									{#each Object.entries(sea_level.quantiles) as [q, fraction]}
										<option value={q}>{Math.round(fraction * 100)}%</option>
									{/each}
								</select>
							</label>
						</div>
						<p>Assessed relative rise at the gauge, IPCC AR6 ({sea_level.confidence} confidence).
							Use SSP5-8.5 as a stress test at every quantile.</p>
					{:else}
						<label class="field">Rise from {mean.period.join('–')} in millimetres
							<input data-testid="rise" type="range" min="-11000" max="3000" step="1" bind:value={fixed} />
						</label>
						<div class="controls">
							<label class="field">Exact rise (mm)
								<input type="number" value={fixed} min="-11000" max="3000" step="1"
									onchange={({ currentTarget: input }) => {
										if (input.validity.valid && Number.isInteger(input.valueAsNumber)) fixed = input.valueAsNumber;
										input.value = String(fixed);
									}} />
							</label>
							<button onclick={() => fixed = 0}>Reset to baseline</button>
						</div>
						<p class="hint">Fixed levels are a stress test. Move to the far left to test access with all roads dry.</p>
					{/if}
					{#if rise !== undefined}
						<p class="level"><strong>{rise > 0 ? '+' : ''}{(rise / 1000).toFixed(3)} m</strong>
							<span>{(mean.value_m + rise / 1000).toFixed(3)} m in {mean.datum}</span></p>
					{:else}
						<p role="alert" class="error">No assessed value for this combination.</p>
					{/if}
					<p class="hint">The gauge baseline is {mean.value_m} m relative to the {elevation.vertical_datum}.
						The datum conversion has {mean.navd88_to_egm2008_uncertainty_m} m uncertainty.
						Ground height errors average {elevation.error.mean_absolute_m} m in absolute
						value ({elevation.error.root_mean_square_m} m root mean square) across validation sites.
						A small change can cut a route whose true height is uncertain.</p>
				</fieldset>
				<label class="field">Start outside the study area
					<select data-testid="start-point" bind:value={start}>
						{#each site.starts as point, i}
							<option value={i}>{point.label} · {point.lat.toFixed(4)}°, {point.lon.toFixed(4)}°</option>
						{/each}
					</select>
				</label>
				<p class="hint">The projections come from the pack, independently of FaIR.
					The illustrative flood omits tides, storm surge, waves, defences and any separate adjustment for
					land motion since the survey. The assessed rise already includes land motion. Routes ignore traffic.</p>
			</section>
			<section aria-label="Flood results" aria-busy={pending}>
				{#if reading}
					<div class="totals" role="status">
						<div>Flooded land<strong><span data-testid="flood-area">{(reading.areaM2 / 1e6).toFixed(3)}</span> km²</strong></div>
						<div>Closed directions<strong data-testid="closed-count">{reading.access.closed.length.toLocaleString('en')}</strong></div>
						<div>Hospitals reachable<strong>{reading.access.inbound.filter((d) => d !== null).length} of {site.hospitals.length}</strong></div>
					</div>
					<p class="hint">Flooded area excludes {grid.window.missingLandCells.toLocaleString('en')} non-sea cells with unknown elevation.</p>
					{#if pending}<p role="status">Updating routes and depths. Showing the previous result.</p>{/if}
					<CoastMap grid={grid.grid} sea={grid.sea} roads={site.roads} depth={reading.depth}
						water={reading.water} start={site.starts[reading.start]!} hospitals={site.hospitals}
						attribution={report.build.attribution} />
				{:else}
					<p role="status">Calculating flooded land and access…</p>
				{/if}
			</section>
		</div>

		{#if reading}
			{const { access, baseline } = $derived(reading)}
			<section aria-busy={pending}>
				<LineagePanel of="this flood" recording={$recording} />
				<h2>Hospital access from the {site.starts[reading.start]!.label.toLowerCase()} junction</h2>
				<p>Compare the shortest drive at a change of {reading.riseMm} mm with the {mean.period.join('–')} mean,
					our proxy for today. Actual water levels vary. A one-way street can make the return trip different.</p>
				<div class="scroll" role="region" aria-label="Hospital distances">
					<table data-testid="access-table" data-rise={reading.riseMm}>
						<thead>
							<tr>
								<th rowspan="2" scope="col">Hospital</th>
								<th colspan="3" scope="colgroup">To hospital</th>
								<th colspan="3" scope="colgroup">Back to start</th>
							</tr>
							<tr>
								{#each ['In', 'Out'] as side}
									<th class="num" scope="col"><span class="visually-hidden">{side} </span>Baseline</th>
									<th class="num" scope="col"><span class="visually-hidden">{side} </span>Selected</th>
									<th class="num" scope="col"><span class="visually-hidden">{side} </span>Change</th>
								{/each}
							</tr>
						</thead>
						<tbody>
							{#each site.hospitals as hospital, i}
								{const inbound = $derived(access.inbound[i] ?? null)}
								{const outbound = $derived(access.outbound[i] ?? null)}
								{const baseIn = $derived(baseline.inbound[i] ?? null)}
								{const baseOut = $derived(baseline.outbound[i] ?? null)}
								<tr data-key={hospital.key} data-in={inbound ?? 'unreachable'} data-out={outbound ?? 'unreachable'}
									data-base-in={baseIn ?? 'unreachable'} data-base-out={baseOut ?? 'unreachable'}>
									<th scope="row">{i + 1}. {hospital.name}
										<span class="hint">Junction <span data-testid="offset">{distance(hospital.offset)}</span> away</span>
									</th>
									<td class="num" data-testid="base-inbound">{distance(baseIn)}</td>
									<td class="num selected" data-testid="inbound">{distance(inbound)}</td>
									<td class="num" data-testid="change-in">{change(inbound, baseIn)}</td>
									<td class="num" data-testid="base-outbound">{distance(baseOut)}</td>
									<td class="num selected" data-testid="outbound">{distance(outbound)}</td>
									<td class="num" data-testid="change-out">{change(outbound, baseOut)}</td>
								</tr>
							{/each}
						</tbody>
					</table>
				</div>
				<p class="hint">One fixed junction stands in for each hospital entrance. A different entrance may change the answer.
					Unreachable means there is no car route on the sampled network in that direction. Do not use this for emergency travel.</p>

				<details data-testid="closed-roads">
					<summary>Closed road segments ({access.closed.length.toLocaleString('en')})</summary>
					<p>Each direction counts separately. The height is the first water level in {mean.datum} that closes that segment.</p>
					{#if access.closed.length}
						{#if access.closed.length > perPage}
							<div class="controls">
								<button disabled={!page} onclick={() => page--}>Previous</button>
								<span role="status">Page {page + 1} of {Math.ceil(access.closed.length / perPage)}</span>
								<button disabled={(page + 1) * perPage >= access.closed.length} onclick={() => page++}>Next</button>
							</div>
						{/if}
						<ol start={page * perPage + 1}>
							{#each access.closed.slice(page * perPage, (page + 1) * perPage) as i}
								{const road = $derived(site.roads[i]!)}
								<li>{road.name} · {(road.limit / 1000).toFixed(3)} m · <span class="hint">{road.key}</span></li>
							{/each}
						</ol>
					{:else}
						<p>No segments closed at this level.</p>
					{/if}
				</details>
			</section>
		{/if}

		<h2>How to interpret the map</h2>
		<p>Water must connect to the sea across low ground, including diagonally. The model excludes
			{grid.manifest.cells.water_not_sea.toLocaleString('en')} cells of other water with no ground height.
			One flooded sample closes a directed segment. The model ignores unsampled stretches, including
			bridge decks and tunnels. The network has {site.roads.filter((r) => r.kind === 'bridge').length} directed
			segments marked for bridges and {site.roads.filter((r) => r.kind === 'tunnel').length} for tunnels.
			Ground-level sections of these roads can still flood.</p>
		<p>{elevation.known_bias.roads} This may overstate closures. Millimetre steps show where the calculation changes.
			The terrain study gives the following confidence for sea-level steps at a root mean square error of
			{elevation.sea_level_steps.for_root_mean_square_m} m.</p>
		<ul>
			{#each elevation.sea_level_steps.steps as step}
				<li>{step.step_m} m{step.or_higher ? ' or more' : ''} · {Math.round(100 * step.confidence)}% confidence</li>
			{/each}
		</ul>
		{#if reading && handle}
			<p class="hint">Peak place worker WebAssembly memory · {(handle.peak() / 1e6).toFixed(1)} MB of 554 MB</p>
		{/if}
		<h2>Sources and licences</h2>
		<p><a href={studyUrls().bundle}>Street and hospital bundle</a> · built {report.build.built} <LicenceLabel licence={report.build} source="Street and hospital bundle" /></p>
		<p class="hint">Route lengths use this bundle (SHA-256 {report.sha256}).{#if reading}
			Start junction {site.starts[reading.start]!.key}.{/if}</p>
		{#each report.build.sources as source}
			<p><a href={source.licence_url}>{source.name}</a> · {source.version} <LicenceLabel licence={source} source={source.name} />
				<br />{source.attribution}</p>
		{/each}
		<p><a href={studyUrls().pack}>Elevation and sea-level pack manifest</a></p>
		{#each grid.manifest.sources as source}
			<p><a href={source.url}>{source.name}</a> · retrieved {source.retrieved} <a href={source.licence_url}><LicenceLabel licence={source} source={source.name} /></a>
				<br />{source.attribution} {source.acknowledgement ?? ''} {source.changes ?? ''}</p>
		{/each}
	{:else}
		<p role="status">Opening the Charleston pack and checking the dry roads against the router…</p>
	{/if}
</main>

<style>
	.layout {
		display: grid;
		grid-template-columns: minmax(0, 2fr) minmax(0, 3fr);
		gap: var(--space-5);
	}
	fieldset {
		margin: 0 0 var(--space-4);
		padding: var(--space-4);
		border: 1px solid var(--border);
		border-radius: var(--radius);
		min-width: 0;
	}
	legend, summary { font-weight: bold; }
	summary { cursor: pointer; }
	.controls { margin: var(--space-3) 0; }
	input[type=range] { width: 100%; margin: var(--space-2) 0; }
	input[type=number] { width: 8ch; padding: var(--space-1); }
	select { min-width: 0; max-width: 100%; }
	.level, .totals {
		display: flex;
		flex-wrap: wrap;
		justify-content: space-between;
		gap: var(--space-2);
		align-items: baseline;
		font-variant-numeric: tabular-nums;
	}
	strong { display: block; font-size: var(--text-xl); color: var(--accent); }
	.totals {
		padding: var(--space-3) var(--space-4);
		background: var(--surface-raised);
		font-size: var(--text-sm);
		border-radius: var(--radius);
	}
	fieldset .hint:last-child { margin-bottom: 0; }
	/* Keep the absolute, screen-reader-only column labels in the scrolling region. */
	.scroll { position: relative; }
	.totals { margin-bottom: var(--space-3); }
	th .hint { display: block; font-weight: normal; }
	th[colspan] { text-align: center; }
	td { white-space: nowrap; }
	.selected { background: var(--surface-raised); font-weight: bold; }
	th[scope=row] { min-width: 12rem; }
	p, li { overflow-wrap: anywhere; }
	@media (max-width: 54rem) {
		.layout { grid-template-columns: minmax(0, 1fr); }
	}
</style>
