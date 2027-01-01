// The entry types of the knowledge graph, as data. Everything else is derived
// from this table: shape validation, the canonical field order of a file, the
// graph's relationships and the JSON Schema in knowledge/schema/.
//
// Field kinds:
//   text, texts      plain text, or a list of it, each up to `max` characters
//   enum             one of `values`; `enums` is a list of them
//   date             YYYY, YYYY-MM or YYYY-MM-DD; `full` asks for the last form
//   number, flag     a finite number; `true` (leave the field out for false)
//   url, doi, path   checked strings
//   link, links      the id, or a sorted list of ids, of entries of a type in
//                    `to`; becomes a relationship of type `rel`
//   object, objects  nested `fields`

import { isDoi } from './doi.mjs';
import { compareText, textProblem, urlProblem } from './text.mjs';

export const FORMAT = 1;
export const ID_PATTERN = /^(?=.{2,80}$)[a-z0-9]+(?:-[a-z0-9]+)*$/;

export const SOURCE_KINDS = ['journal-article', 'preprint', 'assessment-report', 'report', 'working-paper', 'technical-note', 'dataset', 'software', 'book', 'other'];
export const CLAIM_BASES = ['assessed', 'single-study', 'synthesis', 'observation', 'model-result', 'definition'];
export const EVIDENCE_BASES = ['full-text', 'abstract'];
export const CLAIM_STATUSES = ['current', 'superseded', 'contested'];
/** The IPCC's calibrated terms (AR6 WGI, Box 1.1). Used only when the source uses them. */
export const CONFIDENCE_TERMS = [
	'very low confidence', 'low confidence', 'medium confidence', 'high confidence', 'very high confidence',
	'virtually certain', 'extremely likely', 'very likely', 'likely', 'more likely than not', 'about as likely as not',
	'unlikely', 'very unlikely', 'extremely unlikely', 'exceptionally unlikely'
];
const CONFIDENCE_FIELD = { kind: 'enums', values: CONFIDENCE_TERMS };
const DESCRIBED_IN = { kind: 'links', to: ['Source'], rel: 'DESCRIBED_IN' };
const PLACEHOLDER = { kind: 'flag' };

const TYPES_TABLE = {
	Source: {
		dir: 'sources',
		title: 'title',
		fields: {
			kind: { kind: 'enum', values: SOURCE_KINDS, required: true },
			title: { kind: 'text', max: 500, required: true },
			authors: { kind: 'texts', max: 200, maxItems: 3000, required: true },
			year: { kind: 'number', integer: true, min: 1600, max: 2200, required: true },
			container: { kind: 'text', max: 300 },
			doi: { kind: 'doi' },
			url: { kind: 'url' },
			version: { kind: 'text', max: 60 },
			peer_reviewed: { kind: 'enum', values: ['yes', 'no', 'unknown'], required: true },
			peer_review_basis: { kind: 'text', max: 300 },
			licence: { kind: 'text', max: 100, required: true },
			licence_url: { kind: 'url' },
			open_access: { kind: 'enum', values: ['open', 'free-to-read', 'closed', 'unknown'], required: true },
			as_of: { kind: 'date', full: true, required: true },
			is_version_of: { kind: 'links', to: ['Source'], rel: 'IS_VERSION_OF' },
			is_preprint_of: { kind: 'links', to: ['Source'], rel: 'IS_PREPRINT_OF' },
			supersedes: { kind: 'links', to: ['Source'], rel: 'SUPERSEDES' }
		}
	},
	Claim: {
		dir: 'claims',
		title: 'statement',
		fields: {
			statement: { kind: 'text', max: 600, required: true },
			basis: { kind: 'enum', values: CLAIM_BASES, required: true },
			quantity: {
				kind: 'object',
				fields: {
					value: { kind: 'number' },
					ranges: {
						kind: 'objects',
						maxItems: 6,
						fields: {
							low: { kind: 'number' },
							high: { kind: 'number' },
							meaning: { kind: 'text', max: 120, required: true },
							confidence: CONFIDENCE_FIELD
						}
					},
					unit: { kind: 'text', max: 60, required: true },
					baseline: { kind: 'text', max: 120 },
					period: { kind: 'text', max: 120 },
					conditions: { kind: 'text', max: 300 }
				}
			},
			confidence: CONFIDENCE_FIELD,
			status: { kind: 'enum', values: CLAIM_STATUSES, required: true },
			as_of: { kind: 'date', required: true },
			verification: { kind: 'enum', values: ['checked', 'to-verify'], required: true },
			supported_by: {
				kind: 'objects',
				required: true,
				maxItems: 20,
				rel: 'SUPPORTED_BY',
				to: ['Source'],
				fields: {
					source: { kind: 'link', to: ['Source'], required: true },
					locator: {
						kind: 'object',
						required: true,
						fields: {
							section: { kind: 'text', max: 200 },
							table: { kind: 'text', max: 60 },
							figure: { kind: 'text', max: 60 },
							page: { kind: 'text', max: 40 }
						}
					},
					evidence_basis: { kind: 'enum', values: EVIDENCE_BASES, required: true },
					quote: { kind: 'text', max: 400 }
				}
			},
			about: { kind: 'links', to: ['Concept', 'Variable', 'Scenario', 'ScenarioSet', 'Model', 'TippingElement'], rel: 'ABOUT', required: true },
			updates: { kind: 'links', to: ['Claim'], rel: 'UPDATES' },
			contrasts_with: { kind: 'links', to: ['Claim'], rel: 'CONTRASTS_WITH' },
			supports: { kind: 'links', to: ['Claim'], rel: 'SUPPORTS' }
		}
	},
	Concept: {
		dir: 'concepts',
		title: 'name',
		fields: {
			name: { kind: 'text', max: 200, required: true },
			aliases: { kind: 'texts', max: 100, maxItems: 30, sorted: true },
			definition: { kind: 'text', max: 800, describes: true },
			described_in: DESCRIBED_IN,
			placeholder: PLACEHOLDER
		}
	},
	Variable: {
		dir: 'variables',
		title: 'name',
		fields: {
			name: { kind: 'text', max: 200, required: true },
			aliases: { kind: 'texts', max: 100, maxItems: 30, sorted: true },
			unit: { kind: 'text', max: 60 },
			definition: { kind: 'text', max: 800, describes: true },
			described_in: DESCRIBED_IN,
			placeholder: PLACEHOLDER
		}
	},
	ModelFamily: {
		dir: 'model-families',
		title: 'name',
		fields: {
			name: { kind: 'text', max: 200, required: true },
			definition: { kind: 'text', max: 800, describes: true },
			described_in: DESCRIBED_IN,
			placeholder: PLACEHOLDER
		}
	},
	Model: {
		dir: 'models',
		title: 'name',
		fields: {
			name: { kind: 'text', max: 200, required: true },
			family: { kind: 'link', to: ['ModelFamily'], rel: 'IN_FAMILY', required: true },
			aliases: { kind: 'texts', max: 100, maxItems: 30, sorted: true },
			summary: { kind: 'text', max: 800, describes: true },
			structure: { kind: 'text', max: 800, describes: true },
			licence: { kind: 'text', max: 100 },
			url: { kind: 'url' },
			takes: { kind: 'links', to: ['Variable'], rel: 'TAKES' },
			computes: { kind: 'links', to: ['Variable'], rel: 'COMPUTES' },
			described_in: DESCRIBED_IN,
			placeholder: PLACEHOLDER
		}
	},
	ScenarioSet: {
		dir: 'scenario-sets',
		title: 'name',
		fields: {
			name: { kind: 'text', max: 200, required: true },
			summary: { kind: 'text', max: 800, describes: true },
			as_of: { kind: 'date', required: true },
			succeeds: { kind: 'links', to: ['ScenarioSet'], rel: 'SUCCEEDS' },
			described_in: DESCRIBED_IN,
			placeholder: PLACEHOLDER
		}
	},
	Scenario: {
		dir: 'scenarios',
		title: 'name',
		fields: {
			code: { kind: 'text', max: 40, required: true },
			name: { kind: 'text', max: 200, required: true },
			design: { kind: 'text', max: 800, describes: true },
			framing: { kind: 'text', max: 800, describes: true },
			in_set: { kind: 'link', to: ['ScenarioSet'], rel: 'IN_SET', required: true },
			described_in: DESCRIBED_IN,
			placeholder: PLACEHOLDER
		}
	},
	Dataset: {
		dir: 'datasets',
		title: 'name',
		fields: {
			name: { kind: 'text', max: 200, required: true },
			summary: { kind: 'text', max: 800, describes: true },
			manifest: { kind: 'path', pattern: /^(?:app\/static\/)?packs\/[a-z0-9]+(?:-[a-z0-9]+)*\/manifest\.json$/, required: true },
			version: { kind: 'text', max: 60, required: true },
			licences: { kind: 'texts', max: 100, maxItems: 20, sorted: true, required: true },
			provides: { kind: 'links', to: ['Scenario', 'Variable'], rel: 'PROVIDES' },
			described_in: { ...DESCRIBED_IN, required: true },
			placeholder: PLACEHOLDER
		}
	},
	OpenQuestion: {
		dir: 'open-questions',
		title: 'question',
		fields: {
			question: { kind: 'text', max: 300, required: true },
			summary: { kind: 'text', max: 800, describes: true },
			about: { kind: 'links', to: ['Concept', 'Variable', 'Scenario', 'ScenarioSet', 'Model', 'TippingElement'], rel: 'ABOUT', required: true },
			described_in: DESCRIBED_IN,
			placeholder: PLACEHOLDER
		}
	},
	// A page of the app that lets a visitor try an open question. Its text is
	// about the page, not about the climate: what it says of the climate is in
	// the claims it shows, and those have the sources.
	Experiment: {
		dir: 'experiments',
		title: 'name',
		fields: {
			name: { kind: 'text', max: 200, required: true },
			summary: { kind: 'text', max: 800, required: true },
			addresses: { kind: 'link', to: ['OpenQuestion'], rel: 'ADDRESSES', required: true },
			uses_models: { kind: 'links', to: ['Model'], rel: 'USES', required: true },
			uses_scenarios: { kind: 'links', to: ['Scenario'], rel: 'USES' },
			uses_datasets: { kind: 'links', to: ['Dataset'], rel: 'USES' },
			shows: { kind: 'links', to: ['Claim'], rel: 'SHOWS', required: true },
			leaves_out: { kind: 'texts', max: 300, maxItems: 20, required: true }
		}
	}
};

/** Every entry type, in the order the pack lists them. */
export const TYPES = TYPES_TABLE;
/** Names kept for later topics: an entry of one of these types is refused today. */
export const RESERVED_TYPES = ['TippingElement'];

const DATE = /^\d{4}(?:-\d{2}(?:-\d{2})?)?$/;
export function isDate(value, full = false) {
	if (typeof value !== 'string' || !DATE.test(value) || (full && value.length !== 10)) return false;
	const [year, month = '01', day = '01'] = value.split('-');
	const date = new Date(`${year}-${month}-${day}T00:00:00Z`);
	return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(`${year}-${month}-${day}`);
}

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Check one value. Calls `report(rule, where, message)` for each problem. */
function checkField(spec, value, where, report) {
	const bad = (message, rule = 'schema') => report(rule, where, message);
	const list = (check, { sorted = false } = {}) => {
		if (!Array.isArray(value) || value.length === 0) return bad('must be a list with at least one item; leave the field out if there is none');
		if (spec.maxItems && value.length > spec.maxItems) return bad(`has ${value.length} items; the limit is ${spec.maxItems}`);
		value.forEach((item, i) => check(item, `${where}[${i}]`));
		if (sorted && value.every((item) => typeof item === 'string')) {
			for (let i = 1; i < value.length; i++) {
				if (compareText(value[i - 1], value[i]) >= 0) return bad('must be in alphabetical order without repeats', 'order');
			}
		}
	};
	const text = (item, at) => {
		const problem = textProblem(item, spec.max);
		if (problem) report('text', at, problem);
	};
	const one = (item, at) => {
		if (!spec.values.includes(item)) report('schema', at, `must be one of: ${spec.values.join(', ')}`);
	};
	const id = (item, at) => {
		if (typeof item !== 'string' || !ID_PATTERN.test(item)) report('schema', at, 'must be the id of an entry');
	};
	switch (spec.kind) {
		case 'text': return text(value, where);
		case 'texts': return list(text, { sorted: spec.sorted });
		case 'enum': return one(value, where);
		case 'enums': return list(one);
		case 'link': return id(value, where);
		case 'links': return list(id, { sorted: true });
		case 'flag': return value === true ? undefined : bad('must be true; leave the field out otherwise');
		case 'date': return isDate(value, spec.full) ? undefined : bad(spec.full ? 'must be a date, YYYY-MM-DD' : 'must be a date: YYYY, YYYY-MM or YYYY-MM-DD');
		case 'doi': return isDoi(value) ? undefined : bad('is not a DOI in normal form (lower case, no address prefix)', 'doi-syntax');
		case 'path': return typeof value === 'string' && spec.pattern.test(value) ? undefined : bad('must be the path of a pack manifest in this repository');
		case 'url': {
			const problem = urlProblem(value);
			return problem ? bad(problem) : undefined;
		}
		case 'number':
			if (typeof value !== 'number' || !Number.isFinite(value)) return bad('must be a number');
			if (spec.integer && !Number.isInteger(value)) return bad('must be a whole number');
			if ((spec.min !== undefined && value < spec.min) || (spec.max !== undefined && value > spec.max)) return bad(`must be between ${spec.min} and ${spec.max}`);
			return undefined;
		case 'object': return checkFields(spec.fields, value, where, report);
		case 'objects': return list((item, at) => checkFields(spec.fields, item, at, report));
		default: throw new Error(`unknown field kind ${spec.kind}`);
	}
}

function checkFields(fields, value, where, report) {
	if (!isObject(value)) return report('schema', where, 'must be an object');
	const at = (name) => (where ? `${where}.${name}` : name);
	for (const name of Object.keys(value)) if (!Object.hasOwn(fields, name)) report('schema', at(name), 'is not a field of this type');
	for (const [name, spec] of Object.entries(fields)) {
		if (Object.hasOwn(value, name)) checkField(spec, value[name], at(name), report);
		else if (spec.required) report('schema', at(name), 'is required');
	}
}

const HEADER = {
	format: { kind: 'number', integer: true, min: FORMAT, max: FORMAT, required: true },
	type: { kind: 'text', max: 40, required: true },
	id: { kind: 'link', required: true }
};

/** The fields of a type with the three every entry starts with, in file order. */
export const fieldsOf = (type) => ({ ...HEADER, ...TYPES[type].fields });

/** Problems with the shape of one entry on its own: [{rule, field, message}]. */
export function shapeProblems(entry) {
	const problems = [];
	const report = (rule, field, message) => problems.push({ rule, field, message });
	if (!isObject(entry)) {
		report('schema', '', 'an entry must be a JSON object');
	} else if (RESERVED_TYPES.includes(entry.type)) {
		report('reserved-type', 'type', `${entry.type} is reserved for later work and cannot be used yet`);
	} else if (typeof entry.type !== 'string' || !Object.hasOwn(TYPES, entry.type)) {
		report('schema', 'type', `must be one of: ${Object.keys(TYPES).join(', ')}`);
	} else {
		checkFields(fieldsOf(entry.type), entry, '', report);
	}
	return problems;
}

/** Every link an entry makes: [{field, rel, to (allowed types), id}]. */
export function linksOf(entry) {
	const links = [];
	for (const [field, spec] of Object.entries(TYPES[entry.type].fields)) {
		const value = entry[field];
		if (value === undefined || !spec.rel) continue;
		if (spec.kind === 'link') links.push({ field, rel: spec.rel, to: spec.to, id: value });
		else if (spec.kind === 'links') for (const id of value) links.push({ field, rel: spec.rel, to: spec.to, id });
		else if (spec.kind === 'objects') for (const item of value) links.push({ field, rel: spec.rel, to: spec.to, id: item.source, detail: item });
	}
	return links;
}

// --- JSON Schema ------------------------------------------------------------

function jsonSchemaField(spec) {
	const list = (items, extra = {}) => ({ type: 'array', minItems: 1, ...(spec.maxItems ? { maxItems: spec.maxItems } : {}), ...extra, items });
	const text = { type: 'string', minLength: 1, maxLength: spec.max };
	const id = { type: 'string', pattern: ID_PATTERN.source, ...(spec.to ? { description: `id of: ${spec.to.join(', ')}` } : {}) };
	switch (spec.kind) {
		case 'text': return text;
		case 'texts': return list(text, spec.sorted ? { uniqueItems: true } : {});
		case 'enum': return { enum: spec.values };
		case 'enums': return list({ enum: spec.values });
		case 'link': return id;
		case 'links': return list(id, { uniqueItems: true });
		case 'flag': return { const: true };
		case 'date': return { type: 'string', pattern: spec.full ? '^\\d{4}-\\d{2}-\\d{2}$' : DATE.source };
		case 'doi': return { type: 'string', pattern: '^10\\.\\d{4,9}(?:\\.\\d+)*/\\S+$', maxLength: 200, description: 'lower case, no address prefix' };
		case 'path': return { type: 'string', pattern: spec.pattern.source };
		case 'url': return { type: 'string', pattern: '^https://', maxLength: 500 };
		case 'number': return { type: spec.integer ? 'integer' : 'number', ...(spec.min !== undefined ? { minimum: spec.min, maximum: spec.max } : {}) };
		case 'object': return jsonSchemaObject(spec.fields);
		case 'objects': return list(jsonSchemaObject(spec.fields));
		default: throw new Error(`unknown field kind ${spec.kind}`);
	}
}

const jsonSchemaObject = (fields) => ({
	type: 'object',
	additionalProperties: false,
	required: Object.keys(fields).filter((name) => fields[name].required),
	properties: Object.fromEntries(Object.entries(fields).map(([name, spec]) => [name, jsonSchemaField(spec)]))
});

/** The shape rules as JSON Schema 2020-12, for editors and other tools. */
export function jsonSchema() {
	return {
		$schema: 'https://json-schema.org/draft/2020-12/schema',
		title: 'Knowledge graph entry, format 1',
		description: 'Generated from knowledge/core/schema.mjs. Shape only: links between entries, protected claims, DOIs and plain text are checked by knowledge/core/validate.mjs.',
		oneOf: Object.keys(TYPES).map((type) => ({ $ref: `#/$defs/${type}` })),
		$defs: Object.fromEntries(
			Object.keys(TYPES).map((type) => {
				const schema = jsonSchemaObject(fieldsOf(type));
				schema.properties.type = { const: type };
				return [type, schema];
			})
		)
	};
}
