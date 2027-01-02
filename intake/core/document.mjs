// An article as numbered paragraphs, each with its place in the work. The
// locator of a claim is read off the paragraph its snippet stands in, so it
// never depends on what a model says about it.

import { findAll, find, isHidden, parseMarkup, textOf } from './markup.mjs';
import { oneLine, shorten, titleWords } from './plain.mjs';

/** Less running text than this, abstract and references aside, is a landing page and not an article. */
export const MIN_BODY_CHARS = 6000;
/** Shorter blocks are captions, menus, names and counters, which a landing page has plenty of. */
const MIN_PROSE_CHARS = 150;
// What the parts of an article are called, or a number before the heading.
const BODY_HEADING = /^(?:(?:\d{1,2}|[A-Z])(?:\.\d{1,2}){0,3}\.?\s+\p{L}|(?:introduction|background|main(?: text)?|(?:materials?|data) and methods|methods?|data|theory|results?|findings|analysis|discussion|conclusions?)\b)/iu;
const REFERENCES = /^(?:\d+\.?\s*)?(?:references(?: and notes)?|bibliography|literature cited|works cited)$/i;
// Parts of a page that are not the work itself.
const ASIDE = /^(?:acknowledge?ments?|author contributions?|competing interests?|disclaimer|financial support|review statement|share|(?:how to )?cite(?: this article)?|(?:related|recommended|similar) (?:articles?|content)|cited by|metrics|viewed\b.*|download.*|(?:short|plain language) summary|footnotes)$/i;

// Who wrote to whom is not what a work says, and it need not go to a provider.
// The look behind keeps this linear: a long run of letters is tried once, not from
// every letter of it.
const EMAIL = /(?<![\p{L}\p{N}._%+-])[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu;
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

// "Abstract. We show ...": the heading stands in the paragraph itself.
const OPENS_ABSTRACT = /^(?:Abstract|ABSTRACT)(?:\s?[.:\u2014\u2013-]\s|\s+\p{Lu})/u;

function walkHtml(node, state, blocks) {
	let run = [];
	const flush = () => {
		if (run.length > 0 && !state.skip) {
			const text = textOf({ name: '#run', attrs: {}, children: run });
			if (oneLine(text).length > 1) blocks.add(text, OPENS_ABSTRACT.test(oneLine(text)) ? { section: 'Abstract', abstract: true } : state.place);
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
			if (/^abstract\W?$/i.test(text)) {
				state.place = { section: 'Abstract', abstract: true };
				state.skip = '';
				state.level = level;
			} else if (state.place.abstract && level > state.level) {
				// "Background", "Methods" and "Results" inside a structured abstract.
			} else if (!state.skip || level <= state.level) {
				state.skip = REFERENCES.test(text) ? 'references' : ASIDE.test(text) ? 'other' : '';
				// The title is a heading too; some publishers use the same level for the sections.
				state.place = level > 1 || (text !== state.title && BODY_HEADING.test(text)) ? { section: text } : {};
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
	const title = oneLine(meta('citation_title') ?? textOf(visible('h1')[0] ?? visible('title')[0] ?? ''));
	walkHtml(root2, { place: {}, skip: '', level: 7, title: label(title) }, blocks);
	const latexml = findAll(root, (node) => node.name === 'a' && node.attrs.id === 'latexml-download-link')[0]?.attrs.href;
	return {
		format: 'html',
		title,
		blocks,
		links: { xml: meta('citation_xml_url'), html: meta('citation_fulltext_html_url') ?? latexml, pdf: meta('citation_pdf_url') }
	};
}

// --- Plain text, and text taken from a PDF ----------------------------------

const HEADING = /^(?:(?:[A-Z]|\d{1,2})(?:\.\d{1,2}){0,3}\.?\s+\p{Lu}[^.!?]{2,90}|Abstract|ABSTRACT|Summary|Introduction|Methods?|Results(?: and discussion)?|Discussion|Conclusions?|References|Bibliography)$/u;
const AFTER_REFERENCES = /^(?:Appendix|Appendices|Supplement\w*|Supporting information)\b/i;
const NUMBER_ROW = /^\d{1,4}$/;
/** An abstract whose end is not recognised ends here. */
const MAX_ABSTRACT_CHARS = 5000;

/** How many numbers in a row may be missing: figures and formulas swallow some. */
const slack = (step) => Math.max(3, 20 / step);

/**
 * The longest run of rows that count up by one step, as the numbers in the
 * margin of a manuscript and the page numbers do. A few may be missing.
 * @param rows  [{value}] in reading order
 */
function countingRun(rows, step) {
	const ending = new Map();
	let best = null;
	for (const row of rows) {
		if (row.value % step !== 0) continue;
		let before = null;
		for (let gap = 1; gap <= slack(step); gap++) {
			const other = ending.get(row.value - gap * step);
			if (other && (!before || other.length > before.length)) before = other;
		}
		if (!before && (row.value === 0 || row.value > 3 * step)) continue;
		const run = { row, before, length: (before?.length ?? 0) + 1 };
		if (!(ending.get(row.value)?.length >= run.length)) ending.set(row.value, run);
		if (!best || run.length > best.length) best = run;
	}
	const out = [];
	for (let run = best; run; run = run.before) out.unshift(run.row);
	return out;
}

/**
 * Mark the rows that hold nothing but a line or a page number. They are no part
 * of the text, they break its sentences apart, and they would count as values.
 * Returns true if the lines are numbered.
 */
function markNumbering(pages) {
	const rows = pages.flatMap((page, at) => page.filter((row) => NUMBER_ROW.test(row.text)).map((row) => Object.assign(row, { value: Number(row.text), page: at })));
	const drop = (run) => run.forEach((row) => { row.numbering = true; });
	const spread = (run) => new Set(run.map((row) => row.page)).size;
	let numbered = false;
	for (const step of [1, 5, 10]) {
		const open = rows.filter((row) => !row.numbering);
		const run = countingRun(open, step);
		// One count through the whole work, or one that starts again on every page.
		const byPage = new Map();
		for (const row of open) {
			if (!byPage.has(row.page)) byPage.set(row.page, []);
			byPage.get(row.page).push(row);
		}
		const perPage = [...byPage.values()].map((own) => countingRun(own, step)).filter((own) => own.length >= 5);
		const runs = run.length >= 10 && spread(run) * 2 >= pages.length ? [run] : pages.length > 2 && perPage.length * 2 >= pages.length ? perPage : [];
		const places = new Map(open.map((row, at) => [row, at]));
		for (const own of runs) {
			drop(own);
			if (own.length < 3 * spread(own)) continue;
			numbered = true;
			// A PDF can give some of them out of order.
			for (let i = 1; i < own.length; i++) {
				for (const row of open.slice(places.get(own[i - 1]) + 1, places.get(own[i]))) if (row.value >= own[i - 1].value - slack(step) * step && row.value <= own[i].value + slack(step) * step) row.numbering = true;
			}
		}
	}
	// A page number stands first or last on its page.
	if (pages.length > 1) for (const page of pages) for (const row of [page.find(({ text }) => text), page.findLast(({ text }) => text)]) if (row && NUMBER_ROW.test(row.text)) row.numbering = true;
	return numbered;
}

/** Paragraphs of a page: what stands between empty rows, or what a line number tore apart. */
function paragraphsOf(page, full) {
	const out = [];
	let open = null;
	let torn = false;
	for (const { text, numbering } of page) {
		if (numbering) torn = true;
		else if (!text) {
			if (open) out.push(open);
			open = null;
		} else {
			if (open && OPENS_ABSTRACT.test(text)) {
				out.push(open);
				open = null;
			}
			// A full line goes on below the number; a short one ended something.
			const last = out.at(-1);
			if (!open && torn && last && last.at(-1).length >= full * 0.6 && !HEADING.test(text) && !HEADING.test(last.at(-1))) open = out.pop();
			(open ??= []).push(text);
			torn = false;
		}
	}
	if (open) out.push(open);
	return out;
}

/**
 * Headings in such a text are a guess. They serve to find the abstract and the
 * references, and are never given as the place of a passage: that is its page,
 * or the number of its paragraph.
 */
function fromPlain(text, format) {
	const blocks = new Blocks();
	const pages = text.replace(/\r\n?/g, '\n').split('\f').map((page) => page.split('\n').map((row) => ({ text: row.trim() })));
	const numbered = markNumbering(pages);
	const lengths = pages.flat().filter((row) => row.text && !row.numbering).map((row) => row.text.length).sort((a, b) => a - b);
	const full = numbered ? lengths[Math.floor(lengths.length * 0.8)] ?? Infinity : Infinity;
	const size = lengths.reduce((sum, length) => sum + length, 0);
	const headings = [];
	let seen = 0;
	let skip = false;
	// How much of the abstract was read, or null outside of it.
	let abstract = null;
	pages.forEach((page, i) => {
		for (const rows of paragraphsOf(page, full)) {
			const first = oneLine(rows[0]);
			if (HEADING.test(first) || AFTER_REFERENCES.test(first)) {
				// A table of contents names the references too, far from the end.
				if (REFERENCES.test(first)) skip = skip || seen > size * 0.3;
				else if (AFTER_REFERENCES.test(first)) skip = false;
				if (!skip && HEADING.test(first)) {
					headings.push(first);
					abstract = /^abstract$/i.test(first) ? 0 : null;
					rows.shift();
				}
			} else if (OPENS_ABSTRACT.test(first)) abstract = 0;
			seen += first.length;
			const joined = rows.join(' ');
			if (skip) blocks.dropped.references += joined.length;
			else if (joined) blocks.add(joined, { page: pages.length > 1 && String(i + 1), abstract: abstract !== null });
			seen += joined.length;
			if (abstract !== null && (abstract += joined.length) > MAX_ABSTRACT_CHARS) abstract = null;
		}
	});
	return { format, title: '', blocks, links: {}, headings };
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
	const kind = format ?? (/<article[\s>][^]*<(?:journal-meta|front)[\s>]/i.test(start) || /^\s*<\?xml/.test(start) ? 'xml' : /<(?:!doctype html|html|head|style|body|article|p|div)[\s>]/i.test(start) ? 'html' : 'plain');
	let read;
	if (kind === 'pdf' || kind === 'plain') read = fromPlain(text, kind);
	else {
		const root = parseMarkup(text, { xml: kind === 'xml' });
		read = kind === 'xml' && findAll(root, (node) => node.name === 'article' && node.children.some((child) => child.name === 'front' || child.name === 'body')).length > 0 ? fromJats(root) : fromHtml(root);
	}
	return { ...read, blocks: read.blocks.list, dropped: read.blocks.dropped };
}

/**
 * Whether this is the work itself and not a page about it. Publishers' pages
 * hold an abstract and a great deal of other text: names, counters, comments,
 * other papers. So only running text counts, each paragraph once, and a page
 * must also be divided as an article is. In doubt the answer is no: then the
 * next place is tried, or the claims are marked as coming from an abstract.
 */
export function isFullText(document) {
	const prose = new Set(document.blocks.filter((block) => !block.abstract && !block.table && !block.figure && block.text.length >= MIN_PROSE_CHARS).map((block) => block.text));
	if ([...prose].reduce((sum, text) => sum + text.length, 0) < MIN_BODY_CHARS) return false;
	// The XML of an article marks its body, and a PDF is no web page.
	if (document.format === 'jats' || document.format === 'pdf') return true;
	const headings = new Set((document.headings ?? document.blocks.filter((block) => !block.abstract).map((block) => block.section ?? '')).filter((name) => BODY_HEADING.test(name)));
	return headings.size >= 2;
}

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
