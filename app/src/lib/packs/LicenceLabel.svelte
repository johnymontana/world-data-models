<!--
	The licence of data on screen, in words: "CC BY-NC 4.0 · non-commercial use only".
	Put it beside the source's name, wherever the data is shown. Pass the whole
	manifest entry, because fields beside the licence can restrict it further:

	<LicenceLabel licence={manifest.sources[0]} source="Berkeley Earth" />
	<LicenceLabel licence={{ licence: 'CC-BY-4.0', service_terms: 'non-commercial' }} source="Open-Meteo" />
-->
<script lang="ts">
	import { describeLicence, licenceString, type LicenceEntry } from './licence';

	interface Props {
		/** The manifest entry, or a bare licence string where there is no entry. */
		licence: string | LicenceEntry;
		/** Whose data it is, for a label read out of its visual context. */
		source?: string;
	}
	let { licence, source }: Props = $props();

	// The tests keep unknown values out of the repository's packs. Should one arrive
	// some other way, say so and keep the page.
	const text = $derived.by(() => {
		try {
			return describeLicence(licence).label;
		} catch {
			return `${licenceString(licence) ?? 'No licence stated'} · not recognised, check its terms`;
		}
	});
</script>

<span class="badge licence"><span class="visually-hidden">Licence{source ? ` of ${source}` : ''}:{' '}</span>{text}</span>

<style>
	/* A badge is one short word; this is a phrase and has to wrap on a phone. */
	.licence {
		white-space: normal;
		color: var(--text-muted);
	}
</style>
