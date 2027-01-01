import { readFileSync } from 'node:fs';

const file = (name) => readFileSync(new URL(`fixtures/${name}`, import.meta.url), 'utf8');
export const text = file;
export const json = (name) => JSON.parse(file(name));
export const config = (name) => JSON.parse(readFileSync(new URL(`../${name}`, import.meta.url), 'utf8'));

/** A client that answers from a table of [pattern, answer]; anything else fails the test's source. */
export function fakeClient(routes) {
  const calls = [];
  const request = async (url) => {
    calls.push(url);
    const route = routes.find(([pattern]) => (typeof pattern === 'string' ? url.includes(pattern) : pattern.test(url)));
    if (!route) throw new Error(`no fixture for ${url}`);
    const answer = typeof route[1] === 'function' ? route[1](url) : route[1];
    if (answer instanceof Error) throw answer;
    const body = typeof answer === 'string' ? answer : JSON.stringify(answer);
    return { ok: true, status: 200, url, text: body, bytes: new TextEncoder().encode(body), headers: new Headers() };
  };
  return { calls, request, json: async (url) => JSON.parse((await request(url)).text), text: async (url) => (await request(url)).text };
}
