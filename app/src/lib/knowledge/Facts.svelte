<!-- Fields of an entry and their values. -->
<script lang="ts">
	import type { Fact } from './present';

	let { facts }: { facts: Fact[] } = $props();
</script>

<dl>
	{#each facts as { field, label, text, href } (field)}
		<div>
			<dt>{label}</dt>
			<dd data-field={field}>{#if href}<a {href}>{text}</a>{:else}{text}{/if}</dd>
		</div>
	{/each}
</dl>

<style>
	dl {
		margin: var(--space-3) 0;
	}
	div {
		display: grid;
		grid-template-columns: minmax(6rem, 1fr) 4fr;
		gap: var(--space-3);
		padding: var(--space-1) 0;
		border-bottom: 1px solid var(--border);
	}
	dt {
		color: var(--text-muted);
	}
	dd {
		margin: 0;
		overflow-wrap: anywhere;
	}
</style>
