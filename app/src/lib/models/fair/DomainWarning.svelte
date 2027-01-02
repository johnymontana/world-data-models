<!-- Warn once for the run behind the visible results, even while a replacement is running. -->
<script lang="ts">
	import type { FairDomain } from './types';

	type Result = { domain: Pick<FairDomain, 'count' | 'firstYear'>; inputs: { members: { count: number } } };
	let { run, label, identity }: { run: Result; label?: string; identity?: string } = $props();
</script>

{#if run.domain.count > 0}
	{#key identity ?? run.domain}
		<p class="error" role="alert" data-testid="fair-domain">
			<strong>Outside FaIR’s physical range{label ? ` for ${label}` : ''}.</strong>
			{run.domain.count} of {run.inputs.members.count} members leave the model’s range, the first in {run.domain.firstYear}.
			An edit can use up a gas in the model. Each affected member’s warming has no physical meaning from the year it leaves the range.
			The percentile bands still include those members.
		</p>
	{/key}
{/if}
