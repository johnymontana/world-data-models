<!--
@component
A labelled slider that shows its value in words. `value` is bound; `show` turns
it into the text beside the label, which is also what a screen reader says.
-->
<script lang="ts">
	interface Props {
		label: string;
		value: number;
		min: number;
		max: number;
		step: number;
		show: (value: number) => string;
		hint?: string;
		testid?: string;
	}
	let { label, value = $bindable(), min, max, step, show, hint, testid }: Props = $props();
	const id = $props.id();
</script>

<div class="field">
	<span class="top">
		<label for={id}>{label}</label>
		<output for={id}>{show(value)}</output>
	</span>
	<input {id} type="range" {min} {max} {step} bind:value aria-valuetext={show(value)} aria-describedby={hint ? `${id}-hint` : undefined} data-testid={testid} />
	{#if hint}<span class="hint" id="{id}-hint">{hint}</span>{/if}
</div>

<style>
	.top {
		display: flex;
		justify-content: space-between;
		gap: var(--space-2);
	}
	output {
		font-variant-numeric: tabular-nums;
		font-weight: 600;
	}
	input {
		width: 100%;
		margin: 0;
	}
	.hint {
		font-size: var(--text-xs);
	}
</style>
