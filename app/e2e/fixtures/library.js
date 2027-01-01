// The library and its stores, for a browser check to call (e2e/lib/library.mjs): no page imports yet.
import { formatEntry } from '../../../knowledge/core/index.mjs';
import { library } from '../../src/lib/library';
import { openStore, sharedConstellation } from '../../src/lib/runtime/shared';
import { RunRegistry } from '../../src/lib/session/run-registry';

const constellation = sharedConstellation();
globalThis.__library = { library: library(), constellation, openStore, formatEntry, runs: new RunRegistry(constellation, () => openStore('workspace')) };
