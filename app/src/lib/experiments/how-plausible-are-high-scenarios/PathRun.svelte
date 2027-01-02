<script lang="ts">
	import { LineagePanel, recorder } from '../../lineage';
	import type { NewRun } from '../../session';

	let { label, run }: { label: string; run: NewRun } = $props();
	const writer = recorder();
	const { recording } = writer;

	$effect(() => {
		writer.settle(run, 0);
		return () => writer.hold();
	});
</script>

<div data-stored={$recording.record?.stored}>
	<strong>{label}</strong>
	<LineagePanel of={label} recording={$recording} />
</div>
