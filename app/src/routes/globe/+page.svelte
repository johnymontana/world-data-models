<!-- The warming map: local change = a model's pattern x global warming from the current FaIR run. -->
<script lang="ts">
	import DomainWarning from '../../lib/models/fair/DomainWarning.svelte';
	import { onMount, tick, untrack } from 'svelte';
	import { asset, resolve } from '$app/paths';
	import { page } from '$app/state';
	import { LAND, loadBasemap, OCEAN } from '../../lib/globe/basemap';
	import FrameReadout from '../../lib/globe/FrameReadout.svelte';
	import { contains, wrapLongitude } from '../../lib/globe/geometry';
	import { bilinear, cellAt, cellCentre } from '../../lib/globe/grid';
	import Legend from '../../lib/globe/Legend.svelte';
	import { MapView } from '../../lib/globe/map-view';
	import { openPatterns, type PatternField, type PatternPack } from '../../lib/globe/pattern-pack';
	import { QUANTITIES, SEASONS, type Season, type Variable } from '../../lib/globe/quantity';
	import { loadRegions, outline, type Region } from '../../lib/globe/regions';
	import RegionPanel from '../../lib/globe/RegionPanel.svelte';
	import RegionTable, { type RegionRow } from '../../lib/globe/RegionTable.svelte';
	import { csv, latitude, longitude, mean, patternCredits, scale, scenarioCredits, signed, size, spreadAt, step } from '../../lib/globe/warming';
	import { affectedBy, valueAt, type FairRun } from '../../lib/models/fair';
	import { LineagePanel, recorder } from '../../lib/lineage';
	import { licenceLabel, licenceString } from '../../lib/packs/licence';
	import { pageReader, scenarioFacts, usedBy } from '../../lib/packs/usage';
	import LicenceLabel from '../../lib/packs/LicenceLabel.svelte';
	import { sharedConstellation } from '../../lib/runtime/shared';
	import TimeScrubber from '../../lib/session/TimeScrubber.svelte';
	import { clampYear, describeFairRun, runRegistry, session } from '../../lib/session';

	const FIRST_YEAR = 1850;
	const LAST_YEAR = 2100;
	const MAX_LEVEL = 5;
	const LEVELS = [1.5, 2, 3, 4];
	const PERCENTILES = [
		[50, 'Median'],
		[5, '5th percentile'],
		[95, '95th percentile']
	] as const;

	const { current, year: requestedYear, place } = session();
	const registry = runRegistry();
	const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

	let container: HTMLDivElement;
	let view = $state.raw<MapView | null>(null);
	let pack = $state.raw<PatternPack | null>(null);
	/** What is on the page: one variable in one season. It changes only once the next one has arrived, and every label follows it, not the controls. */
	let pattern = $state.raw<PatternField | null>(null);
	/** Each model's own pattern, for `pattern`. */
	let layers = $state.raw<Float32Array[] | null>(null);
	let regions = $state.raw<Region[]>([]);

	let packError = $state('');
	let mapError = $state('');
	let basemapError = $state('');
	let basemapReady = $state(false);
	let regionError = $state('');
	let layersError = $state('');
	let fieldError = $state('');
	/** Names the field on its way, or nothing. */
	let loading = $state('');
	let drawing = $state(true);

	// What the visitor chose.
	let mode = $state<'run' | 'level'>('run');
	const year = $derived(clampYear($requestedYear, FIRST_YEAR, LAST_YEAR));
	let percentile = $state<number>(50);
	let level = $state(2);
	let variable = $state<Variable>('tas');
	let season = $state<Season>('annual');
	/** `mean`, `sd` or a model's name. */
	let show = $state('mean');
	let hatching = $state(true);
	let outlines = $state(true);
	let rawCells = $state(false);

	// Hover is transient. Only a deliberate choice follows the visitor.
	let pointer = $state.raw<{ lon: number; lat: number } | null>(null);
	const pinned = $derived($place?.kind === 'point');
	const point = $derived($place?.kind === 'point' ? $place : pointer);
	const pointRegion = $derived(point && regions.find((r) => contains(r.shape, wrapLongitude(point!.lon), point!.lat)));
	const selected = $derived($place?.kind === 'region' ? $place.key : pinned ? pointRegion?.key ?? null : null);
	let typedLat = $state<number | null>(null);
	let typedLon = $state<number | null>(null);
	let announcement = $state('');

	const records = recorder();
	const { recording } = records;
	/** The run that `recording` is about. */
	let described = $state.raw<FairRun | null>(null);

	const run = $derived($current.run);
	// The session may have completed this run before the map opened.
	$effect(() => {
		const facts = mode === 'run' && run && usedBy(run);
		if (facts) pageReader()(facts);
	});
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
	const entry = $derived(pattern?.entry);
	const agreement = $derived(entry?.agreement);
	const quantity = $derived(QUANTITIES[entry?.variable ?? 'tas']);
	const during = $derived(SEASONS[entry?.season ?? 'annual'].during);
	const change = (value: number) => signed(value, quantity.digits);
	/** The scaling error of what is on the map: of a single model, or of their mean. */
	const missed = $derived(entry?.scaling_error[model >= 0 ? 'one_model' : 'mean_of_models']);
	/** The annual error as a share of the simulated change. */
	const errorShare = (v: Variable) => {
		const annual = pack?.manifest.fields.find((f) => f.variable === v && f.season === 'annual')?.scaling_error.mean_of_models;
		return annual ? `${((100 * annual.error) / annual.change).toFixed(0)}%` : '–';
	};
	const isHatched = $derived(hatching && show === 'mean');

	const field = $derived.by(() => {
		if (!pack || !pattern) return null;
		const data = model >= 0 ? layers?.[model] : show === 'sd' ? pattern.sd : pattern.mean;
		return data ? { grid: pack.grid, data, ramp: show === 'sd' ? quantity.spreadRamp : quantity.ramp, hatched: pattern.disagree } : null;
	});

	$effect(() => {
		if (field) view?.setField(field);
	});
	// A spread has no sign: it grows with the size of the change, warming or cooling.
	$effect(() => view?.setLook({ delta: show === 'sd' ? Math.abs(globalWarming) : globalWarming, hatching: isHatched, rawCells }));
	$effect(() => view?.setRegions(outlines ? regions.map(outline) : []));

	// ---- variable and season -------------------------------------------------

	function put(next: PatternField, each: Float32Array[] | null) {
		pattern = next;
		layers = each;
		layersError = '';
		if (each) return;
		next.layers().then(
			(all) => pattern === next && (layers = all),
			(err: unknown) => pattern === next && (layersError = message(err))
		);
	}

	const fieldName = (v: Variable, s: Season) => `${QUANTITIES[v].label.toLowerCase()}, ${SEASONS[s].during}`;
	let asked = 0;
	async function choose() {
		if (!pack) return;
		const turn = ++asked;
		fieldError = '';
		loading = fieldName(variable, season);
		try {
			const next = await pack.field(variable, season);
			// A single model on the map stays on the map, so wait for its pattern too.
			const each = model >= 0 ? await next.layers() : null;
			if (turn === asked) put(next, each);
		} catch (err) {
			if (turn !== asked || !pattern) return;
			fieldError = `${loading}: ${message(err)}`;
			// The controls say again what is on the map, and choosing once more tries once more.
			({ variable, season } = pattern.entry);
		} finally {
			if (turn === asked) loading = '';
		}
	}

	// ---- one point ---------------------------------------------------------

	const probe = $derived.by(() => {
		if (!pack || !pattern || !point) return null;
		const { grid } = pack;
		const { i, j } = cellAt(grid, point.lon, point.lat);
		const k = j * grid.nlon + i;
		const each = layers?.map((layer) => layer[k]!);
		const here = (model >= 0 ? layers?.[model]?.[k] : pattern.mean[k]) ?? NaN;
		return {
			...point,
			centre: cellCentre(grid, i, j),
			/** Too dry for a percentage. */
			dry: Number.isNaN(pattern.mean[k]!),
			pattern: here,
			local: scale(here, globalWarming, quantity.floor),
			sd: pattern.sd[k]! * Math.abs(globalWarming),
			spread: each && spreadAt(each, globalWarming, quantity.floor),
			agree: pattern.agree[k]!,
			region: pointRegion
		};
	});

	function pin(at: { lon: number; lat: number }) {
		const lon = wrapLongitude(at.lon);
		pointer = null;
		session().setPlace({ kind: 'point', lon, lat: at.lat, name: latitude(at.lat) + ', ' + longitude(lon) });
	}

	function selectRegion(key: string | null) {
		const choice = regions.find((r) => r.key === key);
		pointer = null;
		session().setPlace(choice ? { kind: 'region', key: choice.key, name: choice.name } : null);
	}

	async function readTyped(event: SubmitEvent) {
		event.preventDefault();
		if (typedLat === null || typedLon === null) return;
		pin({ lat: typedLat, lon: typedLon });
		view?.map.jumpTo({ center: [typedLon, typedLat] });
		await tick();
		if (probe) announcement = `${latitude(probe.lat)}, ${longitude(probe.lon)}: ${probe.dry ? 'too dry for a percentage' : `${quantity.local} ${change(probe.local)}${quantity.suffix}`}, ${during}${probe.region ? `, in ${probe.region.name}` : ''}.`;
	}

	// ---- regions -----------------------------------------------------------

	const patternsOf = $derived(new Map(pattern?.regions.map((r) => [r.key, r]) ?? []));
	const valueOf = (key: string): number => {
		const means = patternsOf.get(key)?.means;
		return means ? scale(model >= 0 ? means[model]! : mean(means), globalWarming, quantity.floor) : NaN;
	};
	const isDry = (key: string): boolean => patternsOf.get(key)?.means.some(Number.isNaN) ?? false;
	/** The chosen region, or else the one under the pointer. */
	const region = $derived(regions.find((r) => r.key === selected) ?? (pinned ? undefined : probe?.region));
	const rows = $derived.by((): RegionRow[] =>
		(pattern?.regions ?? [])
			.map(({ key, means }) => ({ key, name: regions.find((r) => r.key === key)?.name ?? key, value: valueOf(key), ...spreadAt(means, globalWarming, quantity.floor) }))
			// Regions too dry for a percentage come last.
			.sort((a, b) => (Number.isNaN(a.value) || Number.isNaN(b.value) ? Number(Number.isNaN(a.value)) - Number(Number.isNaN(b.value)) : b.value - a.value))
	);

	$effect(() => view?.setRegion(region ? outline(region) : null));

	let downloadError = $state('');

	/** Every row says what it is and where it comes from, because a file travels without this page. */
	async function download() {
		if (!pack || !entry || !scaled || waiting) return;
		const { columnUnit, variable: v, floor } = quantity;
		const { manifest, identity, models } = pack;
		const surface = new Map(regions.map((r) => [r.key, r.surface]));
		// Snapshot the displayed field and year before awaiting the run's credits.
		const file = `regional-${v === 'tas' ? 'warming' : 'precipitation'}${entry.season === 'annual' ? '' : `-${entry.season}`}.csv`;
		const origin = [
			`emulated by pattern scaling (${manifest.period.scenario} patterns x global warming); not climate model output for this pathway`,
			mode === 'level' ? 'none: a fixed warming level' : (runRecord?.id ?? 'not recorded'),
			identity.name,
			identity.sha256,
			licenceString(manifest) ?? 'No licence stated',
			`${manifest.attribution} Adapted from CMIP6 output of ${models.join(', ')}, and ${regionSource?.name}. Citations and DOIs: ${new URL(asset('packs/patterns/manifest.json'), location.href).href}`,
			patternCredits(manifest, v),
			licenceLabel(manifest)
		];
		const header = [
			'region', 'name', 'surface', 'global_warming_degC', 'basis', 'variable', 'season', 'layer',
			v === 'tas' ? 'local_warming_degC' : 'local_precipitation_change_percent', ...['sd', 'min', 'max'].map((name) => `${name}_${columnUnit}`),
			...models.map((m) => `${m}_pattern_scaled_${columnUnit}`),
			'kind', 'fair_run', 'pattern_pack', 'pattern_pack_sha256', 'pattern_licence', 'pattern_attribution', 'pattern_sources', 'pattern_licence_terms',
			'fair_pack_sha256', 'fair_sources', 'fair_licences', 'fair_attribution'
		];
		const values = rows.map((r) => [
			r.key, r.name, surface.get(r.key)!, globalWarming, `${basis}, ${baseline}`, v, entry.season, layerName,
			...[r.value, r.sd, r.min, r.max, ...patternsOf.get(r.key)!.means.map((m) => scale(m, globalWarming, floor))].map((n) => (Number.isNaN(n) ? '' : Number(n.toFixed(4))))
		]);
		downloadError = '';
		try {
			origin.push(...scenarioCredits(mode === 'run' && run ? await scenarioFacts(run) : null));
		} catch (err) {
			downloadError = `The file needs the scenario sources and licences. ${message(err)}`;
			return;
		}
		const text = csv(header, values.map((row) => [...row, ...origin]));
		const link = document.createElement('a');
		link.href = URL.createObjectURL(new Blob([text], { type: 'text/csv' }));
		link.download = file;
		link.click();
		setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
	}

	// ---- the run's id --------------------------------------------------------

	$effect(() => {
		// After a failed run the page still shows the one before it.
		const shown = $current.status === 'running' ? null : run;
		if (!shown || untrack(() => described === shown)) return;
		described = shown;
		// The session's run has settled: this page has no slider that makes one.
		records.settle(describeFairRun(shown), 0);
	});
	const runRecord = $derived(described === run ? $recording.record : null);
	const recordError = $derived(described === run ? $recording.error : '');
	/** What the table's file would still lack. */
	const waiting = $derived(!regions.length ? 'the region names' : mode === 'run' && !runRecord && !recordError ? 'the run’s id' : '');

	/** A percentage of rain per degree needs the run's temperature too. */
	const modelSources = $derived(pack?.manifest.sources.filter((s) => s.model && (model < 0 || s.model === show) && (s.variable === 'tas' || s.variable === entry?.variable)) ?? []);
	const regionSource = $derived(pack?.manifest.sources.find((s) => !s.model));

	// The optional frame test drives the same range input as a visitor.
	let levelMode: HTMLInputElement;
	let slider = $state<HTMLInputElement>();
	async function fixedLevel() {
		const previous = { mode, level };
		const restore = () => { ({ mode, level } = previous); };
		levelMode.click();
		await tick();
		if (!slider) {
			restore();
			throw new Error('The warming slider is unavailable.');
		}
		return { slider, restore };
	}

	// ---- start ---------------------------------------------------------------

	onMount(() => {
		// The model's own error is in the session's state.
		void session().ensureRun().catch(() => {});

		try {
			view = new MapView(container, {
				hover: (at) => {
					if (!pinned) pointer = at;
				},
				click: pin,
				drawing: (ok) => (drawing = ok)
			});
		} catch (err) {
			mapError = message(err);
		}
		const started = view;
		if ($place?.kind === 'point') {
			typedLon = $place.lon;
			typedLat = $place.lat;
			started?.map.jumpTo({ center: [typedLon, typedLat] });
		}
		loadBasemap(asset('basemap/manifest.json')).then(
			(basemap) => {
				started?.setBasemap(basemap);
				basemapReady = true;
			},
			(err: unknown) => (basemapError = message(err))
		);
		openPatterns(asset('packs/patterns/manifest.json')).then(
			(opened) => {
				pack = opened;
				put(opened.first, null);
				// A handle for the browser console and for the end-to-end check.
				((globalThis as { __wdm?: Record<string, unknown> }).__wdm ??= {}).globe = {
					view: started,
					pack: opened,
					session: session(),
					runs: registry,
					colours: { ocean: OCEAN, land: LAND },
					quantities: QUANTITIES,
					/** The variable and season on the page. */
					shown: () => pattern,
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
			},
			(err: unknown) => (packError = message(err))
		);
		loadRegions().then(
			(all) => (regions = all),
			(err: unknown) => (regionError = message(err))
		);

		return () => {
			records.hold();
			started?.remove();
		};
	});
</script>

<main>
	<h1>Warming map</h1>
	<p>
		How much temperature and precipitation change at each place for a given global warming, over the year and by season. Emulated by pattern scaling: each climate model’s local change per degree of its
		global change, times the global warming you choose. It is not a climate model run of this pathway.
		See <a href="https://doi.org/10.1007/s10584-013-1032-9">Tebaldi and Arblaster (2014)</a> on the method and its limits (abstract read 1 January 2027).
	</p>

	<fieldset class="controls">
		<legend>Global warming from</legend>
		<label><input type="radio" bind:group={mode} value="run" data-testid="mode-run" /> the current FaIR run</label>
		<label><input type="radio" bind:this={levelMode} bind:group={mode} value="level" data-testid="mode-level" /> a fixed warming level</label>
	</fieldset>

	<div class="controls">
		{#if mode === 'run'}
			<TimeScrubber first={FIRST_YEAR} last={LAST_YEAR} disabled={!run}
				valueText="{year}, {signed(globalWarming)} °C global warming" />
			<label class="field">
				Percentile of the ensemble
				<select bind:value={percentile} data-testid="percentile">
					{#each PERCENTILES as [value, name] (value)}<option {value}>{name}</option>{/each}
				</select>
			</label>
		{:else}
			<div class="field grow">
				<label for="level">Global warming level</label>
				<input id="level" type="range" min="0" max={MAX_LEVEL} step="0.1" bind:this={slider} bind:value={level} aria-valuetext="{level.toFixed(1)} °C" data-testid="delta" />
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
	{#if mode === 'run' && run}
		<DomainWarning {run} />
		{#if run.domain.count}
			<p class="hint" data-testid="affected-year">By the start of {year}, {affectedBy(run, year)} of {run.inputs.members.count} members are outside the range.</p>
		{/if}
	{/if}
	{#if mode === 'run' && $current.error}
		<p class="error" role="alert">The climate model could not run: {$current.error} You can still choose a fixed warming level.</p>
	{/if}

	<div class="controls">
		<label class="field">
			Variable
			<select bind:value={variable} onchange={choose} disabled={!pack} data-testid="variable">
				{#each Object.values(QUANTITIES) as q (q.variable)}<option value={q.variable}>{q.label}</option>{/each}
			</select>
		</label>
		<label class="field">
			Season
			<select bind:value={season} onchange={choose} disabled={!pack} data-testid="season">
				{#each Object.entries(SEASONS) as [value, { name }] (value)}<option {value}>{name}</option>{/each}
			</select>
		</label>
		<label class="field">
			Show
			<select bind:value={show} data-testid="show">
				<option value="mean">Local change, mean of the models</option>
				<option value="sd">Spread between the models (standard deviation)</option>
				<optgroup label="Local change in one model">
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
		{:else if loading}
			Loading {loading}…
		{:else}
			Field ready.
		{/if}
	</p>
	{#if basemapError}<p class="error" role="alert">The coastlines could not be loaded: {basemapError}</p>{/if}
	{#if regionError}<p class="error" role="alert">The regions could not be loaded: {regionError}</p>{/if}
	{#if fieldError}<p class="error" role="alert">That field could not be loaded, {fieldError}. The page still shows {fieldName(variable, season)}.</p>{/if}
	{#if layersError}<p class="error" role="alert">The single models could not be loaded: {layersError}</p>{/if}

	<div class="layout">
		<div class="left">
			{#if page.url.searchParams.has('perf') && view}
				<FrameReadout
					{view}
					{fixedLevel}
					ready={drawing && basemapReady && !!field && !!layers && !!regions.length && scaled && !loading}
				/>
			{/if}
			<div class={['map', { off: mapError }]} bind:this={container} data-testid="map"></div>
			<Legend
				ramp={show === 'sd' ? quantity.spreadRamp : quantity.ramp}
				title={show === 'sd'
					? `Standard deviation of ${quantity.local} between the models, ${during}, ${quantity.unit}. Emulated (pattern scaling).`
					: `${quantity.variable === 'pr' ? `Local change in precipitation, ${during}, % of the 1995–2014 mean, for the global warming ${baseline}` : `Local change in near-surface air temperature, ${during}, °C ${baseline}`}. Emulated (pattern scaling, ${model >= 0 ? show : `mean of ${pack?.models.length ?? '…'} models`}).`}
				hatching={isHatched && agreement && pack
					? `Hatched: fewer than ${Math.ceil(agreement.share * pack.models.length)} of ${pack.models.length} models ${agreement.within === undefined ? 'agree on whether it gets wetter or drier' : `are within ${agreement.within * 100}% of their mean`} (${(agreement.disagreeing_area_share * 100).toFixed(0)}% of the ${entry?.dry_area_share ? 'area with a value' : 'globe'}).`
					: ''}
				gaps={pack && entry?.dry_area_share
					? `No colour: too dry for a percentage, under ${pack.manifest.dry.threshold_mm_per_day} mm/day in 1995–2014 in at least one of the models (${(entry.dry_area_share * 100).toFixed(0)}% of the globe).`
					: ''}
			/>
			{#if pack && entry && missed}
				<p class="hint" data-testid="scaling-here">
					At {pack.manifest.scaling_check.level_degC} °C of global warming, this method misses the regional changes that
					{model >= 0 ? 'single models' : 'the same models, averaged,'} simulate by {missed.error.toFixed(quantity.digits)}{quantity.suffix}, where the changes themselves are
					{missed.change.toFixed(quantity.digits)}{quantity.suffix} ({quantity.label.toLowerCase()}, {during}; root mean squares over {entry.scaling_error.regions} regions).
					<a href="#scaling">All seasons</a>
				</p>
			{/if}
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
							(pinned) <button type="button" onclick={() => selectRegion(null)} data-testid="unpin">Unpin</button>
						{/if}
					</p>
					<dl>
						<dt>Shown</dt>
						<dd data-testid="probe-field">{quantity.label}, {during}</dd>
						{#if probe.dry}
							<dt>Pattern here</dt>
							<dd data-testid="probe-dry">none: under {pack?.manifest.dry.threshold_mm_per_day} mm/day in at least one model, too dry for a percentage</dd>
						{:else}
							<dt>Pattern here</dt>
							<dd><span data-testid="probe-pattern">{signed(probe.pattern, quantity.patternDigits)}</span>{quantity.suffix} per °C</dd>
							<dt>× global warming</dt>
							<dd><span data-testid="probe-global">{signed(globalWarming)}</span> °C</dd>
							<dt>= {quantity.local}</dt>
							<dd><strong><span data-testid="probe-local">{change(probe.local)}</span>{quantity.suffix}</strong></dd>
							<dt>Spread of models</dt>
							<dd>
								standard deviation <span data-testid="probe-sd">{size(probe.sd, quantity.digits)}</span>{quantity.suffix}{#if probe.spread}, from
									<span data-testid="probe-min">{change(probe.spread.min)}</span> to <span data-testid="probe-max">{change(probe.spread.max)}</span>{quantity.suffix}{/if};
								{probe.agree} of {pack?.models.length} {agreement?.within === undefined ? 'agree on the sign' : `within ${agreement.within * 100}% of the mean`}
							</dd>
						{/if}
						<dt>Region</dt>
						<dd data-testid="probe-region">{probe.region ? `${probe.region.name} (${probe.region.key})` : regions.length ? 'none' : '–'}</dd>
						<dt>Grid cell</dt>
						<dd>centred {latitude(probe.centre.lat)}, {longitude(probe.centre.lon)}</dd>
					</dl>
				{:else}
					<p class="hint">Move over the globe to read a value and click to keep it, or type a position.</p>
				{/if}
				<LineagePanel
				of="the map and its global warming"
				testid="provenance"
				recording={mode === 'run' && run ? { record: runRecord, error: recordError } : undefined}
				packs={pack ? [{ url: asset('packs/patterns/manifest.json'), opened: { manifest: pack.manifest, sha256: pack.identity.sha256 }, files: [], dois: modelSources.map((s) => s.doi ?? ''), variables: modelSources.map((s) => s.variable ?? '') }] : []}
			>
				<p>
					Local change is a pattern times the global warming. Pattern and spread: {model >= 0 ? show : 'mean of all models'}, from a data pack. Global warming:
					{#if mode === 'level'}
						a fixed level you set, not a model run.
					{:else if run}
						{runLabel}, {percentileName.toLowerCase()} of {run.inputs.members.count} FaIR members at the start of {year}.
					{:else}
						no run yet.
					{/if}
				</p>
			</LineagePanel>
			</section>

			{#if region && patternsOf.has(region.key)}
				<RegionPanel
					{region}
					{quantity}
					annual={entry?.season === 'annual'}
					patterns={patternsOf.get(region.key)!.means}
					cells={patternsOf.get(region.key)!.cells}
					models={pack!.models}
					shown={model >= 0 ? show : null}
					{globalWarming}
					selected={region.key === selected}
					{valueOf}
					{isDry}
					onselect={selectRegion}
				/>
			{:else if regions.length}
				<p class="hint">Point at a region, or choose one in the table, to see its mean change, the spread of models and its neighbours.</p>
			{/if}
		</div>
	</div>

	<h2>Regions, {quantity.variable === 'pr' ? 'largest increase in precipitation' : 'warmest'} first</h2>
	{#if pack && !scaled}
		<p class="hint" data-testid="no-table">The table needs a global warming: {$current.error ? 'choose a fixed warming level' : 'the climate model is still running'}.</p>
	{:else if pack}
		<RegionTable
			{rows}
			{quantity}
			of={model >= 0 ? show : 'Mean of models'}
			caption="{quantity.variable === 'pr' ? 'Change in total precipitation, % of 1995–2014,' : 'Area-weighted mean local warming'} in the 58 IPCC AR6 reference regions, {during}, at {signed(globalWarming)} °C of global warming {baseline} ({basis})"
			{selected}
			{waiting}
			onselect={selectRegion}
			ondownload={download}
		/>
		{#if downloadError && mode === 'run'}<p class="error" role="alert">{downloadError}</p>{/if}
	{/if}

	{#if pack}
		<h2 id="scaling">How far pattern scaling is from the models</h2>
		<p data-testid="scaling-says">
			Precipitation scales less well than temperature. Here is how far pattern × warming is from what the same ten models simulate when they reach
			{pack.manifest.scaling_check.level_degC} °C above 1850–1900: for the annual mean of the models, the error is {errorShare('pr')} of the change in precipitation, and
			{errorShare('tas')} of the change in temperature.
		</p>
		<div class="scroll">
			<table data-testid="scaling-table">
				<caption>Error at {pack.manifest.scaling_check.level_degC} °C of global warming, and the simulated change it belongs to: root mean squares over the reference regions</caption>
				<thead>
					<tr>
						<th scope="col">Variable</th>
						<th scope="col">Season</th>
						<th scope="col" class="num">Regions</th>
						<th scope="col" class="num">Error, mean of models</th>
						<th scope="col" class="num">Change, mean of models</th>
						<th scope="col" class="num">Error, one model</th>
						<th scope="col" class="num">Change, one model</th>
					</tr>
				</thead>
				<tbody>
					{#each pack.manifest.fields as { variable: v, season: s, scaling_error: e } (v + s)}
						<tr data-field="{v}-{s}">
							<th scope="row">{QUANTITIES[v].label}</th>
							<td>{SEASONS[s].name}</td>
							<td class="num">{e.regions}</td>
							{#each [e.mean_of_models.error, e.mean_of_models.change, e.one_model.error, e.one_model.change] as value, k (k)}
								<td class="num">{value.toFixed(QUANTITIES[v].digits)}{QUANTITIES[v].suffix}</td>
							{/each}
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
		<p class="hint">{pack.manifest.scaling_check.method} Regions too dry for a percentage are left out.</p>
	{/if}

	<h2>What this leaves out</h2>
	<ul>
		<li>
			Precipitation is scaled in proportion, which real rain need not follow. In a dry place a small amount is a large percentage. Where scaling would take away more than
			all of it, the page shows −100%.
		</li>
		<li>A region’s precipitation change is that of its total, so it is not the average of the percentages on the map, and wet places count for more.</li>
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
				{agreement?.rule}
				<a href="https://www.ipcc.ch/report/ar6/wg1/downloads/report/IPCC_AR6_WGI_Atlas.pdf#page=21">IPCC AR6, Cross-Chapter Box Atlas.1, approach B</a>
				(read 1 January 2027) hatches places where fewer than 80% of models agree on the sign of change.
				{#if agreement?.within !== undefined}
					For temperature we use that share of models. The distance from the mean is this project’s choice.
				{:else}
					We use this sign test for precipitation.
				{/if}
			</p>
			<p>
				{pack.manifest.dry.rule} {pack.manifest.dry.source.text}.
				<a href={pack.manifest.dry.source.url}>IPCC AR6 WGI, Atlas chapter</a>.
				December counts with the January and February of the same calendar year, so the four seasons add up to the year.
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
	details {
		margin: var(--space-2) 0;
	}
</style>
