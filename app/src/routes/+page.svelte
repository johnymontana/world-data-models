<script lang="ts">
	import { resolve } from '$app/paths';
	import { experiments } from '../lib/experiments/catalogue';
	import Indicators from '../lib/start/Indicators.svelte';
	import { href, pages } from './pages';
</script>

<main>
	<header>
		<h1>World data models</h1>
		<p>Explore how the climate is changing and why. Compare measurements, change an assumption and run a climate model in this tab to see what follows.</p>
	</header>

	<section aria-labelledby="questions">
		<h2 id="questions">Choose a question</h2>
		<ul class="questions" data-testid="start-experiments">
			{#each experiments as { slug, entry } (slug)}
				<li>
					<a href={resolve('/experiments/[id]', { id: slug })}>
						<strong>{entry.name}</strong>
						<span>{entry.summary}</span>
					</a>
				</li>
			{/each}
		</ul>
	</section>

	<Indicators />

	<section aria-labelledby="pages">
		<h2 id="pages">Explore the lab</h2>
		<ul class="pages" data-testid="start-pages">
			{#each pages as { route, title, description } (route)}
				<li>
					<a href={href(route)} aria-current={route === '/' ? 'page' : undefined}>
						<strong>{title}</strong>
						<span>{description}</span>
					</a>
				</li>
			{/each}
		</ul>
	</section>
</main>

<style>
	header p {
		max-width: 65ch;
		margin: var(--space-2) 0;
		font-size: var(--text-lg);
	}
	ul {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(100%, 19rem), 1fr));
		gap: var(--space-4);
		list-style: none;
		margin: 0;
		padding: 0;
	}
	li {
		display: flex;
	}
	a {
		display: block;
		flex: 1;
		text-decoration: none;
	}
	strong {
		display: block;
		text-decoration: underline;
		text-underline-offset: var(--space-1);
	}
	span {
		display: block;
		margin-top: var(--space-2);
		color: var(--text);
	}
	.questions a {
		background: var(--surface-raised);
		border-top: var(--space-1) solid var(--accent);
		padding: var(--space-4);
	}
	.questions strong {
		font-size: var(--text-lg);
	}
	.pages a {
		border-top: 1px solid var(--border);
		padding: var(--space-3) 0;
	}
	.pages span {
		font-size: var(--text-sm);
	}
	a:hover strong {
		text-decoration-thickness: 0.15em;
	}
</style>
