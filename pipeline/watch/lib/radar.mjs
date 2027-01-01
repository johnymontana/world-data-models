// The literature radar: recent publications on the lab's topics, ranked by a
// short sum whose every term is printed beside the result.

import { isoDate, normaliseDoi } from './ids.mjs';
import { plain } from './text.mjs';

const WEIGHTS = { topicInTitle: 3, topicInAbstract: 1, moreTopics: 1, seed: 2, moreSeeds: 1, mostSeeds: 4, venue: 2, reviewed: 1, selfDeposited: -2 };

/**
 * Journals also print comments, news and interviews, and the index calls most of
 * them articles. They cite little. Of 29 recent items in Nature and Nature
 * Climate Change whose own page states a type (2027-01-01), 18 news and comment
 * items had 0 to 10 references, a Brief Communication 14, and nine Articles and a
 * Perspective 37 to 104; two more Comments checked separately had 11 and 14.
 * Below this count peer review is not claimed.
 */
const RESEARCH_REFERENCES = 20;
const COMMENTARY = /^(comments? on|reply to|response to|correction|corrigendum|erratum|editorial)\b/i;

/** Kinds that are not new knowledge in their own right. */
const SKIPPED = new Set(['paratext', 'peer-review', 'erratum', 'retraction', 'supplementary-materials', 'editorial', 'letter', 'grant', 'libguides', 'reference-entry']);

const SELECT = 'id,doi,display_name,type,publication_date,primary_location,open_access,is_retracted,authorships,referenced_works,referenced_works_count';

export const openalexId = (value) => /W\d+$/.exec(String(value))?.[0] ?? null;

const fold = (text) => plain(text, 1000).toLowerCase().replace(/[‐-―-]/g, ' ').replace(/[^\p{L}\p{N}. ]/gu, '').replace(/\s+/g, ' ').trim();

/** The two OpenAlex queries for a topic: its search terms, and works citing its seeds. */
export function openalexUrls(topic, { from, to }) {
  const dates = `from_publication_date:${from},to_publication_date:${to}`;
  const url = (filter, sort) => `https://api.openalex.org/works?${new URLSearchParams({ filter: `${dates},${filter}`, 'per-page': 100, select: SELECT, ...(sort && { sort }) })}`;
  return [
    url(`title_and_abstract.search:${topic.terms.map((term) => `"${term}"`).join('|')}`),
    url(`cites:${topic.seeds.map((seed) => seed.openalex).join('|')}`, 'cited_by_count:desc')
  ];
}

/** Without OpenAlex: Crossref by topic. It gives no citations of seed works that we can use. */
export function crossrefUrl(topic, { from, to }) {
  return `https://api.crossref.org/works?${new URLSearchParams({
    'query.bibliographic': topic.terms.join(' '),
    filter: `from-pub-date:${from},until-pub-date:${to}`,
    rows: 100,
    select: 'DOI,title,type,published,container-title,ISSN,author,license,publisher'
  })}`;
}

function kindOf({ type, display_name: title, primary_location: location, referenced_works_count: references }) {
  const source = location?.source ?? {};
  const repository = source.type === 'repository';
  if (type === 'dataset') return { kind: 'Dataset' };
  if (type === 'software') return { kind: 'Software' };
  if (type === 'preprint') return { kind: 'Preprint (not peer reviewed)' };
  if (type === 'report') return { kind: 'Report' };
  if (type === 'book-chapter' || type === 'book') return { kind: type === 'book' ? 'Book' : 'Book chapter' };
  if (type === 'dissertation') return { kind: 'Dissertation' };
  if (type === 'article' || type === 'review' || type === 'data-paper') {
    if (repository) return { kind: 'Repository deposit (peer review not known)', selfDeposited: true };
    if (source.type === 'journal' && source.is_core) {
      if (!(references >= RESEARCH_REFERENCES) || COMMENTARY.test(plain(title))) return { kind: 'Journal item, possibly a comment or news (peer review not confirmed)' };
      return { kind: type === 'review' ? 'Peer-reviewed review article' : 'Peer-reviewed article', reviewed: true };
    }
    if (source.type === 'journal') return { kind: 'Journal article (peer review not confirmed)' };
  }
  return { kind: `${plain(type, 40) || 'Work'} (peer review not known)` };
}

export function fromOpenalex(work) {
  const source = work.primary_location?.source;
  const authors = work.authorships ?? [];
  return {
    doi: normaliseDoi(work.doi),
    title: plain(work.display_name, 400),
    type: work.type,
    date: work.publication_date ?? null,
    venue: plain(source?.display_name, 160) || null,
    issns: source?.issn ?? [],
    author: plain(authors[0]?.author?.display_name, 80) || null,
    moreAuthors: authors.length > 1,
    openAccess: typeof work.open_access?.is_oa === 'boolean' ? work.open_access.is_oa : null,
    retracted: work.is_retracted === true,
    cites: (work.referenced_works ?? []).map(openalexId),
    ...kindOf(work)
  };
}

export function fromCrossref(work) {
  const journal = work.type === 'journal-article';
  const preprint = work.type === 'posted-content';
  const parts = work.published?.['date-parts']?.[0] ?? [];
  const first = work.author?.[0];
  return {
    doi: normaliseDoi(work.DOI),
    title: plain(work.title?.[0], 400),
    type: work.type === 'peer-review' ? 'peer-review' : work.type,
    date: parts.length ? parts.map((n, i) => String(n).padStart(i ? 2 : 4, '0')).join('-') : null,
    venue: plain(work['container-title']?.[0] ?? work.publisher, 160) || null,
    issns: work.ISSN ?? [],
    author: plain([first?.given, first?.family].filter(Boolean).join(' ') || first?.name, 80) || null,
    moreAuthors: (work.author?.length ?? 0) > 1,
    openAccess: null,
    retracted: /^retract/i.test(plain(work.title?.[0])),
    cites: [],
    kind: journal ? 'Journal article (peer review not confirmed)' : preprint ? 'Preprint (not peer reviewed)' : plain(work.type, 40)
  };
}

/** Score one candidate. Reasons are our own words and configured names only. */
export function score(candidate, config) {
  const title = fold(candidate.title);
  const reasons = [];
  let total = 0;
  const give = (points, reason) => {
    total += points;
    reasons.push(`${reason} (${points > 0 ? '+' : '−'}${Math.abs(points)})`);
  };

  const inTitle = config.topics.filter((topic) => topic.terms.some((term) => title.includes(fold(term))));
  const found = config.topics.filter((topic) => inTitle.includes(topic) || candidate.topics.has(topic.id));
  if (inTitle.length) give(WEIGHTS.topicInTitle, `title matches ${inTitle[0].title}`);
  else if (found.length) give(WEIGHTS.topicInAbstract, `abstract matches ${found[0].title}`);
  const others = found.filter((topic) => topic !== (inTitle[0] ?? found[0]));
  if (others.length) give(WEIGHTS.moreTopics, `also matches ${others.map((topic) => topic.title).join(', ')}`);

  const seeds = new Map(config.topics.flatMap((topic) => topic.seeds).map((seed) => [seed.openalex, seed]));
  const cited = [...new Set(candidate.cites)].filter((id) => seeds.has(id)).map((id) => seeds.get(id).label);
  if (cited.length) give(Math.min(WEIGHTS.seed + (cited.length - 1) * WEIGHTS.moreSeeds, WEIGHTS.mostSeeds), `cites ${cited.join('; ')}`);

  if (candidate.issns.some((issn) => issn in config.venues)) give(WEIGHTS.venue, 'venue on the watch list');
  if (candidate.reviewed) give(WEIGHTS.reviewed, 'peer-reviewed journal');
  if (candidate.selfDeposited) give(WEIGHTS.selfDeposited, 'self-deposited, no journal');
  return { ...candidate, score: total, reasons };
}

/**
 * Merge, filter and rank. `known` holds DOIs already in the knowledge graph or
 * an earlier digest. Ties go to the newer work, then to the DOI, so a run can be
 * repeated exactly.
 */
export function rank(found, config, known = new Set()) {
  const byDoi = new Map();
  const dropped = { noDoi: 0, known: 0, notNew: 0, belowScore: 0, duplicate: 0 };
  for (const { candidate, topic } of found) {
    if (!candidate.doi) dropped.noDoi += 1;
    else if (known.has(candidate.doi)) dropped.known += 1;
    else if (candidate.retracted || SKIPPED.has(candidate.type) || !candidate.title) dropped.notNew += 1;
    else {
      const seen = byDoi.get(candidate.doi) ?? { ...candidate, topics: new Set() };
      if (topic) seen.topics.add(topic);
      byDoi.set(candidate.doi, seen);
    }
  }
  const scored = [...byDoi.values()].map((candidate) => score(candidate, config));
  const relevant = scored.filter((candidate) => candidate.score >= config.minimumScore);
  dropped.belowScore = scored.length - relevant.length;
  const byScore = (a, b) => b.score - a.score || String(b.date).localeCompare(String(a.date)) || a.doi.localeCompare(b.doi);
  // A preprint and its article, or several versions of a deposit, share a title.
  // So can a stranger's deposit, so the work with the best standing represents
  // the title whatever its score, and the others are named beside it.
  const standing = ({ reviewed, issns }) => (reviewed ? 2 : 0) + (issns.some((issn) => issn in config.venues) ? 1 : 0);
  const titles = Map.groupBy(scored, ({ title }) => fold(title));
  const ranked = [...Map.groupBy(relevant, ({ title }) => fold(title))]
    .map(([title, group]) => {
      const [best] = group.sort((a, b) => standing(b) - standing(a) || byScore(a, b));
      return { ...best, sameTitle: titles.get(title).filter(({ doi }) => doi !== best.doi).map(({ doi, kind }) => ({ doi, kind })) };
    })
    .sort(byScore);
  dropped.duplicate = relevant.length - ranked.length;
  return { ranked, dropped };
}

/** Query every topic. One failing topic does not stop the others. */
export async function runRadar(config, { client, now, known, openalexKey }) {
  const range = { from: isoDate(now.getTime() - config.windowDays * 86_400_000), to: isoDate(now) };
  const headers = openalexKey ? { Authorization: `Bearer ${openalexKey}` } : {};
  const found = [];
  const failures = [];
  const notes = [];
  let index = 'OpenAlex';
  for (const topic of config.topics) {
    try {
      if (index === 'OpenAlex') {
        try {
          const [terms, citing] = openalexUrls(topic, range);
          for (const [url, id, what] of [[terms, topic.id, 'matches'], [citing, null, 'citing works']]) {
            const { results, meta } = await client.json(url, { headers });
            if (!Array.isArray(results)) throw new Error('OpenAlex sent no results list');
            if (meta?.count > results.length) notes.push(`${topic.title}: read ${results.length} of ${meta.count} ${what}`);
            for (const work of results) found.push({ candidate: fromOpenalex(work), topic: id });
          }
          continue;
        } catch (error) {
          index = 'Crossref';
          notes.push(`OpenAlex failed at “${topic.title}” (${error.message}); this and later topics came from Crossref, which gives no citation signal`);
        }
      }
      const { message } = await client.json(crossrefUrl(topic, range));
      // Crossref matches loosely, so only a term in the title counts as a match.
      for (const work of message.items) {
        const candidate = fromCrossref(work);
        const title = fold(candidate.title);
        if (topic.terms.some((term) => title.includes(fold(term)))) found.push({ candidate, topic: topic.id });
      }
    } catch (error) {
      failures.push({ id: `radar:${topic.id}`, message: error.message });
    }
  }
  return { ...rank(found, config, known), range, notes, failures, index };
}
