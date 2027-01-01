<!-- The data files an experiment reads, with their attribution and licence, as the packs' manifests state them. -->
<script lang="ts">
	import { asset } from '$app/paths';
	import LicenceLabel from '../packs/LicenceLabel.svelte';
	import type { LicenceEntry } from '../packs/licence';
	import { VerifiedPack } from '../packs/verified';

	type Pack = 'ar6-budgets' | 'emissions-history' | 'observations' | 'scenarios';
	interface Props {
		/** Files by pack, with their paths in the manifest. */
		files: Partial<Record<Pack, string[]>>;
	}
	let { files }: Props = $props();

	type Part = LicenceEntry & { attribution?: string; url?: string };
	type File = Part & { path: string; title: string; citation?: string; sources?: Record<string, Part> };
	interface Row {
		title: string;
		credit: string;
		licence: LicenceEntry;
	}

	const rowsOf = (file: File): Row[] => {
		const inside = Object.values(file.sources ?? {});
		// A file put together from several sources has a licence of its own that only adds theirs up.
		const own = file.licence && inside.length < 2 ? [{ title: file.title, credit: file.attribution ?? file.citation ?? '', licence: file }] : [];
		return [...own, ...inside.filter((s) => s.licence).map((s) => ({ title: `${file.title}, in part`, credit: s.attribution ?? s.url ?? '', licence: s }))];
	};
	const loading = $derived(
		Promise.all(
			(Object.entries(files) as [Pack, string[]][]).map(async ([pack, paths]) => {
				const { manifest } = await VerifiedPack.open<{ files: File[] }>(asset(`model-packs/${pack}/manifest.json`));
				return paths.flatMap((path) => {
					const file = manifest.files.find((f) => f.path === path);
					if (!file) throw new Error(`the pack ${pack} has no ${path}`);
					return rowsOf(file);
				});
			})
		).then((rows) => rows.flat())
	);
</script>

<h2>Data</h2>
{#await loading}
	<p class="status" role="status">Reading where the data come from…</p>
{:then rows}
	<ul data-testid="pack-sources">
		{#each rows as row, i (i)}
			<li>{row.title}. <span class="hint">{row.credit}</span> <LicenceLabel licence={row.licence} source={row.title} /></li>
		{/each}
	</ul>
{:catch err}
	<p class="error" role="alert">The sources could not be read: {err instanceof Error ? err.message : String(err)}</p>
{/await}

<style>
	/* Citations hold long addresses. */
	li {
		overflow-wrap: anywhere;
	}
</style>
