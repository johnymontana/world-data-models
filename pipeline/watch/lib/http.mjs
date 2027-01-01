// A polite HTTP client: one request at a time, spacing per host, a timeout on
// each request, backoff on rate limits and server errors, and a deadline for the
// whole run so a slow host cannot use up the job.

export class HttpError extends Error {
  constructor(message, status) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
  }
}

const RETRYABLE = new Set([408, 425, 429, 500, 502, 503, 504]);

/** Milliseconds between requests to one host, where the default is too quick. */
const SPACING = { 'api.crossref.org': 1100, 'zenodo.org': 2100 };

export function createClient({
  fetch = globalThis.fetch,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now = () => Date.now(),
  userAgent = 'climate-lab-tools/0.1',
  timeoutMs = 30_000,
  retries = 3,
  spacingMs = 250,
  maxWaitMs = 60_000,
  deadlineMs = 12 * 60_000,
  maxBytes = 20_000_000
} = {}) {
  const lastRequest = new Map();
  const cache = new Map();
  const started = now();

  async function attempt(url, { method, headers }) {
    const { host } = new URL(url);
    const due = (lastRequest.get(host) ?? -Infinity) + (SPACING[host] ?? spacingMs);
    if (due > now()) await sleep(due - now());
    lastRequest.set(host, now());
    const response = await fetch(url, {
      method,
      headers: { 'User-Agent': userAgent, ...headers },
      signal: AbortSignal.timeout(timeoutMs)
    });
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length > maxBytes) throw new HttpError(`${host} sent more than ${maxBytes} bytes`, response.status);
    return { status: response.status, ok: response.ok, headers: response.headers, url: response.url || url, bytes, text: new TextDecoder().decode(bytes) };
  }

  /** Fetch with retries. `accept` lists error statuses the caller handles itself. */
  async function request(url, { method = 'GET', headers = {}, accept = [] } = {}) {
    if (new URL(url).protocol !== 'https:') throw new HttpError(`refusing a URL that is not https: ${url}`);
    const key = `${method} ${url}`;
    if (cache.has(key)) return cache.get(key);
    const { host } = new URL(url);
    for (let tries = 0; ; tries += 1) {
      if (now() - started > deadlineMs) throw new HttpError('the run reached its time limit before this request');
      let failure;
      let wait = 2000 * 2 ** tries;
      try {
        const response = await attempt(url, { method, headers });
        if (response.ok || accept.includes(response.status)) {
          cache.set(key, response);
          return response;
        }
        failure = new HttpError(`${host} answered ${response.status}`, response.status);
        if (!RETRYABLE.has(response.status)) throw failure;
        const after = response.headers.get('retry-after');
        if (after) {
          const seconds = /^\d+$/.test(after) ? Number(after) : (Date.parse(after) - now()) / 1000;
          if (Number.isFinite(seconds)) wait = Math.max(wait, seconds * 1000);
        }
      } catch (error) {
        if (error instanceof HttpError && !RETRYABLE.has(error.status)) throw error;
        failure = error instanceof HttpError ? error : new HttpError(`${host}: ${error.cause?.message ?? error.message}`);
      }
      // A host that asks for a long pause is left alone until next week.
      if (tries >= retries || wait > maxWaitMs) throw failure;
      await sleep(wait);
    }
  }

  return {
    request,
    async json(url, options = {}) {
      const response = await request(url, { ...options, headers: { Accept: 'application/json', ...options.headers } });
      try {
        return JSON.parse(response.text);
      } catch {
        throw new HttpError(`${new URL(url).host} did not send JSON`, response.status);
      }
    },
    async text(url, options) {
      return (await request(url, options)).text;
    }
  };
}
