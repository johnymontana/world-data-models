<!--
@component
Everything one recorded run rests on, as text: scenario, inputs, model version, packs and their sources.
Read when it is shown, and again when the run is stored, pinned or removed.
-->
<script lang="ts">
	import { runRegistry } from '../session';
	import { loadTrace } from './load';
	import PackTrail from './PackTrail.svelte';
	import type { Entry, Trace } from './trace';

	let { run }: { run: string } = $props();

	const { revision } = runRegistry();
	let trace = $state.raw<Trace | null>(null);
	let status = $state<'loading' | 'ready' | 'absent' | 'failed'>('loading');
	let error = $state('');

	$effect(() => {
		void $revision;
		let current = true;
		const id = run;
		loadTrace(id).then(
			(result) => {
				if (!current) return;
				trace = result;
				status = result ? 'ready' : 'absent';
			},
			(err: unknown) => {
				if (!current) return;
				trace = null;
				status = 'failed';
				error = err instanceof Error ? err.message : String(err);
			}
		);
		return () => (current = false);
	});
	/** Never another run's trace, while this one is being read. */
	const shown = $derived(trace?.run.id === run ? trace : null);
</script>

{#snippet known(entry: Entry)}
	{entry.name}. {entry.text}
	{#each entry.sources as source (source.title)}
		<br />Described in: {#if source.doi}<a href="https://doi.org/{source.doi}">{source.title}</a>{:else if source.url}<a href={source.url}>{source.title}</a>{:else}{source.title}{/if}
	{/each}
{/snippet}

<div data-testid="trace" data-state={shown ? 'ready' : status}>
	{#if shown}
		{const { model, scenario } = $derived(shown)}
		<dl>
			<dt>Recorded</dt>
			<dd>
				<time datetime={shown.run.recordedAt}>{new Date(shown.run.recordedAt).toLocaleString('en-GB')}</time>{shown.run.stored
					? ', in this browser’s workspace store.'
					: '. It waits in this tab for the workspace store, and is lost if the tab closes first.'}
			</dd>
			{#if shown.run.pin}<dt>Pinned as</dt><dd>{shown.run.pin.label}</dd>{/if}
			<dt>Scenario</dt>
			<dd data-testid="trace-scenario">{#if scenario?.entry}{#if scenario.entry.name !== scenario.label}{scenario.label}: {/if}{@render known(scenario.entry)}{:else if scenario}{scenario.label}{:else}None: this model was given no scenario.{/if}</dd>
			{#each shown.inputs as { label, value }, i (i)}
				<dt>{label}</dt>
				<dd data-testid="trace-input">{value}</dd>
			{/each}
			<dt>Model</dt>
			<dd data-testid="trace-model">
				<code>{shown.run.model.crate}</code> version <span data-testid="trace-version">{shown.run.model.version}</span>, module SHA-256
				<code data-testid="trace-module">{shown.run.model.sha256}</code>.
				{model.current ? 'This version of the site has the same module.' : 'This version of the site has another one: running these inputs again can give other numbers.'}
			</dd>
			{#if model.differs}
				<dt>What ran</dt>
				<dd data-testid="trace-differs">
					{model.differs.text}
					<br />Sources: {#each model.differs.sources as { title, url }, i (url)}{i > 0 ? ', ' : ''}<a href={url}>{title}</a>{/each}
				</dd>
			{/if}
			{#if model.entry}<dt>{model.differs ? 'The published model it follows' : 'What the model is'}</dt><dd data-testid="trace-entry" data-key={model.entry.key}>{@render known(model.entry)}</dd>{/if}
			<dt>SHA-256 of all inputs</dt>
			<dd><code data-testid="trace-inputs-hash">{shown.run.inputsHash}</code> Runs with the same value have the same numbers.</dd>
		</dl>
		<details>
			<summary>Exact inputs, as JSON</summary>
			<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
			<pre tabindex="0" role="region" aria-label="Exact inputs, as JSON" data-testid="trace-json">{JSON.stringify(shown.run.inputs)}</pre>
		</details>
		{#if shown.packs.length === 0}<p>Data packs: none. The model’s equations and the inputs above are all there is.</p>{/if}
		{#each shown.packs as pack (pack.name)}
			<div data-pack={pack.name}>
				<p>Data pack <code data-testid="pack-name">{pack.name}</code>, manifest SHA-256 <code data-testid="pack-hash">{pack.sha256}</code>.</p>
				{#if pack.changed}<p data-testid="pack-changed">The pack on this site has changed since this run. Its manifest now has SHA-256 <code>{pack.facts?.sha256}</code>, and what follows is from that one.</p>{/if}
				{#if pack.dataset}<p>{pack.dataset.name}. {pack.dataset.text}</p>{/if}
				{#if pack.facts}<PackTrail facts={pack.facts} />{:else}<p class="error">Its manifest could not be read: {pack.problem}</p>{/if}
			</div>
		{/each}
		{#if shown.problem}<p class="error">The knowledge graph could not be read, so what it says of the model and the scenario is missing: {shown.problem}</p>{/if}
	{:else if status === 'absent'}
		<p>This run is not in the registry any more.</p>
	{:else if status === 'failed'}
		<p class="error" role="alert">The run could not be read: {error}</p>
	{:else}
		<p role="status">Reading the run’s record…</p>
	{/if}
</div>

<style>
	dl {
		display: grid;
		grid-template-columns: minmax(7rem, max-content) minmax(0, 1fr);
		gap: var(--space-1) var(--space-4);
		margin: 0;
	}
	dt {
		max-width: 14rem;
		color: var(--text-muted);
	}
	dd {
		margin: 0;
		overflow-wrap: anywhere;
	}
	div,
	p {
		overflow-wrap: anywhere;
	}
	p {
		margin: var(--space-2) 0;
	}
	summary {
		width: fit-content;
		cursor: pointer;
	}
	pre {
		max-height: 16rem;
		overflow: auto;
		white-space: pre-wrap;
		font-size: var(--text-xs);
	}
	@media (max-width: 40rem) {
		dl {
			grid-template-columns: minmax(0, 1fr);
		}
		dd {
			margin-bottom: var(--space-2);
		}
	}
</style>
