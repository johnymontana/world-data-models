<script lang="ts">
	import { onMount, tick, untrack } from 'svelte';
	import { asset } from '$app/paths';
	import { Map as MapLibreMap, setWorkerUrl, type MapMouseEvent } from 'maplibre-gl';
	import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
	import 'maplibre-gl/dist/maplibre-gl.css';
	import { basemapStyle, COASTLINE_LAYER, LAND, OCEAN } from '../../lib/globe/basemap';
	import { FieldLayer } from '../../lib/globe/field-layer';
	import { bilinear, cellAt, cellCentre } from '../../lib/globe/grid';
	import { loadPattern, type PatternField } from '../../lib/globe/pattern-pack';
	import { rampCss, TEMPERATURE_CHANGE } from '../../lib/globe/ramp';

	/** Local temperature change at the two ends of the ramp, in degrees C. Fixed, so frames of the animation compare. */
	const DOMAIN: [number, number] = [-10, 10];
	const MAX_DELTA = 5;
	/** Seconds for the animation to sweep from 0 to MAX_DELTA (and the same back). */
	const SWEEP_SECONDS = 5;
	const LAYER_ID = 'field';

	interface Probe {
		lon: number;
		lat: number;
		/** Column and row of the grid cell under the point. */
		i: number;
		j: number;
		cellLon: number;
		cellLat: number;
		/** The stored value of that cell. */
		pattern: number;
		/** The value between cell centres, as the smooth rendering draws it. */
		interpolated: number;
	}

	let container: HTMLDivElement;
	let status = $state('Loading the pattern pack…');
	let failed = $state(false);
	let field = $state.raw<PatternField | null>(null);
	let delta = $state(1.5);
	let playing = $state(false);
	/** Median interval between animation frames while playing, in milliseconds; 0 until measured. */
	let frameMs = $state(0);
	let rawCells = $state(false);
	let probe = $state.raw<Probe | null>(null);
	let pinned = $state(false);

	// What the drawing route exposes to the controls; the two routes differ in what they can do.
	let setLayerDelta: (value: number) => void = () => {};
	let setLayerNearest: ((value: boolean) => void) | undefined = $state.raw(undefined);

	const source = $derived(field?.manifest.sources[0]);
	const drawn = $derived(probe ? (rawCells ? probe.pattern : probe.interpolated) : NaN);

	$effect(() => setLayerDelta(delta));
	$effect(() => setLayerNearest?.(rawCells));

	$effect(() => {
		if (!playing) return;
		// Start the sweep from where the slider is, going up.
		const start = performance.now() - (untrack(() => delta) / MAX_DELTA) * SWEEP_SECONDS * 1000;
		const intervals: number[] = [];
		let last = 0;
		let frame = requestAnimationFrame(function tick(now) {
			const phase = ((now - start) / (SWEEP_SECONDS * 1000)) % 2;
			delta = MAX_DELTA * (1 - Math.abs(phase - 1));
			// The median of the last second or so of frames: the number the spike's exit criterion is about.
			if (last) intervals.push(now - last);
			last = now;
			if (intervals.length === 60) {
				frameMs = intervals.sort((a, b) => a - b)[30]!;
				intervals.length = 0;
			}
			frame = requestAnimationFrame(tick);
		});
		return () => cancelAnimationFrame(frame);
	});

	function probeAt(loaded: PatternField, lon: number, lat: number): Probe {
		const { grid, data } = loaded;
		const { i, j } = cellAt(grid, lon, lat);
		const centre = cellCentre(grid, i, j);
		return { lon, lat, i, j, cellLon: centre.lon, cellLat: centre.lat, pattern: data[j * grid.nlon + i] ?? NaN, interpolated: bilinear(data, grid, lon, lat) };
	}

	onMount(() => {
		// `?impl=zarr-layer` draws with @carbonplan/zarr-layer instead, for comparison.
		const implementation = new URLSearchParams(location.search).get('impl') === 'zarr-layer' ? 'zarr-layer' : 'custom-layer';
		const absolute = (path: string) => new URL(path, location.href).href;
		const timings: { packMs?: number; firstFieldFrameMs?: number } = {};

		setWorkerUrl(workerUrl);
		const map = new MapLibreMap({
			container,
			style: basemapStyle({ land: absolute(asset('basemap/ne_110m_land.geojson')), coastline: absolute(asset('basemap/ne_110m_coastline.geojson')) }),
			center: [10, 25],
			zoom: 2,
			attributionControl: { compact: true, customAttribution: 'Basemap: Made with Natural Earth' }
		});
		// Keep the globe clear of the panel on wide screens.
		if (container.clientWidth > 900) map.setPadding({ left: 380 });
		const styleLoaded = new Promise<void>((resolve) => void map.once('load', () => resolve()));

		// The field counts as on screen once a frame has been drawn with it and the browser has presented that frame.
		const fieldOnScreen = (isDrawn: () => boolean) =>
			new Promise<void>((resolve) => {
				const check = () => {
					if (!isDrawn()) return void map.once('render', check);
					requestAnimationFrame(() => {
						timings.firstFieldFrameMs = performance.now();
						resolve();
					});
				};
				map.once('render', check);
				map.triggerRepaint();
			});

		void (async () => {
			try {
				const loaded = await loadPattern(asset('packs/patterns/manifest.json'));
				timings.packMs = loaded.loadMs;
				field = loaded;
				await styleLoaded;

				let layer: FieldLayer | undefined;
				if (implementation === 'custom-layer') {
					const custom = new FieldLayer({ id: LAYER_ID, grid: loaded.grid, data: loaded.data, rampStops: TEMPERATURE_CHANGE, domain: DOMAIN });
					layer = custom;
					custom.delta = delta;
					map.addLayer(custom, COASTLINE_LAYER);
					setLayerDelta = (value) => custom.setDelta(value);
					setLayerNearest = (value) => custom.setNearest(value);
					await fieldOnScreen(() => custom.uploads > 0);
				} else {
					// Loaded only on request: it is a second reader and renderer for the same pack.
					const { createZarrLayerVariant } = await import('../../lib/globe/zarr-layer-variant');
					let loading = true;
					const variant = createZarrLayerVariant({
						id: LAYER_ID,
						storeUrl: loaded.storeUrl,
						variable: loaded.entry.array,
						rampStops: TEMPERATURE_CHANGE,
						domain: DOMAIN,
						delta,
						onLoading: (state) => (loading = state)
					});
					map.addLayer(variant.layer, COASTLINE_LAYER);
					setLayerDelta = variant.setDelta;
					await fieldOnScreen(() => !loading);
				}

				const pointAt = (event: MapMouseEvent) => {
					const { lng, lat } = event.lngLat;
					// Off the globe's disc MapLibre answers with the nearest point on the horizon; that is not under the pointer.
					const back = map.project(event.lngLat);
					return Math.hypot(back.x - event.point.x, back.y - event.point.y) < 1.5 ? probeAt(loaded, lng, lat) : null;
				};
				map.on('mousemove', (event) => {
					if (!pinned) probe = pointAt(event);
				});
				map.on('click', (event) => {
					probe = pointAt(event);
					pinned = probe !== null;
				});

				// A handle for the browser console and for the spike harness.
				const handle = {
					implementation,
					map,
					layer,
					field: loaded,
					timings,
					colours: { ocean: OCEAN, land: LAND },
					ramp: { stops: TEMPERATURE_CHANGE, domain: DOMAIN },
					probe: (lon: number, lat: number) => probeAt(loaded, lon, lat),
					/** Set the warming as the slider does, and wait until the layer has it. */
					setDelta: (value: number) => {
						delta = value;
						return tick();
					},
					setRawCells: (value: boolean) => {
						rawCells = value;
						return tick();
					}
				};
				((globalThis as { __wdm?: Record<string, unknown> }).__wdm ??= {}).globe = handle;
				status = 'Field ready.';
			} catch (err) {
				failed = true;
				status = `Could not draw the field: ${err instanceof Error ? err.message : String(err)}`;
			}
		})();

		return () => map.remove();
	});

	const degrees = (value: number, positive: string, negative: string) => `${Math.abs(value).toFixed(2)}° ${value >= 0 ? positive : negative}`;
	const signed = (value: number, digits = 2) => (Number.isNaN(value) ? 'no data' : `${value > 0 ? '+' : value < 0 ? '−' : ''}${Math.abs(value).toFixed(digits)}`);
	const ticks = [-10, -5, 0, 5, 10];
</script>

<svelte:head>
	<title>Globe · World data models</title>
</svelte:head>

<main>
	<div class="map" bind:this={container} role="application" aria-label="Globe showing local warming"></div>

	<section class="panel" aria-labelledby="globe-heading">
		<h1 id="globe-heading">Local warming for a given global warming</h1>
		<p class={['status', { failed }]} role="status" data-testid="globe-status">{status}</p>
		{#if source}
			<p class="source" data-testid="source">{field?.manifest.title}. {field?.manifest.licence}.</p>
		{/if}

		{#if field}
			{#if field.manifest.synthetic}
				<p class="synthetic" data-testid="synthetic"><strong>SYNTHETIC field.</strong> An analytic stand-in, not model output.</p>
			{/if}

			<label class="slider">
				<span>Global-mean warming <output data-testid="delta-value">{delta.toFixed(1)} °C</output></span>
				<input type="range" min="0" max={MAX_DELTA} step="0.1" bind:value={delta} disabled={playing} data-testid="delta" />
			</label>
			<div class="row">
				<button type="button" aria-pressed={playing} onclick={() => (playing = !playing)} data-testid="play">
					{playing ? 'Pause' : 'Play'}
				</button>
				{#if setLayerNearest}
					<label><input type="checkbox" bind:checked={rawCells} data-testid="raw-cells" /> Show raw grid cells</label>
				{/if}
			</div>
			{#if playing && frameMs}
				<p class="hint" data-testid="frame-rate">{frameMs.toFixed(1)} ms between frames ({Math.round(1000 / frameMs)} per second)</p>
			{/if}

			<figure class="legend" data-testid="legend">
				<figcaption>Local change in near-surface air temperature, °C</figcaption>
				<div class="ramp" style:background={rampCss(TEMPERATURE_CHANGE)}></div>
				<div class="ticks">
					{#each ticks as tick (tick)}
						<span>{tick === -10 ? '≤ ' : tick === 10 ? '≥ ' : ''}{signed(tick, 0)}</span>
					{/each}
				</div>
			</figure>

			<div class="probe" data-testid="probe">
				{#if probe}
					<p>
						<strong>{degrees(probe.lat, 'N', 'S')}, {degrees(probe.lon, 'E', 'W')}</strong>
						{pinned ? '(pinned; click elsewhere to move)' : ''}
					</p>
					<dl>
						<dt>Local warming here</dt>
						<dd data-testid="probe-scaled">{signed(delta * drawn)} °C</dd>
						<dt>Pattern here ({rawCells ? 'cell value' : 'interpolated'})</dt>
						<dd data-testid="probe-drawn">{signed(drawn, 3)} °C per °C</dd>
						<dt>Grid cell</dt>
						<dd>
							row {probe.j}, column {probe.i}, centred {degrees(probe.cellLat, 'N', 'S')}, {degrees(probe.cellLon > 180 ? probe.cellLon - 360 : probe.cellLon, 'E', 'W')};
							stored value <span data-testid="probe-pattern">{signed(probe.pattern, 4)}</span>
						</dd>
					</dl>
				{:else}
					<p class="hint">Move over the globe to read a value; click to pin it.</p>
				{/if}
			</div>

			<details>
				<summary>About this field</summary>
				<p>{field.manifest.description}</p>
				<p>
					Grid: {field.grid.nlon} × {field.grid.nlat} cells of {field.grid.dlon}° × {Math.abs(field.grid.dlat)}°. Area-weighted mean
					{field.entry.statistics.area_weighted_mean}, range {field.entry.statistics.min} to {field.entry.statistics.max} °C per °C.
				</p>
				<p>Licence: {field.manifest.licence}. {source?.licence_note ?? ''}</p>
				<p class="attribution">{field.manifest.attribution}</p>
			</details>
		{/if}
	</section>
</main>

<style>
	main {
		position: relative;
		/* The viewport below the navigation bar. */
		height: calc(100dvh - 2.6rem);
		min-height: 24rem;
		background: #10151c;
	}
	.map {
		position: absolute;
		inset: 0;
	}
	.panel {
		position: absolute;
		top: 0.75rem;
		left: 0.75rem;
		width: min(22rem, calc(100% - 1.5rem));
		max-height: calc(100% - 1.5rem);
		overflow-y: auto;
		box-sizing: border-box;
		padding: 0.75rem 1rem;
		border-radius: 0.5rem;
		background: color-mix(in srgb, Canvas 92%, transparent);
		color: CanvasText;
		font-size: 0.9rem;
	}
	h1 {
		margin: 0;
		font-size: 1.05rem;
		line-height: 1.3;
	}
	p {
		margin: 0.35rem 0;
	}
	.status.failed,
	.synthetic {
		color: light-dark(#a11a1a, #ff9b9b);
	}
	.slider {
		display: block;
		margin-top: 0.5rem;
	}
	.slider span {
		display: flex;
		justify-content: space-between;
	}
	.slider input {
		width: 100%;
	}
	output,
	dd {
		font-variant-numeric: tabular-nums;
	}
	.row {
		display: flex;
		align-items: center;
		gap: 1rem;
	}
	button {
		font: inherit;
		min-width: 4.5rem;
	}
	.legend {
		margin: 0.75rem 0 0.5rem;
	}
	.ramp {
		height: 0.9rem;
		border: 1px solid color-mix(in srgb, currentColor 40%, transparent);
	}
	.ticks {
		display: flex;
		justify-content: space-between;
		font-size: 0.8rem;
		font-variant-numeric: tabular-nums;
	}
	.probe {
		min-height: 7.5rem;
		border-top: 1px solid color-mix(in srgb, currentColor 18%, transparent);
		padding-top: 0.25rem;
	}
	dl {
		display: grid;
		grid-template-columns: auto 1fr;
		gap: 0.1rem 0.75rem;
		margin: 0;
	}
	dd {
		margin: 0;
	}
	.hint,
	.source,
	.attribution,
	details p {
		color: color-mix(in srgb, currentColor 75%, transparent);
		font-size: 0.85rem;
	}
</style>
