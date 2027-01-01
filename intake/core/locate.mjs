// Getting the text to read. Only from places the metadata calls open, and only
// if the host says it may: the host decides what it can reach and honours
// robots.txt. A page that turns out to be a login, a challenge or another
// article is not used.

import { sha256Hex, urlProblem } from '../../knowledge/core/index.mjs';
import { abstractDocument, documentText, isFullText, isTextOf, toDocument } from './document.mjs';
import { IntakeError } from './errors.mjs';
import { oneLine } from './plain.mjs';

/** An https address on a public host name, with no port or credentials of its own. */
export function isPublicAddress(value) {
	if (urlProblem(value)) return false;
	const { hostname, port } = new URL(value);
	return port === '' && /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$/.test(hostname) && !/\.(?:local|localhost|internal|intranet|lan|home|corp|arpa|test|invalid|example|onion)$/.test(hostname);
}

/**
 * Whether robots.txt lets a path be fetched (RFC 9309): the group of our name,
 * or that of `*`; the longest matching rule wins, and allow wins a tie.
 */
export function robotsAllow(text, path, agent = '*') {
	const groups = [];
	let group = null;
	let open = false;
	for (const line of text.slice(0, 500000).split(/\r\n|\r|\n/)) {
		const match = /^\s*([a-z-]+)\s*:\s*([^#]*)/i.exec(line);
		if (!match) continue;
		const [name, value] = [match[1].toLowerCase(), match[2].trim()];
		if (name === 'user-agent') {
			if (!open) groups.push((group = { agents: [], rules: [] }));
			group.agents.push(value.toLowerCase());
			open = true;
		} else {
			open = false;
			if (group && (name === 'allow' || name === 'disallow') && value) group.rules.push({ allow: name === 'allow', value });
		}
	}
	const own = groups.filter((item) => item.agents.includes(agent.toLowerCase()));
	const rules = (own.length > 0 ? own : groups.filter((item) => item.agents.includes('*'))).flatMap((item) => item.rules);
	const fits = (pattern) => {
		const end = pattern.endsWith('$');
		const parts = (end ? pattern.slice(0, -1) : pattern).split('*');
		let at = parts[0].length;
		if (!path.startsWith(parts[0])) return false;
		for (const [i, part] of parts.slice(1).entries()) {
			const last = end && i === parts.length - 2;
			const found = last ? path.length - part.length : path.indexOf(part, at);
			if (found < at || !path.startsWith(part, found)) return false;
			at = found + part.length;
		}
		return !end || at === path.length;
	};
	const best = rules.filter((rule) => fits(rule.value)).sort((a, b) => b.value.length - a.value.length || Number(b.allow) - Number(a.allow))[0];
	return !best || best.allow;
}

const isPdf = (type, url) => /pdf/i.test(type ?? '') || (!type && /\.pdf$/i.test(new URL(url).pathname));

async function read(address, host) {
	if (!isPublicAddress(address)) return { problem: 'is not a public https address' };
	let response;
	try {
		response = await host.readUrl(address);
	} catch (error) {
		return { problem: oneLine(error?.message ?? 'could not be read').slice(0, 200) };
	}
	if (response.problem) return { problem: response.problem };
	const url = response.url ?? address;
	if (isPdf(response.type, url)) {
		if (!host.pdfToText) return { problem: 'is a PDF, which this host cannot read' };
		try {
			return { url, document: toDocument(await host.pdfToText(response.bytes), 'pdf') };
		} catch {
			return { problem: 'is a PDF without text that can be taken out' };
		}
	}
	if (!/html|xml|text\/plain/i.test(response.type ?? 'text/html')) return { problem: `has the type ${oneLine(response.type).slice(0, 60)}` };
	const text = new TextDecoder(/charset=["']?iso-8859-1/i.test(response.type ?? '') ? 'iso-8859-1' : 'utf-8').decode(response.bytes);
	return { url, document: toDocument(text, /xml/i.test(response.type ?? '') && !/xhtml/i.test(response.type) ? 'xml' : undefined) };
}

/**
 * Which version of a work a supplied text is: the preprint or the article. Their
 * numbers can differ, so a statement must not be recorded as the other one's.
 * The text says so itself if it names one DOI and not the other, or has the stamp
 * of arXiv. Otherwise it is taken to be the work that was asked for.
 * @param preprint  the record of the preprint, if that was asked for
 * @returns {of: 'record' | 'preprint', sure}, or {of: null, other: DOI} if the
 *          text is that of a preprint and the article was asked for
 */
export function versionOfText(supplied, record, preprint) {
	// The head of a page is longer than that of a printed text.
	const start = supplied.text.slice(0, /^\s*</.test(supplied.text) ? 60000 : 8000).toLowerCase();
	const names = (doi) => start.includes(doi) || (doi.startsWith('10.48550/arxiv.') && start.includes(`arxiv:${doi.slice('10.48550/arxiv.'.length)}`));
	const stamp = /\barxiv:(\d{4}\.\d{4,5})(?:v\d+)?\s+\[[a-z-]+(?:\.[a-z-]+)?\]\s+\d{1,2}\s+[a-z]{3}\s+\d{4}/.exec(start)?.[1];
	const article = names(record.doi);
	if (preprint) return article && !stamp && !names(preprint.doi) ? { of: 'record', sure: true } : { of: 'preprint', sure: Boolean(stamp) || (names(preprint.doi) && !article) };
	if (record.kind === 'preprint' || article) return { of: 'record', sure: true };
	const other = record.relations.preprints.find(names) ?? (stamp && `10.48550/arxiv.${stamp}`);
	return other ? { of: null, other } : { of: 'record', sure: false };
}

/**
 * The text to work from.
 *
 * @param record    from `describe`
 * @param host      {readUrl?(url), pdfToText?(bytes), now()}
 * @param supplied  {text, format?, url?} that the person brought themselves
 * @returns {document, evidence_basis, text_sha256, url?, retrieved_at, format, tried: [{url, problem}]}
 *          or {document: null, tried} if there is neither text nor abstract
 */
export async function findText(record, host, supplied) {
	const tried = [];
	const done = async (document, evidence_basis, more) => ({ document, evidence_basis, format: document.format, text_sha256: await sha256Hex(documentText(document)), retrieved_at: host.now(), tried, ...more });
	if (supplied) {
		const document = toDocument(supplied.text, supplied.format);
		if (!isTextOf(document, record.title)) throw new IntakeError('wrong-text', 'The title of this work does not occur near the start of the text that was supplied, so the text may be of another work');
		return done(document, isFullText(document) ? 'full-text' : 'abstract', { supplied: true });
	}
	if (!host.readUrl && record.locations.length > 0) tried.push({ url: record.locations[0].url, problem: 'this host does not fetch texts' });
	const queue = host.readUrl ? record.locations.slice(0, 6).map((location) => location.url) : [];
	const seen = new Set();
	/** Read one address. Returns a document that is the full text, or notes why not. */
	const attempt = async (address) => {
		seen.add(address);
		const { url, document, problem } = await read(address, host);
		if (url) seen.add(url);
		const why = problem ?? (!isTextOf(document, record.title) ? 'does not show the title of this work' : isFullText(document) ? null : 'holds no more than an abstract');
		if (why) tried.push({ url: url ?? address, problem: why });
		return { url, document, ok: !why };
	};
	while (queue.length > 0 && seen.size < 10) {
		const address = queue.shift();
		if (seen.has(address)) continue;
		const page = await attempt(address);
		if (!page.document) continue;
		// A page names its own machine-readable form better than any index does. Only
		// on its own site: a page cannot send the reader anywhere else.
		const { xml, html, pdf } = page.document.links;
		const own = (link) => {
			const next = link && URL.canParse(link, page.url) ? new URL(link, page.url) : null;
			return next && next.host === new URL(page.url).host && !seen.has(next.href) ? [next.href] : [];
		};
		if (page.ok) {
			// Sections and tables are marked in the XML and guessed in the page.
			const [better] = own(xml);
			const marked = better && (await attempt(better));
			const use = marked?.ok ? marked : page;
			return done(use.document, 'full-text', { url: use.url });
		}
		queue.unshift(...own(xml), ...own(html), ...own(pdf));
	}
	if (record.abstract) {
		const document = abstractDocument(record.title, record.abstract, ['dataset', 'software'].includes(record.kind) ? 'Description in the registry' : 'Abstract');
		if (document.blocks.length > 0) return done(document, 'abstract', { from_registry: record.registry });
	}
	return { document: null, tried };
}
