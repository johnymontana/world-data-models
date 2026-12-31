<script lang="ts">
	import { onMount } from 'svelte';
	import { asset } from '$app/paths';
	import { Constellation, defaultStores, type ConstellationState, type QueryResult } from '../lib/runtime';
	import { engineWasmUrl, spawnStoreHost } from '../lib/runtime/spawn';

	const MIB = 1024 * 1024;
	const MEMORY_BUDGET = 1024 * MIB;

	// The rows the "copy" button moves: scenarios from the reference graph become
	// lightweight references in the user's workspace, joined only by `key`.
	const COPY = {
		from: 'knowledge',
		read: 'MATCH (s:Scenario)-[:IN_SET]->(set:ScenarioSet) RETURN s.key AS key, s.name AS name, s.code AS code, set.key AS scenario_set ORDER BY key',
		to: 'workspace',
		write:
			'UNWIND $rows AS row MERGE (s:ScenarioRef {key: row.key}) SET s.name = row.name, s.code = row.code, s.scenario_set = row.scenario_set, s.copied_from = "knowledge"'
	};

	let constellation: Constellation | undefined;
	let view = $state<ConstellationState>({ stores: [], workers: [], log: [], engineCompileMs: null });
	let booted = $state(false);
	let busy = $state('');
	let notice = $state('');

	let consoleStore = $state('knowledge');
	let cypher = $state('MATCH (s:Scenario)-[:IN_SET]->(set) RETURN set.name AS scenario_set, s.code AS code, s.name AS name ORDER BY scenario_set, code');
	let result = $state<QueryResult | null>(null);
	let queryError = $state('');
	let queryMs = $state(0);

	let victim = $state('reference');
	let failure = $state<'crash' | 'trap' | 'hang'>('crash');

	onMount(() => {
		// `?knowledge=bundle` opens the knowledge store from the prebuilt .rl file
		// instead of seeding it from its pack: the two routes Spike 4 compares.
		const bundled = new URLSearchParams(location.search).get('knowledge') === 'bundle';
		let runtime: Constellation | undefined;
		let stop = () => {};
		void (async () => {
			const bundle = bundled ? await knowledgeBundle() : undefined;
			runtime = new Constellation({
				spawn: spawnStoreHost,
				wasmUrl: engineWasmUrl,
				stores: defaultStores((pack) => asset(`packs/${pack}/manifest.json`), bundle),
				memoryBudgetBytes: MEMORY_BUDGET
			});
			constellation = runtime;
			// A handle for the browser console and for the spike harness.
			(globalThis as { __wdm?: unknown }).__wdm = { constellation: runtime };
			stop = runtime.subscribe((state) => (view = state));
			await runtime.boot();
			booted = true;
		})();
		return () => {
			stop();
			runtime?.dispose();
		};
	});

	/** The bundle's URL and the checksum its build report states. */
	async function knowledgeBundle(): Promise<{ url: string; sha256: string }> {
		const report = (await (await fetch(asset('bundles/knowledge.json'))).json()) as { sha256: string };
		return { url: asset('bundles/knowledge.rl'), sha256: report.sha256 };
	}

	async function act(label: string, task: (runtime: Constellation) => Promise<string>) {
		if (!constellation) return;
		busy = label;
		notice = '';
		try {
			notice = await task(constellation);
		} catch (err) {
			notice = `${label} failed: ${err instanceof Error ? err.message : String(err)}`;
		} finally {
			busy = '';
		}
	}

	const copyRows = () =>
		act('Copy', async (runtime) => {
			const report = await runtime.transfer(COPY);
			return `Copied ${report.rows} rows from knowledge to workspace in ${report.chunks} chunk(s); workspace is now at ${report.bookmark ?? 'the same bookmark'}.`;
		});

	const forkScenario = () =>
		act('Fork', async (runtime) => {
			const fork = await runtime.fork('atlas');
			return `Forked atlas into ${fork.name}: ${fork.nodes} nodes, ${fork.relationships} relationships.`;
		});

	const killWorker = () =>
		act('Kill', async (runtime) => {
			// A hang is only noticed when the watchdog runs out; keep the demo short.
			await runtime.injectFailure(victim, failure, failure === 'hang' ? 3000 : undefined);
			return `Worker "${victim}" was killed (${failure}) and replaced.`;
		});

	const refresh = () =>
		act('Refresh', async (runtime) => {
			await runtime.refresh();
			return 'Counts and memory refreshed.';
		});

	async function runQuery(event: SubmitEvent) {
		event.preventDefault();
		if (!constellation) return;
		queryError = '';
		const start = performance.now();
		try {
			// Typed-in queries get a short leash; the engine ends them and the store stays usable.
			result = await constellation.query(consoleStore, cypher, undefined, { timeoutMs: 10_000 });
		} catch (err) {
			result = null;
			queryError = err instanceof Error ? err.message : String(err);
		}
		queryMs = performance.now() - start;
	}

	const mib = (bytes: number) => (bytes / MIB).toFixed(1);
	// Memory belongs to the worker, not the store: stores in one worker show the same figure.
	const workerMemory = (id: string) => {
		const worker = view.workers.find((w) => w.id === id);
		return worker ? `${mib(worker.wasmBytes)} MiB` : '–';
	};
	const count = (n: number | null) => (n === null ? '–' : n.toLocaleString('en'));
	const cell = (value: unknown) => (typeof value === 'string' ? value : JSON.stringify(value, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)));
	const time = (at: number) => new Date(at).toLocaleTimeString('en-GB');
</script>

<svelte:head>
	<title>Stores · World data models</title>
</svelte:head>

<main>
	<header>
		<h1>Stores</h1>
		<p>
			Every graph database this tab runs, each inside a worker. Nothing leaves the browser: the engine, the data packs
			and the queries are all served from this site and run here.
		</p>
		<p class="status" role="status" data-testid="boot-status">
			{booted ? 'Runtime ready.' : 'Starting the runtime…'}
		</p>
	</header>

	<section aria-labelledby="stores-heading">
		<h2 id="stores-heading">Stores</h2>
		<div class="scroll">
			<table data-testid="stores">
				<thead>
					<tr>
						<th scope="col">Name</th>
						<th scope="col">Kind</th>
						<th scope="col">Worker</th>
						<th scope="col">Status</th>
						<th scope="col" class="num">Nodes</th>
						<th scope="col" class="num">Relationships</th>
						<th scope="col" class="num">Worker memory</th>
						<th scope="col">Last bookmark</th>
					</tr>
				</thead>
				<tbody>
					{#each view.stores as store (store.name)}
						<tr data-store={store.name} data-status={store.status}>
							<th scope="row">{store.name}</th>
							<td>{store.kind}</td>
							<td>{store.worker}</td>
							<td>
								<span class="badge {store.status}">{store.status === 'owned-elsewhere' ? 'owned by another tab' : store.status}</span>
								{#if store.detail}<span class="detail">{store.detail}</span>{/if}
								{#if store.status === 'owned-elsewhere'}
									<button type="button" onclick={() => constellation?.takeOver(store.name)}>Take over here</button>
								{/if}
							</td>
							<td class="num">{count(store.nodes)}</td>
							<td class="num">{count(store.relationships)}</td>
							<td class="num">{workerMemory(store.worker)}</td>
							<td><code>{store.bookmark ?? '–'}</code></td>
						</tr>
					{:else}
						<tr><td colspan="8">No stores yet.</td></tr>
					{/each}
				</tbody>
			</table>
		</div>
	</section>

	<section aria-labelledby="workers-heading">
		<h2 id="workers-heading">Workers</h2>
		<p class="hint">
			All stores in one worker share one WebAssembly memory. It only grows; restarting the worker is how memory is
			given back.
		</p>
		<div class="scroll">
			<table data-testid="workers">
				<thead>
					<tr>
						<th scope="col">Worker</th>
						<th scope="col">Status</th>
						<th scope="col">Wasm memory</th>
						<th scope="col" class="num">Restarts</th>
						<th scope="col">Last failure</th>
					</tr>
				</thead>
				<tbody>
					{#each view.workers as worker (worker.id)}
						<tr data-worker={worker.id} data-status={worker.status} data-restarts={worker.restarts}>
							<th scope="row">{worker.id}</th>
							<td><span class="badge {worker.status}">{worker.status}</span></td>
							<td>
								<meter min="0" max={MEMORY_BUDGET} high={MEMORY_BUDGET * 0.75} value={worker.wasmBytes}
									>{mib(worker.wasmBytes)} MiB</meter
								>
								<span class="num">{mib(worker.wasmBytes)} MiB</span>
							</td>
							<td class="num">{worker.restarts}</td>
							<td>{worker.lastFailure ?? '–'}</td>
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
	</section>

	<section aria-labelledby="actions-heading">
		<h2 id="actions-heading">Try it</h2>
		<div class="actions">
			<button type="button" onclick={copyRows} disabled={!booted || busy !== ''} data-testid="copy">
				Copy sample rows knowledge → workspace
			</button>
			<button type="button" onclick={forkScenario} disabled={!booted || busy !== ''} data-testid="fork">
				Fork scenario
			</button>
			<button type="button" onclick={refresh} disabled={!booted || busy !== ''}>Refresh counts</button>
		</div>
		<fieldset>
			<legend>Kill and restart a worker</legend>
			<label>
				Worker
				<select bind:value={victim} data-testid="victim">
					{#each view.workers as worker (worker.id)}
						<option value={worker.id}>{worker.id}</option>
					{/each}
				</select>
			</label>
			<label>
				How
				<select bind:value={failure} data-testid="failure">
					<option value="crash">uncaught error</option>
					<option value="trap">WebAssembly trap</option>
					<option value="hang">hang (3 s watchdog)</option>
				</select>
			</label>
			<button type="button" onclick={killWorker} disabled={!booted || busy !== ''} data-testid="kill">Kill worker</button>
		</fieldset>
		<p class="status" role="status" data-testid="notice">{busy ? `${busy}…` : notice}</p>
	</section>

	<section aria-labelledby="console-heading">
		<h2 id="console-heading">Cypher console</h2>
		<p class="hint">Read-only: the engine refuses a statement that would write.</p>
		<form onsubmit={runQuery}>
			<label>
				Store
				<select bind:value={consoleStore} data-testid="console-store">
					{#each view.stores as store (store.name)}
						<option value={store.name}>{store.name}</option>
					{/each}
				</select>
			</label>
			<label class="wide">
				Query
				<textarea bind:value={cypher} rows="3" spellcheck="false" data-testid="cypher"></textarea>
			</label>
			<button type="submit" disabled={!booted} data-testid="run">Run</button>
		</form>
		{#if queryError}
			<p class="error" role="alert" data-testid="query-error">{queryError}</p>
		{:else if result}
			<p class="hint" data-testid="query-summary">
				{result.rows.length} row(s) in {queryMs.toFixed(1)} ms ({result.elapsedMs.toFixed(2)} ms in the engine).
			</p>
			<div class="scroll">
				<table data-testid="result">
					<thead>
						<tr>
							{#each result.columns as column (column)}<th scope="col">{column}</th>{/each}
						</tr>
					</thead>
					<tbody>
						{#each result.rows.slice(0, 200) as row, i (i)}
							<tr>
								{#each result.columns as column (column)}<td>{cell(row[column])}</td>{/each}
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
			{#if result.rows.length > 200}<p class="hint">Showing the first 200 rows.</p>{/if}
		{/if}
	</section>

	<section aria-labelledby="log-heading">
		<h2 id="log-heading">Runtime log</h2>
		<ol class="log" role="log" aria-live="polite" data-testid="log">
			{#each view.log.toReversed() as entry (entry.at + entry.message)}
				<li class={entry.level}><time>{time(entry.at)}</time> {entry.message}</li>
			{:else}
				<li>Nothing yet.</li>
			{/each}
		</ol>
	</section>
</main>

<style>
	:global(html) {
		color-scheme: light dark;
		font-family: system-ui, sans-serif;
		line-height: 1.5;
	}
	:global(body) {
		margin: 0;
	}
	main {
		max-width: 70rem;
		margin: 0 auto;
		padding: 1.5rem 1rem 4rem;
	}
	h1 {
		margin: 0 0 0.25rem;
	}
	h2 {
		margin: 2rem 0 0.5rem;
		font-size: 1.15rem;
	}
	.scroll {
		overflow-x: auto;
	}
	table {
		border-collapse: collapse;
		width: 100%;
		font-size: 0.925rem;
	}
	th,
	td {
		text-align: left;
		padding: 0.4rem 0.6rem;
		border-bottom: 1px solid color-mix(in srgb, currentColor 18%, transparent);
		vertical-align: top;
	}
	.num {
		text-align: right;
		font-variant-numeric: tabular-nums;
	}
	.hint,
	.detail {
		color: color-mix(in srgb, currentColor 70%, transparent);
		font-size: 0.9rem;
	}
	.detail {
		display: block;
	}
	.badge {
		display: inline-block;
		padding: 0 0.5rem;
		border-radius: 1rem;
		border: 1px solid currentColor;
		font-size: 0.8rem;
		white-space: nowrap;
	}
	/* Status is always spelled out in text; colour only reinforces it. */
	.badge.ready {
		color: light-dark(#1a6b3a, #7ad79b);
	}
	.badge.failed,
	.badge.lost,
	.error,
	.log .error {
		color: light-dark(#a3231b, #ff9a91);
	}
	.badge.owned-elsewhere,
	.badge.restarting,
	.log .warn {
		color: light-dark(#8a5a00, #f0c060);
	}
	.actions,
	fieldset,
	form {
		display: flex;
		flex-wrap: wrap;
		gap: 0.75rem;
		align-items: end;
	}
	fieldset {
		margin-top: 1rem;
		border: 1px solid color-mix(in srgb, currentColor 25%, transparent);
		border-radius: 0.4rem;
	}
	label {
		display: grid;
		gap: 0.2rem;
		font-size: 0.9rem;
	}
	label.wide {
		flex: 1 1 28rem;
	}
	button,
	select,
	textarea {
		font: inherit;
		padding: 0.35rem 0.7rem;
	}
	textarea {
		font-family: ui-monospace, monospace;
		font-size: 0.875rem;
		width: 100%;
		box-sizing: border-box;
	}
	.status {
		min-height: 1.5rem;
	}
	meter {
		width: 8rem;
		vertical-align: middle;
	}
	.log {
		list-style: none;
		padding: 0;
		margin: 0;
		max-height: 16rem;
		overflow-y: auto;
		font-size: 0.875rem;
	}
	.log time {
		font-variant-numeric: tabular-nums;
		color: color-mix(in srgb, currentColor 60%, transparent);
	}
</style>
