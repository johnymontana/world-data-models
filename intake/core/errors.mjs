// Every way an intake can stop, as one error type with a code. Messages are for
// a person; code branches on `code`.

/** Codes an intake can stop with, and what each means. */
export const STOP_CODES = {
	'bad-doi': 'The input is not a DOI',
	'no-metadata': 'No registry has a usable record of the DOI',
	'metadata-unavailable': 'A registry could not be reached',
	'wrong-text': 'The text supplied is not that of this work, or cannot be read',
	'model-output': 'The model did not return what the schema asks for',
	'not-grounded': 'Too many statements could not be found in the source',
	'not-valid': 'The entries do not pass the rules of the knowledge graph',
	declined: 'The person running the import declined the source',
	'waiting-for-answer': 'The file provider wrote a prompt and has no answer to it yet',
	'bad-key': 'The provider does not accept the key',
	'no-access': 'The key may not use this model or this API',
	'no-model': 'The model does not exist, or the key cannot see it',
	'browser-blocked': 'The organisation of the key does not allow calls from a browser',
	'context-too-long': 'The text is longer than the model can read',
	'rate-limited': 'The provider asked to slow down, and waiting did not help',
	'spend-limit': 'The account has no credit left or reached a spending limit',
	overloaded: 'The provider is overloaded or had an error, and waiting did not help',
	refused: 'The model declined to answer',
	truncated: 'The answer was cut off',
	'bad-request': 'The provider rejected the request',
	'bad-response': 'The provider sent something that is not in its documentation',
	network: 'A request could not be sent or its answer not be read'
};

export class IntakeError extends Error {
	/** @param code one of STOP_CODES */
	constructor(code, message, detail = {}) {
		super(message ?? STOP_CODES[code]);
		this.name = 'IntakeError';
		this.code = code;
		Object.assign(this, detail);
	}
}
