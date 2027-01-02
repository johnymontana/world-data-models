<script lang="ts">
	import type { IntakeResult } from '../../../../intake/core/index.mjs';
	import { attribution, evidenceLabel, libraryLabel, quantityInContext } from '../../../../knowledge/core/index.mjs';
	import LicenceLabel from '../packs/LicenceLabel.svelte';
	import { tokenSummary } from './messages';
	import { reviewedLabel } from './selection';

	interface Props {
		result: IntakeResult;
		selected: string[];
	}
	let { result, selected = $bindable() }: Props = $props();

	// The text may belong to a preprint even when the DOI resolved to its published article.
	const sources = $derived(result.entries?.filter((entry) => entry.type === 'Source') ?? []);
	const claims = $derived(result.entries?.filter((entry) => entry.type === 'Claim') ?? []);
	const sourceOf = (id: string) => sources.find((source) => source.id === id);
	const models = $derived(result.models);
	const impact = $derived(result.impact);
</script>

<div class="preview">
	{#each sources as source (source.id)}
		<div data-testid="preview-source" data-id={source.id}>
			<p class="local">{libraryLabel(source)}</p>
			<p>{attribution(source)}</p>
			<p class="hint">
				Peer reviewed · {source.peer_reviewed}
				{#if source.peer_review_basis} · {source.peer_review_basis}{/if}
				<LicenceLabel licence={source} source={source.title} />
			</p>
			{#if sources.length > 1 && source.id === result.provenance?.source_id}
				<p><strong>This is the version the importer used.</strong></p>
			{/if}
		</div>
	{/each}

	<p data-testid="tokens">{tokenSummary(result)}</p>
	<details class="hint">
		<summary>What the importer read and which models it used</summary>
		{#if result.text?.supplied}
			<p>Your text · {result.text.format} · treated as {result.text.evidence_basis === 'full-text' ? 'full text' : 'an abstract'}.</p>
		{:else if result.text?.from_registry}
			<p>Only the abstract or description from {result.text.from_registry} was available.</p>
		{:else}
			<p>No text or abstract was available. The importer used only the registry record.</p>
		{/if}
		{#each models?.calls ?? [] as call}
			<p>
				{call.step === 'check' ? 'Check' : 'Extraction'} ·
				{call.step === 'check' ? models?.check_provider ?? models?.provider : models?.provider} · {call.model}
			</p>
		{/each}
		{#each models?.notes ?? [] as note}<p>{note}</p>{/each}
		<p>Import tool {result.tool_version} · {result.finished_at}</p>
		{#if result.provenance}
			<p>SHA-256 of the {result.text?.text_sha256 ? 'text' : 'registry record'} · <code>{result.provenance.text_sha256}</code></p>
		{/if}
	</details>
	{#each result.text?.dropped ?? [] as part}
		<p class="local">Skipped because of the length limit · {part.section} ({part.chars} characters)</p>
	{/each}

	{#if claims.length}
		<p>The model checked each statement against the text. Models can make mistakes.
			No person has reviewed these claims. Figures and supplements were not read.</p>
		<p>Keeping this import marks the selected claims as confirmed by you.</p>
	{:else if !result.text?.evidence_basis}
		<p>No text or abstract was available, so you can keep only the source.</p>
	{:else}
		<p>No claims were proposed for you to keep. You can still keep the source.</p>
	{/if}

	{#each claims as claim (claim.id)}
		{const row = $derived(result.claims!.find((item) => item.id === claim.id)!)}
		{const source = $derived(sourceOf(claim.supported_by[0]!.source)!)}
		{const comparison = $derived(impact?.claims.find((item) => item.id === claim.id))}
		<article data-testid="claim" data-id={claim.id}>
			<h3>
				<label>
					<input type="checkbox" value={claim.id} bind:group={selected} />
					<span><span class="visually-hidden">Keep claim </span>{claim.statement}</span>
				</label>
			</h3>
			<strong data-testid="quantity">{quantityInContext(claim.quantity)}</strong>
			<p class="local">{reviewedLabel(claim, sources)}</p>
			<p><strong>{evidenceLabel(claim)}</strong> · {source.doi} · as of {claim.as_of}</p>
			<blockquote data-testid="snippet">{row.snippet}</blockquote>
			<p class="hint">
				<span data-testid="locator">{row.locator}</span>{#if row.context} · Context in {row.context}{/if}
				· {row.quote_stored ? 'Snippet kept with claim' : 'Snippet shown here only'}
				<LicenceLabel licence={source} source={source.title} />
			</p>
			<p>Model check · <strong data-testid="check">{row.check_result}</strong> · Needs human verification</p>

			{#each result.relations?.filter((link) => link.claim === claim.id) ?? [] as link}
				{const other = $derived(link.relation && comparison?.[link.relation].find((item) => item.id === link.other))}
				<p data-testid="relation">
					<strong>{link.relation === 'supports' ? 'Supports' : link.relation ? 'Contrasts with' : 'No link to'}</strong>
					<code>{link.other}</code>{link.protected ? ' (assessment report)' : ''} · {link.reason}
					{#if other}<br />{other.title} {other.value}{/if}
				</p>
			{:else}
				<p class="hint">No comparison with an existing value.</p>
			{/each}
			{#if comparison && Object.keys(comparison.reaches).length}
				<details class="hint">
					<summary>Related entries within two links</summary>
					{#each Object.values(comparison.reaches) as group}
						{#each group as item (item.id)}
							<p>{item.type === 'OpenQuestion' ? 'Open question' : item.type} · {item.title}{item.label ? ` (${item.label})` : ''}</p>
						{/each}
					{/each}
				</details>
			{/if}
		</article>
	{/each}

	{#if result.removed?.length}
		<h3>Removed claims</h3>
		<ul>
			{#each result.removed as item}
				<li data-testid="removed">{item.statement}<p class="hint">{item.step} · {item.reason}</p></li>
			{/each}
		</ul>
	{/if}

	{#if claims.length}
		<p role="status">{selected.length} of {claims.length} {claims.length === 1 ? 'claim' : 'claims'} selected.</p>
	{/if}
	{#if impact}
		<p class="hint">
			Compared with the rest of the graph · {impact.added.length} {impact.added.length === 1 ? 'entry' : 'entries'} added ·
			{impact.changed.length} changed · {impact.removed.length} removed · {impact.quantities.length} existing values changed.
			No assessed value is replaced.
		</p>
	{/if}
</div>

<style>
	.preview {
		overflow-wrap: anywhere;
	}
	p, h3, blockquote {
		margin: var(--space-2) 0;
	}
	h3 {
		font-size: var(--text-md);
	}
	.local {
		font-size: var(--text-sm);
		color: var(--warning);
	}
	article {
		margin: var(--space-4) 0;
		padding: var(--space-2) var(--space-4);
		border: 1px solid var(--border);
		border-radius: var(--radius);
	}
	label {
		display: flex;
		align-items: baseline;
		gap: var(--space-2);
	}
	label, summary {
		cursor: pointer;
	}
	blockquote {
		padding: var(--space-2) var(--space-3);
		border-left: var(--space-1) solid var(--border-control);
		background: var(--surface-raised);
	}
</style>
