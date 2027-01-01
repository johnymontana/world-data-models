#!/usr/bin/env node
// The source watch. Reads the watch list and the radar topics, asks each source
// what is new, and raises issues. See README.md.
//
//   node pipeline/watch/watch.mjs --dry-run            prints what it would do
//   node pipeline/watch/watch.mjs --dry-run --only radar
//   node pipeline/watch/watch.mjs --dry-run --no-github   do not read earlier issues
//
// Without --dry-run it runs only inside GitHub Actions.

import { execFile } from 'node:child_process';
import { appendFile, access, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createGithub } from './lib/github.mjs';
import { createClient } from './lib/http.mjs';
import { findDois, normaliseDoi } from './lib/ids.mjs';
import { collectSources } from './lib/manifests.mjs';
import { run } from './lib/run.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const INTAKE = 'paper-intake.yml';
/** The knowledge graph's query tool. `dois` prints one "<doi><tab><source id>" line per source. */
const QUERY = 'pipeline/knowledge/query.mjs';

const exists = (file) => access(file).then(() => true, () => false);
const readJson = async (file) => JSON.parse(await readFile(file, 'utf8'));

async function filesIn(folder, wanted, skip = new Set(['node_modules', 'target', '.git', 'build', '.svelte-kit', 'pipeline'])) {
  const files = [];
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const full = path.join(folder, entry.name);
    if (entry.isDirectory() && !skip.has(entry.name)) files.push(...(await filesIn(full, wanted, skip)));
    else if (entry.isFile() && wanted(full)) files.push(full);
  }
  return files.sort();
}

const exec = (command, args, input) =>
  new Promise((resolve, reject) => {
    const child = execFile(command, args, { timeout: 120_000, maxBuffer: 64_000_000 }, (error, stdout, stderr) =>
      error ? reject(new Error(`${command} ${args.slice(0, 3).join(' ')}: ${stderr.trim().split('\n')[0] || error.message}`)) : resolve(stdout)
    );
    child.stdin.on('error', () => {});
    child.stdin.end(input ?? '');
  });

/** DOIs the knowledge graph holds already: its own query if there is one, and the committed pack files. */
async function knownDois(manifests) {
  const known = new Set(collectSources(manifests).map(({ doi }) => doi).filter(Boolean));
  for (const file of await filesIn(root, (name) => /packs\/knowledge\/nodes\.[^/]+\.jsonl$/.test(name))) findDois(await readFile(file, 'utf8')).forEach((doi) => known.add(doi));
  let note = `${QUERY} does not exist yet; known DOIs come from the pack files alone (${known.size})`;
  if (await exists(path.join(root, QUERY))) {
    try {
      const listed = (await exec(process.execPath, [path.join(root, QUERY), 'dois'])).split(/\s+/).map(normaliseDoi).filter(Boolean);
      listed.forEach((doi) => known.add(doi));
      note = `${QUERY} listed ${listed.length} known DOIs`;
    } catch (error) {
      note = `${QUERY} failed (${error.message}); known DOIs come from the pack files alone`;
    }
  }
  return { known, note };
}

const { values: options } = parseArgs({
  options: { 'dry-run': { type: 'boolean', default: false }, 'no-github': { type: 'boolean', default: false }, only: { type: 'string' } }
});
const dryRun = options['dry-run'] || process.env.DRY_RUN === 'true';
if (!dryRun && process.env.GITHUB_ACTIONS !== 'true') throw new Error('Outside GitHub Actions this tool only runs with --dry-run.');
if (options.only && !['watch', 'radar'].includes(options.only)) throw new Error('--only takes "watch" or "radar".');

const limit = process.env.MAX_AUTO_INTAKES || '3';
if (!/^\d{1,2}$/.test(limit)) throw new Error('MAX_AUTO_INTAKES must be a whole number from 0 to 99.');
const contact = process.env.WATCH_CONTACT?.trim();
if (contact && !/^[\w.@:/+ -]{1,100}$/.test(contact)) throw new Error('WATCH_CONTACT holds characters that do not belong in a header.');

const manifests = [];
for (const file of await filesIn(root, (name) => path.basename(name) === 'manifest.json')) manifests.push({ path: path.relative(root, file), manifest: await readJson(file) });
const { known, note } = await knownDois(manifests);

const report = await run({
  watchlist: await readJson(path.join(here, 'watchlist.json')),
  radarConfig: await readJson(path.join(here, 'radar.json')),
  manifests,
  knownDois: known,
  client: createClient({ userAgent: `climate-lab-tools/0.1${contact ? ` (${contact})` : ''}` }),
  github: options['no-github'] ? null : createGithub({ exec: (args, input) => exec('gh', args, input), repository: process.env.GITHUB_REPOSITORY }),
  now: new Date(),
  dryRun,
  intakeWorkflow: (await exists(path.join(root, '.github/workflows', INTAKE))) ? INTAKE : null,
  maxIntakes: Number(limit),
  openalexKey: process.env.OPENALEX_API_KEY || null,
  parts: options.only ? [options.only] : undefined
});

const text = `${report.summary}\n<sub>${note}.</sub>\n`;
console.log(text);
if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, text);
process.exitCode = report.ok ? 0 : 1;
