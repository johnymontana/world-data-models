// One run of the watch, with every outside effect passed in.

import { CHECKS, parseZenodo } from './checkers.mjs';
import { isoWeek, normaliseDoi } from './ids.mjs';
import { collectSources } from './manifests.mjs';
import { runRadar } from './radar.mjs';
import { LABELS, digestBody, digestTitle, issueBody, issueTitle, itemKey, readMarkers, summary } from './render.mjs';

/** At most this many issues per source and run. The rest wait for the next run. */
const MAX_PER_SOURCE = 5;

const coveredBy = (entries, url) => entries.some((entry) => (entry.covers ?? []).some((prefix) => url.startsWith(prefix)));

/**
 * Watch entries for every DOI the packs' manifests name. A Zenodo record that
 * belongs to a listed series moves that entry's baseline forward instead, so a
 * pack that adopts a new version silences the old reminder by itself.
 */
async function manifestEntries(sources, entries, client) {
  const added = [];
  const concepts = new Map(entries.filter(({ check }) => check.type === 'zenodo').map((entry) => [entry.check.concept, entry]));
  // Only these entries look for corrections and retractions. An entry that finds
  // newer editions of a paper says nothing about the paper the pack was built from.
  const statusChecked = new Set(entries.filter(({ check }) => check.type === 'doi-status').map(({ check }) => normaliseDoi(check.doi)));
  const seriesBaselines = new Set([...concepts.values()].map(({ baseline }) => normaliseDoi(baseline.doi)));
  for (const { doi, record, version, name, paths } of sources) {
    if (!doi) continue;
    const entry = {
      id: `pack:${doi}`,
      class: 'used',
      title: name ?? doi,
      usedBy: paths.map((path) => `\`${path}\` names it as a source`),
      licence: null,
      nextStep: 'Read what changed, then decide whether to rebuild the pack from the new version.',
      baseline: { version, doi, record },
      check: record ? { type: 'zenodo' } : { type: 'doi-status', doi }
    };
    if (!record) {
      if (!statusChecked.has(doi)) added.push(entry);
      continue;
    }
    try {
      const { concept } = parseZenodo(await client.json(`https://zenodo.org/api/records/${record}/versions/latest`), { record });
      const series = concepts.get(concept);
      if (!series) added.push(entry);
      else if (record !== concept && record > series.baseline.record) series.baseline = { version, doi, record };
    } catch {
      // Keep the entry: its own check reports the failure. A listed series does not need it.
      if (!seriesBaselines.has(doi)) added.push(entry);
    }
  }
  return added;
}

export async function run({ watchlist, radarConfig, manifests, knownDois, client, github, now, dryRun, intakeWorkflow, maxIntakes, openalexKey, parts = ['watch', 'radar'] }) {
  const entries = structuredClone(watchlist.entries);
  const failures = [];
  const notes = [];
  const checked = [];

  // Without the earlier issues a real run could only raise everything again, so
  // it stops here. A dry run carries on and says so.
  let seen = readMarkers([]);
  if (github) {
    try {
      seen = readMarkers(await github.ownIssueBodies());
    } catch (error) {
      if (!dryRun) throw new Error(`cannot read the earlier issues, so nothing was raised: ${error.message}`);
      notes.push(`Earlier issues could not be read, so repeats are not removed: ${error.message}`);
    }
  } else notes.push('Earlier issues were not read, so repeats are not removed.');

  const sources = collectSources(manifests);
  if (parts.includes('watch')) {
    for (const entry of [...entries, ...(await manifestEntries(sources, entries, client))]) {
      try {
        const { current, items } = await CHECKS[entry.check.type](entry, { client, now });
        checked.push({ entry, current, items });
      } catch (error) {
        checked.push({ entry, items: [], error: error.message });
        failures.push({ id: entry.id, message: error.message });
      }
    }
  }

  const actions = [];
  const raised = new Set(seen.items);
  for (const { entry, items } of checked) {
    // Raised items go first, then the limit: what does not fit now comes up again.
    const fresh = new Map(items.map((item) => [itemKey(entry, item), item]).filter(([key]) => !raised.has(key)));
    if (fresh.size > MAX_PER_SOURCE) notes.push(`${entry.id}: ${fresh.size} new items, ${MAX_PER_SOURCE} raised now and the rest in later runs`);
    for (const [key, item] of [...fresh].slice(0, MAX_PER_SOURCE)) {
      raised.add(key);
      actions.push({ entry, item, title: issueTitle(entry, item) });
    }
  }
  // Starts are limited, so sources the app is built from go first.
  actions.sort((a, b) => (a.entry.class === b.entry.class ? 0 : a.entry.class === 'used' ? -1 : 1));

  let digest = null;
  if (parts.includes('radar')) {
    const week = isoWeek(now);
    // What the watch has raised, now or earlier, is not offered a second time.
    const watched = [...seen.items].filter((key) => key.startsWith('doi:')).map((key) => key.slice(4));
    const known = new Set([...knownDois, ...seen.dois, ...watched, ...checked.flatMap(({ items }) => items.map(({ doi }) => doi)).filter(Boolean)]);
    const radar = await runRadar(radarConfig, { client, now, known, openalexKey });
    failures.push(...radar.failures);
    const top = radar.ranked.slice(0, radarConfig.digestSize);
    digest = { title: digestTitle(week), body: digestBody(week, radar, top), top, dropped: radar.dropped, outcome: 'Would open one digest issue' };
    if (seen.digests.has(week)) digest.outcome = `The digest for ${week} exists already`;
    else if (top.length === 0) digest.outcome = 'No candidate scored high enough, so there is no digest';
    else digest.due = true;
    notes.push(...radar.notes);
  }

  if (!dryRun && (actions.length || digest?.due)) await github.ensureLabels(LABELS);

  let intakes = 0;
  for (const action of actions) {
    const { entry, item } = action;
    const intake = (state, reason) => ({ state, reason });
    let plan;
    if (!item.doi) plan = intake('none', 'the item has no DOI');
    else if (item.intake === false) plan = intake('none', 'a notice about a source, to be read by a person');
    else if (item.hold) plan = intake('waiting', item.hold);
    else if (!intakeWorkflow) plan = { ...intake('waiting', 'this repository has no paper-intake workflow yet'), absent: true };
    else if (intakes >= maxIntakes) plan = intake('waiting', `this run had already started its limit of ${maxIntakes}`);
    else plan = intake('started');

    if (plan.state === 'started') intakes += 1;
    // The issue is written as "not started" first and corrected after the start
    // succeeds, so it never claims something that did not happen.
    const waiting = plan.state === 'started' ? intake('waiting', 'the start did not complete') : plan;
    if (dryRun) {
      action.body = issueBody(entry, item, plan);
      action.outcome = `would open an issue${plan.state === 'started' ? ' and start intake' : `; intake: ${plan.reason}`}`;
      continue;
    }
    try {
      const number = await github.createIssue(action.title, issueBody(entry, item, waiting), ['watch', `watch:${entry.class}`]);
      action.outcome = `opened issue ${number}`;
      if (plan.state !== 'started') continue;
      await github.startIntake(intakeWorkflow, { doi: item.doi, issue: number, reason: entry.class });
      action.outcome += ', started intake';
      await github.updateIssue(number, issueBody(entry, item, plan));
    } catch (error) {
      action.outcome = `${action.outcome ?? 'no issue opened'}, then failed`;
      failures.push({ id: itemKey(entry, item), message: error.message, github: true });
    }
  }

  if (!dryRun && digest?.due) {
    try {
      digest.outcome = `Opened digest issue ${await github.createIssue(digest.title, digest.body, ['watch', 'watch:radar'])}`;
    } catch (error) {
      digest.outcome = 'The digest issue could not be opened';
      failures.push({ id: 'digest', message: error.message, github: true });
    }
  }

  const unwatched = sources.filter(({ doi, url }) => !doi && url && !coveredBy(entries, url));
  const report = { dryRun, now, checked, actions, digest, failures, notes, unwatched, manual: watchlist.manual };
  const sourceFailures = checked.filter(({ error }) => error).length;
  return {
    ...report,
    summary: summary(report),
    // One failing source is reported and the job stays green. Nothing working, or
    // GitHub refusing a write, turns it red.
    ok: !failures.some(({ github: write }) => write) && !(checked.length && sourceFailures === checked.length)
  };
}

