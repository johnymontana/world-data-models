// Finds the sources behind every data pack, so a pack added later is watched
// without touching the watch list.

import { normaliseDoi, zenodoRecord } from './ids.mjs';

/**
 * Sources named in one manifest: any object with a `doi` or a `url`, wherever it
 * sits. Licence blocks also have a `url`; they are not sources.
 */
export function manifestSources(manifest, path) {
  const sources = new Map();
  const visit = (value) => {
    if (Array.isArray(value)) return value.forEach(visit);
    if (!value || typeof value !== 'object') return undefined;
    const url = typeof value.url === 'string' && /^https?:/.test(value.url) ? value.url : null;
    const record = zenodoRecord(value.doi) ?? zenodoRecord(url);
    const doi = record ? `10.5281/zenodo.${record}` : normaliseDoi(value.doi) ?? (/^https?:\/\/(dx\.)?doi\.org\//.test(url ?? '') ? normaliseDoi(url) : null);
    const key = doi ?? url;
    if (key && !sources.has(key)) {
      sources.set(key, { doi, record, url, version: value.version ?? value.revision ?? null, name: value.name ?? value.title ?? manifest.title ?? manifest.pack ?? null, path });
    }
    for (const [name, child] of Object.entries(value)) if (!/^licen[cs]e$/i.test(name)) visit(child);
    return undefined;
  };
  visit(manifest);
  return [...sources.values()];
}

/** Merge the sources of all manifests: one entry per DOI or URL, with every path that uses it. */
export function collectSources(manifests) {
  const all = new Map();
  for (const { path, manifest } of manifests) {
    for (const source of manifestSources(manifest, path)) {
      const key = source.doi ?? source.url;
      const seen = all.get(key);
      if (seen) seen.paths.push(path);
      else all.set(key, { ...source, paths: [path] });
    }
  }
  return [...all.values()];
}
