<!-- One calendar year across the app. Opening a narrower view leaves the selection alone. -->
<script lang="ts">
	import { prefersReducedMotion } from 'svelte/motion';
	import { clampYear, session, yearProblem } from './index';

	interface Props {
		first: number;
		last: number;
		disabled?: boolean;
		/** Include the year and any associated measurement with its unit. */
		valueText?: string;
		/** Years per second during normal playback. */
		speed?: number;
		testid?: string;
	}
	let { first, last, disabled = false, valueText, speed = 12, testid = 'year' }: Props = $props();
	const id = $props.id();
	const tab = session();
	const { year } = tab;
	const shown = $derived(clampYear($year, first, last));
	const limited = $derived(shown !== $year);
	let playback = $state.raw<{ first: number; last: number } | null>(null);
	const playing = $derived(playback !== null);
	let problem = $state('');

	$effect(() => {
		// A message for the previous allowed range no longer applies.
		void first;
		void last;
		problem = '';
	});

	function choose(next: number) {
		problem = '';
		tab.setYear(clampYear(next, first, last));
	}

	function enter(field: HTMLInputElement) {
		const next = field.valueAsNumber;
		problem = yearProblem(next) ?? (next < first || next > last ? `Choose a year from ${first} to ${last}.` : '');
		if (problem) field.value = String(shown);
		else choose(next);
	}

	function toggle() {
		if (!playing && shown === last) choose(first);
		problem = '';
		playback = playing ? null : { first, last };
	}

	$effect(() => {
		if (!playback) return;
		// Changing the time horizon must not write a newly clamped year to the session.
		if (disabled || first !== playback.first || last !== playback.last) {
			playback = null;
			return;
		}

		let at = clampYear(year.get(), first, last);
		function advance(next: number) {
			choose(next);
			if (next >= last) playback = null;
		}
		if (prefersReducedMotion.current) {
			// Never skip years to catch up, even if the tab was in the background.
			const timer = setInterval(() => advance(++at), 1000);
			return () => clearInterval(timer);
		}

		let previous = performance.now();
		let frame = requestAnimationFrame(function tick(now) {
			at += (speed * Math.max(0, now - previous)) / 1000;
			previous = now;
			advance(Math.floor(at));
			if (playing) frame = requestAnimationFrame(tick);
		});
		return () => cancelAnimationFrame(frame);
	});
</script>

<div class="controls scrubber">
	{#key `${first}-${last}`}
		<div class="field slider">
			<div class="top">
				<label for={id}>Year</label>
				<output for={id} aria-live="off" data-testid="year-value">{shown}</output>
			</div>
			<input
				{id}
				type="range"
				min={first}
				max={last}
				step="1"
				value={shown}
				disabled={disabled || playing}
				aria-valuetext={valueText ?? String(shown)}
				aria-describedby={limited ? `${id}-limit` : undefined}
				data-testid={testid}
				oninput={(event) => choose(event.currentTarget.valueAsNumber)}
				onkeydown={(event) => {
					// Native Page Up/Down steps vary with the width of the range.
					if (event.key !== 'PageUp' && event.key !== 'PageDown') return;
					event.preventDefault();
					const next = clampYear(shown + (event.key === 'PageUp' ? 10 : -10), first, last);
					if (next !== shown) choose(next);
				}}
			/>
		</div>
		<label class="field">Go to year
			<input
				type="number"
				min={first}
				max={last}
				step="1"
				value={shown}
				disabled={disabled || playing}
				data-testid="year-number"
				onchange={(event) => enter(event.currentTarget)}
				onkeydown={(event) => {
					if (event.key !== 'Enter') return;
					event.preventDefault();
					enter(event.currentTarget);
				}}
			/>
		</label>
	{/key}
	<div class="steps">
		<button type="button" disabled={disabled || playing || shown === first} data-testid="year-back-ten" aria-label="Back ten years" onclick={() => choose(shown - 10)}>−10</button>
		<button type="button" disabled={disabled || playing || shown === first} data-testid="year-back" aria-label="Back one year" onclick={() => choose(shown - 1)}>−1</button>
		<button class="play" type="button" disabled={disabled || first === last} data-testid="play" onclick={toggle}>{playing ? 'Pause' : 'Play'}</button>
		<button type="button" disabled={disabled || playing || shown === last} data-testid="year-forward" aria-label="Forward one year" onclick={() => choose(shown + 1)}>+1</button>
		<button type="button" disabled={disabled || playing || shown === last} data-testid="year-forward-ten" aria-label="Forward ten years" onclick={() => choose(shown + 10)}>+10</button>
	</div>
	{#if limited}
		<span class="hint" id="{id}-limit" data-testid="year-limit">
			This view covers {first}–{last}. Showing {shown} here. The shared year remains {$year}.
		</span>
	{/if}
	{#if problem}<span role="alert" class="error">{problem}</span>{/if}
</div>

<style>
	.scrubber {
		flex: 1 1 36rem;
		min-width: 0;
	}
	.slider {
		flex: 1 1 11rem;
		min-width: 0;
	}
	.top {
		display: flex;
		justify-content: space-between;
	}
	output {
		font-weight: bold;
		font-variant-numeric: tabular-nums;
	}
	input[type='range'] {
		width: 100%;
		margin: 0;
	}
	input[type='number'] {
		width: 7ch;
		padding: var(--space-1);
	}
	.steps {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-1);
	}
	button {
		padding: var(--space-2);
	}
	.play {
		min-width: 4.5rem;
	}
	.hint, .error {
		flex-basis: 100%;
	}
</style>
