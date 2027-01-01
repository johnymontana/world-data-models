# Workflows that push branches, and how their checks start

Some workflows of this repository change files. They never push to main: each
pushes a branch of its own and opens a pull request, which the owner reviews.

| Workflow | Branch | What it proposes |
| --- | --- | --- |
| [`observations.yml`](../../.github/workflows/observations.yml), weekly and by hand | `automation/observations-refresh` | New values in `packs/observations` ([the mirror](../../pipeline/observations/README.md)) |

Names under `intake/` are reserved for [paper intake](../features/paper-intake.md).
The core and command-line tool are available. The unattended workflow and
browser import page are still to come.
The [source watch](../features/source-watch.md) opens issues and pushes nothing.

## How the checks start

GitHub does not start `pull_request` workflows for a pull request opened with a
workflow's built-in token. It does let that token start a workflow that has a
`workflow_dispatch` trigger. So after the push, a job of its own runs

```sh
node pipeline/github/start-checks.mjs "$BRANCH"
```

[The script](../../pipeline/github/start-checks.mjs) accepts only
`automation/<name>` and `intake/<name>`, in lower-case letters, digits and single
hyphens. It asks GitHub which files the branch changes compared with main, and
starts on the branch:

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

**What is tested.** A started run tests the head of the branch. A pull request
opened by a person is tested as merged into main. Automated branches are made
from the tip of main, so when they are pushed the two are the same. If main
moves on, the run says nothing about the newer main.

**Left out on purpose.** `observations.yml` is not started again, because
starting it by hand would refresh a second time. Its self-test job runs before
the refresh, so it has seen the same code but the old pack. The `refresh` job
therefore runs the same two commands on the new pack before it pushes. If one
fails, nothing is pushed and the run fails.

## Calling the script from a workflow

- Give it a job of its own with `contents: read` and `actions: write`, and
  nothing more. No other job needs `actions: write` for this.
- Check out `main` in that job, so that the code holding the permission has been
  reviewed.
- Hand over the branch name through an environment variable.
- Run the job whenever a branch was pushed, also if a later step failed: the
  branch may already have an open pull request. `observations.yml` passes the
  name of the pushed branch as a job output for this. Whether GitHub passes
  that output along when the producing step subsequently fails still needs
  the separate live check in [#178](https://github.com/johnymontana/world-data-models/issues/178).
- Add the workflow and its branch to the first table.

A new workflow that checks pull requests needs a `workflow_dispatch` trigger and
an entry in `PATHS` in the script. The tests fail if the script's copy of a path
list differs from the workflow file, or if such a workflow is missing:

```sh
node --test pipeline/github/test/*.test.mjs
```
