#!/usr/bin/env node
// Starts the checks for a branch that a workflow pushed. A pull request opened
// with a workflow's built-in token does not trigger `pull_request` workflows.
// See docs/architecture/automation.md.
//
//   GH_TOKEN=... GITHUB_REPOSITORY=owner/name node pipeline/github/start-checks.mjs automation/observations-refresh

import { execFile, spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

/** Started for every branch: it runs on every pull request. */
export const ALWAYS = 'ci.yml';

/**
 * The `pull_request` paths of the other workflows that check a pull request.
 * Copies, because Node has no YAML reader; a test compares each with its file.
 */
export const PATHS = {
  'knowledge.yml': [
    'knowledge/**',
    'pipeline/knowledge/**',
    'pipeline/build_bundle.py',
    'app/static/packs/knowledge/**',
    'app/static/bundles/knowledge.*',
    'packs/*/manifest.json',
    'app/static/packs/*/manifest.json',
    '.github/workflows/knowledge.yml',
    '.github/workflows/rebuild-knowledge.yml'
  ],
  'intake-checks.yml': ['intake/**', 'pipeline/intake/**', 'pipeline/knowledge/tree.mjs', 'knowledge/**', '.github/workflows/intake-checks.yml'],
  'watch-tests.yml': ['pipeline/watch/**', '.github/workflows/watch.yml', '.github/workflows/watch-tests.yml']
};

/** GitHub's comparison names at most this many files and does not say when it left some out. */
const MOST_FILES = 300;

const BRANCH = /^(?:automation|intake)\/(?=.{1,100}$)[a-z0-9]+(?:-[a-z0-9]+)*$/;
const isSha = (value) => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);

export function checkBranch(branch) {
  if (typeof branch !== 'string' || !BRANCH.test(branch)) {
    throw new Error(`Not a branch that automation uses: ${JSON.stringify(branch)}. Expected automation/<name> or intake/<name>, in lower-case letters, digits and single hyphens.`);
  }
  return branch;
}

function checkRepository(repository) {
  if (typeof repository !== 'string' || !/^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/.test(repository)) throw new Error('GITHUB_REPOSITORY is not an owner/name');
}

/** Resolve both tips from GitHub. Never accept a branch name supplied alongside a PR number. */
export async function pullRequestHead({ repository, number, exec = gh }) {
  checkRepository(repository);
  if (!['string', 'number'].includes(typeof number) || !/^[1-9]\d*$/.test(number) || !Number.isSafeInteger(Number(number))) {
    throw new Error('Expected a positive pull request number');
  }
  const pr = JSON.parse(await exec(['api', '--method', 'GET', `repos/${repository}/pulls/${number}`]));
  if (pr?.number !== Number(number) || pr.state !== 'open') throw new Error(`Expected an open pull request #${number}`);
  if (pr.base?.ref !== 'main') throw new Error(`Pull request #${number} must target main`);
  for (const tip of [pr.base, pr.head]) {
    const name = tip?.repo?.full_name;
    if (typeof name !== 'string' || name.toLowerCase() !== repository.toLowerCase()) {
      throw new Error(`Both branches of pull request #${number} must belong to ${repository} (no forks)`);
    }
    if (!isSha(tip.sha)) throw new Error(`Missing or invalid commit SHA on pull request #${number}`);
  }
  const branch = pr.head.ref;
  // --branch can expand a previous checkout shorthand. Require a literal branch name.
  if (typeof branch !== 'string' || branch === 'main' || branch.startsWith('refs/') || branch.includes('@{') ||
      spawnSync('git', ['check-ref-format', '--branch', branch], { stdio: 'ignore' }).status !== 0) {
    throw new Error(`Invalid head branch on pull request #${number}`);
  }
  return { branch, sha: pr.head.sha, base: pr.base.sha };
}

// A workflow path filter as a regular expression. Only `*` and `**` are known;
// anything else special is refused. As in GitHub, a `**` between slashes or at
// the start also stands for no directory: `docs/**/*.md` matches `docs/README.md`.
export function pathPattern(filter) {
  if (/[?+[\]!\\]/.test(filter)) throw new Error(`Path filter not supported: ${filter}`);
  const wildcards = { '**/': '(?:.*/)?', '**': '.*', '*': '[^/]*' };
  const source = filter.replace(/(?<![^/])\*\*\/|\*\*|\*|[.^${}()|]/g, (found) => wildcards[found] ?? `\\${found}`);
  return new RegExp(`^${source}$`, 's');
}

/** The workflows to start for these changed files; all of them if the list is not complete. */
export function chooseWorkflows(files, { complete = true } = {}) {
  const touched = (filters) => filters.map(pathPattern).some((pattern) => files.some((file) => pattern.test(file)));
  return [ALWAYS, ...Object.keys(PATHS).filter((workflow) => !complete || touched(PATHS[workflow]))];
}

/**
 * Compares the branch with main and starts its checks. `exec(args)` runs gh with
 * an argument list and resolves to its standard output. One workflow that does
 * not start does not stop the others. A failed comparison means we try
 * every check. In either case the call fails after the last attempt.
 */
export async function startChecks({ branch, pr, expectedSha, repository, exec, log = console.log }) {
  let comparisonRef;
  if (pr === undefined && expectedSha === undefined) {
    comparisonRef = checkBranch(branch);
    checkRepository(repository);
  } else {
    if (branch !== undefined || !isSha(expectedSha)) throw new Error('Expected a pull request number and the pushed commit SHA');
    const head = await pullRequestHead({ repository, number: pr, exec });
    if (head.sha !== expectedSha) throw new Error(`Pull request #${pr} is no longer at the pushed commit`);
    branch = head.branch;
    comparisonRef = encodeURIComponent(branch);
  }
  // Three dots: since the branch left main, as a pull request counts it. A renamed file counts under both names.
  let changed;
  let comparisonError;
  try {
    const output = await exec(['api', '--method', 'GET', `repos/${repository}/compare/main...${comparisonRef}?per_page=1`, '--jq', '[.files[] | [.filename, .previous_filename // empty]]']);
    const files = JSON.parse(output);
    if (!Array.isArray(files) || !files.every((row) => Array.isArray(row) && row.length >= 1 && row.length <= 2 && row.every((path) => typeof path === 'string' && path.length))) {
      throw new Error('expected a list of file names and optional previous names');
    }
    changed = files;
  } catch (error) {
    comparisonError = `Comparison failed: ${error.message}. Starting all checks.`;
    log(comparisonError);
  }
  const workflows = chooseWorkflows(changed?.flat() ?? [], { complete: !!changed && changed.length < MOST_FILES });
  const failed = [];
  for (const workflow of workflows) {
    try {
      await exec(['workflow', 'run', workflow, '--repo', repository, '--ref', branch]);
      log(`Started ${workflow} on ${branch}`);
    } catch (error) {
      failed.push(workflow);
      log(`Did not start ${workflow}: ${error.message}`);
    }
  }
  const startError = failed.length ? `Not started on ${branch}: ${failed.join(', ')}` : null;
  if (comparisonError || startError) throw new Error([comparisonError, startError].filter(Boolean).join(' '));
  return workflows;
}

export const gh = (args) =>
  new Promise((resolve, reject) => {
    execFile('gh', args, { timeout: 120_000, maxBuffer: 16_000_000 }, (error, stdout, stderr) =>
      error ? reject(new Error(`gh ${args.slice(0, 3).join(' ')}: ${stderr.trim().split('\n')[0] || error.message}`)) : resolve(stdout)
    );
  });

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const args = process.argv.slice(2);
    const options = { repository: process.env.GITHUB_REPOSITORY, exec: gh };
    if (args.length === 1 && args[0] !== '--pr') await startChecks({ ...options, branch: args[0] });
    else if (args.length === 3 && args[0] === '--pr') await startChecks({ ...options, pr: args[1], expectedSha: args[2] });
    else throw new Error('Usage: node pipeline/github/start-checks.mjs <branch> | --pr <number> <pushed-sha>');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
