// The one place a pack file is checked before use (AGENTS.md rule 2): fetch a
// file, hash the bytes, and refuse them unless the hash is the manifest's.
//
// It works in pages, workers and Node, and knows the three manifest shapes in
// this repository: model packs (`files[].path`), array packs (`files[].file`)
// and graph packs (`parts[].file`).

export interface PackFile {
	/** Path relative to the manifest. */
	path: string;
	sha256: string;
	bytes?: number;
}

/** What the run registry records about a pack a number came from. */
export interface PackIdentity {
	name: string;
	/** SHA-256 of the manifest file, which pins every file the pack lists. */
	sha256: string;
}

export async function sha256Hex(data: BufferSource | string): Promise<string> {
	const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
	const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
	return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Fetch bytes, or throw with the file's name and the HTTP status. */
export async function fetchBytes(url: string | URL, init?: RequestInit): Promise<Uint8Array<ArrayBuffer>> {
	const response = await fetch(url, init);
	if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
	return new Uint8Array(await response.arrayBuffer());
}

/**
 * Fetch a file and return its bytes only if they hash to `sha256`.
 *
 * A mismatch is tried once more past the HTTP cache: after a deployment the
 * browser can hold an old copy of a file whose manifest is new.
 */
export async function fetchVerified(url: string | URL, sha256: string): Promise<Uint8Array<ArrayBuffer>> {
	for (const cache of ['default', 'reload'] as const) {
		const bytes = await fetchBytes(url, { cache });
		if ((await sha256Hex(bytes)) === sha256) return bytes;
	}
	throw new Error(`${url}: does not match the checksum in the manifest`);
}

/** A plain relative path, checked even when the manifest is read offline. */
export function isInside(file: unknown): boolean {
	if (typeof file !== 'string' || !file) return false;
	const base = 'https://pack.invalid/a/b/';
	try {
		const url = new URL(file, base);
		// As in validation/check.mjs, resolving the path must only prepend the directory.
		return url.href.startsWith(base) && decodeURIComponent(url.href) === base + file;
	} catch {
		return false;
	}
}

/** The files a manifest lists, whichever of the three shapes it has. */
export function listFiles(manifest: unknown): PackFile[] {
	const m = manifest as { files?: unknown; parts?: unknown } | null;
	const entries = m?.files ?? m?.parts;
	if (!Array.isArray(entries)) throw new Error('not a pack manifest: it lists no files');
	return entries.map((entry: { path?: unknown; file?: unknown; sha256?: unknown; bytes?: number }) => {
		const path = entry.path ?? entry.file;
		if (typeof path !== 'string' || typeof entry.sha256 !== 'string') {
			throw new Error('not a pack manifest: a file has no path or no sha256');
		}
		if (!isInside(path)) throw new Error(`"${path}" is outside the pack's directory`);
		return { path, sha256: entry.sha256, bytes: entry.bytes };
	});
}

// The page shell listens for successful reads. Workers pass their own metadata
// back with their answers. Model code and Node callers need no UI dependency.
type Watch = (pack: VerifiedPack) => (path: string) => void;
let watch: (() => Watch) | undefined;
export function watchOpenedPacks(observer?: () => Watch) {
	watch = observer;
}

/** A pack opened by its manifest. Every read is verified; unlisted files do not exist. */
export class VerifiedPack<M = unknown> {
	/** Files read and their stored bytes, for progress and measurements. */
	readonly read = { files: 0, bytes: 0 };
	private report?: (path: string) => void;
	private readonly used = new Set<string>();
	private readonly files: Map<string, PackFile>;

	private constructor(
		readonly url: string,
		readonly manifest: M,
		/** SHA-256 of the manifest itself. */
		readonly sha256: string
	) {
		this.files = new Map(listFiles(manifest).map((file) => [file.path, file]));
	}

	/** `manifestUrl` must be absolute in a worker: a worker resolves against its own script. */
	static async open<M = unknown>(manifestUrl: string | URL): Promise<VerifiedPack<M>> {
		const url = new URL(manifestUrl, globalThis.location?.href).href;
		const opened = watch?.();
		const bytes = await fetchBytes(url);
		const pack = new VerifiedPack<M>(url, JSON.parse(new TextDecoder().decode(bytes)) as M, await sha256Hex(bytes));
		if (opened) pack.report = opened(pack);
		return pack;
	}

	has(path: string): boolean {
		return this.files.has(path);
	}

	/** Paths in this pack, once each, in the order their first verification completed. */
	get usedFiles(): string[] {
		return [...this.used];
	}

	async bytes(path: string): Promise<Uint8Array<ArrayBuffer>> {
		const file = this.files.get(path);
		if (!file) throw new Error(`${path} is not listed in ${this.url}`);
		const bytes = await fetchVerified(new URL(path, this.url), file.sha256);
		if (!this.used.has(path)) this.report?.(path);
		this.used.add(path);
		this.read.files += 1;
		this.read.bytes += bytes.length;
		return bytes;
	}

	async text(path: string): Promise<string> {
		return new TextDecoder().decode(await this.bytes(path));
	}
}
