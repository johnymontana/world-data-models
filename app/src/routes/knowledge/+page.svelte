<script lang="ts">
	import { onMount, tick } from 'svelte';
	import { afterNavigate, goto } from '$app/navigation';
	import { asset, resolve } from '$app/paths';
	import { page } from '$app/state';
	import { readAddress, writeAddress, type Address } from '../../lib/knowledge/address';
	import EntryLink from '../../lib/knowledge/EntryLink.svelte';
	import EntryView from '../../lib/knowledge/EntryView.svelte';
	import { watchLibrary, type LibraryState } from '../../lib/knowledge/library-state';
	import { LIBRARY_LABEL, TYPE_NAMES } from '../../lib/knowledge/present';
	import { ENTRY_TYPES, KnowledgeQueries, type Asked, type EntryDetail, type Item, type TypeCount } from '../../lib/knowledge/queries';
	import Statements from '../../lib/knowledge/Statements.svelte';
	import LicenceLabel from '../../lib/packs/LicenceLabel.svelte';
	import { VerifiedPack } from '../../lib/packs/verified';
	import type { PackManifest } from '../../lib/runtime';
	import { openStore, sharedConstellation } from '../../lib/runtime/shared';

	/** What is on screen. It stays until the next view has been read, so it carries the address it is for. */
	type View = { address: Address; asked: Asked[] } & (
		| { kind: 'start'; counts: TypeCount[]; questions: Item[] }
		| { kind: 'list'; items: Item[] }
		| { kind: 'entry'; entry: EntryDetail | null }
	);

	const address = $derived(readAddress(page.url.searchParams));
	/** The `knowledge` store can be asked. */
	let opened = $state(false);
	/** Null until it was looked for. */
	let library = $state.raw<LibraryState | null>(null);
	let view = $state.raw<View | null>(null);
	let error = $state('');
	let manifest = $state.raw<PackManifest | null>(null);
	let text = $state('');
	let type = $state('');
	let main = $state<HTMLElement>();
	/** Counts the views asked for: only the latest may be shown. */
	let run = 0;
	/** A link was followed: focus goes to the heading of what it opened. */
	let followed = false;

	const reader = { query: (...args: Parameters<ReturnType<typeof sharedConstellation>['query']>) => sharedConstellation().query(...args) };
	const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

	const watch = watchLibrary(sharedConstellation(), () => openStore('library'), (state) => void showLibrary(state));

	onMount(() => {
		void start();
		VerifiedPack.open<PackManifest>(asset('packs/knowledge/manifest.json')).then(
			(pack) => (manifest = pack.manifest),
			// The store reads the same file and says so if it cannot.
			() => {}
		);
		return watch.stop;
	});

	/** Open the stores, or open them again. */
	async function start() {
		error = '';
		opened = false;
		try {
			const [knowledge] = await Promise.all([openStore('knowledge'), watch.look()]);
			if (knowledge.status !== 'ready') await sharedConstellation().restartWorker(knowledge.worker);
			if (knowledge.status !== 'ready') throw new Error(knowledge.detail);
			opened = true;
		} catch (err) {
			error = `The knowledge graph could not be opened: ${message(err)}`;
		}
	}

	/** The switch or the note changes, on request or because another tab let go of the library. What is on screen stays until it was read again. */
	async function showLibrary(state: LibraryState) {
		const focused = document.activeElement;
		library = state;
		await tick();
		// If the control that had the focus is gone, the one that took its place gets it.
		if (focused && !focused.isConnected) main?.querySelector<HTMLElement>('[data-testid=hide-library], [data-testid=library-note] button, [data-focus]')?.focus();
	}

	let lookingAgain = $state(false);

	async function lookAgain() {
		if (lookingAgain) return;
		lookingAgain = true;
		await watch.look();
		lookingAgain = false;
	}

	$effect(() => {
		if (opened && library) void show(address, library.status === 'ready' && !address.hideLibrary);
	});

	async function show(wanted: Address, withLibrary: boolean) {
		const mine = ++run;
		const queries = new KnowledgeQueries(reader, withLibrary);
		const base = { address: wanted, asked: queries.asked };
		let next: View | null = null;
		let failed = '';
		try {
			if (wanted.id) next = { ...base, kind: 'entry', entry: await queries.entry(wanted.id, wanted.store) };
			else if (wanted.q) next = { ...base, kind: 'list', items: await queries.search(wanted.q, wanted.type) };
			else if (wanted.type) next = { ...base, kind: 'list', items: await queries.list(wanted.type) };
			else {
				const [counts, questions] = await Promise.all([queries.counts(), queries.list('OpenQuestion')]);
				next = { ...base, kind: 'start', counts, questions };
			}
		} catch (err) {
			failed = `The entries could not be read: ${message(err)}`;
		}
		if (mine !== run) return;
		view = next;
		error = failed;
		await tick();
		focusHeading();
	}

	// The form follows the address, also when it changes by going back.
	$effect(() => {
		text = address.q ?? '';
		type = address.type ?? '';
	});

	afterNavigate((navigation) => {
		// Someone who comes from another page to the start view begins at its top, like on any page.
		const within = navigation.from?.route.id === navigation.to?.route.id;
		followed = (navigation.type === 'link' || navigation.type === 'popstate') && (within || writeAddress(address) !== '');
		focusHeading();
	});

	/** Runs when the address has changed and when the view has: whichever is later moves the focus. */
	function focusHeading() {
		if (!followed || view?.address !== address) return;
		followed = false;
		main?.querySelector<HTMLElement>('[data-focus]')?.focus();
	}

	const to = (next: Address) => `${resolve('/knowledge')}${writeAddress(next)}`;
	/** Links keep the choice to hide the library, except one that leads into it. */
	const href = (next: Address) => to({ hideLibrary: address.hideLibrary && next.store !== 'library', ...next });

	function search(event: SubmitEvent) {
		event.preventDefault();
		void goto(href(readAddress(new URLSearchParams({ q: text, type }))), { reset: false });
	}
	const toggle = (event: Event & { currentTarget: HTMLInputElement }) =>
		void goto(to({ ...address, hideLibrary: event.currentTarget.checked }), { reset: false, replace: true });

	const entries = (n: number) => `${n} ${n === 1 ? 'entry' : 'entries'}`;
	const byType = (items: Item[]) => ENTRY_TYPES.map((t) => ({ type: t, items: items.filter((item) => item.type === t) })).filter((g) => g.items.length > 0);
	const heading = ({ q, type: t }: Address) => (q ? `Results for “${q}”${t ? ` in ${TYPE_NAMES[t].many.toLowerCase()}` : ''}` : t ? TYPE_NAMES[t].many : '');
	const localCount = (items: Item[]) => items.filter((item) => item.origin === 'library').length;
	const libraryNote = $derived.by(() => {
		if (library?.status === 'elsewhere') return 'another tab has your library open, and only one can. Close that tab, and they appear here.';
		return library?.status === 'failed' ? `your library could not be opened (${library.detail}).` : '';
	});
	const status = $derived.by(() => {
		if (error) return '';
		if (!view) return 'Opening the knowledge graph…';
		if (view.kind !== 'list') return '';
		const mine = localCount(view.items);
		return `${entries(view.items.length)}${mine ? `, ${mine} of them imported by you` : ''}.`;
	});
</script>

<main bind:this={main}>
	<h1>Knowledge</h1>
	<p>
		What this project’s reviewed graph says about the climate: each claim with its source, its date and how sure it is. Assessed values come
		first. Later results stand beside them as claims of their own and are never merged into one number.
	</p>

	<form class="controls" role="search" onsubmit={search}>
		<label class="field grow">
			Search all entries
			<input type="search" bind:value={text} data-testid="search" />
		</label>
		<label class="field">
			Kind
			<select bind:value={type} data-testid="type">
				<option value="">All kinds</option>
				{#each ENTRY_TYPES as t (t)}<option value={t}>{TYPE_NAMES[t].many}</option>{/each}
			</select>
		</label>
		<button type="submit" class="primary">Search</button>
		{#if address.id || address.q || address.type}<a href={href({})}>Open questions and all kinds</a>{/if}
	</form>

	{#if library?.status === 'ready'}
		<label class="switch">
			<input type="checkbox" checked={address.hideLibrary ?? false} onchange={toggle} data-testid="hide-library" />
			Hide the entries I imported
		</label>
	{:else if libraryNote}
		<p class="hint" data-testid="library-note">
			The entries you imported are not shown: {libraryNote}
			<button type="button" onclick={lookAgain} aria-disabled={lookingAgain}>{lookingAgain ? 'Looking…' : 'Look again'}</button>
		</p>
	{/if}

	<p class="status" role="status" data-testid="status">{status}</p>
	{#if error}
		<p class="error" role="alert">{error}</p>
		<button type="button" onclick={start}>Try again</button>
	{:else if view?.kind === 'start'}
		<section aria-labelledby="questions">
			<h2 id="questions" tabindex="-1" data-focus>Open questions</h2>
			<ul data-testid="questions">
				{#each view.questions as item (item.origin + item.id)}<EntryLink {item} {href} />{/each}
			</ul>
		</section>
		<section aria-labelledby="kinds">
			<h2 id="kinds">All entries by kind</h2>
			<ul data-testid="counts">
				{#each view.counts as { type: t, knowledge, library: mine } (t)}
					<li data-type={t}>
						<a href={href({ type: t })}>{TYPE_NAMES[t].many}</a>: <span data-testid="count">{knowledge + mine}</span>{#if mine}, {mine} of them imported by you{/if}
					</li>
				{/each}
			</ul>
		</section>
	{:else if view?.kind === 'list'}
		<h2 tabindex="-1" data-focus>{heading(view.address)}</h2>
		{#each byType(view.items) as group (group.type)}
			{#if !view.address.type}<h3>{TYPE_NAMES[group.type].many} ({group.items.length})</h3>{/if}
			<ul data-testid="results">
				{#each group.items as item (item.origin + item.id)}<EntryLink {item} {href} />{/each}
			</ul>
		{:else}
			<p>Nothing matches. Every word has to occur in the same entry, and a claim’s source is an entry of its own. Try fewer words or all kinds.</p>
		{/each}
	{:else if view?.kind === 'entry'}
		{#if view.entry}
			<EntryView entry={view.entry} {href} />
		{:else}
			<h2 tabindex="-1" data-focus>No such entry</h2>
			<p data-testid="unknown">
				There is no entry with the id <code>{view.address.id}</code>{view.address.hideLibrary && library?.status === 'ready' ? ' in the shared graph. The entries you imported are hidden' : ''}.
				It may be misspelt, or from another version of the graph. Search for it above.
			</p>
		{/if}
	{/if}

	{#if view && !error}<Statements asked={view.asked} />{/if}

	<h2>About these entries</h2>
	<p>
		Statements are in the project’s own words and leave out most of what a source says: follow the link to the source for the rest. The graph is
		a selection, not a full account of the field, and two results side by side are not always independent.
		{#if library?.status === 'ready'}Entries marked “{LIBRARY_LABEL}” are in this browser only. A program read them from a paper you chose.{/if}
	</p>
	{#if manifest}
		<p class="hint">{manifest.title}, version of {manifest.built}. <LicenceLabel licence={manifest} source={manifest.title} /></p>
	{/if}
</main>

<style>
	.grow {
		flex: 1 1 18rem;
	}
	.grow input {
		padding: 0.35rem 0.7rem;
		border: 1px solid var(--border-control);
		border-radius: var(--radius);
		background: var(--surface);
		color: var(--text);
	}
	.switch {
		display: block;
		margin-top: var(--space-3);
	}
	h3 {
		margin: var(--space-4) 0 var(--space-2);
		font-size: var(--text-md);
	}
	ul {
		padding-left: var(--space-4);
	}
</style>
