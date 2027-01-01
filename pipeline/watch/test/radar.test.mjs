import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fromCrossref, fromOpenalex, openalexUrls, rank, runRadar } from '../lib/radar.mjs';
import { normaliseDoi } from '../lib/ids.mjs';
import { digestBody } from '../lib/render.mjs';
import { config, fakeClient, json } from './helpers.mjs';

const radar = config('radar.json');
const now = new Date('2027-01-01T00:00:00Z');
const terms = json('openalex-terms.json').results;
const citing = json('openalex-citing.json').results;
const found = [...terms.map((work) => ({ candidate: fromOpenalex(work), topic: 'sensitivity' })), ...citing.map((work) => ({ candidate: fromOpenalex(work), topic: null }))];

test('kinds are labelled from the index, and peer review is claimed only for listed journals', () => {
  const kinds = new Map(found.map(({ candidate }) => [candidate.doi, candidate.kind]));
  assert.equal(kinds.get('10.1007/s00382-026-08486-5'), 'Peer-reviewed article');
  assert.equal(kinds.get('10.5281/zenodo.25416943'), 'Dataset');
  assert.equal(kinds.get('10.1515/9783111680521-007'), 'Book chapter');
  const deposit = fromOpenalex({ doi: '10.5281/zenodo.1', display_name: 'x', type: 'article', primary_location: { source: { type: 'repository' } } });
  assert.match(deposit.kind, /not known/);
});

test('comments and news in listed journals are not called peer-reviewed', () => {
  const works = new Map(json('openalex-comments.json').results.map((work) => [normaliseDoi(work.doi), fromOpenalex(work)]));
  for (const comment of ['10.1038/s41558-026-02827-2', '10.1038/s44168-026-00470-3']) {
    assert.match(works.get(comment).kind, /peer review not confirmed/, comment);
    assert.ok(!works.get(comment).reviewed);
  }
  assert.equal(works.get('10.1038/s41558-026-02810-x').kind, 'Peer-reviewed article');
  const research = json('openalex-comments.json').results.find(({ referenced_works_count: n }) => n > 20);
  assert.ok(!fromOpenalex({ ...research, display_name: 'Reply to: a critique' }).reviewed);
  assert.ok(!fromOpenalex({ ...research, referenced_works_count: undefined }).reviewed, 'no count, no claim');
});

test('a deposit with the title of a reviewed article does not take its place', () => {
  const title = 'Equilibrium climate sensitivity today';
  const article = { doi: '10.1038/real', type: 'article', title, date: '2026-12-01', issns: ['0028-0836'], cites: ['W4382358731'], reviewed: true, kind: 'Peer-reviewed article' };
  const copy = { doi: '10.5281/zenodo.99999999', type: 'preprint', title, date: '2026-12-11', issns: [], cites: radar.topics.flatMap(({ seeds }) => seeds).slice(0, 3).map(({ openalex }) => openalex), kind: 'Preprint (not peer reviewed)' };
  const result = rank([{ candidate: copy, topic: 'sensitivity' }, { candidate: copy, topic: 'tipping' }, { candidate: article, topic: 'sensitivity' }], radar);
  assert.deepEqual(result.ranked.map(({ doi }) => doi), ['10.1038/real']);
  assert.deepEqual(result.ranked[0].sameTitle, [{ doi: copy.doi, kind: copy.kind }]);
  const body = digestBody('2026-W53', { ...result, range: { from: 'a', to: 'b' }, index: 'OpenAlex', notes: [] }, result.ranked);
  assert.match(body, /Same title at: <https:\/\/doi\.org\/10\.5281\/zenodo\.99999999>/);
  assert.doesNotMatch(body, /\/intake 10\.5281/);
});

test('every point of a score is explained', () => {
  const { ranked } = rank(found, radar);
  assert.ok(ranked.length > 0);
  for (const { score, reasons } of ranked) {
    const sum = reasons.reduce((total, reason) => total + Number(/\(([+−]\d+)\)$/.exec(reason)[1].replace('−', '-')), 0);
    assert.equal(sum, score);
  }
  for (let i = 1; i < ranked.length; i += 1) assert.ok(ranked[i - 1].score >= ranked[i].score);
});

test('known, retracted, repeated and identifier-less works are dropped', () => {
  const base = { type: 'article', title: 'Equilibrium climate sensitivity today', date: '2026-12-01', issns: [], cites: [], reviewed: true };
  const of = (extra) => ({ candidate: { ...base, ...extra }, topic: 'sensitivity' });
  const { ranked, dropped } = rank([of({ doi: '10.1/a' }), of({ doi: '10.1/b' }), of({ doi: '10.1/c', retracted: true }), of({ doi: null }), of({ doi: '10.1/known' })], radar, new Set(['10.1/known']));
  assert.deepEqual(ranked.map(({ doi }) => doi), ['10.1/a']);
  assert.deepEqual(dropped, { noDoi: 1, known: 1, notNew: 1, belowScore: 0, duplicate: 1 });
});

test('queries use quoted terms, a date window and first pages only', () => {
  const [search, cites] = openalexUrls(radar.topics[0], { from: '2026-11-27', to: '2027-01-01' }).map((url) => new URL(url).searchParams);
  assert.match(search.get('filter'), /^from_publication_date:2026-11-27,to_publication_date:2027-01-01,title_and_abstract\.search:"equilibrium climate sensitivity"\|/);
  assert.match(cites.get('filter'), /cites:W4382358731\|W3044698812$/);
  assert.equal(search.get('cursor'), null);
});

test('when OpenAlex refuses, the radar goes on with Crossref and says so', async () => {
  const client = fakeClient([['api.openalex.org', new Error('api.openalex.org answered 429')], ['api.crossref.org', json('crossref-radar.json')]]);
  const result = await runRadar(radar, { client, now, known: new Set() });
  assert.equal(result.index, 'Crossref');
  assert.equal(client.calls.filter((url) => url.includes('openalex')).length, 1, 'OpenAlex is not asked again');
  assert.match(result.notes.join(), /no citation signal/);
  assert.ok(result.ranked.some(({ doi }) => doi === '10.1515/9783111680521-007'), 'a title match is kept');
  assert.ok(result.ranked.every(({ kind }) => !/^Peer/.test(kind)));
});

test('both indexes down: reported per topic, nothing thrown', async () => {
  const result = await runRadar(radar, { client: fakeClient([]), now, known: new Set() });
  assert.equal(result.failures.length, radar.topics.length);
  assert.equal(result.ranked.length, 0);
});

test('Crossref records carry their kind', () => {
  assert.equal(fromCrossref({ DOI: '10.1/X', type: 'posted-content', title: ['t'] }).kind, 'Preprint (not peer reviewed)');
});

test('the topic list is well formed', () => {
  const ids = new Set();
  for (const topic of radar.topics) {
    assert.ok(!ids.has(topic.id));
    ids.add(topic.id);
    assert.ok(topic.terms.length && topic.seeds.length);
    for (const seed of topic.seeds) {
      assert.match(seed.openalex, /^W\d+$/);
      assert.match(seed.doi, /^10\.\d{4,9}\/[^\sA-Z]+$/);
    }
    for (const term of topic.terms) assert.doesNotMatch(term, /[|,"]/, 'these characters are OpenAlex filter syntax');
  }
});
