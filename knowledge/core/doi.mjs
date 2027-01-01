// Digital object identifiers: parsing and the one normal form used everywhere.
//
// Normal form: lower case, no `https://doi.org/` or `doi:` prefix. DOI names
// are case-insensitive (DOI Handbook, section 2.4), so two spellings of one
// name must compare equal.

const MAX_LENGTH = 200;
// Registrant prefix, then a suffix of printable ASCII. Angle brackets and
// semicolons occur in real, older DOIs. Quotes, backslash, backtick, dollar,
// braces, bar and caret are refused: none is needed, and they have a meaning in
// shells, queries and markup.
const NORMAL = /^10\.\d{4,9}(?:\.\d+)*\/[!#%&()*+,\-./0-9:;<=>?@[\]_a-z~]+$/;

/**
 * True if the value is a DOI already in normal form: exactly what `normaliseDoi`
 * returns for it, so that a DOI in the graph is always found again.
 */
export function isDoi(value) {
	return typeof value === 'string' && value.length <= MAX_LENGTH && NORMAL.test(value) && trimCitationEnd(value) === value;
}

/**
 * The normal form of a DOI written any of the usual ways (bare, `doi:`, a
 * doi.org address, in capitals, in angle brackets, with a slash or the full stop
 * of a citation behind it), or null if it is not one. Never throws.
 */
export function normaliseDoi(input) {
	if (typeof input !== 'string' || input.length > 4 * MAX_LENGTH) return null;
	let text = input.trim().replace(/^<\s*/, '');
	const address = /^(?:https?:\/\/)?(?:dx\.|www\.)?doi\.org\//i.exec(text);
	if (address) {
		text = text.slice(address[0].length).replace(/[?#].*$/, '');
		try {
			text = decodeURIComponent(text);
		} catch {
			return null;
		}
	} else {
		text = text.replace(/^(?:info:doi\/|doi:\s*)/i, '');
	}
	text = trimCitationEnd(text.toLowerCase());
	return isDoi(text) ? text : null;
}

// Punctuation that belongs to the sentence or the address around a DOI, not to
// the DOI. A closing bracket is kept when the DOI itself opened it.
function trimCitationEnd(text) {
	let out = text;
	for (;;) {
		const last = out.at(-1);
		if (last === '.' || last === ',' || last === ';' || last === ':' || last === '/') out = out.slice(0, -1);
		else if (last === ')' && count(out, ')') > count(out, '(')) out = out.slice(0, -1);
		else if (last === ']' && count(out, ']') > count(out, '[')) out = out.slice(0, -1);
		else if (last === '>' && count(out, '>') > count(out, '<')) out = out.slice(0, -1);
		else return out;
	}
}

const count = (text, character) => text.split(character).length - 1;

/** The resolvable address of a DOI in normal form. */
export function doiUrl(doi) {
	return `https://doi.org/${encodeURIComponent(doi).replaceAll('%2F', '/').replaceAll('%3A', ':')}`;
}
