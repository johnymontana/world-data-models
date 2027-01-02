import type { IntakeResult, StopCode } from '../../../../intake/core/index.mjs';

// Use the code alone. A response body or an exception from a request does not belong on the page.
export const messages: Record<StopCode | 'known' | 'retracted' | 'notice', string> = {
	'bad-doi': 'Enter a DOI or a doi.org link.',
	'no-metadata': 'The registries have no usable record for this DOI. Check the DOI and its version.',
	'metadata-unavailable': 'A registry could not be reached. Try looking up the DOI again later.',
	'wrong-text': 'The importer could not read the text or match it to this work. Check the format, title, DOI and version.',
	'model-output': 'The model returned an answer in the wrong format. No entries could be made.',
	'not-grounded': 'Too many claims failed the checks against the text. None can be kept.',
	'not-valid': 'The proposed entries failed the knowledge graph’s validation rules. Nothing was saved.',
	declined: 'You declined the source. No model was called.',
	'waiting-for-answer': 'The import is waiting for a model answer from a file.',
	'bad-key': 'The provider rejected the key. Check that it belongs to the chosen provider and is still active.',
	'no-access': 'This key does not have permission to use the requested model or API.',
	'no-model': 'The requested model is unavailable to this account. Check which models your key can use.',
	'browser-blocked': 'Your organisation blocks requests from a browser. Ask its administrator about browser access.',
	'context-too-long': 'The text is too long for this model. Try importing just the abstract.',
	'rate-limited': 'The provider’s request limit is still in effect. Wait before trying again.',
	'spend-limit': 'The account has reached a spending limit or run out of credit. Check billing with the provider.',
	overloaded: 'The provider is busy or having trouble. Try again later.',
	refused: 'The model declined to answer the request.',
	truncated: 'The model’s answer ended before it was complete.',
	'bad-request': 'The provider rejected the request. Check that your account supports this type of request.',
	'bad-response': 'The provider sent a response the importer could not understand.',
	network: 'The request or its reply was interrupted. Check your connection before trying again.',
	known: 'This work is already in the shared knowledge graph.',
	retracted: 'This work was retracted or withdrawn. It cannot be imported.',
	notice: 'This DOI identifies a notice about another work. Use the DOI of the work itself.'
};

/** Count every answer, including retries and partial replies, even on a failed import. */
export function tokenSummary(result: IntakeResult): string {
	const calls = result.models?.calls ?? [];
	if (!calls.length) return 'No model answers were requested.';
	const answers = calls.flatMap((call) => call.usage);
	if (!answers.length) return 'No token counts were reported.';
	const input = answers.reduce((sum, answer) => sum + answer.input_tokens, 0);
	const output = answers.reduce((sum, answer) => sum + answer.output_tokens, 0);
	const total = `Reported tokens · ${input} input · ${output} output · ${input + output} total.`;
	if (answers.some((answer) => answer.input_tokens + answer.output_tokens === 0)) {
		return `${total} At least one answer has no token count and may still be billed.`;
	}
	return result.status === 'failed' || answers.length > calls.length
		? `${total} The provider may bill more for an interrupted answer.` : total;
}
