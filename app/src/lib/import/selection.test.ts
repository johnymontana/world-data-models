import { expect, test } from 'vitest';
import type { Claim, Source } from '../../../../knowledge/core/index.mjs';
import { reviewedLabel } from './selection';

test.each(['assessment-report', 'dataset', 'software'] as const)('both the %s and its claim show the review status', (kind) => {
	const source: Source = {
		format: 1, id: 'sample', type: 'Source', title: 'Invented example', authors: ['Test project'], year: 2026, kind,
		peer_reviewed: 'unknown', open_access: 'unknown', licence: 'unknown', as_of: '2026-12-01'
	};
	const claim: Claim = {
		format: 1, id: 'sample-claim', type: 'Claim', statement: 'An invented claim.', basis: 'single-study', status: 'current',
		as_of: '2026', verification: 'to-verify', about: ['gmst'], supported_by: [{ source: 'sample', locator: { section: 'Results' }, evidence_basis: 'full-text' }]
	};
	for (const entry of [claim, source]) {
		expect(reviewedLabel(entry, [source])).toMatch(/Imported by you, not reviewed by the project .*Peer reviewed · unknown/);
	}
});
