// This worker never receives credentials. Compare just the entries selected in the preview.
import { compareEntries } from '../../../../knowledge/core/index.mjs';
import type { Compare } from './selection';

self.onmessage = ({ data: { before, entries } }: MessageEvent<Compare>) => {
	self.postMessage(compareEntries(before, [...before, ...entries]));
};
