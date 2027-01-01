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
	// Characters in a list: looking at the end of a long string again and again is slow.
	const out = [];
	const from = [];
	const ends = (pattern) => out.length > 0 && pattern.test(out[out.length - 1]);
	const put = (value, at) => {
		for (const c of value) {
			out.push(c);
			from.push(at);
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
		if (script !== undefined) value = (!raised && ends(/\d/) ? '^' : '') + script;
		raised = script !== undefined;
		if (gap && ends(/\d/) && /^\d/.test(value)) put(' ', place);
		gap = false;
		if (/^\p{L}/u.test(value) && out.at(-1) === '-' && /\p{L}/u.test(out.at(-2) ?? '')) {
			out.pop();
			from.pop();
		}
		put(value, place);
	}
	return { text: out.join(''), from };
}

// Names of scenarios, tables and the like, whose numbers are no values.
const LABEL = String.raw`\b(?:SSPs?|RCPs?|Tables?|Tab\.|Figures?|Figs?\.|Sections?|Sects?\.|Chapters?|Equations?|Eqs?\.)[\s-]*`;
const DASH = '\\u2010-\\u2015\\u2212\\ufe58\\ufe63\\uff0d\\u207b-';
// What can stand before a number and belong to it: the rest of its own token, a
// sign or a bound, the word "minus", the first half of "2 to 4" written with a
// dash, the first digits of "12 500", a label.
const BEFORE = new RegExp(`(?:[^\\s()[\\]{}"'“”‘’,;:=|]+|\\d\\S*\\s+[${DASH}]\\s*|[<>≤≥≲≳≈~∼±+${DASH}]\\s*|\\b(?:minus|plus)\\s+|${LABEL})$`, 'iu');
const GROUP = /(?:^|[^\d.,])\d{1,3}(?:\s\d{3})*\s$/;
// And behind it: the rest of the token, a power of ten, the second half of a range.
const AFTER = new RegExp(`^(?:(?:[.,]?[^\\s.,;:()[\\]{}"'“”‘’…|])+|\\s*[x×·⋅]\\s*10(?:\\^?[${DASH}]?\\d+|[⁺⁻⁰¹²³⁴-⁹]+)|\\s*[${DASH}]\\s*\\d+(?:\\.\\d+)?|\\s?%)`, 'u');

/**
 * Move the ends of a passage outwards until no number is cut: "0.5 K" out of
 * "a change of -0.5 K" says something else than the source does.
 */
function wholeNumbers(source, first, stop) {
	let [from, to] = [first, stop];
	for (let i = 0; i < 6 && new RegExp(`^[<>≤≥≲≳≈~∼±+${DASH}]*\\s*\\.?\\d`, 'u').test(source.slice(from, from + 8)); i++) {
		const before = source.slice(Math.max(0, from - 60), from);
		const part = (/^\d{3}(?!\d)/.test(source.slice(from, from + 4)) && GROUP.exec(before)?.[0].replace(/^[^\d]/, '')) || BEFORE.exec(before)?.[0];
		if (!part) break;
		from -= part.length;
	}
	for (let i = 0; i < 6 && /\d$/.test(source.slice(0, to).slice(-1)); i++) {
		const part = AFTER.exec(source.slice(to, to + 60))?.[0];
		if (!part) break;
		to += part.length;
	}
	return [from, to];
}

/**
 * The source's own words for a snippet, or null if they are not there. They are
 * a little more than the snippet where it would cut a number or its sign off.
 */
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
		const [from, to] = wholeNumbers(source, first, stop);
		return { text: source.slice(from, to), start: from, end: to };
	}
	return null;
}

const key = (value) => (value === 0 ? '0' : String(Number(value.toPrecision(12))));
const NUMBER = /\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d{1,3}(?: \d{3})+(?:\.\d+)?(?![\d])|\d+(?:\.\d+)?/g;

const blank = (text) => ' '.repeat(text.length);
// A name with digits: CO2, CMIP6, SSP1-2.6, PM2.5, RCP 4.5, Table 3. The x of
// "x10" is a sign.
const NAMES = new RegExp(`${LABEL}\\d+(?:[-.]\\d+)*|(?<![\\p{L}\\p{N}])(?!x\\d)\\p{L}+\\d+(?:[-.]\\d+)*`, 'giu');
// The power of a unit, as in "W m-2", "yr-1", "m -2" or "(GtCO2)-1". Not the
// second half of a range: "1.5 K-2 K" has the same unit again.
const EXPONENTS = [
	/(?<!\p{L})(°?\p{L}{1,6})-[1-9](?!\d|[.,]\d|\p{L}(?!\p{L}{0,5}-\d))(?!\s*\1(?![\p{L}\p{N}-]))/gu,
	/(?<![\p{L}\p{N}])(?:km|cm|mm|m|s|yr|yrs|year|decade|century|kg|ha|mol) -[1-4](?![\d\p{L}]|[.,]\d|\s*(?:°|%|K\b))/gu,
	/\p{L}\d?\)\s?-[1-4](?![\d\p{L}]|[.,]\d)/gu
];

/**
 * Every number a text states: [{value, as}]. `as` is "value", "bound" for the 5
 * of "<5", or "spread" for the 5 of "±5". A dash between two numbers is a range
 * and not a minus sign. Where the text allows two readings, both are given.
 * Digits that are part of a name or of a unit are not numbers.
 */
function read(text) {
	// Unlike `canonical`, this keeps spaces: "CO2 5" and "- 0.5" need them.
	const spelt = [...text.normalize('NFC')].map((c, i, all) => (NOTHING.test(c) ? '' : SPACE.test(c) ? ' ' : DASHES.test(c) ? '-' : SCRIPTS.has(c) ? (/\d/.test(all[i - 1] ?? '') ? '^' : '') + SCRIPTS.get(c) : SAME.get(c) ?? c)).join('');
	// A version such as 1.6.1 is a name; see `namesMissing`.
	let plain = spelt.replace(/(?<!\d)\d+(?:\.\d+){2,}/g, blank).replace(/\bminus (?=\.?\d)/gi, '     -');
	for (const pattern of EXPONENTS) plain = plain.replace(pattern, blank);
	plain = plain.replace(NAMES, blank);
	const stated = [];
	const centres = [];
	const signs = (before) => {
		if (/(?:[\d)\]%°]|\p{L})-$/u.test(before)) return [1];
		if (/-$/.test(before)) return [-1];
		if (/[\d)\]%°\p{L}] - $/u.test(before)) return [1];
		return /- $/.test(before) ? [1, -1] : [1];
	};
	for (const match of plain.matchAll(NUMBER)) {
		const start = match.index;
		const end = start + match[0].length;
		// Never more than a few characters: a long text has many numbers.
		const before = plain.slice(Math.max(0, start - 60), start);
		const behind = plain.slice(end, end + 60);
		if (/[\p{L}_^]$/u.test(before) && !/(?:^|[^\p{L}])[x]$/u.test(before.slice(-2))) continue;
		const as = /(?:±|\+\/-)\s*$/.test(before) ? 'spread' : /(?:[<>≤≥≲≳]=?|\b(?:less|more|greater|fewer|lower|higher|larger|smaller) than|\bat (?:least|most)|\bup to)\s*[-+]?\s*$/i.test(before) ? 'bound' : 'value';
		const add = (value) => Number.isFinite(value) && stated.push({ value: key(value), as });
		const readings = match[0].includes(' ') ? [match[0].replaceAll(' ', ''), ...match[0].split(' ')] : [match[0].replaceAll(',', '')];
		const power = /^\^(-?\d{1,2})(?!\d)/.exec(behind);
		for (const sign of signs(before)) {
			for (const reading of readings) {
				if (power && Number(reading) === 10) {
					const scale = 10 ** Number(power[1]);
					add(scale * sign);
					const times = /(-?\d+(?:\.\d+)?)(?:\s*[-±]\s*(\d+(?:\.\d+)?))?\)?\s*[x.]\s*$/.exec(before);
					for (const part of times?.slice(1).filter(Boolean) ?? []) add(Number(part) * scale);
				} else add(sign * Number(reading));
			}
			const spread = /^\s*(?:[°%]?\s?[CK]?)\s*[[(]?\s*(?:±|\+\/-)\s*(\d+(?:\.\d+)?)/.exec(behind);
			if (spread && !power) centres.push({ value: sign * Number(readings[0]), by: Number(spread[1]), percent: /^\s*%/.test(behind.slice(spread[0].length)) });
		}
	}
	return { stated, found: new Set(stated.map(({ value }) => value)), centres };
}

export const statesNumber = (text, value) => read(text).found.has(key(value));

// The whole source is asked about once per claim; read it once.
function remember(work) {
	let last = {};
	return (text) => (last.text === text ? last : (last = { text, value: work(text) })).value;
}
const numbersOf = remember((text) => read(text).found);

// Words that say what a minus sign says.
const DOWN = /\b(?:below|cool\w*|cold\w*|decreas\w*|declin\w*|reduc\w*|drop\w*|f[ae]ll\w*|los[est]\w*|loss\w*|lower\w*|less|fewer|negative\w*|minus|shr[iau]nk\w*|sinks?|uptake|deficit|offset\w*|mask\w*|counteract\w*)\b/i;

/**
 * Numbers of `inner` that `outer` does not state. What one of them gives as
 * "-0.5" the other may tell as "0.5 below", but not as "0.5".
 */
export function numbersMissing(inner, outer) {
	const there = numbersOf(outer);
	const turned = (number) => there.has(key(-Number(number))) && DOWN.test(Number(number) < 0 ? outer : inner);
	return [...read(inner).found].filter((number) => !there.has(number) && !turned(number));
}

const DASHES_ALL = new RegExp(DASHES.source, 'g');
const NAME = new RegExp(`${LABEL}\\d+(?:[-.]\\d+)*|\\p{L}{2,}\\d[\\p{L}\\d]*(?:[-.]\\d+)*|\\bv?\\d+(?:\\.\\d+){2,}`, 'giu');
const squeezed = (text) => canonical(text.normalize('NFKC')).text.toLowerCase().replace(/[\s^-]/g, '');
const squeezedSource = remember(squeezed);
/**
 * Names with digits in them, as in SSP126, CMIP6 or v1.6.1, that `outer` does
 * not hold. They are not numbers, but a wrong one is as bad. A single letter
 * before a digit is a unit, as in m2, unless it is the v of a version.
 */
export function namesMissing(inner, outer) {
	const there = squeezedSource(outer);
	const names = inner.normalize('NFKC').replace(DASHES_ALL, '-').match(NAME) ?? [];
	return [...new Set(names)].filter((name) => !there.includes(squeezed(name)));
}

/**
 * Which numbers of a quantity the snippet does not state as that. "<5" gives the
 * end of a range and no value, "±5" neither. The ends of a range may also be
 * computed: "54.6 ± 5.5" gives 49.1 and 60.1.
 */
export function quantityMissing(quantity, snippet) {
	const { stated, centres } = read(snippet);
	const missing = [];
	const need = (value, kinds) => {
		if (value !== undefined && !stated.some((item) => item.value === key(value) && kinds.includes(item.as))) missing.push(value);
	};
	need(quantity.value, ['value']);
	const around = centres.filter((centre) => quantity.value === undefined || key(centre.value) === key(quantity.value));
	for (const range of quantity.ranges ?? []) {
		// Only as a pair: one end of a stated spread next to another number is a mistake.
		const pair = around.find(({ value, by, percent }) => {
			const delta = percent && quantity.unit !== '%' ? (Math.abs(value) * by) / 100 : by;
			return key(range.low ?? NaN) === key(value - delta) && key(range.high ?? NaN) === key(value + delta);
		});
		if (pair) continue;
		need(range.low, ['value', 'bound']);
		need(range.high, ['value', 'bound']);
	}
	return missing;
}
