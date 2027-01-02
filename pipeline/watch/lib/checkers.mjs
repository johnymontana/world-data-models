// One checker per kind of channel. Each `parse…` function is pure: a recorded
// response and a baseline in, the newer items out. `CHECKS` adds the request.
//
// A checker also looks for something it already knows, so that a channel that
// changed shape fails loudly instead of reporting "nothing new" for ever. What
// that is depends on the channel: the baseline edition, release or tag; for one
// DOI, that the answer is about that DOI; for a news feed, which drops old items,
// only that every item is dated and the newest is not older than the newest known.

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
 * @property {boolean} [intake]  false when reading the item as a paper makes no sense
 * @property {string} [hold]     why a person has to start the intake
 * @property {string} [key]      identity, where the DOI alone does not give it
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
  'edited-book': 'report or book',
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
 * Editions of a series, found by title: the pattern's first group is the year,
 * and an optional second group the volume, for reports that appear in several
 * volumes a year. An edition counts as new when it is later than the baseline
 * edition, when it is a volume the baseline does not list, or when the baseline
 * is a preprint and the same edition has now been published.
 *
 * A title proves little: anyone can post a preprint with the same one. So
 * `doiPattern` ties the search to one journal, and when several works still claim
 * the same edition, all are raised and a person picks the one to import.
 */
export function parseCrossrefSeries(message, { titlePattern, doiPattern = '', baseline }) {
  const pattern = new RegExp(titlePattern, 'i');
  const wanted = new RegExp(doiPattern, 'i');
  const knownStage = baseline.stage === 'preprint' ? 0 : 1;
  const knownVolumes = new Set(baseline.volumes ?? ['']);
  const missing = new Set(knownVolumes);
  const found = new Map();
  for (const work of message.items ?? []) {
    if (!wanted.test(work.DOI)) continue;
    const [, year, name = ''] = pattern.exec(plain(work.title?.[0])) ?? [];
    const edition = Number(year);
    if (!edition) continue;
    const volume = name.toLowerCase();
    const stage = work.type === 'posted-content' ? 0 : 1;
    if (edition === baseline.edition) missing.delete(volume);
    if (edition < baseline.edition || (edition === baseline.edition && knownVolumes.has(volume) && stage <= knownStage)) continue;
    const key = `${edition} ${volume}`;
    const seen = found.get(key);
    if (!seen || stage > seen.stage) found.set(key, { edition, volume, stage, works: [work] });
    else if (stage === seen.stage) seen.works.push(work);
  }
  if (missing.size) fail(`the search no longer finds the ${baseline.edition} edition${[...missing].filter(Boolean).map((volume) => ` (${volume})`).join('')}, so it cannot be trusted to find a newer one`);
  return {
    current: `${baseline.edition}${baseline.stage === 'preprint' ? ' (preprint)' : ''}`,
    items: [...found.values()]
      .sort((x, y) => x.edition - y.edition || x.volume.localeCompare(y.volume))
      .flatMap(({ edition, volume, stage, works }) =>
        works.map((work) => ({
          ...crossrefItem(work, `${edition} edition${volume && `, ${volume}`}${stage ? '' : ' (preprint)'}`),
          ...(works.length > 1 && { hold: `${works.length} works carry this title and edition, so a person has to pick the right one` })
        }))
      )
  };
}

/** Everything a publisher registers under one DOI pattern after the baseline date. */
export function parseCrossrefPrefix(message, { doiPattern, excludeTitle, baseline }) {
  const wanted = new RegExp(doiPattern, 'i');
  const unwanted = excludeTitle ? new RegExp(excludeTitle, 'i') : null;
  const works = (message.items ?? []).filter((work) => wanted.test(work.DOI));
  if (!works.some((work) => normaliseDoi(work.DOI) === baseline.doi)) fail(`the list no longer holds ${baseline.doi}, so it cannot be trusted to show a newer one`);
  const created = (work) => work.created?.['date-time']?.slice(0, 10) ?? fail('a registration has no date');
  return {
    current: `registrations up to ${baseline.date}`,
    items: works
      .filter((work) => work.type !== 'report-component' && created(work) > baseline.date && !unwanted?.test(plain(work.title?.[0])))
      .map((work) => crossrefItem(work, plain(work.DOI, 80)))
  };
}

/** Notices that matter most, first: a source raises only a few items a week. */
const GRAVE = ['retraction', 'withdrawal', 'removal', 'partial_retraction', 'expression_of_concern'];

/**
 * What a registry says has happened to one DOI we already use. One notice DOI can
 * carry several types, at once or over time, and each type is an item of its own.
 * `baseline.known` lists notices to ignore, as {doi, type}.
 */
export function parseCrossrefStatus(work, baseline = {}) {
  const about = normaliseDoi(work.DOI) ?? fail('the registry sent no record for the DOI');
  const title = plain(work.title?.[0]);
  const notices = new Map();
  const ignored = new Set((baseline.known ?? []).map(({ doi, type }) => `${type}:${normaliseDoi(doi)}`));
  // Crossref lists the same notice once per source that asserts it.
  for (const update of work['updated-by'] ?? []) {
    const doi = normaliseDoi(update.DOI);
    const type = plain(update.type, 40).toLowerCase().replace(/[^a-z]+/g, '_') || 'update';
    const id = `${type}:${doi}`;
    if (!doi || ignored.has(id) || notices.has(id)) continue;
    notices.set(id, { version: type.replaceAll('_', ' '), title, date: update.updated?.['date-time']?.slice(0, 10) ?? null, doi, url: doiUrl(doi), licence: null, kind: `${type.replaceAll('_', ' ')} notice`, intake: false, key: `notice:${type}:${about}:${doi}` });
  }
  const rank = (id) => {
    const at = GRAVE.indexOf(id.split(':')[0]);
    return at < 0 ? GRAVE.length : at;
  };

  // Crossref copies a relation onto both works, whoever registered it. Another
  // publisher's claim to replace our source is worth an issue, not an import.
  const successors = new Map();
  for (const [relation, version] of [['is-preprint-of', 'published version'], ['is-previous-version-of', 'newer version'], ['is-replaced-by', 'replacement']]) {
    for (const target of work.relation?.[relation] ?? []) {
      const doi = target['id-type'] === 'doi' ? normaliseDoi(target.id) : null;
      if (!doi) continue;
      const ours = target['asserted-by'] === 'subject' || doi.split('/')[0] === about.split('/')[0];
      if (successors.has(doi) && !(ours && successors.get(doi).hold)) continue;
      successors.set(doi, { version, title, date: null, doi, url: doiUrl(doi), licence: null, kind: version, ...(!ours && { hold: 'only the other work claims this relation, not the publisher of the source we use' }) });
    }
  }
  return {
    current: 'the record, with no notice or newer version at the baseline',
    items: [...[...notices].sort(([a], [b]) => rank(a) - rank(b)).map(([, item]) => item), ...successors.values()]
  };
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
  for (const { relationType, relatedIdentifier } of attributes.relatedIdentifiers) {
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
    const time = Date.parse(field('pubDate') || field('published') || field('updated') || field('dc:date'));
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
  if (compareVersions(newest.title, baseline.version) < 0) fail(`the newest release listed is ${newest.title}, older than the ${baseline.version} we know`);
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
  if (entries.some(({ date }) => !date)) fail('the feed has an entry without a date, so new ones cannot be told from old');
  if (!entries.some(({ date }) => date >= baseline.newest)) fail(`the feed shows nothing as recent as ${baseline.newest}, the newest entry we know`);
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

/** The highest final x.y.z in the npm registry, even if a preview has the latest tag. */
export function parseNpmPackage(record, { package: name, baseline }) {
  if (record?.name !== name) fail('the npm registry answered for another package');
  const releases = Object.keys(record.versions ?? {}).filter((version) => /^\d+\.\d+\.\d+$/.test(version));
  if (!releases.includes(baseline.version)) fail(`the npm registry no longer lists ${name} ${baseline.version}`);
  const newest = releases.reduce((a, b) => (compareVersions(a, b) >= 0 ? a : b));
  if (newest === baseline.version) return { current: newest, items: [] };
  const item = {
    version: newest,
    title: `${name} ${newest}`,
    date: record.time?.[newest]?.slice(0, 10) ?? null,
    doi: null,
    url: `https://www.npmjs.com/package/${name}/v/${newest}`,
    licence: record.versions[newest].license ?? null,
    kind: 'software release'
  };
  return { current: newest, items: [item] };
}

/** Release tags of a git repository, as the server lists them to `git fetch`. */
export function parseGitTags(refs, { repository, title, baseline }) {
  const versions = [...new Set([...refs.matchAll(/ refs\/tags\/v(\d+\.\d+\.\d+)$/gm)].map(([, version]) => version))];
  if (!versions.includes(baseline.version)) fail(`the repository no longer lists the tag v${baseline.version}`);
  const newest = versions.reduce((a, b) => (compareVersions(a, b) >= 0 ? a : b));
  return {
    current: newest,
    items: newest === baseline.version ? [] : [{ version: newest, title: `${title} ${newest}`, date: null, doi: null, url: `${repository}/tree/v${newest}`, licence: null, kind: 'dataset release' }]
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

/** A registry's record, if it is about the DOI we asked for. */
const sameDoi = (answered, asked) => normaliseDoi(answered) === asked || fail('the registry answered with another DOI');

const crossref = async (client, params) => (await client.json(`https://api.crossref.org/works?${new URLSearchParams(params)}`)).message;
const FIELDS = 'DOI,title,published,created,type,license';

const hex = (buffer) => [...new Uint8Array(buffer)].map((byte) => byte.toString(16).padStart(2, '0')).join('');

/** @type {Record<string, (entry: any, context: {client: any, now: Date}) => Promise<{current: string, items: Item[]}>>} */
export const CHECKS = {
  zenodo: async ({ check, baseline }, { client }) => {
    const result = parseZenodo(await client.json(`https://zenodo.org/api/records/${check.record ?? baseline.record}/versions/latest`), baseline);
    if (check.concept && result.concept !== check.concept) fail('the newest record belongs to another series');
    return result;
  },

  'crossref-series': async ({ check, baseline }, { client }) => {
    const filter = [...check.filter, `from-pub-date:${baseline.edition - 1}`].join(',');
    return parseCrossrefSeries(await crossref(client, { 'query.title': check.query, filter, rows: 50, select: FIELDS }), { ...check, baseline });
  },

  'crossref-prefix': async ({ check, baseline }, { client }) =>
    parseCrossrefPrefix(await crossref(client, { filter: `prefix:${check.prefix}`, sort: 'created', order: 'desc', rows: 1000, select: FIELDS }), { ...check, baseline }),

  'datacite-series': async ({ check, baseline }, { client }) =>
    parseDataciteSeries(await client.json(`https://api.datacite.org/dois?${new URLSearchParams({ query: check.query, 'page[size]': 50, sort: '-created' })}`), { ...check, baseline }),

  'doi-status': async ({ check, baseline }, { client }) => {
    const doi = normaliseDoi(check.doi) ?? fail('not a DOI this tool accepts');
    const [{ RA } = {}] = await client.json(`https://doi.org/doiRA/${doi.split('/')[0]}`);
    if (RA === 'Crossref') {
      const { message } = await client.json(`https://api.crossref.org/works/${encodeURIComponent(doi)}`);
      sameDoi(message.DOI, doi);
      return parseCrossrefStatus(message, baseline);
    }
    if (RA === 'DataCite') {
      const record = await client.json(`https://api.datacite.org/dois/${encodeURIComponent(doi)}`);
      sameDoi(record.data.attributes.doi, doi);
      return parseDataciteStatus(record);
    }
    return fail(`no checker for DOIs registered with ${plain(RA ?? 'an unknown agency', 40)}`);
  },

  'pypi-feed': async ({ check, baseline }, { client }) => parsePypiFeed(await client.text(`https://pypi.org/rss/project/${check.project}/releases.xml`), { ...check, baseline }),

  npm: async ({ check, baseline }, { client }) => {
    const name = check.package.replace('/', '%2F');
    return parseNpmPackage(await client.json(`https://registry.npmjs.org/${name}`), { ...check, baseline });
  },

  'news-feed': async ({ check, baseline }, { client }) => parseNewsFeed(await client.text(check.url), { ...check, baseline }),

  'git-tags': async ({ check, baseline, title }, { client }) => parseGitTags(await client.text(`${check.repository}.git/info/refs?service=git-upload-pack`), { ...check, title, baseline }),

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

