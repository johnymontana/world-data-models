# Intake

From the DOI of a paper, dataset or program to proposed entries of the
knowledge graph and a report for the person who decides. Every statement has its
place in the source, and a statement that cannot be found there is not proposed.

```
core/   the intake: dependency-free ES modules for Node and the browser
test/   unit tests; cases.mjs and streams.mjs also run in the browser check
        fixtures/ holds registry records, cut down to the fields that are read and
        with the names of people replaced
```

The command and the parts that only Node has are in `../pipeline/intake/`. The
stages, the rules, what a host must supply and what has not been tried are in
[../docs/features/paper-intake.md](../docs/features/paper-intake.md).

## Run it

```sh
# Only look: what the source is, what text can be read, how long it is
node pipeline/intake/intake.mjs 10.5194/essd-2026-287 --out /tmp/intake --dry-run

# With a provider; the key is read from the environment and never an argument
ANTHROPIC_API_KEY=... node pipeline/intake/intake.mjs <doi> --out /tmp/intake --provider anthropic
OPENAI_API_KEY=...    node pipeline/intake/intake.mjs <doi> --out /tmp/intake --provider openai

# With both: one extracts, the other checks. Each key goes to its own provider only
ANTHROPIC_API_KEY=... OPENAI_API_KEY=... node pipeline/intake/intake.mjs <doi> --out /tmp/intake \
  --provider anthropic --check-provider openai

# Without any provider: write the answers yourself
node pipeline/intake/intake.mjs <doi> --out /tmp/intake --provider file
```

`--provider file` stops with exit code 4 and a prompt in `<out>/model/`. Put the
answer beside it under the name it gives and run the command again; the first
answer is the extraction, the second the check. Without `--provider` only the
source is described.

`--check-provider` takes `anthropic` or `openai` and can be either way round.
Left out, or the same as `--provider`, one provider does both steps. If the
checking provider fails, the run stops and proposes nothing.

Other options: `--text <file>` for a text of your own (HTML, JATS XML, plain
text, or PDF if `pdftotext` is installed), `--extract-model`, `--check-model`,
`--no-check`. `INTAKE_CONTACT` adds a contact to the name that registries and
sites see; by default they see `climate-lab-tools/0.1` and nothing about you.

The command writes `report.md`, `result.json` and `entries/` into `<out>`, and
nothing into the repository. Exit codes: 0 entries or a dry run, 1 stopped, 2
wrong call or no DOI, 3 nothing to add, 4 waiting for an answer.

## Use it from a program

```js
import { createProvider, reportMarkdown, runIntake } from '../intake/core/index.mjs';

const provider = createProvider({ provider: 'openai', key, fetch: (url, init) => fetch(url, init), browser: true });
const result = await runIntake(doi, { known, retired, host, provider, confirm, local: { library } });
// With two keys: crossProvider(extracting, checking) makes one provider of two
if (result.status === 'entries') { /* result.entries, result.provenance */ }
```

Types are in `core/index.d.mts`.

## Checks

```sh
node --test intake/test/*.test.mjs pipeline/intake/test/*.test.mjs
node pipeline/intake/check-browser.mjs          # headless Chromium, no network
node pipeline/intake/check-browser.mjs --live   # and a request to each provider, without a key, and registry
```

## Change it

- `core/` imports only itself and `../knowledge/core/`. What reaches outside is
  passed in.
- A change of a prompt raises `PROMPT_VERSION` in `core/prompts.mjs`: reports
  and local imports name it.
- A model's answer is a stranger's text. A new field needs a check in
  `core/answer.mjs` or `core/ground.mjs` and a test with a bad value.
- A work becomes an assessment report only through the list in
  `core/kinds.mjs`.
