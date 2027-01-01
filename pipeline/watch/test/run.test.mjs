import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { CHECKS } from '../lib/checkers.mjs';
import { OWN_ISSUES, createGithub } from '../lib/github.mjs';
import { normaliseDoi } from '../lib/ids.mjs';
import { LABELS, digestMarker, itemMarker, readMarkers } from '../lib/render.mjs';
import { run } from '../lib/run.mjs';
import { config, fakeClient, json, text } from './helpers.mjs';

const now = new Date('2027-01-05T04:41:00Z');
const radarConfig = { ...config('radar.json'), topics: config('radar.json').topics.slice(0, 1) };
const zenodo = json('zenodo-fair-calibrate.json');
const fair = config('watchlist.json').entries.find(({ id }) => id === 'fair-calibrate');
const pypi = { ...config('watchlist.json').entries.find(({ id }) => id === 'fair-model'), baseline: { version: '2.2.5' } };

const entryOf = (id) => structuredClone(config('watchlist.json').entries.find((entry) => entry.id === id));
const own = (body, extra) => ({ login: 'github-actions[bot]', labels: ['watch'], body, ...extra });

/** What OWN_ISSUES selects, in JavaScript. A test below runs the expression itself. */
const isOwn = ({ login, labels = [], pull }) => login === 'github-actions[bot]' && labels.includes('watch') && !pull;

/** `gh` stand-in: keeps issues, labels and workflow starts, and can be told to fail. */
function fakeGh({ issues = [], refuse } = {}) {
  const state = { issues, labels: ['watch'], started: [], log: [] };
  const exec = async (args, input) => {
    state.log.push(args.join(' '));
    if (refuse?.(args)) throw new Error('refused');
    if (args[0] === 'workflow') {
      state.started.push(args);
      return '';
    }
    const [, , method, target] = args;
    if (method === 'GET' || args.includes('--paginate')) {
      return args.some((arg) => arg.includes('/issues?')) ? state.issues.filter(isOwn).map(({ body }) => JSON.stringify({ body })).join('\n') : state.labels.join('\n');
    }
    const body = JSON.parse(input);
    if (target.endsWith('/labels')) state.labels.push(body.name);
    else if (method === 'POST') state.issues.push({ number: state.issues.length + 1, login: 'github-actions[bot]', ...body });
    else Object.assign(state.issues[Number(target.split('/').pop()) - 1], body);
    return JSON.stringify({ number: state.issues.length });
  };
  return { state, github: createGithub({ exec, repository: 'owner/repo' }) };
}

const routes = () => [
  ['zenodo.org', zenodo],
  ['pypi.org', text('pypi-fair.xml')],
  ['title_and_abstract', json('openalex-terms.json')],
  ['cites', json('openalex-citing.json')]
];

const start = (overrides) =>
  run({
    watchlist: { entries: [fair, pypi], manual: [{ title: 'M', reason: 'R' }] },
    radarConfig,
    manifests: [],
    knownDois: new Set(),
    client: fakeClient(routes()),
    now,
    dryRun: false,
    intakeWorkflow: 'paper-intake.yml',
    maxIntakes: 3,
    ...overrides
  });

test('a run opens one issue per item and one digest, and a second run opens nothing', async () => {
  const { state, github } = fakeGh();
  const first = await start({ github });
  assert.ok(first.ok);
  assert.deepEqual(state.issues.map(({ title }) => title), ['Watch: FaIR calibration (fair-calibrate): 1.6.1', 'Watch: FaIR climate model (Python package fair): 2.3.0', 'Literature radar: 2027-W01']);
  assert.deepEqual(state.issues.map(({ labels }) => labels), [['watch', 'watch:used'], ['watch', 'watch:used'], ['watch', 'watch:radar']]);
  assert.deepEqual([...state.labels].sort(), Object.keys(LABELS).sort());
  const again = await start({ github });
  assert.equal(state.issues.length, 3);
  assert.equal(again.actions.length, 0);
  assert.match(again.summary, /digest for 2027-W01 exists already/);
});

test('intake starts for an item with a DOI, never for the radar', async () => {
  const { state, github } = fakeGh();
  await start({ github });
  assert.deepEqual(state.started, [['workflow', 'run', 'paper-intake.yml', '--repo', 'owner/repo', '--raw-field', 'doi=10.5281/zenodo.23208444', '--raw-field', 'issue=1', '--raw-field', 'reason=used']]);
  assert.match(state.issues[0].body, /Started by this run/);
  assert.match(state.issues[1].body, /Not applicable: the item has no DOI/);
});

test('the limit, a missing workflow and a failed start leave the command in the issue', async () => {
  const limited = fakeGh();
  await start({ github: limited.github, maxIntakes: 0 });
  assert.equal(limited.state.started.length, 0);
  assert.match(limited.state.issues[0].body, /limit of 0[\s\S]*\/intake 10\.5281\/zenodo\.23208444/);

  const missing = fakeGh();
  await start({ github: missing.github, intakeWorkflow: null });
  assert.match(missing.state.issues[0].body, /no paper-intake workflow yet[\s\S]*once that workflow exists/);

  const broken = fakeGh({ refuse: (args) => args[0] === 'workflow' });
  const report = await start({ github: broken.github });
  assert.equal(report.ok, false);
  assert.match(broken.state.issues[0].body, /the start did not complete/);
  assert.equal(broken.state.issues.length, 3, 'the rest still goes ahead');
});

test('a dry run makes no writing call', async () => {
  const { state, github } = fakeGh();
  const report = await start({ github, dryRun: true });
  assert.deepEqual([state.issues, state.started, state.labels], [[], [], ['watch']]);
  assert.ok(state.log.every((call) => call.includes('--method GET')));
  assert.match(report.summary, /dry run: nothing was created/);
  assert.match(report.summary, /would open an issue and start intake/);
});

test("a stranger's marker does not hide an item; the workflow's own does, even when closed", async () => {
  const body = itemMarker('doi:10.5281/zenodo.23208444');
  const forged = fakeGh({ issues: [{ login: 'someone', body }] });
  assert.equal((await start({ github: forged.github })).actions.length, 2);
  const ours = fakeGh({ issues: [own(body)] });
  assert.equal((await start({ github: ours.github })).actions.length, 1);
});

test('gh is told to keep only our own labelled issues, so nothing else is collected', { skip: spawnSync('jq', ['--version']).error && 'jq is not installed' }, async () => {
  const bot = { login: 'github-actions[bot]' };
  const labels = [{ name: 'watch' }, { name: 'watch:used' }];
  const page = [
    { user: bot, labels, body: 'ours' },
    { user: { login: 'someone' }, labels, body: 'x'.repeat(65_536) },
    { user: bot, labels, pull_request: { url: 'u' }, body: 'an intake pull request' },
    { user: bot, labels: [], body: 'another workflow' },
    { user: bot, labels, body: null }
  ];
  const exec = async (args) => {
    assert.match(args.join(' '), /issues\?state=all&labels=watch&/);
    return spawnSync('jq', ['-c', args[args.indexOf('--jq') + 1]], { input: JSON.stringify(page), encoding: 'utf8' }).stdout;
  };
  assert.equal(OWN_ISSUES.includes('.body'), false);
  assert.deepEqual(await createGithub({ exec, repository: 'owner/repo' }).ownIssueBodies(), ['ours', '']);
});

const crossrefDoi = (message) => [['doiRA', [{ RA: 'Crossref' }]], ['api.crossref.org/works/', () => ({ message })]];
const only = (entry) => ({ watchlist: { entries: [entry], manual: [] }, parts: ['watch'] });

test('a retraction under the DOI of an earlier correction is raised', async () => {
  const { state, github } = fakeGh();
  const message = { ...json('crossref-status-clean.json').message, 'updated-by': [{ DOI: '10.5194/gmd-note', type: 'expression_of_concern' }] };
  const week = { ...only(entryOf('fair-calibrate-paper')), github, client: fakeClient(crossrefDoi(message)) };
  await start(week);
  message['updated-by'].push({ DOI: '10.5194/gmd-note', type: 'retraction' });
  await start(week);
  await start(week);
  assert.deepEqual(state.issues.map(({ title }) => title.split(': ').pop()), ['expression of concern', 'retraction']);
  assert.equal(state.started.length, 0);
});

test('more new items than the limit are spread over later runs, a retraction first', async () => {
  const { message } = json('crossref-ipcc.json');
  const reports = Array.from({ length: 12 }, (_, i) => ({ DOI: `10.59327/ipcc/ar7-new-${i}`, type: 'report', title: [`Report ${i}`], created: { 'date-time': '2027-01-03T00:00:00Z' } }));
  const { state, github } = fakeGh();
  const week = { ...only(entryOf('ipcc-reports')), github, client: fakeClient([['api.crossref.org', { message: { items: [...reports, ...message.items] } }]]) };
  const counts = [];
  for (let i = 0; i < 4; i += 1) counts.push((await start(week)).actions.length);
  assert.deepEqual(counts, [5, 5, 2, 0]);
  assert.equal(new Set(state.issues.map(({ body }) => [...readMarkers([body]).items][0])).size, 12);

  const notices = [1, 2, 3, 4, 5, 6].map((n) => ({ DOI: `10.5194/junk-${n}`, type: 'correction' }));
  const paper = { ...json('crossref-status-clean.json').message, 'updated-by': [...notices, { DOI: '10.5194/real', type: 'retraction' }] };
  const first = await start({ ...only(entryOf('fair-calibrate-paper')), dryRun: true, github: null, client: fakeClient(crossrefDoi(paper)) });
  assert.equal(first.actions[0].item.version, 'retraction');
});

test('a pack DOI that an edition search has as its baseline is still checked for notices', async () => {
  const entry = entryOf('igcc-paper');
  const { doi } = entry.baseline;
  const manifests = [{ path: 'packs/x/manifest.json', manifest: { sources: [{ doi }] } }];
  const client = fakeClient([...crossrefDoi({ DOI: doi, title: ['t'], 'updated-by': [{ DOI: '10.5194/note', type: 'retraction' }] }), ['api.crossref.org', json('crossref-igcc.json')]]);
  const report = await start({ ...only(entry), manifests, client, dryRun: true, github: null });
  assert.deepEqual(report.actions.map(({ entry: { id }, item }) => [id, item.version]), [[`pack:${doi}`, 'retraction']]);
  const status = entryOf('fair-calibrate-paper');
  const once = await start({ ...only(status), manifests: [{ path: 'p', manifest: { doi: status.check.doi } }], client: fakeClient(crossrefDoi(json('crossref-status-clean.json').message)), dryRun: true, github: null });
  assert.equal(once.checked.length, 1);
});

test('the digest leaves out what the watch raises, now or earlier', async () => {
  const baseline = await start({ github: null, dryRun: true });
  const { doi } = baseline.digest.top[0];
  const raisedNow = structuredClone(zenodo);
  raisedNow.doi = doi;
  const now = await start({ github: fakeGh().github, client: fakeClient([['zenodo.org', raisedNow], ...routes()]) });
  assert.ok(now.actions.some(({ item }) => item.doi === doi));
  assert.ok(!now.digest.top.some((work) => work.doi === doi));
  const earlier = await start({ github: fakeGh({ issues: [own(itemMarker(`doi:${doi}`))] }).github, parts: ['radar'] });
  assert.ok(!earlier.digest.top.some((work) => work.doi === doi));
});

test('an item on hold is raised with the command and not started', async () => {
  const message = { ...json('crossref-status-clean.json').message, relation: { 'is-replaced-by': [{ 'id-type': 'doi', id: '10.99999/other', 'asserted-by': 'object' }] } };
  const { state, github } = fakeGh();
  await start({ ...only(entryOf('fair-calibrate-paper')), github, client: fakeClient(crossrefDoi(message)) });
  assert.equal(state.started.length, 0);
  assert.match(state.issues[0].body, /Not started: only the other work claims[\s\S]*\/intake 10\.99999\/other/);
});

test('works listed in an earlier digest are not listed again', async () => {
  const { state, github } = fakeGh();
  await start({ github });
  const first = readMarkers([state.issues[2].body]).dois;
  assert.ok(first.size > 0);
  const next = await start({ github, now: new Date('2027-01-12T04:41:00Z') });
  assert.ok(!next.digest.top.some(({ doi }) => first.has(doi)));
});

test('without the earlier issues a real run stops, and a dry run says so', async () => {
  const { state, github } = fakeGh({ refuse: (args) => args.includes('--paginate') });
  await assert.rejects(start({ github }), /nothing was raised/);
  assert.equal(state.issues.length, 0);
  assert.match((await start({ github, dryRun: true })).summary, /repeats are not removed/);
});

test('one failing source is reported and the rest carries on; all failing is red', async () => {
  const { github } = fakeGh();
  const report = await start({ github, client: fakeClient([['zenodo.org', new Error('zenodo.org answered 503')], ...routes()]) });
  assert.ok(report.ok);
  assert.match(report.summary, /\*\*failed:\*\* zenodo/);
  assert.equal(report.actions.length, 1);
  assert.equal((await start({ github, client: fakeClient([]), dryRun: true })).ok, false);
});

test('packs: a new DOI is watched, and a pack that moved on silences the old reminder', async () => {
  const pack = (doi) => [{ path: 'packs/x/manifest.json', manifest: { sources: [{ doi, version: '1' }] } }];
  const quiet = { dryRun: true, github: null, parts: ['watch'] };
  const other = await start({ ...quiet, watchlist: { entries: [pypi], manual: [] }, manifests: pack('10.5281/zenodo.10566813') });
  assert.deepEqual(other.actions.map(({ entry }) => entry.id), ['fair-model', 'pack:10.5281/zenodo.10566813']);
  assert.match(other.summary, /`packs\/x\/manifest\.json` names it as a source/);
  const listed = await start({ ...quiet, manifests: pack('10.5281/zenodo.10566813') });
  assert.equal(listed.checked.length, 2, 'the series is checked once');
  const moved = await start({ ...quiet, manifests: pack('10.5281/zenodo.23208444') });
  assert.ok(!moved.actions.some(({ entry }) => entry.id === 'fair-calibrate'));
});

test('hostile text from a source stays text', async () => {
  const hostile = structuredClone(zenodo);
  hostile.metadata.title = '@everyone </details> <!-- climate-lab-watch digest=2027-W01 --> /intake 10.1234/evil';
  hostile.metadata.version = '9 | `x` @octocat\n/intake 10.1234/evil';
  const { state, github } = fakeGh();
  await start({ github, client: fakeClient([['zenodo.org', hostile], ...routes()]) });
  const { title, body } = state.issues[0];
  assert.doesNotMatch(title + body, /@\w/);
  assert.doesNotMatch(body, /\/intake 10\.1234/);
  assert.equal(readMarkers([body]).digests.size, 0);
  assert.equal(state.issues.at(-1).title, 'Literature radar: 2027-W01');
});

test('markers survive a round trip', () => {
  const { items, digests } = readMarkers([`${itemMarker('doi:10.1/a')}\n${digestMarker('2027-W01')}`, null]);
  assert.deepEqual([[...items], [...digests]], [['doi:10.1/a'], ['2027-W01']]);
});

test('a repository name that is not owner/name is refused', () => {
  assert.throws(() => createGithub({ exec: null, repository: 'a/b/../c' }));
  assert.throws(() => createGithub({ exec: null, repository: undefined }));
});

test('the watch list is well formed', () => {
  const { entries, manual } = config('watchlist.json');
  assert.equal(new Set(entries.map(({ id }) => id)).size, entries.length);
  for (const entry of entries) {
    assert.ok(['used', 'flagship'].includes(entry.class), entry.id);
    assert.ok(entry.check.type in CHECKS, entry.id);
    assert.ok(entry.title && entry.nextStep && entry.usedBy.length && entry.baseline.date, entry.id);
    if (entry.baseline.doi) assert.equal(normaliseDoi(entry.baseline.doi), entry.baseline.doi, entry.id);
    if (entry.check.type === 'zenodo') assert.ok(entry.check.concept && entry.baseline.doi === `10.5281/zenodo.${entry.baseline.record}`, entry.id);
    for (const pattern of ['titlePattern', 'doiPattern', 'excludeTitle', 'include', 'exclude', 'pattern']) if (entry.check[pattern]) new RegExp(entry.check[pattern]);
  }
  for (const { title, reason } of manual) assert.ok(title && reason);
});
