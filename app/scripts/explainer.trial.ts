import { test } from 'vitest';
import { graph } from '../src/lib/explainer/graph.fixture';
import { ask } from '../src/lib/explainer/loop';
import { providerModel } from '../src/lib/explainer/provider';
import { questions } from '../src/lib/explainer/questions';
import { MODELS } from '../../intake/core/index.mjs';

test('public graph question set for manual scoring', async () => {
	const provider = process.env.EXPLAINER_PROVIDER;
	if (provider !== 'openai' && provider !== 'anthropic' && provider !== 'scripted')
		throw new Error('Select one provider for the trial');
	// The worker rig serves only the graph and the engine, even in a live trial.
	const request = globalThis.fetch;
	const db = await graph();
	let input = 0, output = 0;
	try {
		for (const { question, cypher, answer, citations } of questions) {
			let first = true;
			const model = provider === 'scripted' ? {
				name: 'scripted',
				async complete() {
					const action = first ? { tool: 'query', store: 'knowledge', cypher } : { tool: 'answer', text: answer, citations };
					first = false;
					return { action };
				}
			} : providerModel({
				provider, model: MODELS[provider].check.fallback, browser: false, fetch: request,
				key: process.env.EXPLAINER_TRIAL_KEY ?? '',
				onUsage(usage) { input += usage.input_tokens; output += usage.output_tokens; }
			});
			const result = await ask({ model, question, db });
			// One JSON line per answer. Escape workflow command prefixes in untrusted text.
			const line = JSON.stringify({ model: model.name, question, expected: answer, actual: result.text,
				unsupported: result.unsupported, citations: result.citations });
			process.stdout.write(line.replaceAll('#', '\\u0023').replaceAll('::', '\\u003a\\u003a') + "\n");
		}
	} finally {
		db.dispose();
		process.stdout.write(JSON.stringify({ input, output }) + "\n");
	}
}, 15 * 60_000);
