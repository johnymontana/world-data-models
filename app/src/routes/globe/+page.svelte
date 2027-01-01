<!-- The warming map: local warming = a model's pattern x global warming from the current FaIR run. -->
<script lang="ts">
	import { onMount, tick, untrack } from 'svelte';
	import { asset, resolve } from '$app/paths';
	import { LAND, loadBasemap, OCEAN } from '../../lib/globe/basemap';
	import { contains, wrapLongitude } from '../../lib/globe/geometry';
	import { bilinear, cellAt, cellCentre } from '../../lib/globe/grid';
	import Legend from '../../lib/globe/Legend.svelte';
	import { MapView } from '../../lib/globe/map-view';
	import { openPatterns, type PatternPack } from '../../lib/globe/pattern-pack';
	import { SPREAD_RAMP, WARMING_RAMP } from '../../lib/globe/ramp';
	import { loadRegions, outline, type Region } from '../../lib/globe/regions';
	import RegionPanel from '../../lib/globe/RegionPanel.svelte';
	import RegionTable, { type RegionRow } from '../../lib/globe/RegionTable.svelte';
	import { csv, latitude, longitude, mean, signed, size, spreadAt, step } from '../../lib/globe/warming';
	import { valueAt, type FairRun } from '../../lib/models/fair';
	import LicenceLabel from '../../lib/packs/LicenceLabel.svelte';
	import { sharedConstellation } from '../../lib/runtime/shared';
	import { describeFairRun, runRegistry, session, type RecordedRun } from '../../lib/session';
	import { inputsHash } from '../../lib/session/run-registry';

	const FIRST_YEAR = 1850;
	const LAST_YEAR = 2100;
	const MAX_LEVEL = 5;
	const LEVELS = [1.5, 2, 3, 4];
	const PERCENTILES = [
		[50, 'Median'],
		[5, '5th percentile'],
		[95, '95th percentile']
	] as const;
	const YEARS_PER_SECOND = 12;

	const { current } = session();
	const registry = runRegistry();
	const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

	let container: HTMLDivElement;
	let view = $state.raw<MapView | null>(null);
	let pack = $state.raw<PatternPack | null>(null);
	let layers = $state.raw<Float32Array[] | null>(null);
	let regions = $state.raw<Region[]>([]);

	let packError = $state('');
	let mapError = $state('');
	let basemapError = $state('');
	let regionError = $state('');
	let layersError = $state('');
	let drawing = $state(true);

	// What the visitor chose.
	let mode = $state<'run' | 'level'>('run');
	let year = $state(2050);
	let percentile = $state<number>(50);
	let level = $state(2);
	let playing = $state(false);
	/** `mean`, `sd` or a model's name. */
	let show = $state('mean');
	let hatching = $state(true);
	let outlines = $state(true);
	let rawCells = $state(false);

	let point = $state.raw<{ lon: number; lat: number } | null>(null);
	let pinned = $state(false);
	let selected = $state<string | null>(null);
	let typedLat = $state<number | null>(null);
	let typedLon = $state<number | null>(null);
	let announcement = $state('');

	let recorded = $state.raw<{ run: FairRun; record: RecordedRun } | null>(null);
	let recordError = $state('');

	const run = $derived($current.run);
	const globalWarming = $derived(mode === 'level' ? level : run ? valueAt(run, 'warming', year, percentile) : NaN);
	/** Without a global warming there is nothing to draw, rank or download. */
	const scaled = $derived(Number.isFinite(globalWarming));
	const baseline = $derived.by(() => {
		if (mode === 'level') return 'above 1850–1900';
		if (!run) return '';
		const { baseline } = run.inputs;
		return baseline ? `above ${baseline.from}–${baseline.to}` : 'above the model’s 1750 start';
	});
	const percentileName = $derived(PERCENTILES.find(([p]) => p === percentile)![1]);
	const runLabel = $derived(run ? run.scenario.label + (run.inputs.edits.length ? ' (edited)' : '') : '');
	/** Where the global number comes from, in a few words. */
	const basis = $derived(mode === 'level' ? 'fixed warming level' : run ? `${runLabel}, ${percentileName.toLowerCase()}, start of ${year}` : 'no run yet');

	const model = $derived(pack ? pack.models.indexOf(show) : -1);
	const layerName = $derived(model >= 0 ? show : 'Mean of the models');
	const agreement = $derived(pack?.manifest.agreement);
	const isHatched = $derived(hatching && show === 'mean');

	const field = $derived.by(() => {
		if (!pack) return null;
		const data = model >= 0 ? layers?.[model] : show === 'sd' ? pack.sd : pack.mean;
		return data ? { grid: pack.grid, data, ramp: show === 'sd' ? SPREAD_RAMP : WARMING_RAMP, hatched: pack.disagree } : null;
	});

	$effect(() => {
		if (field) view?.setField(field);
	});
	// A spread has no sign: it grows with the size of the change, warming or cooling.
	$effect(() => view?.setLook({ delta: show === 'sd' ? Math.abs(globalWarming) : globalWarming, hatching: isHatched, rawCells }));
	$effect(() => view?.setRegions(outlines ? regions.map(outline) : []));

	// ---- one point ---------------------------------------------------------

	const probe = $derived.by(() => {
		if (!pack || !point) return null;
		const { grid } = pack;
		const { i, j } = cellAt(grid, point.lon, point.lat);
		const k = j * grid.nlon + i;
		const lon = wrapLongitude(point.lon);
		const each = layers?.map((layer) => layer[k]!);
		return {
			...point,
			centre: cellCentre(grid, i, j),
			pattern: (model >= 0 ? layers?.[model]?.[k] : pack.mean[k]) ?? NaN,
			sd: pack.sd[k]! * Math.abs(globalWarming),
			spread: each && spreadAt(each, globalWarming),
			agree: pack.agree[k]!,
			region: regions.find((r) => contains(r.shape, lon, point!.lat))
		};
	});

	function pin(at: { lon: number; lat: number }) {
		point = at;
		pinned = true;
		selected = probe?.region?.key ?? null;
	}

	async function readTyped(event: SubmitEvent) {
		event.preventDefault();
		if (typedLat === null || typedLon === null) return;
		pin({ lat: typedLat, lon: typedLon });
		view?.map.jumpTo({ center: [typedLon, typedLat] });
		await tick();
		if (probe) announcement = `${latitude(probe.lat)}, ${longitude(probe.lon)}: local warming ${signed(probe.pattern * globalWarming)} °C${probe.region ? `, in ${probe.region.name}` : ''}.`;
	}

	// ---- regions -----------------------------------------------------------

	const patternsOf = $derived(new Map(pack?.regions.map((r) => [r.key, r]) ?? []));
	const valueOf = (key: string): number => {
		const means = patternsOf.get(key)?.means;
		return means ? (model >= 0 ? means[model]! : mean(means)) * globalWarming : NaN;
	};
	/** The chosen region, or else the one under the pointer. */
	const region = $derived(regions.find((r) => r.key === selected) ?? (pinned ? undefined : probe?.region));
	const rows = $derived.by((): RegionRow[] =>
		(pack?.regions ?? [])
			.map(({ key, means }) => ({ key, name: regions.find((r) => r.key === key)?.name ?? key, value: valueOf(key), ...spreadAt(means, globalWarming) }))
			.sort((a, b) => b.value - a.value)
	);

	$effect(() => view?.setRegion(region ? outline(region) : null));

	/** Every row says what it is and where it comes from, because a file travels without this page. */
	function download() {
		if (!pack || !scaled || waiting) return;
		const { manifest, identity, models } = pack;
		const surface = new Map(regions.map((r) => [r.key, r.surface]));
		const origin = [
			`emulated by pattern scaling (${manifest.period.scenario} patterns x global warming); not climate model output for this pathway`,
			mode === 'level' ? 'none: a fixed warming level' : (runRecord?.id ?? 'not recorded'),
			identity.name,
			identity.sha256,
			manifest.licence,
			`Adapted from CMIP6 output of ${models.join(', ')}, and ${regionSource?.name}. Citations and DOIs: ${new URL(asset('packs/patterns/manifest.json'), location.href).href}`
		];
		const text = csv(
			[
				'region', 'name', 'surface', 'global_warming_degC', 'basis', 'layer', 'local_warming_degC', 'sd_degC', 'min_degC', 'max_degC',
				...models.map((m) => `${m}_pattern_scaled_degC`),
				'kind', 'fair_run', 'pattern_pack', 'pattern_pack_sha256', 'pattern_licence', 'pattern_attribution'
			],
			rows.map((r) => [
				r.key, r.name, surface.get(r.key)!, globalWarming, `${basis}, ${baseline}`, layerName,
				...[r.value, r.sd, r.min, r.max, ...patternsOf.get(r.key)!.means.map((m) => m * globalWarming)].map((v) => Number(v.toFixed(4))),
				...origin
			])
		);
		const link = document.createElement('a');
		link.href = URL.createObjectURL(new Blob([text], { type: 'text/csv' }));
		link.download = 'regional-warming.csv';
		link.click();
		setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
	}

	// ---- playing the years ---------------------------------------------------

	$effect(() => {
		if (!playing) return;
		let at = untrack(() => (year >= LAST_YEAR ? FIRST_YEAR : year));
		let last = performance.now();
		let frame = requestAnimationFrame(function next(now) {
			at += (YEARS_PER_SECOND * (now - last)) / 1000;
			last = now;
			year = Math.min(Math.floor(at), LAST_YEAR);
			if (year >= LAST_YEAR) playing = false;
			else frame = requestAnimationFrame(next);
		});
		return () => cancelAnimationFrame(frame);
	});

	// ---- the run's id --------------------------------------------------------

	$effect(() => {
		// After a failed run the page still shows the one before it.
		const shown = $current.status === 'running' ? null : run;
		if (!shown || untrack(() => recorded?.run === shown)) return;
		recordError = '';
		void (async () => {
			try {
				// The same inputs give the same numbers, so a run recorded before is the same run.
				const description = describeFairRun(shown);
				const known = await registry.list({ inputsHash: await inputsHash(description), limit: 1 });
				if (session().current.get().run !== shown) return;
				recorded = { run: shown, record: known.runs[0] ?? (await registry.record(description)) };
			} catch (err) {
				recordError = message(err);
			}
		})();
	});
	const runRecord = $derived(recorded && recorded.run === run ? recorded.record : null);
	/** What the table's file would still lack. */
	const waiting = $derived(!regions.length ? 'the region names' : mode === 'run' && !runRecord && !recordError ? 'the run’s id' : '');

	const modelSources = $derived(pack?.manifest.sources.filter((s) => s.model && (model < 0 || s.model === show)) ?? []);
	const regionSource = $derived(pack?.manifest.sources.find((s) => !s.model));

	// ---- start ---------------------------------------------------------------

	onMount(() => {
		// The model's own error is in the session's state.
		void session().ensureRun().catch(() => {});

		try {
			view = new MapView(container, {
				hover: (at) => {
					if (!pinned) point = at;
				},
				click: pin,
				drawing: (ok) => (drawing = ok)
			});
		} catch (err) {
			mapError = message(err);
		}
		const started = view;
		loadBasemap(asset('basemap/manifest.json')).then(
			(basemap) => started?.setBasemap(basemap),
			(err: unknown) => (basemapError = message(err))
		);
		openPatterns(asset('packs/patterns/manifest.json')).then(
			(opened) => {
				pack = opened;
				// A handle for the browser console and for the end-to-end check.
				((globalThis as { __wdm?: Record<string, unknown> }).__wdm ??= {}).globe = {
					view: started,
					pack: opened,
					session: session(),
					runs: registry,
					colours: { ocean: OCEAN, land: LAND },
					ramps: { warming: WARMING_RAMP, spread: SPREAD_RAMP },
					regions: () => regions,
					query: async (cypher: string) => (await sharedConstellation().query('atlas', cypher)).rows,
					globalWarming: () => globalWarming,
					/** The drawn field at a point: the cell's own value, and the value between cell centres. */
					field: (lon: number, lat: number) => {
						const { i, j } = cellAt(opened.grid, lon, lat);
						const data = field!.data;
						return { i, j, pattern: data[j * opened.grid.nlon + i], interpolated: bilinear(data, opened.grid, lon, lat) };
					}
				};
				opened.layers().then(
					(all) => (layers = all),
					(err: unknown) => (layersError = message(err))
				);
			},
			(err: unknown) => (packError = message(err))
		);
		loadRegions().then(
			(all) => (regions = all),
			(err: unknown) => (regionError = message(err))
		);

		return () => started?.remove();
	});
</script>

<main>
	<h1>Warming map</h1>
	<p>
		How much each place warms for a given global warming. Emulated by pattern scaling: each climate model’s local change per degree of its
		global change, times the global warming you choose. It is not a climate model run of this pathway.
	</p>

	<fieldset class="controls">
		<legend>Global warming from</legend>
		<label><input type="radio" bind:group={mode} value="run" data-testid="mode-run" /> the current FaIR run</label>
		<label><input type="radio" bind:group={mode} value="level" onchange={() => (playing = false)} data-testid="mode-level" /> a fixed warming level</label>
	</fieldset>

	<div class="controls">
		{#if mode === 'run'}
			<div class="field grow">
				<label for="year">Year</label>
				<input
					id="year"
					type="range"
					min={FIRST_YEAR}
					max={LAST_YEAR}
					step="1"
					bind:value={year}
					disabled={!run || playing}
					aria-valuetext="{year}, {signed(globalWarming)} °C global warming"
					data-testid="year"
				/>
			</div>
			<output for="year" aria-live="off" data-testid="year-value">{year}</output>
			<button type="button" onclick={() => (playing = !playing)} disabled={!run} data-testid="play">{playing ? 'Pause' : 'Play'}</button>
			<label class="field">
				Percentile of the ensemble
				<select bind:value={percentile} data-testid="percentile">
					{#each PERCENTILES as [value, name] (value)}<option {value}>{name}</option>{/each}
				</select>
			</label>
		{:else}
			<div class="field grow">
				<label for="level">Global warming level</label>
				<input id="level" type="range" min="0" max={MAX_LEVEL} step="0.1" bind:value={level} aria-valuetext="{level.toFixed(1)} °C" data-testid="delta" />
			</div>
			<output for="level" aria-live="off" data-testid="delta-value">{level.toFixed(1)} °C</output>
			{#each LEVELS as preset (preset)}
				<button type="button" aria-pressed={level === preset} onclick={() => (level = preset)} data-level={preset}>{preset} °C</button>
			{/each}
		{/if}
	</div>

	<p data-testid="basis">
		Global warming <strong><span data-testid="global">{signed(globalWarming)}</span> °C</strong>
		{baseline} ({basis}).
		{#if mode === 'run'}
			{#if $current.status === 'running'}<span role="status">Running the ensemble…</span>{/if}
			{#if run}<a href={resolve('/fair')}>Change the emissions on the FaIR page</a>{/if}
		{/if}
		{#if mode === 'run' && run?.inputs.scenario === 'ssp585'}
			<span class="hint">SSP5-8.5 is a stress test of very high emissions, not business as usual.</span>
		{/if}
	</p>
	{#if mode === 'run' && $current.error}
		<p class="error" role="alert">The climate model could not run: {$current.error} You can still choose a fixed warming level.</p>
	{/if}

	<div class="controls">
		<label class="field">
			Show
			<select bind:value={show} data-testid="show">
				<option value="mean">Local warming, mean of the models</option>
				<option value="sd">Spread between the models (standard deviation)</option>
				<optgroup label="Local warming in one model">
					{#each pack?.models ?? [] as name (name)}<option value={name} disabled={!layers}>{name}</option>{/each}
				</optgroup>
			</select>
		</label>
		<label><input type="checkbox" bind:checked={hatching} disabled={show !== 'mean'} data-testid="hatching" /> Hatch where models disagree</label>
		<label><input type="checkbox" bind:checked={outlines} data-testid="outlines" /> Region outlines</label>
		<label><input type="checkbox" bind:checked={rawCells} data-testid="raw-cells" /> Grid cells without smoothing</label>
	</div>

	<p class={['status', { error: packError || mapError }]} role="status" data-testid="globe-status">
		{#if packError}
			Could not read the pattern pack: {packError}
		{:else if mapError}
			The globe cannot be drawn: {mapError} The numbers below still work.
		{:else if !pack}
			Loading the pattern pack…
		{:else if !drawing}
			The browser took the graphics context away. Waiting to draw again…
		{:else if !scaled}
			No field is drawn: {$current.error ? 'there is no run' : 'waiting for the climate model’s run'}.
		{:else}
			Field ready.
		{/if}
	</p>
	{#if basemapError}<p class="error" role="alert">The coastlines could not be loaded: {basemapError}</p>{/if}
	{#if regionError}<p class="error" role="alert">The regions could not be loaded: {regionError}</p>{/if}
	{#if layersError}<p class="error" role="alert">The single models could not be loaded: {layersError}</p>{/if}

	<div class="layout">
		<div class="left">
			<div class={['map', { off: mapError }]} bind:this={container} data-testid="map"></div>
			<Legend
				ramp={show === 'sd' ? SPREAD_RAMP : WARMING_RAMP}
				title={show === 'sd'
					? `Standard deviation of local warming between the models, °C. Emulated (pattern scaling).`
					: `Local change in near-surface air temperature, °C ${baseline}. Emulated (pattern scaling, ${model >= 0 ? show : `mean of ${pack?.models.length ?? '…'} models`}).`}
				hatching={isHatched && agreement && pack
					? `Hatched: fewer than ${Math.ceil(agreement.share * pack.models.length)} of ${pack.models.length} models are within ${agreement.within * 100}% of their mean (${(agreement.disagreeing_area_share * 100).toFixed(0)}% of the globe).`
					: ''}
			/>
			<p class="hint" data-testid="reference-period">
				Patterns come from the change between 1995–2014 and 2081–2100. Applying them to warming since {baseline.replace('above ', '') || 'an earlier period'} assumes the
				same pattern held before. Basemap: coarse placeholder outlines from Natural Earth.
			</p>
		</div>

		<div class="side">
			<section aria-labelledby="probe-heading" data-testid="probe">
				<h2 id="probe-heading">At a point</h2>
				<form class="controls" onsubmit={readTyped}>
					<label class="field">Latitude <input type="number" min="-90" max="90" step="any" required bind:value={typedLat} data-testid="lat" /></label>
					<label class="field">Longitude <input type="number" min="-180" max="360" step="any" required bind:value={typedLon} data-testid="lon" /></label>
					<button type="submit" data-testid="read">Read</button>
				</form>
				<p class="visually-hidden" role="status" data-testid="announcement">{announcement}</p>
				{#if probe}
					<p>
						<strong>{latitude(probe.lat)}, {longitude(probe.lon)}</strong>
						{#if pinned}
							(pinned) <button type="button" onclick={() => { pinned = false; point = null; selected = null; }} data-testid="unpin">Unpin</button>
						{/if}
					</p>
					<dl>
						<dt>Pattern here</dt>
						<dd><span data-testid="probe-pattern">{signed(probe.pattern, 3)}</span> °C per °C</dd>
						<dt>× global warming</dt>
						<dd><span data-testid="probe-global">{signed(globalWarming)}</span> °C</dd>
						<dt>= local warming</dt>
						<dd><strong><span data-testid="probe-local">{signed(probe.pattern * globalWarming)}</span> °C</strong></dd>
						<dt>Spread of models</dt>
						<dd>
							standard deviation <span data-testid="probe-sd">{size(probe.sd)}</span> °C{#if probe.spread}, from
								<span data-testid="probe-min">{signed(probe.spread.min)}</span> to <span data-testid="probe-max">{signed(probe.spread.max)}</span> °C{/if};
							{probe.agree} of {pack?.models.length} within {(agreement?.within ?? 0) * 100}% of the mean
						</dd>
						<dt>Region</dt>
						<dd data-testid="probe-region">{probe.region ? `${probe.region.name} (${probe.region.key})` : regions.length ? 'none' : '–'}</dd>
						<dt>Grid cell</dt>
						<dd>centred {latitude(probe.centre.lat)}, {longitude(probe.centre.lon)}</dd>
					</dl>
				{:else}
					<p class="hint">Move over the globe to read a value and click to keep it, or type a position.</p>
				{/if}
				<details data-testid="provenance">
					<summary>Where does this come from?</summary>
					{#if pack}
						<p>
							Pattern and spread: {model >= 0 ? show : 'mean of all models'}, from the data pack
							<code>{pack.identity.name}</code>, manifest SHA-256 <code data-testid="pack-hash">{pack.identity.sha256}</code>. Every file is checked against it.
						</p>
						<ul>
							{#each modelSources as source (source.doi)}
								<li>{source.model}, {source.experiment}: <a href="https://doi.org/{source.doi}">{source.doi}</a>, {source.version} <LicenceLabel licence={source} source="{source.model} {source.experiment}" /></li>
							{/each}
						</ul>
					{/if}
					<p data-testid="run-provenance">
						{#if mode === 'level'}
							Global warming: a fixed level you set, not a model run.
						{:else if run}
							Global warming: {runLabel}, {percentileName.toLowerCase()} of {run.inputs.members.count} FaIR members
							(<code>{run.model.crate}</code> {run.model.version}) at the start of {year}.
							{#if runRecord}
								Run <code data-testid="run-id">{runRecord.id}</code>{runRecord.stored ? ' in this browser’s run registry.' : ', waiting to be stored in the run registry.'}
							{:else if recordError}
								<span class="error">The run could not be recorded: {recordError}</span>
							{:else}
								Recording the run…
							{/if}
						{:else}
							Global warming: no run yet.
						{/if}
					</p>
				</details>
			</section>

			{#if region && patternsOf.has(region.key)}
				<RegionPanel
					{region}
					patterns={patternsOf.get(region.key)!.means}
					cells={patternsOf.get(region.key)!.cells}
					models={pack!.models}
					shown={model >= 0 ? show : null}
					{globalWarming}
					selected={region.key === selected}
					{valueOf}
					onselect={(key) => (selected = key)}
				/>
			{:else if regions.length}
				<p class="hint">Point at a region, or choose one in the table, to see its mean warming, the spread of models and its neighbours.</p>
			{/if}
		</div>
	</div>

	<h2>Regions, warmest first</h2>
	{#if pack && !scaled}
		<p class="hint" data-testid="no-table">The table needs a global warming: {$current.error ? 'choose a fixed warming level' : 'the climate model is still running'}.</p>
	{:else if pack}
		<RegionTable
			{rows}
			of={model >= 0 ? show : 'Mean of models'}
			caption="Area-weighted mean local warming in the 58 IPCC AR6 reference regions at {signed(globalWarming)} °C of global warming {baseline} ({basis})"
			{selected}
			{waiting}
			onselect={(key) => (selected = key)}
			ondownload={download}
		/>
	{/if}

	<h2>What this leaves out</h2>
	<ul>
		<li>
			The patterns come from one pathway only, SSP5-8.5, a stress test of very high emissions. The map assumes that the pattern is the same at
			every level of warming and on every pathway.
		</li>
		<li>There is no natural variability: no single year or decade will look like this. One run per model also leaves some of that run’s own variability in the pattern.</li>
		<li>Aerosols and land use change regional patterns. On pathways where they differ from SSP5-8.5, regional warming differs too.</li>
		<li>
			Ten models are not a probability distribution. The spread between them is separate from the spread of global warming in the FaIR ensemble,
			and the two are not combined: a percentile of global warming is not that percentile of local warming.
		</li>
		<li>The models’ own grids are 1 to 3 degrees across. Coasts, mountains and cities are not resolved.</li>
	</ul>
	{#if pack}
		<details data-testid="about">
			<summary>About the data</summary>
			<p>{pack.manifest.description}</p>
			<p>
				Grid: {pack.grid.nlon} × {pack.grid.nlat} cells of <span data-testid="grid-step">{step(pack.grid.dlon)}° × {step(pack.grid.dlat)}°</span>.
				{agreement?.rule} The share of models follows the IPCC AR6 convention for agreement; the distance from the mean is this project’s choice.
			</p>
			<p>Licence: <a href={pack.manifest.licence_url}><LicenceLabel licence={pack.manifest} /></a> {pack.manifest.attribution}</p>
			<ul>
				{#each pack.manifest.sources as source (source.name)}
					<li>{source.attribution} <a href={source.licence_url}><LicenceLabel licence={source} source={source.name} /></a></li>
				{/each}
			</ul>
			<p>Regional means: {pack.manifest.regions.method} {regionSource?.name}.</p>
		</details>
	{/if}
</main>

<style>
	main {
		max-width: 90rem;
	}
	fieldset {
		border: 0;
		margin: 0;
		padding: 0;
	}
	legend {
		float: left;
		padding: 0;
	}
	.controls {
		margin: var(--space-2) 0;
	}
	select {
		max-width: 100%;
	}
	.grow {
		flex: 1 1 16rem;
	}
	output,
	dd {
		font-variant-numeric: tabular-nums;
	}
	button {
		min-width: 4.5rem;
	}
	button[aria-pressed='true'] {
		border-width: 2px;
		font-weight: 600;
	}
	.layout {
		display: grid;
		gap: var(--space-5);
		grid-template-columns: minmax(0, 1fr);
	}
	@media (min-width: 60rem) {
		.layout {
			grid-template-columns: minmax(0, 1fr) 23rem;
		}
	}
	.map {
		height: min(70vh, 44rem);
		min-height: 20rem;
		margin-bottom: var(--space-2);
		border-radius: var(--radius);
		background: var(--surface-raised);
	}
	.off {
		display: none;
	}
	.side {
		font-size: var(--text-sm);
	}
	.side h2 {
		margin: 0;
		font-size: var(--text-md);
	}
	input[type='number'] {
		width: 6.5rem;
	}
	dl {
		display: grid;
		grid-template-columns: auto 1fr;
		gap: var(--space-1) var(--space-3);
		margin: 0;
	}
	dd {
		margin: 0;
	}
	details code {
		overflow-wrap: anywhere;
	}
	details {
		margin: var(--space-2) 0;
	}
</style>
