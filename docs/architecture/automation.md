# Workflows that push branches, and how their checks start

Some workflows of this repository change files. They push to branches under
review and never to main.

| Workflow | Branch | What it proposes |
| --- | --- | --- |
| [`observations.yml`](../../.github/workflows/observations.yml), weekly and by hand | `automation/observations-refresh` | New values in `packs/observations` ([the mirror](../../pipeline/observations/README.md)) |
| [`rebuild-knowledge.yml`](../../.github/workflows/rebuild-knowledge.yml), by hand | The head of an open pull request in this repository targeting main | Merge main and [rebuild the knowledge files](../../knowledge/README.md) |

Names under `intake/` are reserved for [paper intake](../features/paper-intake.md).
The core and command-line tool are available. The unattended workflow and
browser import page are still to come.
The [source watch](../features/source-watch.md) opens issues and pushes nothing.

## How the checks start

GitHub does not start `pull_request` workflows for a pull request opened or
updated with a workflow's built-in token. It does let that token start a
workflow that has a `workflow_dispatch` trigger. After the observations
refresh pushes, a separate job runs

```sh
node pipeline/github/start-checks.mjs "$BRANCH"
```

[This form of the script](../../pipeline/github/start-checks.mjs) accepts only
`automation/<name>` and `intake/<name>`, in lower-case letters, digits and single
hyphens. After the knowledge rebuild pushes, its checks job runs

```sh
node pipeline/github/start-checks.mjs --pr "$PR" "$PUSHED"
```

`PR` is the pull request number. `PUSHED` is the full commit SHA from the
push. The script asks GitHub for the branch name and verifies that the pull
request is still open, both branches belong to this repository, the target is
main and the head is still at that commit. If the lookup or any of these
checks fails, the job fails without starting any workflows.

In both forms the script asks GitHub which files the branch changes compared
with main and starts the following workflows on the branch.

| Workflow | Started when the branch changes |
| --- | --- |
| `ci.yml` | anything |
| `knowledge.yml`, `intake-checks.yml`, `watch-tests.yml` | a path in that workflow's own `pull_request` list |

- A refresh of the observations also starts `knowledge.yml`, because that
  workflow covers the manifest of every pack.
- GitHub names at most 300 changed files. At that number every workflow starts.
- If the comparison fails or returns unreadable data, the job reports why,
  attempts every check in the table, then fails even if all checks started.
- If one workflow cannot be started, the others still are, and the job fails.
  Re-run the failed job, or start the checks by hand with
  `gh workflow run ci.yml --ref <branch>`.

**What is tested.** GitHub resolves the branch name when it starts each run.
If another push lands after the lookup, a run can test that newer head.
A `pull_request` run tests the result of merging into main. The refresh
starts from main and the rebuild merges main, so the two trees agree as
long as neither branch moves.

**Left out on purpose.** `observations.yml` is not started again, because
starting it by hand would refresh a second time. Its self-test job runs before
the refresh, so it has seen the same code but the old pack. The `refresh` job
therefore runs the same two commands on the new pack before it pushes. If one
fails, nothing is pushed and the run fails.

## Calling the script from a workflow

- Give it a job of its own with `contents: read` and `actions: write`.
  Add `pull-requests: read` only for the `--pr` lookup. No other job needs
  `actions: write` for this.
- Check out `main` in that job, so that the code holding the permission has been
  reviewed.
- Pass the branch name or the pull request number and pushed commit SHA
  through environment variables. Quote them in the command.
- Run the job whenever a branch was pushed, also if a later step failed: the
  branch may already have an open pull request. `observations.yml` passes the
  name of the pushed branch as a job output for this. Whether GitHub passes
  that output along when the producing step subsequently fails still needs
  the separate live check in [#209](https://github.com/johnymontana/world-data-models/issues/209).
- Add the workflow and its branch to the first table.

A new workflow that checks pull requests needs a `workflow_dispatch` trigger and
an entry in `PATHS` in the script. The tests fail if the script's copy of a path
list differs from the workflow file, or if such a workflow is missing:

```sh
node --test pipeline/github/test/*.test.mjs
```
