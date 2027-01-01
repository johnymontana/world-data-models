// The few GitHub calls the watch makes, through the `gh` command line tool.
// `exec(args, input)` runs gh with an argument list (never a shell string) and
// resolves to its standard output, so tests can stand in for it.

const BOT = 'github-actions[bot]';

export function createGithub({ exec, repository }) {
  if (!/^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/.test(repository ?? '')) throw new Error('GITHUB_REPOSITORY is not an owner/name');
  const api = async (method, path, body) => {
    const output = await exec(['api', '--method', method, `repos/${repository}/${path}`, ...(body ? ['--input', '-'] : [])], body && JSON.stringify(body));
    return output.trim() ? JSON.parse(output) : null;
  };

  return {
    /**
     * Bodies of every issue this workflow opened, open or closed. Anyone can
     * open an issue on a public repository, so a marker counts only when the
     * workflow's own account wrote it: a stranger cannot hide an item.
     */
    async ownIssueBodies() {
      const output = await exec(['api', '--method', 'GET', '--paginate', `repos/${repository}/issues?state=all&per_page=100`, '--jq', '.[] | {login: .user.login, body}']);
      return output
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line))
        .filter(({ login }) => login === BOT)
        .map(({ body }) => body ?? '');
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
