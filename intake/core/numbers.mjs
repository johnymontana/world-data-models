// Comparing what a model wrote with what the source says: numbers, and
// snippets, in spite of the many ways typesetting spells the same thing.

const DASHES = /[\u2010-\u2015\u2212\ufe58\ufe63\uff0d]/;
const SPACE = /[\s\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]/;
const NOTHING = /[\p{Default_Ignorable_Code_Point}\p{Bidi_Control}]/u;
const SCRIPTS = new Map([...'⁰¹²³⁴⁵⁶⁷⁸⁹'].map((c, i) => [c, String(i)]).concat([['⁻', '-'], ['⁺', '+']]));
const SAME = new Map([['‘', "'"], ['’', "'"], ['‚', "'"], ['′', "'"], ['“', '"'], ['”', '"'], ['„', '"'], ['″', '"'], ['º', '°'], ['˚', '°'], ['∘', '°'], ['·', '.'], ['⋅', '.'], ['×', 'x'], ['✕', 'x'], ['μ', 'µ'], ['ﬁ', 'fi'], ['ﬂ', 'fl'], ['ﬀ', 'ff'], ['ﬃ', 'ffi'], ['ﬄ', 'ffl'], ['℃', '°C'], ['∼', '~'], ['˜', '~'], ['≃', '≈']]);

/**
 * Text in one spelling, and for each character the place in the original it
 * came from. Spaces go unless they part two digits; a hyphen between letters
 * goes, because a line break may have put it there.
 */
export function canonical(text) {
	let out = '';
	const from = [];
	const put = (value, at) => {
		for (const c of value) {
			out += c;
			for (let i = 0; i < c.length; i++) from.push(at);
		}
	};
	let gap = false;
	let raised = false;
	let at = 0;
	for (const character of text.normalize('NFC')) {
		const place = at;
		at += character.length;
		if (NOTHING.test(character)) continue;
		if (SPACE.test(character)) {
			gap = true;
			continue;
		}
		let value = SAME.get(character) ?? character;
		if (DASHES.test(character)) value = '-';
		const script = SCRIPTS.get(character);
		if (script !== undefined) value = (!raised && /\d$/.test(out) ? '^' : '') + script;
		raised = script !== undefined;
		if (gap && /\d$/.test(out) && /^\d/.test(value)) put(' ', place);
		gap = false;
		if (/^\p{L}/u.test(value) && /\p{L}-$/u.test(out)) {
			out = out.slice(0, -1);
			from.pop();
		}
		put(value, place);
	}
	return { text: out, from };
}

/** The source's own words for a snippet, or null if they are not there. */
export function findSnippet(text, snippet) {
	const source = text.normalize('NFC');
	const needle = canonical(snippet).text;
	if (needle.length === 0) return null;
	const hay = canonical(source);
	const word = /[\p{L}\p{N}]/u;
	for (let at = hay.text.indexOf(needle); at >= 0; at = hay.text.indexOf(needle, at + 1)) {
		const end = at + needle.length;
		const first = hay.from[at];
		const last = hay.from[end - 1];
		const stop = last + String.fromCodePoint(source.codePointAt(last)).length;
		// Not from the middle of a word or a number: 1.26 is not in 11.263.
		const cut = (a, b) => a !== undefined && b !== undefined && word.test(a) && word.test(b);
		const numeric = (a, b) => /\d/.test(a ?? '') && /^[.,]?\d/.test(b ?? '');
		if (cut(source[first - 1], source[first]) || cut(source[last], source[stop]) || numeric(source[last], source.slice(stop, stop + 2)) || (/\d/.test(source[first]) && /\d[.,]$/.test(source.slice(Math.max(0, first - 2), first)))) continue;
		return { text: source.slice(first, stop), start: first, end: stop };
	}
	return null;
}

const key = (value) => (value === 0 ? '0' : String(Number(value.toPrecision(12))));
const NUMBER = /\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d{1,3}(?: \d{3})+(?:\.\d+)?(?![\d])|\d+(?:\.\d+)?/g;

/**
 * Every number a text states, as a set of keys. A dash between two numbers is a
 * range and not a minus sign. Where the text allows two readings, both count.
 * Digits that are part of a name, as in CO2 or SSP2, are not numbers.
 */
function read(text) {
	// Unlike `canonical`, this keeps spaces: "CO2 5" and "- 0.5" need them.
	const spelt = [...text.normalize('NFC')].map((c, i, all) => (NOTHING.test(c) ? '' : SPACE.test(c) ? ' ' : DASHES.test(c) ? '-' : SCRIPTS.has(c) ? (/\d/.test(all[i - 1] ?? '') ? '^' : '') + SCRIPTS.get(c) : SAME.get(c) ?? c)).join('');
	// A version such as 1.6.1 is a name; see `namesMissing`.
	const plain = spelt.replace(/\d+(?:\.\d+){2,}/g, (version) => ' '.repeat(version.length));
	const found = new Set();
	const centres = [];
	const add = (value) => Number.isFinite(value) && found.add(key(value));
	const signs = (start) => {
		const before = plain.slice(Math.max(0, start - 12), start);
		if (/(?:[\d)\]%°]|\p{L})-$/u.test(before)) return [1];
		if (/-$/.test(before)) return [-1];
		if (/[\d)\]%°\p{L}] - $/u.test(before)) return [1];
		return /- $/.test(before) ? [1, -1] : [1];
	};
	for (const match of plain.matchAll(NUMBER)) {
		const start = match.index;
		const end = start + match[0].length;
		if (/[\p{L}_^]$/u.test(plain.slice(0, start)) && !/(?:^|[^\p{L}])[x]$/u.test(plain.slice(Math.max(0, start - 2), start))) continue;
		const readings = match[0].includes(' ') ? [match[0].replaceAll(' ', ''), ...match[0].split(' ')] : [match[0].replaceAll(',', '')];
		const power = /^\^(-?\d{1,2})(?!\d)/.exec(plain.slice(end));
		for (const sign of signs(start)) {
			for (const reading of readings) {
				if (power && Number(reading) === 10) {
					const scale = 10 ** Number(power[1]);
					add(scale * sign);
					const times = /(-?\d+(?:\.\d+)?)(?:\s*[-±]\s*(\d+(?:\.\d+)?))?\)?\s*[x.]\s*$/.exec(plain.slice(0, start));
					for (const part of times?.slice(1).filter(Boolean) ?? []) add(Number(part) * scale);
				} else add(sign * Number(reading));
			}
			const spread = /^\s*(?:[°%]?\s?[CK]?)\s*[[(]?\s*(?:±|\+\/-)\s*(\d+(?:\.\d+)?)/.exec(plain.slice(end));
			if (spread && !power) centres.push({ value: sign * Number(readings[0]), by: Number(spread[1]), percent: /^\s*%/.test(plain.slice(end + spread[0].length)) });
		}
	}
	return { found, centres };
}

export const statesNumber = (text, value) => read(text).found.has(key(value));

// The whole source is asked about once per claim; read it once.
function remember(work) {
	let last = {};
	return (text) => (last.text === text ? last : (last = { text, value: work(text) })).value;
}
const numbersOf = remember((text) => read(text).found);

/** Numbers of `inner` that `outer` does not state. */
export function numbersMissing(inner, outer) {
	const there = numbersOf(outer);
	// A text that says "-0.5" may be told as "0.5 below", and the other way round.
	return [...read(inner).found].filter((number) => !there.has(number) && !there.has(key(-Number(number))));
}

const squeezed = (text) => canonical(text.normalize('NFKC')).text.toLowerCase().replace(/[\s^-]/g, '');
const squeezedSource = remember(squeezed);
/**
 * Names with digits in them, as in SSP126, CMIP6 or v1.6.1, that `outer` does
 * not hold. They are not numbers, but a wrong one is as bad. A single letter
 * before a digit is a unit, as in m2, unless it is the v of a version.
 */
export function namesMissing(inner, outer) {
	const there = squeezedSource(outer);
	const names = inner.normalize('NFKC').match(/\p{L}{2,}\d[\p{L}\d]*(?:\.\d+)*|\bv?\d+(?:\.\d+){2,}/gu) ?? [];
	return [...new Set(names)].filter((name) => !there.includes(squeezed(name)));
}

/**
 * Which numbers of a quantity the snippet does not state. The ends of a range
 * may also be computed: "54.6 ± 5.5" gives 49.1 and 60.1.
 */
export function quantityMissing(quantity, snippet) {
	const { found, centres } = read(snippet);
	const missing = [];
	const need = (value, allowed = []) => {
		if (value !== undefined && !found.has(key(value)) && !allowed.includes(key(value))) missing.push(value);
	};
	need(quantity.value);
	const around = centres.filter((centre) => quantity.value === undefined || key(centre.value) === key(quantity.value));
	for (const range of quantity.ranges ?? []) {
		// Only as a pair: one end of a stated spread next to another number is a mistake.
		const pair = around.find(({ value, by, percent }) => {
			const delta = percent && quantity.unit !== '%' ? (Math.abs(value) * by) / 100 : by;
			return key(range.low ?? NaN) === key(value - delta) && key(range.high ?? NaN) === key(value + delta);
		});
		if (pair) continue;
		need(range.low);
		need(range.high);
	}
	return missing;
}
