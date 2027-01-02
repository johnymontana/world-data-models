<script lang="ts">
	import { onMount } from 'svelte';
	import { asset } from '$app/paths';
	import { bundleCredits } from '../../lib/runtime/pack';
	import { atlasSpec } from '../../lib/globe/regions';
	import { defaultStores, type Constellation, type ConstellationState, type QueryResult, type StoreInfo } from '../../lib/runtime';
	import { openStore, sharedConstellation, type StandingStore } from '../../lib/runtime/shared';

	const MIB = 1024 * 1024;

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
	/** Counts the console's runs: only the latest may show its answer. */
	let run = 0;

	let victim = $state('reference');
	let failure = $state<'crash' | 'trap' | 'hang'>('crash');

	onMount(() => {
		// `?knowledge=bundle` opens the knowledge store from the prebuilt .rl file
		// instead of seeding it from its pack: the two routes Spike 4 compares.
		const bundled = new URLSearchParams(location.search).get('knowledge') === 'bundle';
		const runtime = sharedConstellation();
		constellation = runtime;
		// A handle for the browser console and for the spike harness.
		((globalThis as { __wdm?: Record<string, unknown> }).__wdm ??= {}).constellation = runtime;
		const stop = runtime.subscribe((state) => (view = state));
		void (async () => {
			const bundle = bundled ? await knowledgeBundle() : undefined;
			const specs = defaultStores((pack) => asset(`packs/${pack}/manifest.json`), bundle);
			// The atlas with outlines and borders, which the warming map needs; the sample pack if that cannot be found.
			const atlas = await atlasSpec().catch(() => undefined);
			await Promise.all(specs.map((spec) => openStore(spec.name as StandingStore, spec.name === 'atlas' ? (atlas ?? spec) : spec)));
			booted = true;
		})();
		// The stores stay open for the other pages.
		return stop;
	});

	/** The bundle's URL and what its build report states, or undefined, with a notice, if the report cannot be read. */
	async function knowledgeBundle() {
		try {
			const url = asset('bundles/knowledge.json');
			const response = await fetch(url);
			if (!response.ok) throw new Error(`HTTP ${response.status}`);
			const report = (await response.json()) as { sha256?: unknown; pack?: unknown };
			if (typeof report.sha256 !== 'string') throw new Error('it states no checksum');
			const pack = bundleCredits(report.pack, 'knowledge');
			return {
				url: asset('bundles/knowledge.rl'),
				sha256: report.sha256,
				placeholder: pack.placeholder === true,
				report: { url, sha256: report.sha256, manifest: pack }
			};
		} catch (err) {
			notice = `The bundle's build report could not be read (${err instanceof Error ? err.message : String(err)}). Opening knowledge from its pack instead.`;
			return undefined;
		}
	}

	const isReady = (name: string) => view.stores.some((s) => s.name === name && s.status === 'ready');
	const isRunning = (id: string) => view.workers.some((w) => w.id === id && w.status === 'ready');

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
			// Not the atlas: a fork copies rows as JSON, which cannot carry its points.
			const fork = await runtime.fork('knowledge');
			return `Forked knowledge into ${fork.name}: ${fork.nodes} nodes, ${fork.relationships} relationships.`;
		});

	const killWorker = () =>
		act('Kill', async (runtime) => {
			// A hang is only noticed when the watchdog runs out; keep the demo short.
			await runtime.injectFailure(victim, failure, failure === 'hang' ? 3000 : undefined);
			const worker = runtime.snapshot().workers.find((w) => w.id === victim);
			if (worker?.status !== 'ready') throw new Error(`worker "${victim}" was not replaced, because it keeps failing. Use its Try again button.`);
			return `Worker "${victim}" was killed (${failure}) and replaced.`;
		});

	const restart = (id: string) =>
		act('Restart', async (runtime) => {
			await runtime.restartWorker(id);
			return `Worker "${id}" was restarted.`;
		});

	const refresh = () =>
		act('Refresh', async (runtime) => {
			await runtime.refresh();
			return 'Counts and memory refreshed.';
		});

	async function runQuery(event: SubmitEvent) {
		event.preventDefault();
		if (!constellation) return;
		const mine = ++run;
		queryError = '';
		const start = performance.now();
		let answer: QueryResult | null = null;
		let failed = '';
		try {
			// Typed-in queries get a short leash; the engine ends them and the store stays usable.
			answer = await constellation.query(consoleStore, cypher, undefined, { timeoutMs: 10_000, bigint: true });
		} catch (err) {
			failed = err instanceof Error ? err.message : String(err);
		}
		// A slower, older run must not replace the answer to this one.
		if (mine !== run) return;
		result = answer;
		queryError = failed;
		queryMs = performance.now() - start;
	}

	const mib = (bytes: number) => (bytes / MIB).toFixed(1);
	// Memory belongs to the worker, not the store: stores in one worker show the same figure.
	const workerMemory = (id: string) => {
		const worker = view.workers.find((w) => w.id === id);
		return worker ? `${mib(worker.wasmBytes)} MiB` : '–';
	};
	const count = (n: number | null) => (n === null ? '–' : n.toLocaleString('en'));
	// An integer beyond 2^53 is a bigint, which JSON.stringify refuses: write its digits, without the quotes of a string.
	const rawJson = (JSON as unknown as { rawJSON?: (text: string) => unknown }).rawJSON ?? ((text: string) => text);
	const cell = (value: unknown) =>
		typeof value === 'string' || typeof value === 'bigint' ? `${value}` : JSON.stringify(value, (_k, v) => (typeof v === 'bigint' ? rawJson(v.toString()) : v));
	const placeholderLabel = (store: StoreInfo) => (store.placeholder === 'unknown' ? 'may contain placeholders' : 'contains placeholders');
	const time = (at: number) => new Date(at).toLocaleTimeString('en-GB');
</script>

<main>
	<header>
		<h1>Stores</h1>
		<p>
			Every graph database this tab runs, each inside a worker. Nothing leaves the browser: the engine, the data packs
			and the queries are all served from this site and run here. Where a store is said to contain
			placeholders, the manifest of its data pack marks some or all of its content as provisional.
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
							<th scope="row">
								{store.name}
								{#if store.placeholder}<span class="badge placeholder">{placeholderLabel(store)}</span>{/if}
							</th>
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
			Stores in one worker share its memory. When reference or workspace exceeds its budget, queued work finishes,
			the worker restarts and the stores reopen. New work waits. A worker holding an in-memory scenario stays open.
		</p>
		<div class="scroll">
			<table data-testid="workers">
				<thead>
					<tr>
						<th scope="col">Worker</th>
						<th scope="col">Status</th>
						<th scope="col">Wasm memory</th>
						<th scope="col" class="num">Restarts</th>
						<th scope="col">Last memory restart</th>
						<th scope="col">Last failure</th>
					</tr>
				</thead>
				<tbody>
					{#each view.workers as worker (worker.id)}
						<tr data-worker={worker.id} data-status={worker.status} data-restarts={worker.restarts}>
							<th scope="row">{worker.id}</th>
							<td>
								<span class="badge {worker.status}">{worker.status}</span>
								{#if worker.status === 'failed'}
									<button type="button" onclick={() => restart(worker.id)} disabled={busy !== ''}>Try again</button>
								{/if}
							</td>
							<td>
								<meter aria-label={`${worker.id} memory`} min="0" max={worker.memoryBudgetBytes} high={worker.memoryBudgetBytes * 0.75} value={worker.wasmBytes}
									>{mib(worker.wasmBytes)} MiB</meter
								>
								<span class="num">{mib(worker.wasmBytes)} MiB of {mib(worker.memoryBudgetBytes)} MiB</span>
							</td>
							<td class="num">{worker.restarts}</td>
							<td data-testid="memory-restart">
								{#if worker.lastMemoryReplacement !== null}
									<time datetime={new Date(worker.lastMemoryReplacement).toISOString()}>{time(worker.lastMemoryReplacement)}</time>
									after exceeding the budget
								{:else}
									–
								{/if}
							</td>
							<td>{worker.lastFailure ?? '–'}</td>
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
	</section>

	<section aria-labelledby="actions-heading">
		<h2 id="actions-heading">Try it</h2>
		<div class="controls">
			<button type="button" onclick={copyRows} disabled={!isReady(COPY.from) || !isReady(COPY.to) || busy !== ''} data-testid="copy">
				Copy sample rows knowledge → workspace
			</button>
			<button type="button" onclick={forkScenario} disabled={!isReady('knowledge') || busy !== ''} data-testid="fork">
				Fork scenario
			</button>
			<button type="button" onclick={refresh} disabled={busy !== ''}>Refresh counts</button>
		</div>
		<fieldset class="controls">
			<legend>Kill and restart a worker</legend>
			<label class="field">
				Worker
				<select bind:value={victim} data-testid="victim">
					{#each view.workers as worker (worker.id)}
						<option value={worker.id}>{worker.id}</option>
					{/each}
				</select>
			</label>
			<label class="field">
				How
				<select bind:value={failure} data-testid="failure">
					<option value="crash">uncaught error</option>
					<option value="trap">WebAssembly trap</option>
					<option value="hang">hang (3 s watchdog)</option>
				</select>
			</label>
			<button type="button" onclick={killWorker} disabled={!isRunning(victim) || busy !== ''} data-testid="kill">Kill worker</button>
		</fieldset>
		<p class="status" role="status" data-testid="notice">{busy ? `${busy}…` : notice}</p>
	</section>

	<section aria-labelledby="console-heading">
		<h2 id="console-heading">Cypher console</h2>
		<p class="hint">Read-only: the engine refuses a statement that would write.</p>
		<form class="controls" onsubmit={runQuery}>
			<label class="field">
				Store
				<select bind:value={consoleStore} data-testid="console-store">
					{#each view.stores as store (store.name)}
						<option value={store.name}>{store.name}{store.placeholder ? ` (${placeholderLabel(store)})` : ''}</option>
					{/each}
				</select>
			</label>
			<label class="field wide">
				Query
				<textarea bind:value={cypher} rows="3" spellcheck="false" data-testid="cypher"></textarea>
			</label>
			<button type="submit" disabled={!isReady(consoleStore)} data-testid="run">Run</button>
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
		<div role="log" aria-labelledby="log-heading" aria-live="polite" data-testid="log">
			<ol class="log">
				{#each view.log.toReversed() as entry (entry.at + entry.message)}
					<li class={entry.level}><time>{time(entry.at)}</time> {entry.message}</li>
				{:else}
					<li>Nothing yet.</li>
				{/each}
			</ol>
		</div>
	</section>
</main>

<style>
	.detail {
		display: block;
		color: var(--text-muted);
		font-size: var(--text-sm);
	}
	.badge.ready {
		color: var(--good);
	}
	.badge.failed,
	.badge.lost,
	.log .error {
		color: var(--critical);
	}
	.badge.owned-elsewhere,
	.badge.restarting,
	.badge.placeholder,
	.log .warn {
		color: var(--warning);
	}
	fieldset {
		margin-top: var(--space-4);
		border: 1px solid var(--border);
		border-radius: var(--radius);
	}
	.wide {
		flex: 1 1 28rem;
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
		font-size: var(--text-sm);
	}
	.log time {
		font-variant-numeric: tabular-nums;
		color: var(--text-muted);
	}
</style>
