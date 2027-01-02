<!-- One instance per result, mounted only while the settings match the displayed run. -->
<script lang="ts">
	import { LineagePanel, recorder } from '../lineage';
	import type { NewRun } from '../session';

	let { label, run, slider = false }: { label: string; run: NewRun; slider?: boolean } = $props();
	const writer = recorder();
	const { recording } = writer;

	$effect(() => {
		writer.settle(run, slider ? undefined : 0);
		return () => writer.hold();
	});
</script>

<div data-stored={$recording.record?.stored}>
	<strong>{label}</strong>
	<LineagePanel of={label} recording={$recording} />
</div>
