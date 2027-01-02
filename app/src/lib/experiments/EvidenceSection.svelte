<!--
	What the knowledge graph says about an experiment's question: every claim
	the experiment shows, with its source and date, and the Cypher that found it.
-->
<script lang="ts">
	import { resolve } from '$app/paths';
	import { CLAIMS_QUERY, LINKS_QUERY, type Evidence } from './evidence';

	interface Props {
		evidence: Evidence | null;
		failed: string;
		experiment: string;
	}
	let { evidence, failed, experiment }: Props = $props();

	const question = $derived(evidence?.links.find((l) => l.link === 'ADDRESSES'));
	const uses = $derived(evidence?.links.filter((l) => l.link === 'USES') ?? []);
</script>

<section data-testid="evidence" data-state={failed ? 'failed' : evidence ? 'ready' : 'loading'}>
	<h2>What is known</h2>
	{#if failed}
		<p class="error" role="alert">The knowledge graph could not be read: {failed}</p>
	{:else if !evidence}
		<p class="status" role="status">Opening the knowledge graph…</p>
	{:else}
		{#if question}
			<p><strong>{question.name}</strong> {question.summary}</p>
		{/if}
		<ul class="claims" data-testid="claims">
			{#each evidence.claims.values() as claim (claim.id)}
				<li data-claim={claim.id}>
					<p>{claim.statement}</p>
					{#if claim.quantity}<p class="value"><strong>{claim.quantity}</strong>{#if claim.context}, {claim.context}{/if}</p>{/if}
					<p class="hint">
						<span class="badge">{claim.basis}</span>
						as of <time datetime={claim.as_of}>{claim.as_of}</time>
						{#if claim.status !== 'current'}· {claim.status}{/if}
						{#if claim.verification !== 'checked'}· not yet checked against the source{/if}
					</p>
					{#each claim.sources as source (source.id)}
						<p class="hint">
							{source.kind}{source.year ? ` ${source.year}` : ''}:
							{#if source.url}<a href={source.url}>{source.title}</a>{:else}{source.title}{/if}{source.locator ? `. ${source.locator}` : ''}
						</p>
					{/each}
				</li>
			{/each}
		</ul>
		<p class="hint" data-testid="uses">
			This experiment uses {#each uses as use, i (use.id)}{i > 0 ? ', ' : ''}<span data-use={use.id}>{use.name} ({use.type.toLowerCase()})</span>{/each}.
		</p>
	{/if}
	<details>
		<summary>The Cypher behind this</summary>
		<p class="hint">
			Both queries ran on the <code>knowledge</code> store in this tab, with <code>$experiment</code> = <code>{experiment}</code>. Try them, or others, on the
			<a href={resolve('/stores')}>Stores page</a>. Put the id in quotes in place of the parameter there.
		</p>
		<pre data-testid="claims-query">{CLAIMS_QUERY}</pre>
		<pre data-testid="links-query">{LINKS_QUERY}</pre>
	</details>
</section>

<style>
	.claims {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(min(100%, 20rem), 1fr));
		gap: var(--space-3);
		margin: var(--space-3) 0;
		padding: 0;
		list-style: none;
	}
	li {
		padding: var(--space-3);
		border: 1px solid var(--border);
		border-radius: var(--radius);
	}
	li p {
		margin: 0 0 var(--space-1);
	}
	.value {
		font-size: var(--text-sm);
	}
	pre {
		overflow-x: auto;
		padding: var(--space-3);
		border: 1px solid var(--border);
		border-radius: var(--radius);
		font-family: var(--font-mono);
		font-size: var(--text-xs);
	}
	summary {
		width: fit-content;
		cursor: pointer;
	}
</style>
