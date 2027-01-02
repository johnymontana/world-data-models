<!-- Both the laptop harness and the standalone phone test use this panel. -->
<script lang="ts">
	import { onDestroy, tick } from 'svelte';
	import { measureFrames, motions, type FrameReport } from './frames';
	import type { MapView } from './map-view';

	let { view, ready, fixedLevel }: {
		view: MapView;
		ready: boolean;
		fixedLevel(): Promise<{ slider: HTMLInputElement; restore(): void }>;
	} = $props();

	const labels = { slider: 'Warming slider', rotate: 'Rotate globe', both: 'Both together' };
	let running = $state(false);
	let result = $state.raw<FrameReport | null>(null);
	let active: AbortController | undefined;
	const stop = () => active?.abort();
	onDestroy(stop);

	async function measure() {
		if (!ready || running) return;
		const { map } = view;
		const canvas = map.getCanvas();
		const gl = canvas.getContext('webgl2');
		const debug = gl?.getExtension('WEBGL_debug_renderer_info');
		const renderer = gl && debug ? String(gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) ?? '') : '';
		const center = map.getCenter();
		const size = [innerWidth, innerHeight, devicePixelRatio];
		active = new AbortController();
		const { signal } = active;
		result = null;
		running = true;
		let controls: Awaited<ReturnType<typeof fixedLevel>> | undefined;

		const frame = async () => {
			// Apply the slider's input event and schedule the map's repaint
			// before requesting the next timestamp.
			await tick();
			const time = await new Promise<number>((resolve) => requestAnimationFrame(resolve));
			if (size[0] !== innerWidth || size[1] !== innerHeight || size[2] !== devicePixelRatio)
				throw new Error('The window size or pixel density changed. Keep the same orientation and zoom throughout.');
			if (signal.aborted || document.hidden || !canvas.isConnected)
				throw new Error('Measurement interrupted. Keep the map visible and untouched for the whole run.');
			if (!ready || !gl || gl.isContextLost()) throw new Error('The map became unavailable.');
			return time;
		};
		const slide = (value: number) => {
			const input = controls!.slider;
			if (!input.isConnected) throw new Error('The warming slider is unavailable.');
			input.valueAsNumber = value;
			input.dispatchEvent(new Event('input', { bubbles: true }));
		};

		try {
			document.addEventListener('visibilitychange', stop, { signal });
			for (const event of ['pointerdown', 'wheel', 'keydown']) window.addEventListener(event, stop, { signal, capture: true });
			canvas.addEventListener('webglcontextlost', stop, { signal });
			result = await measureFrames(renderer, {
				async prepare() {
					controls ??= await fixedLevel();
					map.jumpTo({ center });
					slide(2);
					await tick();
					canvas.scrollIntoView({ block: 'center', behavior: 'instant' });
					const start = performance.now();
					do {
						if ((await frame()) - start > 60_000) throw new Error('The field did not finish drawing.');
					} while (!view.layer?.uploads || view.layer.delta !== 2 || !map.loaded());
				},
				frame,
				slide,
				rotate: (degrees) => map.jumpTo({ center: [center.lng + degrees, center.lat] })
			});
		} finally {
			stop();
			if (controls) {
				controls.restore();
				if (canvas.isConnected) map.jumpTo({ center });
			}
			running = false;
		}
	}
</script>

<section aria-labelledby="perf-heading">
	<h2 id="perf-heading">Globe frame intervals</h2>
	<p class="hint">Measure 600 frames per motion. Keep the page in front and leave the map untouched.</p>
	{#if running}
		<button type="button" onclick={stop}>Stop measurement</button>
	{:else}
		<button type="button" data-testid="perf-start" disabled={!ready} onclick={measure}>Measure frame intervals</button>
	{/if}
	<p role="status">{running ? 'Measuring…' : result?.status === 'measured' ? 'Finished.' : result?.reason ?? (ready ? '' : 'Waiting for the map…')}</p>
	{#if result}
		<div data-testid="perf-result" data-result={JSON.stringify(result)}>
			<p><strong>Renderer</strong> {result.renderer || 'unavailable'}</p>
			{#if result.status === 'measured'}
				<div class="scroll">
					<table>
						<caption>Browser frame intervals in ms, compared with {result.budgetMs} ms</caption>
						<thead>
							<tr><th scope="col">Motion</th><th scope="col">Median</th><th scope="col">95th percentile</th></tr>
						</thead>
						<tbody>
							{#each motions as motion (motion)}
								<tr>
									<th scope="row">{labels[motion]}</th>
									<td>{result.motions[motion].medianMs} ({result.motions[motion].medianBudget})</td>
									<td>{result.motions[motion].p95Ms} ({result.motions[motion].p95Budget})</td>
								</tr>
							{/each}
						</tbody>
					</table>
				</div>
			{/if}
		</div>
	{/if}
</section>

<style>
	section {
		overflow-wrap: anywhere;
		margin-bottom: var(--space-3);
	}
</style>
