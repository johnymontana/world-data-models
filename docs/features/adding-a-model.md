# Adding a model

The route from an idea to a page, in the order of work. Use it as a checklist. It
holds for a Rust crate; a calculator in TypeScript skips the steps marked *crate*.

`<model>` is the name of the model or its family in lower case with hyphens, and
the same in every path.

## 1. Issue

- [ ] Open an issue with the form **New model**
      ([`new-model.yml`](../../.github/ISSUE_TEMPLATE/new-model.yml)). Its seven
      questions are the ones the steps below need answered. A follow-up of kind `model`
      in the report of a [paper intake](paper-intake.md) is a start for one.

The owner reviews two things that no check can: whether the reference is a fair
one, and what the page says the model leaves out.

## 2. Licence of the reference

- [ ] The licence of the reference code allows running it and, if it is ported, porting
      it. A port gets a `NOTICE`, as [`crates/wdm-fair/NOTICE`](../../crates/wdm-fair/NOTICE).
- [ ] The licences of the inputs allow committing them
      ([data licences](data-licences.md)). Otherwise they are not committed.

## 3. Golden files, before the port

Made first, so that they cannot be fitted to the port.

- [ ] `validation/<model>/make_golden.py`, `requirements.txt` with exact versions, and
      `golden/`. Or published numbers, written in the test with their table.
- [ ] `validation/<model>/README.md`: what is compared, how closely and why, and how to
      rebuild. The format of everything here is in
      [validation/README.md](../../validation/README.md).
- [ ] If the model reads data: `packs/<pack>/` with `manifest.json`, `README.md` and the
      files, its builder in `pipeline/`, and the table of data licences
      (`UPDATE_LICENCES=1 npm test` in `app/`).

## 4. Crate

*Crate.* How to build one is in
["Models: a new crate"](../architecture/app-foundation.md#models-a-new-crate).

- [ ] `crates/wdm-<model>/`: `Cargo.toml` with no runtime dependencies, `README.md`,
      `src/`, `js/wdm-<model>.mjs` and `js/wdm-<model>.d.mts`.
- [ ] `crates/wdm-<model>/tests/`: the comparison with the golden files, with its tolerance.
- [ ] `Cargo.toml` (`members`) and `Cargo.lock`.

## 5. Service

- [ ] `app/src/lib/models/<model>/`: the worker and its service, and a test that compares
      the WebAssembly module with the golden files. If a script under `crates/` does that
      instead, add it to the `Rust models` job in `.github/workflows/ci.yml`.
- [ ] `describe.ts` beside the service, so that pages can record its runs, with a test that
      repeats a run from its record:
      ["Lineage"](../architecture/app-foundation.md#lineage-srcliblineage).
- [ ] A calculator lives in `app/src/lib/<feature>/` and is added to `CALCULATORS` in
      [`validation/check.mjs`](../../validation/check.mjs).

## 6. Record

- [ ] `validation/<model>/validation.json`. Run `node validation/check.mjs` until it
      passes. A comparison that is still missing gets an issue and a gap in the record.
- [ ] A row in the table of `validation/README.md`.

## 7. Page

- [ ] `app/src/routes/<page>/page.meta.ts` and `+page.svelte`. The page says what the
      model leaves out, and where its data come from, with the panel `LineagePanel`.
- [ ] `app/e2e/<page>.mjs`: compares numbers on the page with the model or the pack.

## 8. Knowledge entry

- [ ] `knowledge/entries/models/<model>.json`, its source in `knowledge/entries/sources/`,
      and the rebuilt pack and bundle (`app/static/packs/knowledge/`,
      `app/static/bundles/knowledge.*`): [knowledge/README.md](../../knowledge/README.md).
      Or the reason why there is none, in the record.

## 9. Docs

- [ ] `docs/features/<page>.md`: the choices, what is left out, and the checks.
- [ ] The lists in `README.md` and `app/README.md`, and the order number in
      [app-foundation.md](../architecture/app-foundation.md#pages).
