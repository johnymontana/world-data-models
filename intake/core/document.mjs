// An article as numbered paragraphs, each with its place in the work. The
// locator of a claim is read off the paragraph its snippet stands in, so it
// never depends on what a model says about it.

import { findAll, find, isHidden, parseMarkup, textOf } from './markup.mjs';
import { oneLine, shorten, titleWords } from './plain.mjs';

/** A body shorter than this, abstract and references aside, is a landing page and not an article. */
export const MIN_BODY_CHARS = 6000;
const REFERENCES = /^(?:\d+\.?\s*)?(?:references(?: and notes)?|bibliography|literature cited|works cited)$/i;
// Parts of a page that are not the work itself.
const ASIDE = /^(?:acknowledge?ments?|author contributions?|competing interests?|disclaimer|financial support|review statement|share|cite(?: this article)?|related articles?|footnotes)$/i;

// Who wrote to whom is not what a work says, and it need not go to a provider.
const EMAIL = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu;
const lines = (text) => text.replace(EMAIL, '(address left out)').split('\n').map(oneLine).filter(Boolean).join('\n');
const label = (text, max = 190) => shorten(oneLine(text).replace(/[`<>]/g, ''), max);

class Blocks {
	constructor() {
		this.list = [];
		this.dropped = { references: 0, other: 0 };
	}
	add(text, place) {
		const clean = lines(text);
		if (!/[\p{L}\p{N}]/u.test(clean)) return;
		this.list.push({ n: this.list.length + 1, text: clean, ...Object.fromEntries(Object.entries(place).filter(([, value]) => value)) });
	}
}

/** A table row by row, cells joined by a bar. */
function tableText(table) {
	const rows = findAll(table, (node) => node.name === 'tr' || node.name === 'row');
	return rows.map((row) => row.children.filter((cell) => ['td', 'th', 'entry'].includes(cell.name)).map((cell) => oneLine(textOf(cell))).join(' | ')).filter((row) => /[\p{L}\p{N}]/u.test(row)).join('\n');
}

const sized = (node) => oneLine(textOf(node)).length;

// --- JATS -------------------------------------------------------------------

function jatsSection(node) {
	const own = (name) => node.children.find((child) => child.name === name);
	return label([own('label'), own('title')].filter(Boolean).map((part) => textOf(part)).join(' '));
}

function walkJats(node, place, blocks) {
	for (const child of node.children) {
		if (typeof child === 'string' || isHidden(child)) continue;
		switch (child.name) {
			case 'label': case 'title': break;
			case 'sec': case 'app': walkJats(child, { ...place, section: jatsSection(child) || place.section }, blocks); break;
			case 'ref-list': blocks.dropped.references += sized(child); break;
			case 'ack': case 'fn-group': case 'notes': case 'glossary': case 'bio': blocks.dropped.other += sized(child); break;
			case 'table-wrap': case 'fig': {
				const name = label(textOf(find(child, 'label') ?? ''), 50);
				const caption = textOf(find(child, 'caption') ?? '');
				const at = { ...place, [child.name === 'fig' ? 'figure' : 'table']: name || (child.name === 'fig' ? 'Figure without a number' : 'Table without a number') };
				blocks.add([caption, ...findAll(child, (part) => part.name === 'table').map(tableText), ...findAll(child, (part) => part.name === 'table-wrap-foot').map((part) => textOf(part))].join('\n'), at);
				break;
			}
			case 'p': case 'disp-quote': case 'def-item': {
				// Some publishers put tables and figures inside the paragraph that names them.
				const floats = child.children.filter((part) => ['table-wrap', 'fig', 'list'].includes(part.name));
				blocks.add(textOf({ ...child, children: child.children.filter((part) => !floats.includes(part)) }), place);
				if (floats.length > 0) walkJats({ children: floats }, place, blocks);
				break;
			}
			case 'list-item': blocks.add(textOf(child), place); break;
			default: walkJats(child, place, blocks);
		}
	}
}

function fromJats(root) {
	const blocks = new Blocks();
	const front = find(root, 'front') ?? { children: [] };
	for (const abstract of findAll(front, (node) => node.name === 'abstract')) {
		if (/graphical|teaser|toc/.test(abstract.attrs['abstract-type'] ?? '')) continue;
		walkJats(abstract, { section: 'Abstract', abstract: true }, blocks);
	}
	for (const part of ['body', 'back']) {
		const node = root.name === part ? root : findAll(root, (child) => child.name === part)[0];
		if (node) walkJats(node, {}, blocks);
	}
	return { format: 'jats', title: oneLine(textOf(find(front, 'article-title') ?? '')), blocks, links: {} };
}

// --- HTML -------------------------------------------------------------------

const BLOCK = new Set(['p', 'div', 'section', 'article', 'main', 'ul', 'ol', 'li', 'dl', 'dt', 'dd', 'table', 'figure', 'blockquote', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'footer', 'aside', 'form', 'details', 'pre', 'hr', 'center']);
const SKIP = new Set(['header', 'footer', 'aside', 'form', 'nav']);

function walkHtml(node, state, blocks) {
	let run = [];
	const flush = () => {
		if (run.length > 0 && !state.skip) {
			const text = textOf({ name: '#run', attrs: {}, children: run });
			if (oneLine(text).length > 1) blocks.add(text, state.place);
		} else if (run.length > 0) blocks.dropped[state.skip] += oneLine(textOf({ name: '#run', attrs: {}, children: run })).length;
		run = [];
	};
	for (const child of node.children) {
		if (typeof child === 'string') {
			run.push(child);
			continue;
		}
		if (isHidden(child)) continue;
		const inner = !BLOCK.has(child.name) && findAll(child, (part) => BLOCK.has(part.name)).length === 0;
		if (inner) {
			run.push(child);
			continue;
		}
		flush();
		const heading = /^h([1-6])$/.exec(child.name);
		if (heading) {
			const level = Number(heading[1]);
			const text = label(textOf(child));
			if (!text) continue;
			if (/^abstract$/i.test(text)) {
				state.place = { section: 'Abstract', abstract: true };
				state.skip = '';
				state.level = level;
			} else if (!state.skip || level <= state.level) {
				state.skip = REFERENCES.test(text) ? 'references' : ASIDE.test(text) ? 'other' : '';
				state.place = level === 1 ? {} : { section: text };
				state.level = level;
			}
		} else if (SKIP.has(child.name)) blocks.dropped.other += sized(child);
		else if (/\bltx_bibliography\b/.test(child.attrs.class ?? '')) blocks.dropped.references += sized(child);
		else if (child.name === 'table' && !/\bltx_eqn|\bltx_equation/.test(child.attrs.class ?? '')) addFloat(child, 'table', state, blocks);
		else if (child.name === 'figure') addFloat(child, find(child, 'table') ? 'table' : 'figure', state, blocks);
		else walkHtml(child, state, blocks);
	}
	flush();
}

function addFloat(node, kind, state, blocks) {
	if (state.skip) return;
	const caption = oneLine(findAll(node, (child) => child.name === 'caption' || child.name === 'figcaption').map((child) => textOf(child)).join(' '));
	const name = /^((?:Extended Data |Supplementary )?(?:Table|Tab\.|Figure|Fig\.)\s?[A-Z]?\d+[a-z]?)/i.exec(caption)?.[1];
	const tables = node.name === 'table' ? [node] : findAll(node, (child) => child.name === 'table');
	blocks.add([caption, ...tables.map(tableText)].join('\n'), { ...state.place, abstract: undefined, [kind]: name });
}

function fromHtml(root) {
	const visible = (name) => findAll(root, (node) => node.name === name && !isHidden(node));
	const meta = (name) => findAll(root, (node) => node.name === 'meta' && (node.attrs.name ?? '').toLowerCase() === name)[0]?.attrs.content;
	const body = visible('body')[0] ?? root;
	const all = sized(body);
	// The smallest container that still holds most of the page.
	const root2 = [...visible('article'), ...visible('main')].map((node) => ({ node, size: sized(node) })).filter(({ size }) => size > all * 0.5).sort((a, b) => a.size - b.size)[0]?.node ?? body;
	const blocks = new Blocks();
	walkHtml(root2, { place: {}, skip: '', level: 7 }, blocks);
	const latexml = findAll(root, (node) => node.name === 'a' && node.attrs.id === 'latexml-download-link')[0]?.attrs.href;
	return {
		format: 'html',
		title: oneLine(meta('citation_title') ?? textOf(visible('h1')[0] ?? visible('title')[0] ?? '')),
		blocks,
		links: { xml: meta('citation_xml_url'), html: meta('citation_fulltext_html_url') ?? latexml, pdf: meta('citation_pdf_url') }
	};
}

// --- Plain text, and text taken from a PDF ----------------------------------

const HEADING = /^(?:(?:[A-Z]|\d{1,2})(?:\.\d{1,2}){0,3}\.?\s+\p{Lu}[^.!?]{2,90}|Abstract|Summary|Introduction|Methods?|Results(?: and discussion)?|Discussion|Conclusions?|References|Bibliography)$/u;

function fromPlain(text, format) {
	const blocks = new Blocks();
	let place = {};
	let skip = false;
	const pages = text.replace(/\r\n?/g, '\n').split('\f');
	pages.forEach((page, i) => {
		for (const raw of page.split(/\n[ \t]*\n+/)) {
			const rows = raw.split('\n').map((row) => row.trim()).filter(Boolean);
			if (rows.length === 0) continue;
			if (HEADING.test(oneLine(rows[0]))) {
				const heading = oneLine(rows.shift());
				skip = REFERENCES.test(heading);
				place = { section: label(heading), abstract: /^abstract$/i.test(heading) || undefined };
			}
			const joined = rows.join(' ');
			if (skip) blocks.dropped.references += joined.length;
			else if (joined) blocks.add(joined, { ...place, page: pages.length > 1 && String(i + 1) });
		}
	});
	return { format, title: '', blocks, links: {} };
}

/**
 * Text of a work as a document.
 *
 * @param text    HTML, JATS XML or plain text
 * @param format  html, xml, pdf (text taken from one, pages parted by form
 *                feeds) or plain. Left out, it is read off the text.
 * @returns {format, title, blocks: [{n, text, section?, table?, figure?, page?, abstract?}], links, dropped}
 *          `links` are addresses of other forms of the work that the page itself names.
 */
export function toDocument(text, format) {
	const start = text.slice(0, 3000);
	const kind = format ?? (/<article[\s>][^]*<(?:journal-meta|front)[\s>]/i.test(start) || /^\s*<\?xml/.test(start) ? 'xml' : /<(?:!doctype html|html|head|body|article|p|div)[\s>]/i.test(start) ? 'html' : 'plain');
	let read;
	if (kind === 'pdf' || kind === 'plain') read = fromPlain(text, kind);
	else {
		const root = parseMarkup(text, { xml: kind === 'xml' });
		read = kind === 'xml' && findAll(root, (node) => node.name === 'article' && node.children.some((child) => child.name === 'front' || child.name === 'body')).length > 0 ? fromJats(root) : fromHtml(root);
	}
	return { ...read, blocks: read.blocks.list, dropped: read.blocks.dropped };
}

const count = (blocks) => blocks.reduce((sum, block) => sum + block.text.length, 0);
/** How much text there is apart from the abstract. */
export const bodyLength = (document) => count(document.blocks.filter((block) => !block.abstract));
export const isFullText = (document) => bodyLength(document) >= MIN_BODY_CHARS;

/**
 * True if this is the text of the work with this title. A login page, a
 * challenge or another article also comes back with status 200.
 */
export function isTextOf(document, title) {
	const words = titleWords(title);
	const found = titleWords(document.title);
	if (words.length === 0) return false;
	if (found.join(' ') === words.join(' ')) return true;
	const start = ` ${titleWords(document.blocks.map((block) => block.text).join(' ').slice(0, 20000)).join(' ')} `;
	return start.includes(` ${words.join(' ')} `);
}

/** A record's abstract as a document of its own. */
export function abstractDocument(title, abstract, section = 'Abstract') {
	const text = /<[a-z]/i.test(abstract) ? parseMarkup(abstract) : null;
	const blocks = new Blocks();
	const paragraphs = text ? findAll(text, (node) => node.name === 'p').map((node) => textOf(node)) : abstract.split(/\n\s*\n/);
	for (const paragraph of paragraphs.length > 0 ? paragraphs : [textOf(text)]) blocks.add(paragraph, { section, abstract: true });
	return { format: 'abstract', title, blocks: blocks.list, links: {}, dropped: blocks.dropped };
}

/** The exact text that is given to a model, and whose SHA-256 is recorded. */
export const documentText = (document) => document.blocks.map((block) => `[${block.n}]${placeText(block)} ${block.text}`).join('\n\n');
export const placeText = (block) => {
	const parts = [block.section, block.table, block.figure, block.page && `p. ${block.page}`].filter(Boolean);
	return parts.length > 0 ? ` (${parts.join('; ')})` : '';
};
