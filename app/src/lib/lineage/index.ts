// Where a number comes from. See "Lineage" in docs/architecture/app-foundation.md.

import { runRegistry } from '../session';
import { Recorder } from './recorder';

export { default as LineagePanel } from './LineagePanel.svelte';
export type { Recorder, Recording } from './recorder';

/** A recorder for one result of a page. Make it while the component is created, and call `hold()` when the page goes. */
export const recorder = (): Recorder => new Recorder(runRegistry());
