// Like intake/core/numbers.mjs, compare the typeset readings of a number. Here
// the model gives prose, with no separate quantity to check. Keep the unit,
// operator and both ends of a range together, even across many evidence cells.

import { quantityInContext, type Quantity } from '../../../../knowledge/core/index.mjs';

/** Preserve the original offsets for marking the answer, including e.g. 10⁻³ and ℃. */
function normalise(raw: string) {
	let text = '';
	const at: number[] = [];
	let raised = false;
	for (let i = 0; i < raw.length; i++) {
		const c = raw[i]!;
		if (c.charCodeAt(0) < 128) {
			at.push(i);
			text += c;
			raised = false;
			continue;
		}
		if (/\p{Default_Ignorable_Code_Point}/u.test(c)) continue;
		const superscript = /[⁺⁻⁰¹²³⁴⁵⁶⁷⁸⁹]/.test(c);
		let value = c.replace(/[º˚∘]/g, '°').normalize('NFKC').replace(/[‐‑‒–—―−]/g, '-').replace(/[⁄∕]/g, '/');
		// NFKC expands ½ into 1/2. Keep 1½ distinct from 11/2.
		if (/^\d+\//.test(value) && /\d$/.test(text)) value = ' ' + value;
		if (superscript && !raised) value = '^' + value;
		raised = superscript;
		text += value;
		for (let j = 0; j < value.length; j++) at.push(i);
	}
	at.push(raw.length);
	return { text, at };
}

// Labels can support the same label, never a value. In particular SSP1-2.6,
// CO2, a version, a reference and a claim id must not donate their digits.
const reference = String.raw`(?:https?://|10\.\d{4,9}/|(?:claim|run|doi):|#)\S+|\[\d+\]|\d{4}-\d{2}-\d{2}|\d+(?:\.\d+){2,}`;
const label = String.raw`\b(?:SSPs?|RCPs?|tables?|fig(?:ure)?s?|chapters?|sections?|pages?|pp?\.|eq(?:uation)?s?|versions?)\.?[ -]*\d+(?:[-.]\d+)*`;
const name = String.raw`(?<![\p{L}\d_-])(?:[\p{L}_]+-)*[\p{L}_]+(?:\^-?|[.-])?\d[\p{L}\d_]*(?:[.-][\p{L}\d_]+)*`;
const bounds = [
	['<=', /<=|≤|≦|at most|up to|less than or equal to|(?:no|not) (?:more|greater|higher|larger) than|not (?:above|over|exceeding)/],
	['>=', />=|≥|≧|at least|greater than or equal to|(?:no|not) (?:less|fewer|lower|smaller) than|not (?:below|under)/],
	['<', /<|less than|fewer than|lower than|smaller than|below|under/],
	['>', />|more than|greater than|higher than|larger than|(?:above|over)(?!\s+\d{4}\s*-\s*\d{4})/],
	['~', /~|≈|∼|≃|about|nearly|around|approximately/],
	['±', /±|\+\/-/]
] as const;
const limit = bounds.map(([, regex]) => regex.source).join('|').replaceAll(' ', '\\s+');
const operators = bounds.map(([symbol, regex]) => ({ symbol, test: new RegExp(`^(?:${regex.source})$`, 'i') }));
const trailingBound = /\s+(?:(?<upper>or (?:less|lower|fewer|below)|at most)|(?<lower>or (?:more|higher|greater|above)|at least))\b(?!\s+than)/iy;
const base = String.raw`(?:(?:\d{1,3}(?:[, ]\d{3})+(?!\d)|\d+)(?:\.\d+)?|\.\d+)`;
const timesTen = String.raw`[x×·⋅]\s*10\s*(?:\^\s*[+-]?|[+-])\s*\d+`;
const power = String.raw`(?:\s*${timesTen}|[e^]\s*[+-]?\s*\d+)`;
const fraction = String.raw`(?:\d+\s+)?${base}\s*/\s*${base}`;
const scalar = String.raw`(?:(?:[+-]|\b(?:minus|plus|negative|positive))\s*)?(?:${fraction}|${base})(?:${power})?`;
const first = new RegExp(String.raw`(?<name>${reference}|${label}|${name})|(?<open>[\[(])|(?:(?<!\p{L})(?<bound>${limit})\s*)?(?<value>${scalar})|(?<other>\p{N}+)`, 'giu');
const second = new RegExp(String.raw`\s*(?<join>-|to\b|±|\+/-)\s*(?<value>${scalar})`, 'iyu');
const between = new RegExp(String.raw`\s*(?<join>and)\s+(?<value>${scalar})`, 'iyu');
const bracketStart = new RegExp(String.raw`\s*(?<open>[\[(])\s*(?<low>${scalar})`, 'iyu');
const bracketEnd = new RegExp(String.raw`\s*(?:-|,|;|to\b)\s*(?<high>${scalar})`, 'iyu');
const closing = /\s*(?<close>[\])])/y;
const multiplier = new RegExp(String.raw`\s*\)\s*(?<power>${timesTen})`, 'iyu');

// Units used by the climate entries. Include products and rates so that a
// missing denominator or a changed power cannot pass on the numerator alone.
const time = String.raw`(?:s|seconds?|min(?:ute)?s?|h|hours?|d|days?|weeks?|months?|yrs?|years?|annum|decades?|century|centuries)`;
const temperature = String.raw`(?:°\s*[CFNSWE]|deg(?:ree)?s?\s*(?:Celsius|Fahrenheit|[CF])|kelvins?|[KCF])(?:\s+(?:wet[- ]bulb|dry[- ]bulb))?`;
const gas = String.raw`(?:CO2(?:[ -]?(?:equivalents?|eq|e))?|C|CH4|N2O|carbon(?: dioxide)?|methane)`;
const prefix = String.raw`(?:nano|micro|milli|centi|deci|hecto|kilo|mega|giga|tera|peta|exa|zetta)?`;
const mass = String.raw`(?:[kmMGTPE]?[tg]|${prefix}(?:ton(?:ne)?s?|grams?))(?:\s*(?:of\s+)?${gas})?`;
const magnitude = String.raw`(?:hundred|thousand|million|billion|trillion)`;
const spelled = String.raw`${prefix}(?:met(?:re|er)s?|watts?|joules?|pascals?|moles?|lit(?:re|er)s?)`;
const dimension = String.raw`(?:${temperature}|${mass}|${time}|${spelled}|[μmcdk]?m|ft|mph|[mkMGT]?Wh?|[kMGTEZ]?J|[hkM]?Pa|ha|mol|Sv|pp[mbt]v?|parts per (?:million|billion|trillion)|%|‰|per ?cent(?:age points?)?|dollars?)`;
const factor = String.raw`${dimension}(?:(?:\^[+-]?)?\d+)?`;
const unit = String.raw`(?:(?:${magnitude}\s+)?${factor}|${magnitude})(?![\p{L}\d_])`;
const suffix = new RegExp(String.raw`\s*(?<unit>${unit})`, 'iyu');
// Even an unfamiliar denominator changes the quantity. Consume the whole
// rate, including a scale such as "per 100 years", before comparing.
const divisor = String.raw`(?:${base}(?:${power})?\s*)?(?:${unit}|[°\p{L}_][\p{L}\d_^+-]*|\([^)]+\)|${base})`;
const continuation = new RegExp(String.raw`\s*(?:(?:/|per\b)(?:\s*${divisor})?|[·⋅*×]\s*${unit}|(?<=°C|K)[ -]+(?:days?|d)\b|(?:[·⋅]\s*)?(?:${dimension}\s*|[°\p{L}]+)\^?-\d+)`, 'iyu');

// Keep exact significant digits. Rounding through Number could make distinct
// integers, or two very small scientific values, look identical.
function numberKey(raw: string): string {
	const signed = raw.toLowerCase().replace(/^(?:minus|negative|-)\s*/, '-').replace(/^(?:plus|positive|\+)\s*/, '');
	if (signed.includes('/')) return signed.replace(/\s*\/\s*/g, '/').replace(/\s+/g, ' ');
	const compact = signed.replace(/[\s,]/g, '');
	const plain = compact.replace(/[x×·⋅]10\^?/, 'e').replace(/^(-?)10\^/, (_, sign) => sign + '1e');
	if (plain.includes('^')) return plain;
	const [mantissa = '', power = '0', extra] = plain.split('e');
	if (extra !== undefined) return plain;
	const digits = mantissa.replace(/[-.]/g, '').replace(/^0+/, '');
	const significant = digits.replace(/0+$/, '');
	const decimals = mantissa.split('.')[1]?.length ?? 0;
	const scale = Number(power);
	if (!Number.isSafeInteger(scale) || Math.abs(scale) > 1e6) return compact;
	if (!significant) return '0';
	return (mantissa.startsWith('-') ? '-' : '') + significant + 'e' + (scale - decimals + digits.length - significant.length);
}

function unitKey(raw = ''): string {
	return raw.replace(/deg(?:ree)?s?\s*C(?:elsius)?/gi, '°C')
		.replace(/deg(?:ree)?s?\s*F(?:ahrenheit)?/gi, '°F')
		.replace(/kelvins?/gi, 'K')
		.replace(/CO2[ -]?(?:equivalents?|eq|e)\b/gi, 'CO2eq')
		.replace(/per ?cent\b/gi, '%')
		.replace(/\bper\s+/gi, '/')
		.replace(/years?|yrs?|annum/gi, 'yr')
		.replace(/days?/gi, 'd')
		.replace(/[\s·⋅]|(?<!\d)\^/g, '')
		.replace(/\/(m|km|yr|d|decade|°C|K)(\d*)(?=\/|$)/g, (_, symbol, exponent) => symbol + '-' + (exponent || '1'));
}

/** Only consume a suffix if it starts exactly where the last match ended. */
function take(text: string, cursor: { lastIndex: number }, part: RegExp) {
	part.lastIndex = cursor.lastIndex;
	const match = part.exec(text);
	if (match) cursor.lastIndex = part.lastIndex;
	return match?.groups;
}

function readUnit(text: string, cursor: { lastIndex: number }) {
	const start = cursor.lastIndex;
	if (!take(text, cursor, suffix)) return undefined;
	continuation.lastIndex = cursor.lastIndex;
	while (continuation.test(text)) cursor.lastIndex = continuation.lastIndex;
	return text.slice(start, cursor.lastIndex).trim();
}

// Accept units on either endpoint or after the brackets. An interval
// cannot be reconstructed from two unrelated cells.
function intervalAt(text: string, index: number) {
	const cursor = { lastIndex: index };
	const low = take(text, cursor, bracketStart);
	if (!low) return;
	const left = readUnit(text, cursor);
	const high = take(text, cursor, bracketEnd);
	if (!high) return;
	const right = readUnit(text, cursor);
	if (!take(text, cursor, closing)) return;
	const unit = readUnit(text, cursor);
	return {
		end: cursor.lastIndex, unit: unit ?? right ?? left,
		key(fallback?: string) {
			const shared = unit ?? fallback;
			return JSON.stringify(['', numberKey(low.low!), unitKey(left ?? right ?? shared), 'to',
				numberKey(high.high!), unitKey(right ?? left ?? shared)]);
		}
	};
}

function* phrases(raw: string) {
	const { text, at } = normalise(raw);
	const token = new RegExp(first);
	for (let match; (match = token.exec(text)); ) {
		const { name, value, bound, other } = match.groups!;
		const start = at[match.index]!;
		if (match.groups!.open) {
			const interval = intervalAt(text, match.index);
			if (interval) {
				token.lastIndex = interval.end;
				yield { key: interval.key(), start, end: at[token.lastIndex]! };
			}
			continue;
		}
		if (name || other) {
			const key = 'label:' + match[0].replace(/[\s^]/g, '');
			yield { key, start, end: at[token.lastIndex]! };
			continue;
		}
		const prefix = bound?.replace(/\s+/g, ' ');
		const operator = prefix ? operators.find(({ test }) => test.test(prefix))?.symbol : '';
		const left = readUnit(text, token);
		const end = at[token.lastIndex]!;
		const before = text.slice(Math.max(0, match.index - 16), match.index);
		const pair = take(text, token, /\bbetween\s*$/i.test(before) ? between : second);
		if (pair) {
			const join = /±|\+\//.test(pair.join!) ? '±' : 'to';
			const scale = /\(\s*$/.test(before) ? take(text, token, multiplier)?.power ?? '' : '';
			const right = readUnit(text, token);
			const key = JSON.stringify([operator, numberKey(value! + scale), unitKey(left ?? right), join, numberKey(pair.value! + scale), unitKey(right ?? left)]);
			const from = scale ? at[match.index - before.length + before.lastIndexOf('(')]! : start;
			yield { key, start: from, end: at[token.lastIndex]! };
			continue;
		}
		// A trailing unit in "3 [2.5–4] °C" belongs to the centre and the interval.
		const bracket = intervalAt(text, token.lastIndex);
		if (bracket) token.lastIndex = bracket.end;
		const trailing = bracket || bound ? undefined : take(text, token, trailingBound);
		const limit = trailing ? (trailing.upper ? '<=' : '>=') : operator;
		const key = JSON.stringify([limit, numberKey(value!), unitKey(left ?? bracket?.unit)]);
		yield { key, start, end: trailing ? at[token.lastIndex]! : end };
		if (bracket) {
			const key = bracket.key(left);
			yield { key, start: end + raw.slice(end).search(/\S/), end: at[token.lastIndex]! };
		}
	}
}

// Only join separately returned fields if the unit starts as unit text.
// A leading digit could fuse with the value into a grouped decimal.
export function measurementUnit(unit: unknown): unit is string {
	return typeof unit === 'string' && /^(?:[°%‰]|[\p{L}])/u.test(normalise(unit).text.trim());
}

/** The graph can return the same quantity either rendered or as quantity_json. */
function display(cell: string): string {
	if (cell.trimStart().startsWith('[')) return ''; // An array separator may look like a thousands separator.
	if (!cell.trimStart().startsWith('{')) return cell;
	try {
		// Reject a cell if parsing JSON would silently round an evidence value.
		const quantity: Quantity = JSON.parse(cell, (_, value, context?: { source?: string }) => {
			if (typeof value === 'number' && context?.source && numberKey(context.source) !== numberKey(String(value))) {
				throw new Error('Lossy numeric cell');
			}
			return value;
		});
		if (quantity.unit !== '1' && !measurementUnit(quantity.unit)) return '';
		if (quantity.value !== undefined && !Number.isFinite(quantity.value)) return '';
		if (quantity.ranges?.some((r) => (r.low !== undefined && !Number.isFinite(r.low)) || (r.high !== undefined && !Number.isFinite(r.high)))) return '';
		return quantityInContext(quantity);
	} catch {
		return ''; // A clipped or malformed object cannot establish a value.
	}
}

/** Evidence is limited to the separate, visible data cells of this conversation. */
export function checkNumbers(text: string, evidence: readonly string[]): { text: string; unsupported: string[] } {
	const supported = new Set<string>();
	for (const cell of evidence) {
		for (const { key } of phrases(display(cell))) supported.add(key);
	}
	const unsupported: string[] = [];
	let result = '';
	let offset = 0;
	for (const { key, start, end } of phrases(text)) {
		if (supported.has(key)) continue;
		unsupported.push(text.slice(start, end));
		result += text.slice(offset, end) + ' [unsupported]';
		offset = end;
	}
	return { text: result + text.slice(offset), unsupported };
}
