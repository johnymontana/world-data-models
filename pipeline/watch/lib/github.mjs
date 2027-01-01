// The few GitHub calls the watch makes, through the `gh` command line tool.
// `exec(args, input)` runs gh with an argument list (never a shell string) and
// resolves to its standard output, so tests can stand in for it.

const BOT = 'github-actions[bot]';
const LABEL = 'watch';

/**
 * Applied by gh as the pages arrive, so text from strangers is never collected:
 * enough large issues would otherwise exceed the output limit and stop the watch.
 */
export const OWN_ISSUES = `.[] | select(.user.login == "${BOT}" and .pull_request == null and any(.labels[]; .name == "${LABEL}")) | {body}`;

export function createGithub({ exec, repository }) {
  if (!/^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/.test(repository ?? '')) throw new Error('GITHUB_REPOSITORY is not an owner/name');
  const api = async (method, path, body) => {
    const output = await exec(['api', '--method', method, `repos/${repository}/${path}`, ...(body ? ['--input', '-'] : [])], body && JSON.stringify(body));
    return output.trim() ? JSON.parse(output) : null;
  };

  return {
    /**
     * Bodies of every issue this workflow opened, open or closed. Anyone can
     * open an issue on a public repository, so a marker counts only in an issue
     * by the workflow's own account that carries the watch label, which only
     * people with access can set. Pull requests are on the same list and never
     * count: paper intake writes them from the text of papers.
     */
    async ownIssueBodies() {
      const output = await exec(['api', '--method', 'GET', '--paginate', `repos/${repository}/issues?state=all&labels=${LABEL}&per_page=100`, '--jq', OWN_ISSUES]);
      return output
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line).body ?? '');
    },

    async ensureLabels(labels) {
      const output = await exec(['api', '--method', 'GET', '--paginate', `repos/${repository}/labels?per_page=100`, '--jq', '.[].name']);
      const present = new Set(output.split('\n'));
      for (const [name, settings] of Object.entries(labels)) if (!present.has(name)) await api('POST', 'labels', { name, ...settings });
    },

    createIssue: async (title, body, labels) => (await api('POST', 'issues', { title, body, labels })).number,
    updateIssue: (number, body) => api('PATCH', `issues/${number}`, { body }),

    startIntake: (workflow, { doi, issue, reason }) =>
      exec(['workflow', 'run', workflow, '--repo', repository, '--raw-field', `doi=${doi}`, '--raw-field', `issue=${issue}`, '--raw-field', `reason=${reason}`])
  };
}
