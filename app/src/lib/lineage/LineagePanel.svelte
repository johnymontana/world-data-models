<!--
@component
"Where does this come from?", beside a result. For numbers of a model run, pass
what the page's recorder says; for arithmetic on a pack, pass the files used:

	<LineagePanel of="your climate" recording={$recording} />
	<LineagePanel of="the budget" packs={[{ url: asset('model-packs/ar6-budgets/manifest.json') }]} />

Nothing is read until the panel is opened, unless the page hands over a manifest
it has read already. Words for this page alone go between the tags.
-->
<script lang="ts">
	import type { Snippet } from 'svelte';
	import { resolve } from '$app/paths';
	import LicenceLabel from '../packs/LicenceLabel.svelte';
	import type { LicenceEntry } from '../packs/licence';
	import { openPackFacts } from './load';
	import { narrow, packFacts, type PackFacts, type PackPart } from './pack-facts';
	import PackTrail from './PackTrail.svelte';
	import type { Recording } from './recorder';
	import RunTrace from './RunTrace.svelte';

	/** A pack by its manifest, and the part of it that was used. */
	interface PackRef extends PackPart {
		/** As from `asset()`. */
		url: string;
		/** If the page has opened the pack: then there is nothing left to read. */
		opened?: { manifest: unknown; sha256: string };
	}
	interface Props {
		/** What the numbers are, to tell two panels on a page apart. */
		of: string;
		/** For numbers of a model run. */
		recording?: Recording | undefined;
		/** For numbers taken or worked out from packs without a run. */
		packs?: PackRef[];
		/** A live response already held by the page. Cached models can have different receipt times. */
		live?: {
			service: { name: string; documentation: string; licence: LicenceEntry };
			place: string;
			from: string;
			to: string;
			models: { name: string; received: Date }[];
		};
		children?: Snippet;
		testid?: string;
	}
	let { of, recording, packs = [], live, children, testid = 'lineage' }: Props = $props();

	let open = $state(false);
	let read = $state.raw<ReadonlyMap<string, PackFacts | Error>>(new Map());
	const asked = new Set<string>();

	$effect(() => {
		if (!open) return;
		for (const { url, opened } of packs) {
			if (opened || asked.has(url)) continue;
			asked.add(url);
			openPackFacts(url)
				.catch((err: unknown) => (err instanceof Error ? err : new Error(String(err))))
				.then((result) => (read = new Map(read).set(url, result)));
		}
	});
	const shown = $derived(
		packs.map(({ url, opened, ...part }) => {
			const facts = opened ? packFacts(opened.manifest, { url, sha256: opened.sha256 }) : read.get(url);
			return { url, facts: facts instanceof Error || !facts ? null : narrow(facts, part), error: facts instanceof Error ? facts.message : '' };
		})
	);
</script>

<details bind:open data-testid={testid}>
	<summary>Where does this come from?<span class="visually-hidden">{' '}({of})</span></summary>
	<div>
		{#if live}
			<p>
				<a href={live.service.documentation}>{live.service.name} documentation</a>
				<LicenceLabel licence={live.service.licence} source={live.service.name} />
			</p>
			<p>{live.place}. Daily data from {live.from} to {live.to} (UTC).</p>
			<ul>
				{#each live.models as model (model.name)}
					<li>{model.name}, received <time datetime={model.received.toISOString()}>{model.received.toISOString().replace('T', ' ').replace('Z', ' UTC')}</time></li>
				{/each}
			</ul>
		{/if}
		{@render children?.()}
		{#each shown as { url, facts, error } (url)}
			{#if facts}
				<div data-pack={facts.name}>
					<p>Data pack <code data-testid="pack-name">{facts.name}</code>, manifest SHA-256 <code data-testid="pack-hash">{facts.sha256}</code>. Every file is checked against it before use.</p>
					<PackTrail {facts} />
				</div>
			{:else if error}
				<p class="error" role="alert">The manifest {url} could not be read: {error}</p>
			{:else}
				<p role="status">Reading the manifest…</p>
			{/if}
		{/each}
		{#if recording}
			<p>
				{#if recording.record}
					Run <code data-testid="run-id" data-stored={recording.record.stored}>{recording.record.id}</code>, made in this browser. <a href="{resolve('/runs')}#{recording.record.id}">Open it in the list of runs</a>
				{:else if recording.error}
					<span class="error">The run could not be recorded: {recording.error}</span>
				{:else}
					<span data-testid="not-recorded">These numbers are from a model run that is not recorded yet. That happens once the settings have rested for a moment.</span>
				{/if}
			</p>
			{#if open && recording.record}<RunTrace run={recording.record.id} />{/if}
		{/if}
	</div>
</details>

<style>
	details {
		margin: var(--space-3) 0;
		font-size: var(--text-sm);
	}
	summary {
		width: fit-content;
		cursor: pointer;
	}
	details > div {
		padding: var(--space-1) var(--space-4);
		border-left: 2px solid var(--border);
		overflow-wrap: anywhere;
	}
	p {
		margin: var(--space-2) 0;
	}
</style>
