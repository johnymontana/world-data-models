// HTML and JATS XML to a small tree, without a DOM: Node has none, and a
// browser's would load what a stranger's page refers to. Nothing here fetches,
// runs or renders anything. Malformed markup gives a worse tree, never an error.

import { decodeEntities } from './entities.mjs';

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
const RAW = new Set(['script', 'style']);
const MAX_DEPTH = 300;
// In HTML these may be left open; the next one, or a new block, closes them.
const CLOSED_BY = {
	p: new Set(['p', 'div', 'section', 'article', 'aside', 'header', 'footer', 'nav', 'table', 'figure', 'ul', 'ol', 'dl', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'pre']),
	li: new Set(['li']), dt: new Set(['dt', 'dd']), dd: new Set(['dt', 'dd']), td: new Set(['td', 'th', 'tr']), th: new Set(['td', 'th', 'tr']), tr: new Set(['tr']), option: new Set(['option'])
};

/** The name without its namespace prefix, in lower case: `mml:mo` is `mo`. */
const localName = (name) => name.slice(name.indexOf(':') + 1).toLowerCase();

function endOfTag(text, from) {
	let quote = '';
	for (let i = from; i < text.length; i++) {
		const c = text[i];
		if (quote) {
			if (c === quote) quote = '';
		} else if (c === '"' || c === "'") quote = c;
		else if (c === '>') return i;
	}
	return -1;
}

function attributes(source) {
	const out = {};
	for (const [, name, double, single, bare] of source.matchAll(/([^\s=/>"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)) {
		const key = localName(name);
		if (!Object.hasOwn(out, key)) out[key] = decodeEntities(double ?? single ?? bare ?? '');
	}
	return out;
}

const HIDES = /^(?:display\s*:\s*none|visibility\s*:\s*hidden|font-size\s*:\s*[+-]?(?:0+(?:\.0+)?|\.0+)(?:e[+-]?\d+)?(?:[a-z]+|%)?)(?:\s*!\s*important)?$/i;
const SIMPLE_CLASS = /^\.(?:--|-?[a-z_\u0080-\uffff])[\w\u0080-\uffff-]*$/i;

// Read each sheet once. Punctuation in strings, functions and attribute
// selectors is part of the value, even when it looks like a rule.
function* cssParts(css, inSelectorList = () => false) {
	let start = 0;
	let part = '';
	let quote = '';
	let depth = 0;
	for (let i = 0; i < css.length; i++) {
		const c = css[i];
		if (c === '\\') i++;
		else if (quote) {
			if (c === quote) quote = '';
		} else if (c === '"' || c === "'") quote = c;
		else if (css.startsWith('/*', i)) {
			if (i > start) part += css.slice(start, i) + ' ';
			const end = css.indexOf('*/', i + 2);
			if (end < 0) {
				// The comment runs to the end. Keep the declaration before it.
				yield [part.trim(), ''];
				return;
			}
			i = end + 1;
			start = i + 1;
		} else if (c === '(' || c === '[') depth++;
		else if (c === ')' || c === ']') depth = Math.max(0, depth - 1);
		else if (!depth && ('{};'.includes(c) || (c === ',' && inSelectorList()))) {
			yield [(part + css.slice(start, i)).trim(), c];
			part = '';
			start = i + 1;
		}
	}
	yield [(part + css.slice(start)).trim(), ''];
}

// Only a class on its own, including one in a list of selectors. Skip
// nested rules such as those in @media, which may not apply to the reader.
function collectHiddenClasses(css, hidden) {
	let depth = 0;
	let names = [];
	let hides = false;
	for (const [part, end] of cssParts(css, () => depth === 0)) {
		if (!depth && (end === ',' || end === '{') && SIMPLE_CLASS.test(part)) names.push(part.slice(1));
		if (depth === 1 && (end === ';' || end === '}' || !end) && HIDES.test(part)) hides = true;
		if (end === '{') depth++;
		if ((end === '}' || !end) && depth) depth--;
		if (!depth && end !== ',') {
			if (hides) for (const name of names) hidden.add(name);
			names = [];
			hides = false;
		}
	}
}

function pageStyle(attrs, open) {
	return /^(?:text\/css)?$/i.test(attrs.type?.trim() ?? '') && /^(?:all|screen)?$/i.test(attrs.media?.trim() ?? '')
		&& !open.some(({ name }) => ['template', 'noscript', 'textarea', 'iframe'].includes(name));
}

/** @returns the root: {name: '#root', attrs, children}; children are nodes or strings. */
export function parseMarkup(text, { xml = /^\s*<\?xml/.test(text) } = {}) {
	const root = { name: '#root', attrs: {}, children: [] };
	const hidden = new Set();
	const open = [root];
	const top = () => open[open.length - 1];
	const addText = (value) => value && top().children.push(decodeEntities(value));
	let at = 0;
	while (at < text.length) {
		const next = text.indexOf('<', at);
		if (next < 0) {
			addText(text.slice(at));
			break;
		}
		addText(text.slice(at, next));
		const skipTo = (mark, from) => {
			const end = text.indexOf(mark, from);
			return end < 0 ? text.length : end + mark.length;
		};
		if (text.startsWith('<!--', next)) at = skipTo('-->', next + 4);
		else if (text.startsWith('<![CDATA[', next)) {
			at = skipTo(']]>', next + 9);
			top().children.push(text.slice(next + 9, Math.max(next + 9, at - 3)));
		} else if (text[next + 1] === '!' || text[next + 1] === '?') at = skipTo('>', next + 2);
		else {
			const tag = /^<(\/?)([A-Za-z][^\s/>]*)/.exec(text.slice(next, next + 120));
			if (!tag) {
				addText('<');
				at = next + 1;
				continue;
			}
			const end = endOfTag(text, next + tag[0].length);
			if (end < 0) break;
			const name = localName(tag[2]);
			at = end + 1;
			if (tag[1]) {
				for (let i = open.length - 1; i > 0; i--) {
					if (open[i].name === name) {
						open.length = i;
						break;
					}
				}
				continue;
			}
			if (!xml) while (CLOSED_BY[top().name]?.has(name)) open.pop();
			const inside = text.slice(next + tag[0].length, end);
			const node = { name, attrs: attributes(inside), children: [] };
			top().children.push(node);
			if (RAW.has(name) && !inside.endsWith('/')) {
				const close = new RegExp(`</${name}\\s*>`, 'gi');
				close.lastIndex = at;
				const found = close.exec(text);
				if (name === 'style' && pageStyle(node.attrs, open)) collectHiddenClasses(text.slice(at, found?.index), hidden);
				at = found ? close.lastIndex : text.length;
			} else if (!inside.endsWith('/') && !(!xml && VOID.has(name)) && open.length < MAX_DEPTH) open.push(node);
		}
	}
	// A style can follow the text it hides. Clear the contents too, since
	// searches for article roots or table cells can start below a hidden node.
	if (hidden.size) for (const node of findAll(root, (child) => child.attrs.class)) {
		if (node.attrs.class.split(/[\t\n\f\r ]+/).some((name) => hidden.has(name))) {
			node.hiddenByClass = true;
			node.children.length = 0;
		}
	}
	return root;
}

/** Every node below `node` for which `test` is true, in document order. */
export function findAll(node, test, out = []) {
	for (const child of node.children) {
		if (typeof child === 'string') continue;
		if (test(child)) out.push(child);
		findAll(child, test, out);
	}
	return out;
}
export const find = (node, name) => findAll(node, (child) => child.name === name)[0];

const NEVER = new Set(['script', 'style', 'template', 'noscript', 'iframe', 'object', 'svg', 'button', 'select', 'textarea', 'annotation', 'annotation-xml', 'tex-math', 'nav', 'dialog', 'graphic', 'inline-graphic', 'alt-text', 'long-desc']);

/**
 * True if a reader of the page does not see this. Text that only a program sees
 * is no evidence, and a place to hide instructions to a model.
 */
export function isHidden(node) {
	const { attrs } = node;
	if (node.hiddenByClass || NEVER.has(node.name) || Object.hasOwn(attrs, 'hidden') || attrs['aria-hidden'] === 'true' && node.name !== 'math') return true;
	if (attrs.style) for (const [part] of cssParts(attrs.style)) if (HIDES.test(part)) return true;
	return false;
}

// A raised or lowered number must not run into the one before it: 10 with a
// raised 5 is not 105, and 1.5 with footnote 2 is not 1.52.
function script(out, mark, inner) {
	const value = inner.trim().replace(/^[∘○]$/, '°');
	if (!value) return out;
	return out + (/\d\s*$/.test(out) && /^[\d+−–-]/.test(value) ? mark : '') + value;
}

/** The text of a node as a reader sees it, on one line. Spaces are not collapsed. */
export function textOf(node, out = '') {
	if (typeof node === 'string') return out + node.replace(/\s+/g, ' ');
	if (isHidden(node)) return out;
	const parts = node.children.filter((child) => typeof child !== 'string');
	const alone = (child) => (child ? textOf(child) : '');
	switch (node.name) {
		case 'br': case 'break': case 'hr': return `${out} `;
		case 'sup': return script(out, '^', inline(node, ''));
		case 'sub': return script(out, '_', inline(node, ''));
		case 'msup': return script(textOf(parts[0] ?? '', out), '^', alone(parts[1]));
		case 'msub': return script(textOf(parts[0] ?? '', out), '_', alone(parts[1]));
		case 'msubsup': return script(script(textOf(parts[0] ?? '', out), '_', alone(parts[1])), '^', alone(parts[2]));
		case 'mfrac': return `${out}(${alone(parts[0])})/(${alone(parts[1])})`;
		case 'msqrt': return `${out}√(${inline(node, '')})`;
		case 'mn': case 'mo': case 'mi': return out + inline(node, '').trim();
		// Only the tokens inside a formula hold text; what lies between them is layout.
		case 'math': case 'mrow': case 'semantics': case 'mstyle': case 'mtable': case 'mtr': case 'mtd': case 'munder': case 'mover': case 'munderover':
			return parts.reduce((text, child) => textOf(child, text), out);
		default: return inline(node, out);
	}
}
const inline = (node, out) => node.children.reduce((text, child) => textOf(child, text), out);
