<script lang="ts">
	import { onMount, tick } from 'svelte';
	import { resolve } from '$app/paths';
	import { sourceLabel, type Entry, type Impact } from '../../../../knowledge/core/index.mjs';
	import type { IntakeResult, ProviderName } from '../../../../intake/core/index.mjs';
	import { ImportRefused, library, referenceEntries, type Stored } from '../../lib/library';
	import { writeAddress } from '../../lib/knowledge/address';
	import LicenceLabel from '../../lib/packs/LicenceLabel.svelte';
	import { messages, tokenSummary } from '../../lib/import/messages';
	import type { Start, WorkerIn, WorkerOut } from '../../lib/import/worker-api';
	import { reviewedLabel, selection } from '../../lib/import/selection';
	import Preview from '../../lib/import/Preview.svelte';

	type Step = 'form' | 'running' | 'confirm' | 'preview' | 'saved' | 'error';
	let step = $state<Step>('form');
	let note = $state('');
	let choice = $state('anthropic');
	const extract = $derived<ProviderName>(choice.startsWith('anthropic') ? 'anthropic' : 'openai');
	const both = $derived(choice.includes('+'));
	let submitted = $state.raw<{ extractor: string; checker: string }>();
	let firstKey = $state<HTMLInputElement>()!;
	let otherKey = $state<HTMLInputElement>()!;
	let doi = $state<HTMLInputElement>()!;
	let pasted = $state<HTMLTextAreaElement>()!;
	let file = $state<HTMLInputElement>()!;
	let heading = $state<HTMLHeadingElement>()!;
	let worker: Worker | undefined;
	let generation = 0;
	let snapshot: Stored[] = [];
	let shared: Entry[] = [];
	let confirmation = $state.raw<Extract<WorkerOut, { type: 'confirm' }>>();
	let result = $state.raw<IntakeResult>();
	let selected = $state<string[]>([]);
	let saved = $state.raw<Entry[]>([]);
	let saving = $state(false);
	let preparing = $state(false);
	let stopping = $state(false);
	let impact = $state.raw<Impact>();
	let comparing = $state(false);

	function go(to: Step, text = '') {
		step = to;
		note = text;
		void tick().then(() => heading?.focus());
	}

	function clear() {
		generation++;
		worker?.terminate();
		worker = undefined;
		if (firstKey) firstKey.value = '';
		if (otherKey) otherKey.value = '';
		stopping = preparing = false;
	}

	function reset(message = '') {
		clear();
		result = confirmation = undefined;
		choice = 'anthropic';
		submitted = undefined;
		shared = [];
		snapshot = [];
		saved = [];
		selected = [];
		go('form', message);
	}

	onMount(() => {
		const leave = () => reset();
		window.addEventListener('pagehide', leave);
		return () => {
			window.removeEventListener('pagehide', leave);
			clear();
		};
	});

	function fail(message: string) {
		clear();
		go('error', message);
	}

	function receive(reply: WorkerOut) {
		if (reply.type === 'stopped') return reset('Stopped. Nothing was saved.');
		if (stopping) return;
		switch (reply.type) {
			case 'progress':
				note = reply.progress.message;
				return;
			case 'confirm':
				confirmation = reply;
				return go('confirm');
			case 'done': {
				clear();
				const r = reply.result;
				result = r;
				if (r.status === 'entries' && r.entries && r.provenance) {
					selected = (r.claims ?? []).map((c) => c.id);
					return go('preview');
				}
				const code = r.status === 'known' || r.status === 'notice' || r.status === 'retracted' ? r.status : undefined;
				return go('error', messages[code ?? r.error?.code ?? 'bad-response']);
			}
			case 'failed':
				return fail('The importer could not finish. Nothing was saved.');
		}
	}

	async function start(event: SubmitEvent) {
		event.preventDefault();
		if (preparing || step !== 'form') return;
		if (!firstKey.value.trim() || (both && !otherKey?.value.trim())) {
			note = 'Enter a key for each provider you selected.';
			(!firstKey.value.trim() ? firstKey : otherKey)?.focus();
			return;
		}
		if (file.files?.length && pasted.value.trim()) {
			note = 'Use either the file or the pasted text.';
			file.focus();
			return;
		}
		const current = ++generation;
		preparing = true;
		note = 'Checking the shared graph and your library…';
		try {
			const [reference, rows] = await Promise.all([referenceEntries(), library().snapshot()]);
			if (generation !== current) return;
			snapshot = rows;
			shared = reference.entries;
			const groups: Record<string, string[]> = Object.create(null);
			for (const { source_id, entry } of rows) (groups[source_id] ??= []).push(entry.id);
			const task = new Worker(new URL('../../lib/import/intake.worker.ts', import.meta.url), { type: 'module', name: 'paper-intake' });
			worker = task;
			task.onmessage = ({ data }: MessageEvent<WorkerOut>) => {
				if (generation === current) receive(data);
			};
			task.onerror = task.onmessageerror = (event: Event) => {
				event.preventDefault();
				if (generation === current) fail('The paper worker stopped unexpectedly. Nothing was saved.');
			};
			// Neither password is bound to component state. Hand the values straight
			// to this one worker and clear the controls in the same turn.
			const upload = file.files?.[0];
			const extractor = extract === 'openai' ? 'OpenAI' : 'Anthropic';
			const checker = both ? (extract === 'openai' ? 'Anthropic' : 'OpenAI') : extractor;
			submitted = { extractor, checker };
			task.postMessage({
				type: 'start', doi: doi.value, extract,
				keys: { [extract]: firstKey.value.trim(), ...(both && { [extract === 'anthropic' ? 'openai' : 'anthropic']: otherKey!.value.trim() }) },
				...(upload ? { file: upload } : pasted.value.trim() ? { text: { text: pasted.value } } : {}),
				reference, library: rows.map((r) => r.entry), groups
			} satisfies Start);
			firstKey.value = '';
			if (otherKey) otherKey.value = '';
			preparing = false;
			go('running', 'Looking up the DOI…');
		} catch {
			if (generation === current) fail('Could not open the shared entries, the library or the importer. Close any other tab holding your library and check that the site is available.');
		}
	}

	function stop() {
		if (!worker) return reset('Stopped. Nothing was saved.');
		const current = generation;
		stopping = true;
		note = 'Stopping…';
		worker.postMessage({ type: 'stop' } satisfies WorkerIn);
		// Abort the active fetch first. A CPU-bound worker might not receive Stop.
		setTimeout(() => {
			if (current === generation) reset('Stopped. Nothing was saved.');
		}, 1000);
	}

	function confirm() {
		worker!.postMessage({ type: 'confirm', accept: true } satisfies WorkerIn);
		go('running', 'Reading the available text…');
	}

	// After a drop the change being considered is smaller than the one in the
	// original report. Do the new comparison off the main thread too.
	$effect(() => {
		impact = undefined;
		comparing = false;
		if (step !== 'preview' || !result?.entries || selected.length === (result.claims?.length ?? 0)) return;
		const ids = new Set(selected);
		const entries = result.entries.filter((e) => e.type !== 'Claim' || ids.has(e.id));
		const before = [...shared, ...snapshot.filter((s) => s.source_id !== confirmation?.replaces).map((s) => s.entry)];
		comparing = true;
		const compare = new Worker(new URL('../../lib/import/impact.worker.ts', import.meta.url), { type: 'module' });
		compare.onmessage = ({ data }: MessageEvent<Impact>) => {
			impact = data;
			comparing = false;
		};
		compare.onerror = () => fail('Could not compare the selected entries. Nothing was saved.');
		compare.postMessage({ before, entries });
		return () => compare.terminate();
	});

	async function keep() {
		if (saving || comparing || step !== 'preview' || !result) return;
		saving = true;
		note = 'Checking the selected entries and saving them together…';
		try {
			const { entries, provenance, each } = selection(result, selected);
			const report = await library().import(entries, provenance, { each, preview: snapshot });
			saved = entries;
			go('saved', report.replaced ? 'Replaced the previous import in this browser.' : 'Saved in this browser.');
		} catch (err) {
			fail(err instanceof ImportRefused ? err.message : 'Could not confirm the write. Check your library in Knowledge before importing again.');
		} finally {
			saving = false;
		}
	}
</script>

<main>
	<h1>Import a paper</h1>
	<p>
		Choose claims to keep in this browser’s library beside the shared knowledge graph.
		No person at the project reviews these imports. Models can make mistakes. Figures and supplements are left out.
	</p>
	<p role="status" data-testid="progress">{step === 'error' ? '' : note}</p>
	{#if step === 'form'}
		<h2 bind:this={heading} tabindex="-1" data-testid="form">Choose a provider and a paper</h2>
		<form class="panel" autocomplete="off" onsubmit={start}>
			<fieldset disabled={preparing}>
				<legend>Provider</legend>
				<p class="hint">
					Use a key with a spending limit. The importer passes it to a worker for this import only.
					The worker sends it only to its provider and closes before you save anything. We ask the browser not to save it.
				</p>
				<label>Extract and check with
					<select data-testid="provider" bind:value={choice}>
						<option value="anthropic">Anthropic</option>
						<option value="openai">OpenAI</option>
						<option value="anthropic+openai">Anthropic, checked by OpenAI</option>
						<option value="openai+anthropic">OpenAI, checked by Anthropic</option>
					</select>
				</label>
				{#key choice}
					<label>{extract === 'openai' ? 'OpenAI' : 'Anthropic'} API key
						<input data-testid={extract} bind:this={firstKey} type="password" autocomplete="off" required spellcheck="false" />
					</label>
					{#if both}
						<label>{extract === 'openai' ? 'Anthropic' : 'OpenAI'} API key for the check
							<input data-testid={extract === 'openai' ? 'anthropic' : 'openai'} bind:this={otherKey} type="password" autocomplete="off" required spellcheck="false" />
						</label>
					{/if}
				{/key}
			</fieldset>

			<fieldset disabled={preparing}>
				<legend>Paper</legend>
				<label>DOI or doi.org link
					<input data-testid="doi" bind:this={doi} required spellcheck="false" autocapitalize="none" />
				</label>
				<p class="hint">
					If you have permission to share the text with the provider, paste it or choose a file. Include the title and DOI.
					Otherwise the importer uses the registry abstract if available. It does not fetch a publisher’s page.
				</p>
				<label>Paste the paper (optional)
					<textarea data-testid="text" rows="5" bind:this={pasted} spellcheck="false"></textarea>
				</label>
				<label>Or choose HTML, XML or plain text (optional)
					<input data-testid="file" type="file" bind:this={file} accept=".html,.htm,.xml,.txt" />
				</label>
			</fieldset>
			<p>
				Looking up the source can send the DOI to Crossref, DataCite and OpenAlex.
				You can check the source and stop before a provider is contacted.
			</p>
			<button type="submit" data-testid="start" disabled={preparing}>Look up source</button>
			{#if preparing}<button type="button" onclick={stop}>Stop</button>{/if}
		</form>
	{:else if step === 'confirm' && confirmation && submitted}
		{const source = $derived(confirmation.source)}
		<h2 bind:this={heading} tabindex="-1" data-testid="confirm">Is this the right source?</h2>
		<h3>{source.title}</h3>
		<p>{sourceLabel(source)} · {source.year} · {source.registry} · <code>{source.doi}</code></p>
		{#if source.container}<p>{source.container}</p>{/if}
		{#if source.peer_review_basis}<p>{source.peer_review_basis}</p>{/if}
		<p>Peer reviewed · {source.peer_reviewed} <LicenceLabel licence={source} source={source.title} /></p>
		{#each source.corrections as correction}
			<p><strong>{String(correction.type).replaceAll('_', ' ')}</strong> {correction.doi ?? ''} {correction.date ?? ''}. The text may predate this notice.</p>
		{/each}
		{#if confirmation.replaces}
			<p data-testid="replace"><strong>This paper is already in your library.</strong> Keeping a new import will replace the previous entries for this paper.</p>
		{/if}
		{#if confirmation.doubts.length || source.notes.length}
			<h3>Check before continuing</h3>
			<ul>{#each [...confirmation.doubts, ...source.notes] as concern}<li>{concern}</li>{/each}</ul>
		{/if}
		<p data-testid="consent">
			Continuing can incur charges. {submitted.extractor} can receive the paper text, subjects and
			existing claims, including those in your library. {submitted.checker}
			checks the proposed claims against passages from the paper. Provider retention terms apply.
			Stopping cannot undo a request already sent.
		</p>
		<button data-testid="accept" onclick={confirm}>Read and check</button>
		<button onclick={stop}>Stop</button>
	{:else if step === 'running'}
		<h2 bind:this={heading} tabindex="-1" data-testid="running">Import in progress</h2>
		<button onclick={stop} disabled={stopping} data-testid="stop">Stop</button>
	{:else if step === 'preview' && result}
		<h2 bind:this={heading} tabindex="-1" data-testid="preview">Review the proposed entries</h2>
		{#if confirmation?.replaces}
			<p>Keeping these replaces this paper’s earlier import, including any claims you leave out below.</p>
		{/if}
		<fieldset disabled={saving}>
			<legend>Choose claims to save with the source</legend>
			<Preview result={comparing || impact ? { ...result, impact } : result} bind:selected />
		</fieldset>
		{#if comparing}<p role="status">Comparing your selection with the graph…</p>{/if}
		<button data-testid="keep" onclick={keep} disabled={saving || comparing}>{confirmation?.replaces ? 'Replace previous import' : 'Keep in this browser'}</button>
		<button data-testid="discard" onclick={() => reset('Discarded. Nothing was saved.')} disabled={saving}>Discard</button>
	{:else if step === 'saved'}
		<h2 bind:this={heading} tabindex="-1" data-testid="saved">In your library</h2>
		<ul>
			{#each saved as entry (entry.id)}
				<li data-saved={entry.id}>
					<a href={resolve('/knowledge') + writeAddress({ id: entry.id, store: 'library' })}>
						{entry.type === 'Source' ? entry.title : entry.type === 'Claim' ? entry.statement : entry.id}
					</a>
					<p class="hint">{reviewedLabel(entry, saved)}</p>
				</li>
			{/each}
		</ul>
		<button data-testid="again" onclick={() => reset()}>Import another paper</button>
	{:else}
		<h2 bind:this={heading} tabindex="-1" data-testid="error">Import stopped</h2>
		<p role="alert" class="error">{note}</p>
		{#if result?.models}<p>{tokenSummary(result)}</p>{/if}
		<button data-testid="again" onclick={() => reset()}>Start again</button>
	{/if}
</main>

<style>
	main { overflow-wrap: anywhere; }
	fieldset { min-width: 0; margin-bottom: var(--space-4); }
	label { display: grid; gap: var(--space-1); margin-bottom: var(--space-3); }
	input, select, textarea { width: 100%; min-width: 0; max-width: 36rem; }
	textarea { font: inherit; color: inherit; background: var(--surface); }
</style>
