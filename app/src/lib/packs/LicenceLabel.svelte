<!--
	The licence of data on screen, in words: "CC BY-NC 4.0 · non-commercial use only".
	Put it beside the source's name, wherever the data is shown:

	<LicenceLabel licence="CC-BY-NC-4.0" source="Berkeley Earth" />
	<LicenceLabel licence="CC-BY-4.0" nonCommercialService source="Open-Meteo" />
-->
<script lang="ts">
	import { describeLicence, type LicenceContext } from './licence';

	interface Props extends LicenceContext {
		/** The licence string from the manifest. */
		licence: string;
		/** Whose data it is, for a label read out of its visual context. */
		source?: string;
	}
	let { licence, source, unresolvedInputs, nonCommercialService }: Props = $props();

	// The tests keep unknown strings out of the repository's packs. Should one arrive
	// some other way, say so and keep the page.
	const text = $derived.by(() => {
		try {
			return describeLicence(licence, { unresolvedInputs, nonCommercialService }).label;
		} catch {
			return `${licence} · not recognised, check its terms`;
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
