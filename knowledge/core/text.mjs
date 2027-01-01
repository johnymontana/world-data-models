// Plain text: the only kind of text an entry may hold. Entries are shown in
// pages, in Markdown reports and in pull requests, and some are drafted by
// automation from documents written by strangers, so markup, links and
// invisible characters are refused and not cleaned up.

// Everything Unicode says may be drawn as nothing (zero-width characters, tag
// characters, variation selectors, fillers, the soft hyphen), everything that
// reorders text, and the few blanks those two properties leave out.
const INVISIBLE = /[\p{Default_Ignorable_Code_Point}\p{Bidi_Control}\ufff9-\ufffb\u2800]/u;
const FORBIDDEN = [
	[/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/, 'a control character or line break'],
	[INVISIBLE, 'an invisible or direction-changing character'],
	[/[\p{Co}\p{Noncharacter_Code_Point}]/u, 'a character without a public meaning'],
	[/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/, 'half of a surrogate pair'],
	// `<2 °C` is a comparison; `<b`, `</b`, `<!--` and `<?` are markup.
	[/<[a-z/!?]/i, 'an HTML tag'],
	[/&(?:#\d+|#x[0-9a-f]+|[a-z]+\d*);/i, 'an HTML entity'],
	[/\]\(|`/, 'Markdown link or code markup'],
	[/\b(?:https?|ftp|file|data|javascript):/i, 'a link (links belong in the `url` and `doi` fields)']
];

/** What is wrong with a piece of text, or null if it is plain text within the limit. */
export function textProblem(value, maxLength) {
	if (typeof value !== 'string') return 'must be text';
	if (value.length === 0) return 'must not be empty';
	if (value.length > maxLength) return `is ${value.length} characters long; the limit is ${maxLength}`;
	for (const [pattern, what] of FORBIDDEN) if (pattern.test(value)) return `contains ${what}`;
	if (value !== value.trim() || /\s{2,}/.test(value)) return 'has stray spaces';
	if (value !== value.normalize('NFC')) return 'is not in Unicode normal form C';
	return null;
}

/** An https address without credentials. */
export function urlProblem(value) {
	if (typeof value !== 'string' || value.length > 500) return 'must be an https address of at most 500 characters';
	if (/[\s<>"'`\\]/.test(value) || INVISIBLE.test(value)) return 'contains a character that does not belong in an address';
	let url;
	try {
		url = new URL(value);
	} catch {
		return 'is not an address';
	}
	if (url.protocol !== 'https:') return 'must start with https://';
	if (url.username || url.password) return 'must not hold credentials';
	return null;
}

/** Compare by code unit: the same order in every host and locale. */
export const compareText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
