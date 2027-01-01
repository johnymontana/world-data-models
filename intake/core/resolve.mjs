// From a DOI to a checked description of the source: what it is, its licence,
// whether it still stands, and which versions of it exist. Everything a registry
// returns is somebody else's text and is checked before use.

import { doiUrl, normaliseDoi, urlProblem } from '../../knowledge/core/index.mjs';
import { IntakeError } from './errors.mjs';
import { classify, isOpenLicence, readLicence } from './kinds.mjs';
import { fieldText, oneLine, shorten, titleWords } from './plain.mjs';

export const REGISTRIES = {
	crossref: (doi) => `https://api.crossref.org/works/${encodeURIComponent(doi)}`,
	datacite: (doi) => `https://api.datacite.org/dois/${encodeURIComponent(doi)}`,
	openalex: (doi) => `https://api.openalex.org/works/doi:${encodeURIComponent(doi)}`
};

/** The DOI in normal form. Throws `bad-doi`; the message never repeats the input. */
export function readDoi(input) {
	const doi = normaliseDoi(input);
	if (!doi) throw new IntakeError('bad-doi', 'This is not a DOI. A DOI looks like 10.5194/gmd-14-3007-2021, bare or as a doi.org address.');
	return doi;
}

/** GET some JSON; null if it does not exist. Waits and tries again twice. */
export async function getJson(url, { fetch, sleep }) {
	let problem;
	for (let attempt = 0; attempt < 3; attempt++) {
		if (attempt > 0) await sleep(1000 * 2 ** attempt);
		try {
			const response = await fetch(url, { headers: { accept: 'application/json' } });
			if (response.status === 404 || response.status === 410) return null;
			if (response.ok) return await response.json();
			problem = `status ${response.status}`;
			if (response.status < 500 && response.status !== 429) break;
		} catch {
			problem = 'no usable answer';
		}
	}
	throw new IntakeError('metadata-unavailable', `${new URL(url).host} gave ${problem}`);
}

const list = (value) => (Array.isArray(value) ? value : []).filter((item) => item !== null && item !== undefined);
const first = (value) => (Array.isArray(value) ? value[0] : value);
const web = (value) => {
	const url = typeof value === 'string' ? value.replace(/^http:/, 'https:') : '';
	return urlProblem(url) === null ? url : undefined;
};
const dois = (values) => [...new Set(values.map((value) => normaliseDoi(value)).filter(Boolean))];

/** Date parts of a registry as YYYY, YYYY-MM or YYYY-MM-DD, or undefined. */
function dateOf(parts) {
	const [year, month, day] = list(parts).map(Number);
	if (!Number.isInteger(year) || year < 1600 || year > 2200) return undefined;
	const two = (n) => String(n).padStart(2, '0');
	if (!Number.isInteger(month) || month < 1 || month > 12) return String(year);
	return Number.isInteger(day) && day >= 1 && day <= 31 ? `${year}-${two(month)}-${two(day)}` : `${year}-${two(month)}`;
}

// Publishers deposit "Erratum", "expression-of-concern" and "retration" too.
const updateType = (value) => {
	const type = oneLine(String(value)).toLowerCase().replace(/[\s-]+/g, '_').slice(0, 60);
	return /^retr/.test(type) ? 'retraction' : type;
};

function readCrossref(message, today) {
	const relation = (name) => list(message.relation?.[name]).filter((item) => item['id-type'] === 'doi').map((item) => item.id);
	const updates = list(message['updated-by']).map((item) => ({ type: updateType(item.type), doi: normaliseDoi(item.DOI), date: dateOf(item.updated?.['date-parts']?.[0]), by: item.source === 'retraction-watch' ? 'Retraction Watch' : 'the publisher' }));
	const licences = list(message.license).filter((item) => item['content-version'] !== 'tdm' && !(dateOf(item.start?.['date-parts']?.[0]) > today));
	const licence = licences.find((item) => item['content-version'] === 'vor') ?? licences[0];
	const landing = web(message.resource?.primary?.URL);
	return {
		registry: 'Crossref',
		type: message.type,
		subtype: message.subtype ?? undefined,
		title: [first(message.title), first(message.subtitle)].filter((part, i, all) => part && !(i === 1 && all[0]?.includes(part))).join(': '),
		authors: list(message.author).map((author) => author.name ?? [author.given, author.family].filter(Boolean).join(' ')),
		family: message.author?.[0]?.family ?? message.author?.[0]?.name,
		editors: list(message.editor).map((editor) => editor.name ?? [editor.given, editor.family].filter(Boolean).join(' ')),
		date: dateOf((message.published ?? message.issued ?? message.posted)?.['date-parts']?.[0]),
		container: first(message['container-title']) ?? message.institution?.[0]?.name ?? message.publisher,
		institution: message.institution?.[0]?.name,
		publisher: message.publisher,
		url: landing,
		licence: readLicence({ url: licence?.URL }),
		abstract: message.abstract,
		// Only what the journal itself posted: a comment on some other platform says
		// nothing about the review before publication.
		reviews: dois(relation('has-review')).filter((review) => review.split('/')[0] === normaliseDoi(message.DOI)?.split('/')[0]).length,
		relations: { preprints: dois(relation('has-preprint')), published: dois(relation('is-preprint-of')), versionOf: dois(relation('is-version-of')), newer: dois(relation('is-replaced-by')) },
		updates,
		notice: list(message['update-to']).map((item) => ({ type: updateType(item.type), doi: normaliseDoi(item.DOI) })),
		// Registered for text mining, so they only count when the licence opens the work.
		files: list(message.link).filter((item) => item['content-version'] === 'vor').map((item) => ({ url: web(item.URL), type: item['content-type'] })).filter((item) => item.url)
	};
}

function readDatacite({ attributes: a }) {
	const related = (...types) => dois(list(a.relatedIdentifiers).filter((item) => item.relatedIdentifierType === 'DOI' && types.includes(item.relationType)).map((item) => item.relatedIdentifier));
	const isPreprint = a.types?.resourceTypeGeneral === 'Preprint' || a.doi?.toLowerCase().startsWith('10.48550/');
	const rights = list(a.rightsList).map((item) => readLicence({ url: item.rightsUri, id: item.rightsIdentifier })).filter(Boolean);
	const person = (creator) => (creator.nameType !== 'Organizational' && creator.givenName && creator.familyName ? `${creator.givenName} ${creator.familyName}` : /^[^,]+, [^,]+$/.test(creator.name ?? '') && creator.nameType !== 'Organizational' ? creator.name.split(', ').reverse().join(' ') : creator.name);
	// "Issued" is often only a year; a preprint server also says on which day.
	const dated = (type) => list(a.dates).filter((item) => item.dateType === type && typeof item.date === 'string').map((item) => item.date).sort()[0];
	const year = String(a.publicationYear ?? '');
	const issued = [dated('Issued'), dated('Submitted'), dated('Available')].find((date) => date?.startsWith(year) && date.length >= 7) ?? year;
	return {
		registry: 'DataCite',
		type: a.types?.resourceTypeGeneral,
		title: list(a.titles).find((item) => !item.titleType)?.title ?? a.titles?.[0]?.title,
		authors: list(a.creators).map(person),
		family: a.creators?.[0]?.familyName ?? a.creators?.[0]?.name?.split(',')[0],
		editors: [],
		date: dateOf(issued.slice(0, 10).split('-')),
		// The text a preprint server shows is that of the newest version.
		revised: isPreprint ? dateOf(list(a.dates).filter((item) => item.dateType === 'Submitted' && typeof item.date === 'string').map((item) => item.date).sort().at(-1)?.slice(0, 10).split('-')) : undefined,
		container: a.container?.title ?? (typeof a.publisher === 'object' ? a.publisher?.name : a.publisher),
		publisher: typeof a.publisher === 'object' ? a.publisher?.name : a.publisher,
		url: web(a.url),
		version: isPreprint ? undefined : a.version,
		licence: rights.find((item) => item.licence !== 'publisher terms') ?? rights[0] ?? null,
		abstract: (list(a.descriptions).find((item) => item.descriptionType === 'Abstract') ?? a.descriptions?.[0])?.description,
		// Where a preprint server says that a paper was withdrawn.
		comments: list(a.descriptions).filter((item) => item.descriptionType !== 'Abstract').map((item) => item.description),
		reviews: 0,
		// For a preprint server, "is version of" another DOI is the published article.
		relations: { preprints: [], published: isPreprint ? related('IsVersionOf', 'IsPreviousVersionOf') : [], versionOf: isPreprint ? [] : related('IsVersionOf'), newer: isPreprint ? [] : related('IsPreviousVersionOf', 'IsObsoletedBy') },
		updates: list(a.relatedIdentifiers).filter((item) => item.relationType === 'IsObsoletedBy').map((item) => ({ type: 'obsoleted', doi: normaliseDoi(item.relatedIdentifier), by: 'the publisher' })),
		notice: [],
		files: []
	};
}

function readOpenalex(work, doi) {
	const best = list(work.locations).find((item) => normaliseDoi(item.landing_page_url) === doi) ?? work.primary_location ?? {};
	const words = Object.entries(work.abstract_inverted_index ?? {}).flatMap(([word, places]) => list(places).map((place) => [place, word])).sort((a, b) => a[0] - b[0]).slice(0, 5000);
	return {
		registry: 'OpenAlex',
		type: work.type,
		title: work.title,
		authors: list(work.authorships).map((item) => item.author?.display_name),
		editors: [],
		family: work.authorships?.[0]?.author?.display_name?.split(' ').at(-1),
		date: dateOf(String(work.publication_date ?? work.publication_year ?? '').split('-')),
		container: best.source?.display_name,
		url: web(best.landing_page_url),
		licence: null,
		abstract: words.length > 0 ? words.map(([, word]) => word).join(' ') : undefined,
		reviews: 0,
		relations: { preprints: [], published: [], versionOf: [], newer: [] },
		updates: [],
		notice: [],
		files: []
	};
}

const RETRACTED = new Set(['retraction', 'withdrawal', 'removal']);
// The work stands, but a reader has to know.
const CONCERN = new Set(['expression_of_concern', 'concern', 'partial_retraction']);

// Notices have a DOI of their own and no content to take over. Other updates, such
// as a new version, a new edition or an addendum, are works.
const NOTICES = new Set([...RETRACTED, ...CONCERN, 'correction', 'corrigendum', 'erratum', 'clarification']);

// How authors and servers say that a whole work is withdrawn, checked against
// some 150 records of arXiv. "The claims of v1 are withdrawn" is another thing.
const SAID = String.raw`\s+(?:[\w-]+\s+)?(?:paper|article|preprint|manuscript|submission|work|note|version|chapter|dataset|record)\s+(?:(?:is|was|has|have|had|been|being|to|be|needs?|therefore|now|hereby|temporarily|voluntarily)\s+)+(?:withdrawn|retracted)\b`;
const WITHDRAWN = {
	comment: new RegExp(String.raw`^\W*(?:withdrawn|retracted)\b(?!\s+(?:from|by mistake))|[.;]\s+(?:withdrawn|retracted)\s+(?:by(?!\s+mistake)|due|because|pending|upon|at the request)\b|\b(?:this|the)${SAID}|\bauthors?\s+(?:has|have)\s+(?:\w+\s+)?(?:withdrawn|retracted)\s+(?:this|the)\s+(?:paper|article|preprint|manuscript|submission|work)`, 'i'),
	// An abstract may be about withdrawing something.
	abstract: new RegExp(String.raw`^\W*(?:withdrawn|retracted)(?:\s*[:.]|\s+(?:by|at the request|due|because)\b)|(?:^\W*the|\bthis)${SAID}`, 'i')
};
/** What a record says in words about the work being withdrawn. */
function withdrawal(facts) {
	const plain = (text) => (typeof text === 'string' ? oneLine(text.slice(0, 20000).replace(/<[^<>]{0,200}>/g, ' ')) : '');
	const comments = (facts.comments ?? []).map(plain);
	if (comments.some((text) => WITHDRAWN.comment.test(text))) return { certain: true, by: `a comment in its ${facts.registry} record` };
	if (WITHDRAWN.abstract.test(plain(facts.abstract).slice(0, 300))) return { certain: true, by: `the abstract in its ${facts.registry} record` };
	const other = comments.find((text) => /\b(?:withdrawn|retracted)\b/i.test(text));
	return other ? { certain: false, comment: shorten(other, 300) } : null;
}

/**
 * Describe one DOI. Does not follow it to other versions; `resolve` does.
 * @param options {fetch, sleep, today, known: entries of the graph}
 */
export async function describe(doi, { fetch, sleep, today, known = [] }) {
	const io = { fetch, sleep };
	const crossref = await getJson(REGISTRIES.crossref(doi), io);
	const datacite = crossref ? null : await getJson(REGISTRIES.datacite(doi), io);
	const notes = [];
	// The index adds open copies and a second look at retractions. Without it the
	// run goes on, and says so.
	let index = null;
	try {
		index = await getJson(REGISTRIES.openalex(doi), io);
	} catch (error) {
		notes.push(`The open index could not be asked for open copies and retractions (${error.message})`);
	}
	const facts = crossref?.message ? readCrossref(crossref.message, today) : datacite?.data?.attributes ? readDatacite(datacite.data) : index ? readOpenalex(index, doi) : null;
	if (!facts) throw new IntakeError('no-metadata', `Neither Crossref nor DataCite nor OpenAlex has a record of ${doi}`);

	const title = fieldText(facts.title, 500);
	const date = facts.date;
	if (!title) throw new IntakeError('no-metadata', `The record of ${doi} at ${facts.registry} has no title that can be used`);
	if (!date) throw new IntakeError('no-metadata', `The record of ${doi} at ${facts.registry} has no date that can be used`);
	if (Number(date.slice(0, 4)) > Number(today.slice(0, 4)) + 1) throw new IntakeError('no-metadata', `The record of ${doi} at ${facts.registry} is dated ${date}, which lies in the future`);
	const people = facts.authors.map((name) => fieldText(name, 200));
	let authors = people.filter(Boolean);
	if (authors.length < people.length) notes.push(`${people.length - authors.length} author names could not be used as plain text and are left out`);
	if (authors.length === 0) {
		authors = facts.editors.map((name) => fieldText(name, 200)).filter(Boolean);
		if (authors.length > 0) notes.push('The registry names editors and no authors; they are recorded as the authors');
	}
	const container = fieldText(facts.container, 300) ?? undefined;
	if (authors.length === 0) {
		const body = fieldText(facts.institution ?? facts.publisher, 200);
		if (!body) throw new IntakeError('no-metadata', `The record of ${doi} at ${facts.registry} names nobody as its author`);
		authors = [body];
		notes.push('The registry names no author; the publisher is recorded in their place');
	}
	const revised = facts.revised > date && facts.revised <= today ? facts.revised : undefined;
	if (revised) notes.push(`First posted ${date} and revised since; the newest version is of ${revised}. Claims carry the date of the version whose text was read`);
	const { doubts, ...kind } = classify({ ...facts, doi, title, container }, known);

	// The licence of this very version, as the index has it, if the registry has none.
	const own = list(index?.locations).find((item) => normaliseDoi(item.landing_page_url) === doi);
	let licence = facts.licence;
	if (!licence && own?.license) {
		const match = /^cc-(by(?:-nc)?(?:-nd|-sa)?)$/.exec(own.license);
		if (match || own.license === 'public-domain') {
			licence = { licence: match ? `CC-${match[1].toUpperCase()}` : 'public domain' };
			notes.push('The registry states no licence; the one recorded is the open index\'s, without a version');
		}
	}
	if (licence?.licence_url && urlProblem(licence.licence_url)) delete licence.licence_url;
	const status = index?.open_access?.oa_status;
	const openAccess = isOpenLicence(licence?.licence) || /^CC-/.test(licence?.licence ?? '') ? 'open' : { gold: 'open', diamond: 'open', hybrid: 'open', green: 'free-to-read', bronze: 'free-to-read', closed: 'closed' }[status] ?? 'unknown';

	const said = withdrawal(facts);
	const retraction = facts.updates.find((item) => RETRACTED.has(item.type))
		?? (index?.is_retracted ? { type: 'retraction', by: 'OpenAlex' } : undefined)
		?? (/^\W*(?:retracted|withdrawn)(?:\s+(?:article|paper|chapter|preprint))?\s*[:\]]/i.test(title) ? { type: 'retraction', by: 'its title' } : undefined)
		?? (said?.certain ? { type: 'withdrawal', by: said.by } : undefined);
	if (said && !said.certain) doubts.push(`A comment in the ${facts.registry} record speaks of something withdrawn. Read it before using this work: "${said.comment}"`);
	for (const item of facts.notice) {
		if (!item.doi || item.doi === doi || NOTICES.has(item.type)) continue;
		if (['new_version', 'new_edition'].includes(item.type)) notes.push(`The registry records this as a ${item.type.replace('_', ' ')} of ${item.doi}`);
		else doubts.push(`The registry records this as "${item.type.replaceAll('_', ' ')}" to ${item.doi}; look whether it is a work of its own`);
	}
	const corrections = [];
	for (const item of facts.updates) {
		if (RETRACTED.has(item.type) || item.doi === doi || corrections.some((other) => other.type === item.type && other.doi === item.doi)) continue;
		corrections.push({ ...item, type: oneLine(item.type).slice(0, 60), concern: CONCERN.has(item.type) });
	}
	// An index finds published versions that no registry names, and sometimes the
	// wrong ones: `resolve` compares title and first author before it follows one.
	const maybe = kind.kind === 'preprint' ? dois(list(index?.locations).filter((place) => place.version === 'publishedVersion').map((place) => place.landing_page_url)).filter((other) => other !== doi) : [];
	return {
		doi,
		...kind,
		title,
		authors,
		family: fieldText(facts.family, 200) ?? authors[0].split(' ').at(-1),
		year: Number(date.slice(0, 4)),
		date: date > today ? today.slice(0, date.length) : date,
		...(revised && { revised }),
		...(container && { container }),
		url: facts.url ?? doiUrl(doi),
		...(fieldText(String(facts.version ?? ''), 60) && { version: fieldText(String(facts.version), 60) }),
		licence: licence?.licence ?? 'unknown',
		...(licence?.licence_url && { licence_url: licence.licence_url }),
		open_access: openAccess,
		registry: facts.registry,
		registry_type: [facts.type, facts.subtype].filter(Boolean).map((part) => oneLine(String(part)).slice(0, 60)).join(', '),
		abstract: typeof facts.abstract === 'string' ? facts.abstract.slice(0, 100000) : undefined,
		relations: { ...Object.fromEntries(Object.entries(facts.relations).map(([name, values]) => [name, values.filter((value) => value !== doi)])), maybePublished: maybe },
		retraction: retraction ? { by: retraction.by, ...(retraction.doi && { notice: retraction.doi }), ...(retraction.date && { date: retraction.date }) } : null,
		notice_of: facts.notice.filter((item) => item.doi && item.doi !== doi && NOTICES.has(item.type)),
		corrections,
		doubts,
		notes,
		locations: locationsOf(doi, facts, licence, index)
	};
}

/**
 * Where the text of this version may be read, best form first. Only what the
 * metadata calls open. An index joins all versions of a work, last year's
 * edition of a yearly paper included, so a copy counts only if it is this DOI or
 * is marked as the published version.
 */
function locationsOf(doi, facts, licence, index) {
	const out = [];
	const add = (url, from) => {
		const address = web(url);
		if (address && !out.some((item) => item.url === address)) out.push({ url: address, from });
	};
	const open = /^CC|^public domain$/.test(licence?.licence ?? '');
	// The files behind a dataset or a program are not prose to read claims from.
	const isData = ['dataset', 'database', 'software', 'computationalnotebook'].includes(String(facts.type).toLowerCase());
	const arxiv = /^10\.48550\/arxiv\.(.+)$/.exec(doi)?.[1];
	if (arxiv) {
		add(`https://arxiv.org/html/${arxiv}`, 'the HTML form that arXiv makes of a paper');
		add(`https://arxiv.org/pdf/${arxiv}`, 'arXiv');
	} else if (open && !isData) {
		for (const file of facts.files) if (/xml/.test(file.type ?? '')) add(file.url, facts.registry);
		if (facts.url !== doiUrl(doi)) add(facts.url, facts.registry);
		for (const file of facts.files) add(file.url, facts.registry);
	}
	if (!isData) {
		for (const place of list(index?.locations)) {
			if (!place.is_oa) continue;
			const own = normaliseDoi(place.landing_page_url);
			if (own ? own !== doi : place.version !== 'publishedVersion') continue;
			add(place.pdf_url, 'OpenAlex');
			if (!own) add(place.landing_page_url, 'OpenAlex');
		}
	}
	return out;
}
/**
 * Describe the source to import for a DOI.
 *
 * @returns {status: 'new', record, preprint?}   `preprint` is the record asked
 *            for, when the published version is used in its place;
 *          {status: 'known', id, doi, record?}  the graph has it;
 *          {status: 'retracted' | 'notice', record}
 */
export async function resolve(input, options) {
	const doi = readDoi(input);
	const sources = new Map((options.known ?? []).filter((entry) => entry.type === 'Source' && entry.doi).map((entry) => [entry.doi, entry]));
	if (sources.has(doi)) return { status: 'known', doi, id: sources.get(doi).id };
	const record = await describe(doi, options);
	if (record.retraction) return { status: 'retracted', doi, record };
	if (record.notice_of.length > 0) return { status: 'notice', doi, record };
	if (record.kind !== 'preprint') return { status: 'new', doi, record };
	const named = record.relations.published;
	for (const published of [...named, ...record.relations.maybePublished.filter((other) => !named.includes(other))].slice(0, 4)) {
		let better;
		try {
			better = await describe(published, options);
		} catch (error) {
			record.notes.push(`${published} is named as the published version, but it could not be used: ${error.message}`);
			continue;
		}
		if (better.kind === 'preprint') continue;
		const sameTitle = titleWords(better.title).join(' ') === titleWords(record.title).join(' ');
		if (!named.includes(published) && !(sameTitle && titleWords(better.family).join(' ') === titleWords(record.family).join(' '))) {
			record.notes.push(`The open index links ${published} as a published version, but its title or first author differs, so the preprint is used`);
			continue;
		}
		if (better.retraction) return { status: 'retracted', doi: published, record: better, preprint: record };
		const known = sources.get(published);
		if (known) return { status: 'known', doi: published, id: known.id, preprint: record };
		if (!sameTitle) better.doubts.push('The published version has another title than the preprint that was asked for');
		return { status: 'new', doi: published, record: better, preprint: record };
	}
	return { status: 'new', doi, record };
}
