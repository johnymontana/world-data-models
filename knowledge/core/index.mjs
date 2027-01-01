// The shared core of the knowledge graph. Dependency-free ES modules that run
// unchanged in Node and in a browser. See knowledge/README.md.

export { doiUrl, isDoi, normaliseDoi } from './doi.mjs';
export { compareText, textProblem, urlProblem } from './text.mjs';
export { CLAIM_BASES, CLAIM_STATUSES, CONFIDENCE_TERMS, EVIDENCE_BASES, FORMAT, ID_PATTERN, RESERVED_TYPES, SOURCE_KINDS, TYPES, isDate, jsonSchema, linksOf, shapeProblems } from './schema.mjs';
export { ENTRIES_DIR, MAX_ENTRY_BYTES, RETIRED_DIR, canonicalEntry, entryPath, formatEntry, parseEntry } from './entries.mjs';
export { basisLabel, claimEvidenceBasis, entryTitle, evidenceLabel, locatorText, quantityContext, quantityInContext, quantityText, rangeText, sourceLabel } from './labels.mjs';
export { RULES, isAssessmentBacked, isProtectedClaim, manifestFacts, readFiles, validateEntries } from './validate.mjs';
export { shownStatus, toGraph, updatedClaims } from './graph.mjs';
export { PACK_META, attribution, buildPack, sha256Hex } from './pack.mjs';
export { CHANGE_CLASSES, classifyChange, unretiredIds } from './change.mjs';
export { compareEntries, escapeMarkdown, impactMarkdown, within } from './impact.mjs';
export { CHECK_RESULTS, LIBRARY_LABEL, LIBRARY_ORIGIN, LIBRARY_STORE, PROVIDERS, libraryLabel, provenanceProblems, toLibraryRows } from './library.mjs';
export { knownItems } from './known.mjs';
