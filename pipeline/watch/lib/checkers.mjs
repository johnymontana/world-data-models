// One checker per kind of channel. Each `parse…` function is pure: a recorded
// response and a baseline in, the newer items out. `CHECKS` adds the request.
//
// A checker also confirms that its channel still shows what we already know
// (the baseline). If it does not, the channel has changed shape and the checker
// fails loudly instead of reporting "nothing new" for ever.

import { compareVersions, doiUrl, isoDate, normaliseDoi, sameVersion } from './ids.mjs';
import { decodeEntities, plain } from './text.mjs';

/**
 * @typedef {object} Item
 * @property {string} version   what is new: a version, an edition or a digest
 * @property {string} title
 * @property {string|null} date  YYYY-MM-DD, or shorter when the source is vaguer
 * @property {string|null} doi
 * @property {string} url
 * @property {string|null} licence
 * @property {string} kind
 * @property {string} [note]
 * @property {boolean} [intake]  false when reading the item as a paper makes no sense
 */

const fail = (message) => {
  throw new Error(message);
};

// Zenodo ------------------------------------------------------------------

/** `latest` is the answer of /api/records/<id>/versions/latest. */
export function parseZenodo(latest, baseline) {
  const record = Number(latest?.id) || fail('Zenodo answered without a record number');
  const concept = Number(latest.conceptrecid) || null;
  const version = plain(latest.metadata?.version ?? '', 60) || `record ${record}`;
  const unpinned = baseline.record === concept;
  const known = unpinned ? !baseline.version || sameVersion(baseline.version, version) : baseline.record === record;
  const doi = normaliseDoi(latest.doi);
  return {
    concept,
    current: `${version} (record ${record})`,
    items: known
      ? []
      : [
          {
            version,
            title: plain(latest.metadata?.title),
            date: latest.metadata?.publication_date ?? null,
            doi,
            url: doi ? doiUrl(doi) : `https://zenodo.org/records/${record}`,
            licence: latest.metadata?.license?.id ?? null,
            kind: latest.metadata?.resource_type?.type ?? 'record'
          }
        ]
  };
}

// Crossref ----------------------------------------------------------------

const KINDS = {
  'journal-article': 'journal article',
  'posted-content': 'preprint',
  monograph: 'report or book',
  book: 'report or book',
  report: 'report'
};

const crossrefDate = (work) => {
  const parts = work.published?.['date-parts']?.[0] ?? work.created?.['date-parts']?.[0];
  return parts ? parts.map((n, i) => String(n).padStart(i ? 2 : 4, '0')).join('-') : null;
};

const crossrefItem = (work, version) => {
  const doi = normaliseDoi(work.DOI);
  return {
    version,
    title: plain(work.title?.[0]),
    date: crossrefDate(work),
    doi,
    url: doi ? doiUrl(doi) : 'https://www.crossref.org/',
    licence: work.license?.[0]?.URL ?? null,
    kind: KINDS[work.type] ?? plain(work.type, 40)
  };
};

/**
 * Editions of an annual series, found by title. An edition counts as new when
 * it is later than the baseline edition, or when the baseline is a preprint and
 * the same edition has now been published.
 */
export function parseCrossrefSeries(message, { titlePattern, baseline }) {
  const pattern = new RegExp(titlePattern, 'i');
  const stageOf = (work) => (work.type === 'posted-content' ? 0 : 1);
  const best = new Map();
  let baselineSeen = false;
  for (const work of message.items ?? []) {
    const edition = Number(pattern.exec(plain(work.title?.[0]))?.[1]);
    if (!edition) continue;
    if (edition === baseline.edition) baselineSeen = true;
    const stage = stageOf(work);
    if (edition < baseline.edition || (edition === baseline.edition && stage <= (baseline.stage === 'preprint' ? 0 : 1))) continue;
    const seen = best.get(edition);
    if (!seen || stage > seen.stage || (stage === seen.stage && crossrefDate(work) > crossrefDate(seen.work))) best.set(edition, { work, stage });
  }
  if (!baselineSeen) fail(`the search no longer finds the ${baseline.edition} edition, so it cannot be trusted to find a newer one`);
  return {
    current: `${baseline.edition}${baseline.stage === 'preprint' ? ' (preprint)' : ''}`,
    items: [...best].sort(([a], [b]) => a - b).map(([edition, { work, stage }]) => crossrefItem(work, `${edition} edition${stage ? '' : ' (preprint)'}`))
  };
}

/** Everything a publisher registers under one DOI pattern after the baseline date. */
export function parseCrossrefPrefix(message, { doiPattern, excludeTitle, baseline }) {
  const wanted = new RegExp(doiPattern, 'i');
  const unwanted = excludeTitle ? new RegExp(excludeTitle, 'i') : null;
  const works = (message.items ?? []).filter((work) => wanted.test(work.DOI));
  if (works.length === 0) fail('no DOI matches the pattern any more');
  const created = (work) => work.created?.['date-time']?.slice(0, 10) ?? '';
  return {
    current: `registrations up to ${baseline.date}`,
    items: works
      .filter((work) => work.type !== 'report-component' && created(work) > baseline.date && !unwanted?.test(plain(work.title?.[0])))
      .map((work) => crossrefItem(work, plain(work.DOI, 80)))
  };
}

/** What a registry says has happened to one DOI we already use. */
export function parseCrossrefStatus(work, baseline = {}) {
  const ignored = new Set((baseline.known ?? []).map(normaliseDoi));
  const items = new Map();
  const add = (doi, version, extra) => {
    const id = normaliseDoi(doi);
    if (id && !ignored.has(id) && !items.has(id)) items.set(id, { version, title: plain(work.title?.[0]), date: null, doi: id, url: doiUrl(id), licence: null, ...extra });
  };
  // Crossref lists the same notice once per source that asserts it.
  for (const update of work['updated-by'] ?? []) {
    const type = plain(update.type, 40).toLowerCase() || 'update';
    add(update.DOI, type, { kind: `${type} notice`, date: update.updated?.['date-time']?.slice(0, 10) ?? null, intake: false });
  }
  for (const [relation, version] of [['is-preprint-of', 'published version'], ['is-previous-version-of', 'newer version'], ['is-replaced-by', 'replacement']]) {
    for (const target of work.relation?.[relation] ?? []) if (target['id-type'] === 'doi') add(target.id, version, { kind: version });
  }
  return { current: 'no notice or newer version registered at the baseline', items: [...items.values()] };
}

// DataCite ----------------------------------------------------------------

/** Editions of an annual dataset, found by title. */
export function parseDataciteSeries(list, { titlePattern, baseline }) {
  const pattern = new RegExp(titlePattern, 'i');
  const best = new Map();
  let baselineSeen = false;
  for (const { attributes } of list.data ?? []) {
    const edition = Number(pattern.exec(plain(attributes.titles?.[0]?.title))?.[1]);
    if (!edition) continue;
    if (edition === baseline.edition) baselineSeen = true;
    if (edition <= baseline.edition) continue;
    const seen = best.get(edition);
    if (!seen || String(attributes.registered) > String(seen.registered)) best.set(edition, attributes);
  }
  if (!baselineSeen) fail(`the search no longer finds the ${baseline.edition} edition, so it cannot be trusted to find a newer one`);
  return {
    current: String(baseline.edition),
    items: [...best].sort(([a], [b]) => a - b).map(([edition, attributes]) => {
      const doi = normaliseDoi(attributes.doi);
      return {
        version: `${edition} edition`,
        title: plain(attributes.titles[0].title),
        date: attributes.registered?.slice(0, 10) ?? null,
        doi,
        url: doiUrl(doi),
        licence: attributes.rightsList?.[0]?.rightsIdentifier ?? null,
        kind: 'dataset'
      };
    })
  };
}

/** DataCite's version attribute is not compared: ESGF uses it for the record, not the data. */
export function parseDataciteStatus(record) {
  const { attributes } = record.data;
  const items = [];
  for (const { relationType, relatedIdentifier } of attributes.relatedIdentifiers ?? []) {
    if (!['IsPreviousVersionOf', 'IsObsoletedBy'].includes(relationType)) continue;
    const doi = normaliseDoi(relatedIdentifier);
    if (doi) items.push({ version: 'newer version', title: plain(attributes.titles?.[0]?.title), date: null, doi, url: doiUrl(doi), licence: null, kind: 'newer version' });
  }
  return { current: 'no newer version registered', items };
}

// Feeds -------------------------------------------------------------------

/** Items of an RSS or Atom feed. Enough for well-formed feeds; no XML library. */
export function parseFeed(xml) {
  const entries = [];
  for (const [, , body] of xml.matchAll(/<(item|entry)\b[^>]*>([\s\S]*?)<\/\1>/gi)) {
    const field = (name) => {
      const match = new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)</${name}>`, 'i').exec(body);
      return match ? decodeEntities(match[1].replace(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/, '$1')).trim() : '';
    };
    const time = Date.parse(field('pubDate') || field('published') || field('updated'));
    entries.push({
      title: plain(field('title')),
      link: field('link') || decodeEntities(/<link\b[^>]*\bhref="([^"]*)"/i.exec(body)?.[1] ?? ''),
      date: Number.isNaN(time) ? null : isoDate(time)
    });
  }
  if (entries.length === 0) fail('the feed has no entries');
  return entries;
}

/** Releases of a Python package: the newest final version after the baseline. */
export function parsePypiFeed(xml, { project, baseline }) {
  const releases = parseFeed(xml).filter(({ title }) => /^\d+(\.\d+)+$/.test(title));
  if (releases.length === 0) fail('the feed lists no final release');
  const newest = releases.reduce((a, b) => (compareVersions(a.title, b.title) >= 0 ? a : b));
  return {
    current: newest.title,
    items:
      compareVersions(newest.title, baseline.version) <= 0
        ? []
        : [{ version: newest.title, title: `${project} ${newest.title}`, date: newest.date, doi: null, url: `https://pypi.org/project/${project}/${newest.title}/`, licence: null, kind: 'software release' }]
  };
}

/** Announcements whose title matches. Links must stay on the feed's own host. */
export function parseNewsFeed(xml, { url, include, exclude, baseline }) {
  const [wanted, unwanted] = [new RegExp(include, 'i'), new RegExp(exclude ?? '(?!)', 'i')];
  const { host } = new URL(url);
  const entries = parseFeed(xml);
  return {
    current: `announcements up to ${baseline.date}`,
    items: entries
      .filter(({ title, date }) => date > baseline.date && wanted.test(title) && !unwanted.test(title))
      .map(({ title, link, date }) => {
        const onHost = URL.canParse(link) && new URL(link).host === host;
        return { version: title, title, date, doi: null, url: onHost ? link : url, licence: null, kind: 'announcement' };
      })
  };
}

// Plain HTTP --------------------------------------------------------------

/** A version number in a small text file; pre-release versions are not news. */
export function parseVersionFile(text, { pattern, url, title, baseline }) {
  const match = new RegExp(pattern).exec(text) ?? fail('the file no longer holds a version number');
  const [, version, suffix = ''] = match;
  const isNew = !suffix && compareVersions(version, baseline.version) > 0;
  return {
    current: `${version}${plain(suffix, 30)}`,
    items: isNew ? [{ version, title: `${title} ${version}`, date: null, doi: null, url, licence: null, kind: 'dataset release' }] : []
  };
}

/** A file that should not change: compared by digest or by validator. */
export function compareFile(value, { url, title, baseline }, { method, date = null }) {
  if (!value) fail(`the host sends no ${method}`);
  return {
    current: `${method} ${value.slice(0, 12)}`,
    items:
      value === baseline.value
        ? []
        : [{ version: `${method} ${value.slice(0, 12)}`, title: `${title}: the file has changed`, date, doi: null, url, licence: null, kind: 'changed file' }]
  };
}

/** Does a yearly page exist, and is it the page we expect? */
export function yearPage(response, year, { titlePattern }) {
  if (response.status === 404) return null;
  const title = plain(/<title[^>]*>([^<]*)/i.exec(response.text)?.[1]);
  if (!response.ok || !title.includes(String(year)) || !new RegExp(titlePattern, 'i').test(title)) fail(`the page for ${year} is not the expected one`);
  return { version: `${year} edition`, title, date: null, doi: null, url: response.url, licence: null, kind: 'report (web page)' };
}

// Requests ----------------------------------------------------------------

const crossref = async (client, params) => (await client.json(`https://api.crossref.org/works?${new URLSearchParams(params)}`)).message;
const FIELDS = 'DOI,title,published,created,type,license';

const hex = (buffer) => [...new Uint8Array(buffer)].map((byte) => byte.toString(16).padStart(2, '0')).join('');

/** @type {Record<string, (entry: any, context: {client: any, now: Date}) => Promise<{current: string, items: Item[]}>>} */
export const CHECKS = {
  zenodo: async ({ check, baseline }, { client }) =>
    parseZenodo(await client.json(`https://zenodo.org/api/records/${check.record ?? baseline.record}/versions/latest`), baseline),

  'crossref-series': async ({ check, baseline }, { client }) => {
    const filter = [...check.filter, `from-pub-date:${baseline.edition - 1}`].join(',');
    return parseCrossrefSeries(await crossref(client, { 'query.title': check.query, filter, rows: 50, select: FIELDS }), { ...check, baseline });
  },

  'crossref-prefix': async ({ check, baseline }, { client }) =>
    parseCrossrefPrefix(await crossref(client, { filter: `prefix:${check.prefix}`, sort: 'created', order: 'desc', rows: 100, select: FIELDS }), { ...check, baseline }),

  'datacite-series': async ({ check, baseline }, { client }) =>
    parseDataciteSeries(await client.json(`https://api.datacite.org/dois?${new URLSearchParams({ query: check.query, 'page[size]': 50, sort: '-created' })}`), { ...check, baseline }),

  'doi-status': async ({ check, baseline }, { client }) => {
    const doi = normaliseDoi(check.doi) ?? fail('not a DOI this tool accepts');
    const [{ RA } = {}] = await client.json(`https://doi.org/doiRA/${doi.split('/')[0]}`);
    if (RA === 'Crossref') return parseCrossrefStatus((await client.json(`https://api.crossref.org/works/${encodeURIComponent(doi)}`)).message, baseline);
    if (RA === 'DataCite') return parseDataciteStatus(await client.json(`https://api.datacite.org/dois/${encodeURIComponent(doi)}`));
    return fail(`no checker for DOIs registered with ${plain(RA ?? 'an unknown agency', 40)}`);
  },

  'pypi-feed': async ({ check, baseline }, { client }) => parsePypiFeed(await client.text(`https://pypi.org/rss/project/${check.project}/releases.xml`), { ...check, baseline }),

  'news-feed': async ({ check, baseline }, { client }) => parseNewsFeed(await client.text(check.url), { ...check, baseline }),

  'version-file': async ({ check, baseline, title }, { client }) => parseVersionFile(await client.text(check.url), { ...check, title, baseline }),

  'file-digest': async ({ check, baseline, title }, { client }) => {
    const { bytes } = await client.request(check.url);
    return compareFile(hex(await crypto.subtle.digest('SHA-256', bytes)), { ...check, title, baseline }, { method: 'sha256' });
  },

  'file-etag': async ({ check, baseline, title }, { client }) => {
    const { headers } = await client.request(check.url, { method: 'HEAD' });
    const modified = Date.parse(headers.get('last-modified'));
    return compareFile(headers.get('etag')?.replace(/^(W\/)?"|"$/g, ''), { ...check, title, baseline }, { method: 'etag', date: Number.isNaN(modified) ? null : isoDate(modified) });
  },

  'year-page': async ({ check, baseline }, { client, now }) => {
    const page = async (year) => yearPage(await client.request(check.url.replace('{year}', year), { accept: [404] }), year, check);
    if (!(await page(baseline.edition))) fail(`the page for ${baseline.edition} is gone, so the address pattern has changed`);
    const items = [];
    for (let year = baseline.edition + 1; year <= now.getUTCFullYear(); year += 1) {
      const item = await page(year);
      if (item) items.push(item);
    }
    return { current: String(baseline.edition), items };
  }
};

