# Observations pack

Observed indicators of the global climate, one tidy CSV per dataset and
indicator, for Start and the `/observations` page. Written by
[`pipeline/observations/mirror.py`](../../pipeline/observations/README.md). Do
not edit by hand.

`manifest.json` holds, for every file: the source URL and its checksum, version,
retrieval date, the licence as found and where, the required citation, what was
changed, and a SHA-256. It also lists what was left out and why (`excluded`),
and what has never been retrieved (`missing`).

| Column | Meaning |
| --- | --- |
| `year` | Calendar year. For sea ice, the year of the month the file is about; for glaciers, the year in which the balance year ends (1950 is 1949/50) |
| `value`, `lower`, `upper` | The published value and range. What the range means differs: see `uncertainty` in the manifest |
| `unit`, `baseline` | As published. Nothing is re-baselined here; the page does that and says how |
| `status` | `partial` for a year that was still running, `complete` otherwise |
| `months` | Months of the year the value covers: 1 for sea ice, which is one month's mean; empty if the publisher does not say |

`human-induced-warming-igcc.csv` holds assessed period means instead: `from`,
`to`, `value`, `lower`, `upper`, `definition`.

`check.state` in the manifest is `stale` when the last refresh could not reach a
source or its file failed a check, such as being out of date. The previous file is then kept.

**Licences.** Each file keeps its publisher's licence, given in the manifest.
NOAA's Mauna Loa file also carries that of Scripps, whose values it has to April 1974.
Cite the publishers, not this pack. `licence.spdx` is written as
[Data licences](../../docs/features/data-licences.md) says. The Berkeley Earth global annual series is **CC BY-NC 4.0**.
It is for non-commercial use only. Credit [Berkeley Earth](https://www.berkeleyearth.org/)
and cite the BEST-HR preprint in its entry. NOAAGlobalTemp and NASA GISTEMP
are US Government works with no licence statement. Keep the requested
citations in their manifest entries, including the subset and access dates.
