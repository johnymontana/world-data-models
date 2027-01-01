<!-- The statements a view ran, as they were run. -->
<script lang="ts">
	import type { Asked } from './queries';

	let { asked }: { asked: Asked[] } = $props();
</script>

<details data-testid="cypher">
	<summary>Cypher behind this view</summary>
	<p class="hint">
		Each statement ran in one store. The console on the Stores page takes any store that is open in this tab. It has no parameters: put the values in the text there.
	</p>
	{#each asked as { store, cypher, params }, i (i)}
		<p class="store">Store <code>{store}</code></p>
		<pre class="scroll">{cypher}</pre>
		{#if Object.keys(params).length > 0}<p class="hint">Parameters: <code>{JSON.stringify(params)}</code></p>{/if}
	{/each}
</details>

<style>
	details {
		margin-top: var(--space-6);
	}
	.store {
		margin-bottom: var(--space-1);
	}
	pre {
		margin: 0;
		padding: var(--space-3);
		border: 1px solid var(--border);
		border-radius: var(--radius);
		background: var(--surface-raised);
		font-family: var(--font-mono);
		font-size: var(--text-sm);
	}
	code {
		overflow-wrap: anywhere;
	}
</style>
