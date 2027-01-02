import { createProvider, IntakeError, type AnswerProblem, type Fetch, type ProviderName, type Usage } from '../../../../intake/core/index.mjs';
import { schema } from './actions';
import { instructions, QuestionError, type Model } from './loop';

interface Settings {
	provider: ProviderName;
	model: string;
	key: string;
	fetch: Fetch;
	browser: boolean;
	signal?: AbortSignal;
	onUsage?: (usage: Usage) => void;
}

function publicError(error: unknown, signal?: AbortSignal) {
	if (signal?.aborted) return new QuestionError('stopped');
	if (error instanceof IntakeError && (error.code === 'bad-key' || error.code === 'spend-limit')) return new QuestionError(error.code);
	return new QuestionError('provider');
}

/** One key stays in the provider closure for the lifetime of the question.
 * A refused request ends the question, even before the first token.
 */
export function providerModel({ provider, model, key, fetch, browser, signal, onUsage }: Settings): Model {
	let client: ReturnType<typeof createProvider>;
	try {
		client = createProvider({ provider, key, fetch, browser, signal,
			sleep: async () => { throw new QuestionError('provider'); }
		});
	} catch (error) {
		throw publicError(error, signal);
	}
	if (!/^[\w.:-]{1,100}$/.test(model) || model.includes(key)) throw new QuestionError('provider');

	return {
		name: model,
		async complete(prompt) {
			if (prompt.includes(key)) throw new QuestionError('bad-key');
			let text: string;
			try {
				const reply = await client.call({ model, system: instructions, prompt, schema,
					schemaName: 'explainer_action', maxTokens: 2048, effort: 'medium' });
				onUsage?.(reply.usage);
				text = reply.text;
			} catch (error) {
				if (error instanceof IntakeError && (error as AnswerProblem).usage) onUsage?.((error as AnswerProblem).usage!);
				throw publicError(error, signal);
			}
			try {
				// Check decoded strings too. Never put a reflected credential in the
				// next prompt, a query, the transcript or an error.
				if (text.length > 24000) throw new Error();
				return JSON.parse(text, (field, value) => {
					if (field.includes(key) || (typeof value === 'string' && value.includes(key))) throw new Error();
					return value;
				});
			} catch {
				throw new QuestionError('malformed');
			}
		}
	};
}
