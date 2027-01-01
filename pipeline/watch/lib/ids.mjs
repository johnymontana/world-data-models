// Identifiers, versions and dates.

/**
 * The DOIs this tool will act on. Narrower than the DOI syntax allows: some old
 * identifiers contain angle brackets or spaces, and those are never started or
 * printed as a command. `.` and `..` as path segments are refused too: a browser
 * resolves them, so the link would open another DOI than the one on the command.
 */
const DOI = /^10\.\d{4,9}\/(?!(?:.*\/)?\.{1,2}(?:\/|$))[a-z0-9][a-z0-9._;()/:-]{0,180}$/;

/** Lower-case bare DOI, or null when the value is not one we accept. */
export function normaliseDoi(value) {
  const text = String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/^(https?:\/\/(dx\.)?doi\.org\/|doi:\s*)/, '');
  return DOI.test(text) ? text : null;
}

export const doiUrl = (doi) => `https://doi.org/${doi}`;

/** Zenodo record number from a DOI or a record URL, or null. */
export function zenodoRecord(value) {
  const match = /(?:10\.5281\/zenodo\.|zenodo\.org\/(?:api\/)?records?\/)(\d{1,12})(?!\d)/i.exec(String(value ?? ''));
  return match ? Number(match[1]) : null;
}

/** Every DOI found in free text, normalised. Trailing punctuation is dropped. */
export function findDois(text) {
  const found = new Set();
  for (const [raw] of String(text).matchAll(/10\.\d{4,9}\/[a-z0-9._;()/:-]+/gi)) {
    let candidate = raw.replace(/[.,;:]+$/, '');
    if (candidate.endsWith(')') && !candidate.includes('(')) candidate = candidate.slice(0, -1);
    const doi = normaliseDoi(candidate);
    if (doi) found.add(doi);
  }
  return [...found];
}

/** "v1.4.1" and "1.4.1" are the same version. */
export const sameVersion = (a, b) => String(a).replace(/^v/i, '') === String(b).replace(/^v/i, '');

/** Compare dotted numeric versions: negative when a is older than b. */
export function compareVersions(a, b) {
  const parts = (v) => String(v).replace(/^v/i, '').split('.').map(Number);
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i += 1) {
    const difference = (x[i] ?? 0) - (y[i] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

/** YYYY-MM-DD in UTC. */
export const isoDate = (date) => new Date(date).toISOString().slice(0, 10);

/** ISO 8601 week, for example 2026-W53. The week belongs to the year of its Thursday. */
export function isoWeek(date) {
  const day = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  day.setUTCDate(day.getUTCDate() + 4 - (day.getUTCDay() || 7));
  const year = day.getUTCFullYear();
  const week = Math.ceil(((day - Date.UTC(year, 0, 1)) / 86_400_000 + 1) / 7);
  return `${year}-W${String(week).padStart(2, '0')}`;
}
