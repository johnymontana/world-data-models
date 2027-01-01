// Character references of HTML that occur in registry records and articles.
// Anything else is left as it stands and then refused by the plain-text rule.

const BASIC = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };
// U+00A1 to U+00FF, in order.
const LATIN1 = ('iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest ' +
	'Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig ' +
	'agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml').split(' ');
const GREEK = 'alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigmaf sigma tau upsilon phi chi psi omega'.split(' ');
const OTHER = {
	ndash: '–', mdash: '—', minus: '−', hellip: '…', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', sbquo: '‚', bdquo: '„',
	thinsp: '\u2009', ensp: '\u2002', emsp: '\u2003', zwnj: '\u200c', zwj: '\u200d', le: '≤', ge: '≥', ne: '≠', asymp: '≈', sim: '∼', prop: '∝', infin: '∞',
	permil: '‰', bull: '•', prime: '′', Prime: '″', radic: '√', part: '∂', sum: '∑', int: '∫', rarr: '→', larr: '←', harr: '↔', trade: '™', euro: '€',
	Scaron: 'Š', scaron: 'š', OElig: 'Œ', oelig: 'œ'
};
const NAMED = new Map([
	...Object.entries(BASIC),
	...LATIN1.map((name, i) => [name, String.fromCodePoint(0xa1 + i)]),
	...GREEK.map((name, i) => [name, String.fromCodePoint(0x3b1 + i)]),
	...GREEK.filter((name) => name !== 'sigmaf').map((name) => [name[0].toUpperCase() + name.slice(1), String.fromCodePoint(0x391 + GREEK.indexOf(name))]),
	...Object.entries(OTHER)
]);

/** Replace character references once: `&amp;lt;` becomes `&lt;`. */
export function decodeEntities(text) {
	return text.replace(/&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([A-Za-z][A-Za-z0-9]{1,30}));/g, (whole, decimal, hex, name) => {
		if (name) return NAMED.get(name) ?? whole;
		const code = decimal ? Number(decimal) : parseInt(hex, 16);
		return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : '\ufffd';
	});
}
