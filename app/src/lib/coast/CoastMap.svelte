<script lang="ts">
	import { devicePixelRatio } from 'svelte/reactivity/window';
	import Legend from '../globe/Legend.svelte';
	import { colour, DEPTH, viewport, type Frame, type Picture, type Point, type Scene } from './map';

	interface Props extends Scene {
		/** Depth in metres. Zero counts as flooded. Dry cells and missing heights are NaN. */
		depth: Float32Array;
		/** Same units and datum as the road limits, millimetres relative to the geoid. */
		water: number;
		hospitals: (Point & { name: string })[];
		start: Point;
		attribution: string;
	}
	let { grid, sea, depth, roads, water, hospitals, start, attribution }: Props = $props();
	let canvas: HTMLCanvasElement;
	let width = $state(0);
	let drawing = $state(true);
	let failed = $state(false);
	const size = $derived(viewport(grid, start, Math.max(64, width)));

	$effect(() => {
		const worker = new Worker(new URL('./map.worker.ts', import.meta.url), { type: 'module', name: 'coast-map' });
		// Send the view of each road, without its samples or routing information.
		worker.postMessage({
			grid: { ...grid }, sea,
			roads: roads.map(({ geom, kind, limit }) => ({ geom, kind, limit }))
		} satisfies Scene);
		failed = false;
		let pending = false;
		let next: Frame | undefined;
		let deadline: ReturnType<typeof setTimeout>;
		const draw = (frame: Frame) => {
			pending = true;
			deadline = setTimeout(fail, 60_000);
			worker.postMessage(frame);
		};
		const fail = () => {
			clearTimeout(deadline);
			failed = true;
			drawing = false;
			worker.terminate();
		};
		worker.onerror = fail;
		worker.onmessageerror = fail;
		worker.onmessage = ({ data: { bitmap, water } }: MessageEvent<Picture>) => {
			clearTimeout(deadline);
			try {
				if (next) {
					// Drop a superseded bitmap and draw only the most recent request.
					draw(next);
					next = undefined;
					return;
				}
				pending = false;
				canvas.width = bitmap.width;
				canvas.height = bitmap.height;
				const ctx = canvas.getContext('2d');
				if (!ctx) return fail();
				ctx.drawImage(bitmap, 0, 0);
				canvas.dataset.water = String(water);
				drawing = false;
			} finally {
				bitmap.close();
			}
		};

		$effect(() => {
			if (width < 64 || failed) return;
			drawing = true;
			delete canvas.dataset.water;
			const style = getComputedStyle(canvas);
			const frame = {
				depth, water, width, ratio: devicePixelRatio.current ?? 1,
				font: `bold ${style.fontSize} ${style.fontFamily}`,
				start: { lon: start.lon, lat: start.lat },
				hospitals: hospitals.map(({ lon, lat }) => ({ lon, lat }))
			};
			if (pending) next = frame;
			else draw(frame);
		});
		return () => {
			clearTimeout(deadline);
			worker.terminate();
		};
	});
</script>

<figure>
	<figcaption>
		<strong>Illustrative flooding and road closures</strong>
		<span class="hint">Charleston · North is up</span>
	</figcaption>
	<div class="view" bind:clientWidth={width} aria-busy={drawing}>
		<div hidden={failed} role="img" aria-label="Flood depth on land and closed roads. Numbers match the hospital table. The diamond marks the starting junction. See the closed roads list for details.">
			<canvas bind:this={canvas} data-testid="coast-map" style:aspect-ratio="{size.width} / {size.height}"></canvas>
		</div>
		{#if drawing}<span class="working">Drawing map…</span>{/if}
		{#if failed}<p class="error" role="alert" data-testid="map-error">The map could not be drawn. The hospital table and list of closed roads give the results in text.</p>{/if}
	</div>
	<div class="key">
		<Legend ramp={DEPTH} title="Flood depth on land (metres)" />
		<ul style:--map-paper={colour.paper}>
			<li><span class="swatch" style:background={colour.land}></span>Dry land</li>
			<li><span class="swatch" style:background={colour.sea}></span>Sea</li>
			<li><span class="swatch" style:background={colour.inland}></span>Other water</li>
			<li><span class="line" style:color={colour.street}></span>Road</li>
			<li><span class="line closed" style:color={colour.closed}></span>Closed</li>
			<li><span class="line bridge" style:color={colour.ink}></span>Bridge or tunnel</li>
			<li><span aria-hidden="true">◆</span>Start</li>
			<li><span aria-hidden="true">❶</span>Hospital in table order</li>
		</ul>
	</div>
	<p class="hint">
		Blue starts where water just reaches the ground. A thick line marks a segment closed in at least one direction.
		The border outside the grid has no elevation data.
	</p>
	<p class="credit">{attribution} <a href="https://www.openstreetmap.org/copyright">OpenStreetMap copyright and licence</a></p>
</figure>

<style>
	figure {
		margin: 0;
		font-size: var(--text-sm);
	}
	figcaption, .key, ul {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-1) var(--space-4);
		align-items: center;
	}
	figcaption {
		justify-content: space-between;
		padding-bottom: var(--space-2);
	}
	.view {
		position: relative;
		overflow: hidden;
		border: 1px solid var(--border);
		border-radius: var(--radius);
	}
	canvas {
		display: block;
		width: 100%;
		font-size: var(--text-xs);
	}
	.working {
		position: absolute;
		top: var(--space-2);
		right: var(--space-2);
		background: var(--surface);
		padding: var(--space-1) var(--space-2);
		border-radius: var(--radius);
	}
	.key {
		margin-top: var(--space-3);
	}
	ul {
		flex: 1 1 18rem;
		margin: 0;
		padding: 0;
		list-style: none;
	}
	li {
		display: flex;
		align-items: center;
		gap: var(--space-1);
	}
	.swatch, .line {
		width: 1.15rem;
		height: 0.8rem;
		border: 1px solid var(--border-control);
	}
	.line {
		display: grid;
		align-items: center;
		background: var(--map-paper);
	}
	.line::before {
		content: '';
		border-top: 1px solid;
	}
	.closed::before {
		border-width: 3px;
	}
	.bridge::before {
		border-width: 2px;
		border-top-style: dashed;
	}
	p {
		margin: var(--space-2) 0 0;
	}
	.credit {
		font-size: var(--text-xs);
	}
</style>
