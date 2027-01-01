<!-- The list of experiments. It starts no model and opens no store: the entries are part of the build. -->
<script lang="ts">
	import { resolve } from '$app/paths';
	import { experiments } from '../../lib/experiments/catalogue';
</script>

<main>
	<h1>Experiments</h1>
	<p>
		Some questions in climate science are open, or have an answer with a wide range. Each experiment below takes one, lets you move what the answer depends on,
		and runs a climate model in this tab to show what follows. Beside it are the assessed values, with their sources, and a list of what the model leaves out.
	</p>
	<ul data-testid="experiments">
		{#each experiments as { slug, entry } (slug)}
			<li>
				<h2><a href={resolve('/experiments/[id]', { id: slug })}>{entry.name}</a></h2>
				<p>{entry.summary}</p>
			</li>
		{/each}
	</ul>
	<p class="hint">An experiment is a teaching comparison with simple models, not an assessment.</p>
</main>

<style>
	ul {
		display: grid;
		gap: var(--space-4);
		margin: var(--space-5) 0;
		padding: 0;
		list-style: none;
	}
	li {
		padding: var(--space-4);
		border: 1px solid var(--border);
		border-radius: var(--radius);
		background: var(--surface-raised);
	}
	h2 {
		margin: 0 0 var(--space-1);
	}
	li p {
		margin: 0;
	}
</style>
