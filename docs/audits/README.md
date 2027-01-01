# Audits

Records of audits: what was tried, what was found, and what a second reviewer
made of each finding.

| Record | What was audited | Result |
| --- | --- | --- |
| [2027-01-01-phase-0.json](2027-01-01-phase-0.json) | The code and documents of Phase 0 and the spatially-relate features it relies on, in six areas: global grids; area weights and typed results (both in spatially-relate); the FaIR crate; the multi-store runtime; the globe; documents and data | 86 findings. A second reviewer confirmed 80 (26 medium, 54 low) and refuted 6 |

## What a record holds

A record is a JSON array with one object per area:

- `area`: a short name.
- `findings`: each with `id`, `severity` as the auditor gave it, `file`, `line`,
  `summary`, `failure_scenario`, `reproduction`, `suggested_fix`, and
  `verification`, written by a reviewer who did not make the finding:
  `verdict` (`confirmed` or `refuted`), the `severity` after the check,
  `evidence` and sometimes a `note`.
- `tried`: what was tried without finding a defect.
- `not_covered`: what the audit did not look at.

A record is kept as it was written. It does not say what happened afterwards.

## The first record

Most confirmed findings were fixed in pull requests named after their area:
documents and data in #5, the FaIR crate in #7, the raster kernels in
johnymontana/spatially-relate#295. Pull requests #9 (the runtime) and #15 (the
globe) hold the fixes for the other two areas.

Not written yet: the audit method, a list of what the fixes left open, and a
check that a record has the fields above.
