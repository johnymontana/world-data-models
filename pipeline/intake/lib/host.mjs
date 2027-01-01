// What Node adds to the shared intake: fetching with a name, limits and respect
// for robots.txt, text from PDF files, and the provider that works with files.

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { IntakeError, isPublicAddress, robotsAllow } from '../../../intake/core/index.mjs';

/** Says what the client is and nothing about who runs it. */
export const USER_AGENT = 'climate-lab-tools/0.1';
const MAX_BYTES = 40 * 1024 * 1024;
const TIMEOUT_MS = 60000;
const MAX_REDIRECTS = 6;
/** Longer pauses than this between two requests to a site are not waited for. */
const MAX_DELAY_S = 30;

/** The name sent with every request; a contact is added only if the owner sets one. */
export const userAgent = (contact) => (contact && /^[\x20-\x7e]{1,120}$/.test(contact) ? `${USER_AGENT} (${contact})` : USER_AGENT);

async function bytesOf(response, limit = MAX_BYTES) {
	const chunks = [];
	let size = 0;
	for await (const chunk of response.body ?? []) {
		size += chunk.length;
		if (size > limit) throw new Error('is larger than the limit');
		chunks.push(chunk);
	}
	return new Uint8Array(Buffer.concat(chunks));
}

/**
 * @param options {fetch, agent, sleep}   replaced in tests
 * @returns the `host` that `runIntake` asks for
 */
export function nodeHost({ fetch = globalThis.fetch, agent = USER_AGENT, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) } = {}) {
	const robots = new Map();
	const last = new Map();
	const get = (url, headers = {}) => fetch(url, { headers: { 'user-agent': agent, ...headers }, redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) });

	async function rulesOf(origin) {
		if (!robots.has(origin)) {
			let text = null;
			try {
				let url = `${origin}/robots.txt`;
				for (let i = 0; i <= MAX_REDIRECTS; i++) {
					const response = await get(url);
					const to = response.status >= 300 && response.status < 400 && response.headers.get('location');
					if (to) {
						url = new URL(to, url).href;
						if (!isPublicAddress(url)) break;
						continue;
					}
					// RFC 9309: no file means no rules, an error of the server means stay away.
					if (response.ok) text = new TextDecoder().decode(await bytesOf(response, 1024 * 1024));
					else if (response.status >= 400 && response.status < 500) text = '';
					break;
				}
			} catch {
				text = null;
			}
			robots.set(origin, text);
		}
		return robots.get(origin);
	}

	/** One text from the web, or the reason it was not read. */
	async function readUrl(address) {
		let url = address;
		for (let i = 0; i <= MAX_REDIRECTS; i++) {
			if (!isPublicAddress(url)) return { problem: 'leads to an address that is not public https' };
			const { origin, host, pathname, search } = new URL(url);
			const rules = await rulesOf(origin);
			if (rules === null) return { problem: `robots.txt of ${host} could not be read, so the site is left alone` };
			if (!robotsAllow(rules, pathname + search, agent.split('/')[0])) return { problem: `robots.txt of ${host} does not allow it` };
			const delay = Number(/^\s*crawl-delay\s*:\s*(\d+(?:\.\d+)?)/im.exec(rules)?.[1] ?? 1);
			if (last.has(host)) {
				if (delay > MAX_DELAY_S) return { problem: `${host} asks for ${delay} seconds between requests` };
				await sleep(Math.max(0, last.get(host) + delay * 1000 - Date.now()));
			}
			last.set(host, Date.now());
			const response = await get(url, { accept: 'application/xml, text/html, application/pdf;q=0.9, text/plain;q=0.5' });
			const to = response.status >= 300 && response.status < 400 && response.headers.get('location');
			if (to) {
				await response.body?.cancel();
				url = new URL(to, url).href;
				continue;
			}
			if (!response.ok) return { problem: `gave status ${response.status}` };
			return { url, type: response.headers.get('content-type') ?? '', bytes: await bytesOf(response) };
		}
		return { problem: 'redirects too often' };
	}

	return {
		fetch: (url, init = {}) => fetch(url, { ...init, headers: { ...init.headers, 'user-agent': agent }, signal: init.signal ?? AbortSignal.timeout(TIMEOUT_MS) }),
		readUrl,
		...(havePdfToText() && { pdfToText }),
		sleep
	};
}

// The program reads a stranger's file, so it is told nothing it does not need: no
// key and no token of the job.
const bareEnv = () => ({ PATH: process.env.PATH ?? '', LC_ALL: 'C.UTF-8', ...(process.env.SystemRoot && { SystemRoot: process.env.SystemRoot }) });

let found;
export const havePdfToText = () => (found ??= spawnSync('pdftotext', ['-v'], { timeout: 10000, env: bareEnv() }).error === undefined);

/** Text of a PDF, pages parted by form feeds. The file goes through standard input and is not kept. */
export async function pdfToText(bytes) {
	const run = spawnSync('pdftotext', ['-enc', 'UTF-8', '-', '-'], { input: bytes, maxBuffer: MAX_BYTES, timeout: TIMEOUT_MS, env: bareEnv() });
	if (run.status !== 0) throw new Error('pdftotext could not read the file');
	return run.stdout.toString('utf8');
}

/**
 * A provider without a provider: writes each prompt to a file and reads the
 * answer from another. The name of both holds a hash of the prompt, so that an
 * answer to an older prompt is never used.
 */
export function fileProvider(dir) {
	return {
		name: 'file',
		async call({ step, system, prompt, schema }) {
			const hash = createHash('sha256').update(JSON.stringify([system, prompt, schema])).digest('hex').slice(0, 10);
			const answer = join(dir, `${step}-${hash}.answer.json`);
			mkdirSync(dir, { recursive: true });
			writeFileSync(join(dir, `${step}-${hash}.prompt.md`), `# Instructions\n\n${system}\n\n# Schema of the answer\n\n${JSON.stringify(schema, null, 1)}\n\n# Input\n\n${prompt}\n`);
			if (!existsSync(answer)) throw new IntakeError('waiting-for-answer', `Write the answer to ${step}-${hash}.prompt.md into ${step}-${hash}.answer.json in the same directory and run the command again`);
			if (!lstatSync(answer).isFile()) throw new IntakeError('model-output', 'The answer is not a regular file');
			return { text: readFileSync(answer, 'utf8'), model: 'answers from files', usage: { input_tokens: 0, output_tokens: 0 } };
		}
	};
}
